-- Partial sales and sub-lots.
--
-- In a real market a 2,700 kg lot is split: one buyer takes 1,000 kg, another 800 kg...
-- Each purchase is a row in `sales`, and the portion bought becomes a CHILD LOT: a new
-- batch with parent_batch_id pointing at the batch it came from. A child lot can be sold
-- on again (wholesaler -> retailer), so the lots form a tree that recursive queries can
-- walk (trace and recall, migration 010).

-- ---------------------------------------------------------------- sub-lots
ALTER TABLE batches ADD COLUMN parent_batch_id BIGINT REFERENCES batches (id);
ALTER TABLE batches ADD CONSTRAINT batches_not_own_parent CHECK (parent_batch_id <> id);
CREATE INDEX batches_parent_idx ON batches (parent_batch_id) WHERE parent_batch_id IS NOT NULL;

-- A buyer may create a lot only as part of a purchase (a child of an existing batch)
CREATE POLICY batches_insert_lot ON batches FOR INSERT
    WITH CHECK (app_role() = 'BUYER' AND parent_batch_id IS NOT NULL AND created_by = app_user_id());

-- ---------------------------------------------------------------- sales
CREATE TABLE sales (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id      BIGINT         NOT NULL REFERENCES batches (id),        -- what was bought from
    buyer_id      BIGINT         NOT NULL REFERENCES users (id),
    quantity_kg   NUMERIC(12, 2) NOT NULL CHECK (quantity_kg > 0),
    location_id   BIGINT         NOT NULL REFERENCES locations (id),
    sold_at       TIMESTAMPTZ    NOT NULL,
    event_id      BIGINT         NOT NULL UNIQUE REFERENCES batch_events (id), -- the SOLD event
    lot_batch_id  BIGINT         UNIQUE REFERENCES batches (id),           -- the child lot created
    note          TEXT,
    created_at    TIMESTAMPTZ    NOT NULL DEFAULT now()
);
CREATE INDEX sales_batch_idx ON sales (batch_id);
CREATE INDEX sales_buyer_idx ON sales (buyer_id);

-- Backfill: purchases recorded before this migration were whole-batch SOLD events.
-- Each becomes a sale of the batch's last measured weight (split evenly if a batch has
-- several SOLD events), without a child lot.
INSERT INTO sales (batch_id, buyer_id, quantity_kg, location_id, sold_at, event_id, note)
SELECT e.batch_id, e.recorded_by,
       round(w.weight_kg / count(*) OVER (PARTITION BY e.batch_id), 2),
       e.location_id, e.event_time, e.id, 'Whole-batch purchase recorded before partial sales existed'
FROM batch_events e
JOIN users u ON u.id = e.recorded_by AND u.role = 'BUYER'
CROSS JOIN LATERAL (
    SELECT x.weight_kg FROM batch_events x
    WHERE x.batch_id = e.batch_id AND x.weight_kg IS NOT NULL AND x.event_time <= e.event_time
    ORDER BY x.event_time DESC, x.id DESC LIMIT 1
) w
WHERE e.event_type = 'SOLD';

CREATE TRIGGER sales_audit AFTER INSERT OR UPDATE OR DELETE ON sales
    FOR EACH ROW EXECUTE FUNCTION audit_row_change();

-- Who can see a sale: the buyer, the farmer whose produce it was, and staff.
-- Other buyers cannot see what their competitors bought.
ALTER TABLE sales ENABLE ROW LEVEL SECURITY;
CREATE POLICY sales_read ON sales FOR SELECT
    USING (app_role() IN ('ADMIN', 'ANALYST', 'SYSTEM')
           OR buyer_id = app_user_id()
           OR batch_id IN (SELECT b.id FROM batches b WHERE b.farm_id IN (SELECT app_my_farm_ids())));
CREATE POLICY sales_insert ON sales FOR INSERT
    WITH CHECK (app_role() IN ('ADMIN', 'SYSTEM') OR (app_role() = 'BUYER' AND buyer_id = app_user_id()));
GRANT SELECT, INSERT ON sales TO app_user;

-- Stock per batch: last measured weight, how much was sold, what is left.
-- A view runs with its owner's rights, so the totals include every buyer's purchases
-- (a buyer must see the true remaining amount, not only their own share).
CREATE VIEW batch_stock AS
SELECT b.id AS batch_id,
       m.weight_kg AS measured_kg,
       m.event_type AS measured_at_event,
       coalesce(s.sold_kg, 0) AS sold_kg,
       coalesce(s.sales_count, 0) AS sales_count,
       m.weight_kg - coalesce(s.sold_kg, 0) AS remaining_kg
FROM batches b
LEFT JOIN LATERAL (
    -- the latest weighing of this batch (SOLD events carry no weight)
    SELECT e.weight_kg, e.event_type
    FROM batch_events e
    WHERE e.batch_id = b.id AND e.weight_kg IS NOT NULL
    ORDER BY e.event_time DESC, e.id DESC
    LIMIT 1
) m ON TRUE
LEFT JOIN (
    SELECT batch_id, sum(quantity_kg) AS sold_kg, count(*) AS sales_count FROM sales GROUP BY batch_id
) s ON s.batch_id = b.id;
GRANT SELECT ON batch_stock TO app_user;

-- ---------------------------------------------------------------- rules
-- DOUBLE_DELIVERY: several partial sales of one batch are now normal, so this rule only
-- looks at DELIVERED events. Selling MORE than the batch holds is the new OVERSOLD rule.
CREATE OR REPLACE VIEW fraud_candidates_double_delivery AS
SELECT 'batch:' || e.batch_id AS dedupe_key,
       'HIGH'::severity_level AS severity,
       least(100, 85 + 5 * (count(*) - 2))::int AS score,
       jsonb_build_object(
         'batch_ids', jsonb_build_array(e.batch_id),
         'batch_codes', jsonb_build_array(b.batch_code),
         'event_ids', jsonb_agg(e.id ORDER BY e.event_time, e.id),
         'delivered_count', count(*),
         'locations', jsonb_agg(l.name ORDER BY e.event_time, e.id),
         'summary', format('Batch %s was delivered %s times (%s)', b.batch_code, count(*),
                           string_agg('at ' || l.name, ', ' ORDER BY e.event_time, e.id)),
         'fingerprint', string_agg(e.id::text, ',' ORDER BY e.id)
       ) AS evidence
FROM batch_events e
JOIN batches b ON b.id = e.batch_id
JOIN locations l ON l.id = e.location_id
WHERE e.event_type = 'DELIVERED'
GROUP BY e.batch_id, b.batch_code
HAVING count(*) > 1;

UPDATE fraud_rules SET name = 'Batch delivered twice',
       description = 'A batch has more than one DELIVERED event: the same lot "arrived" at two markets.'
WHERE code = 'DOUBLE_DELIVERY';

-- MASS_BALANCE: count only original harvest batches. Child lots are portions of a batch
-- that is already counted; adding them would count the same produce twice.
CREATE OR REPLACE VIEW fraud_candidates_mass_balance AS
SELECT format('farm:%s:crop:%s:year:%s', b.farm_id, b.crop_type, extract(year FROM b.harvest_date)::int) AS dedupe_key,
       'HIGH'::severity_level AS severity,
       least(100, 80 + round((sum(b.initial_weight_kg) / (fc.area_ha * cp.max_yield_kg_per_ha) - 1) * 10))::int AS score,
       jsonb_build_object(
         'farm_ids', jsonb_build_array(b.farm_id),
         'farm', f.name,
         'crop', b.crop_type,
         'year', extract(year FROM b.harvest_date)::int,
         'area_ha', fc.area_ha,
         'max_yield_kg_per_ha', cp.max_yield_kg_per_ha,
         'produced_kg', sum(b.initial_weight_kg),
         'possible_kg', round(fc.area_ha * cp.max_yield_kg_per_ha),
         'ratio', round(sum(b.initial_weight_kg) / (fc.area_ha * cp.max_yield_kg_per_ha), 2),
         'batch_ids', jsonb_agg(b.id ORDER BY b.harvest_date, b.id),
         'batch_codes', jsonb_agg(b.batch_code ORDER BY b.harvest_date, b.id),
         'summary', format('%s produced %s kg of %s in %s, but %s ha can yield at most %s kg (%sx the maximum)',
                           f.name, round(sum(b.initial_weight_kg)), b.crop_type, extract(year FROM b.harvest_date)::int,
                           fc.area_ha, round(fc.area_ha * cp.max_yield_kg_per_ha),
                           round(sum(b.initial_weight_kg) / (fc.area_ha * cp.max_yield_kg_per_ha), 2)),
         'fingerprint', string_agg(b.id::text, ',' ORDER BY b.id)
       ) AS evidence
FROM batches b
JOIN farms f ON f.id = b.farm_id
JOIN farm_crops fc ON fc.farm_id = b.farm_id AND fc.crop_type = b.crop_type
JOIN crop_profiles cp ON cp.crop_type = b.crop_type
WHERE b.parent_batch_id IS NULL
GROUP BY b.farm_id, f.name, b.crop_type, extract(year FROM b.harvest_date), fc.area_ha, cp.max_yield_kg_per_ha
HAVING sum(b.initial_weight_kg) > fc.area_ha * cp.max_yield_kg_per_ha;

-- OVERSOLD: more was sold from a batch than it weighed at its last weighing.
-- Classic fraud: cheap uncertified produce is mixed in and sold under the certified
-- batch's name and certificate. Small differences (scales, rounding) are allowed.
INSERT INTO fraud_rules (code, name, description, severity, threshold) VALUES
 ('OVERSOLD', 'Batch oversold',
  'More was sold from a batch than it weighed at its last weighing (beyond a small tolerance): produce from elsewhere is being sold under this batch and its certificate.',
  'HIGH', '{"tolerance_pct": 2, "high_if_over_pct": 10}');

CREATE VIEW fraud_candidates_oversold AS
WITH cfg AS (
    SELECT coalesce((threshold->>'tolerance_pct')::numeric, 2) AS tol,
           coalesce((threshold->>'high_if_over_pct')::numeric, 10) AS high
    FROM fraud_rules WHERE code = 'OVERSOLD'
), sold AS (
    SELECT batch_id, sum(quantity_kg) AS sold_kg, count(*) AS n,
           jsonb_agg(id ORDER BY id) AS sale_ids, string_agg(id::text, ',' ORDER BY id) AS fp
    FROM sales GROUP BY batch_id
)
SELECT 'batch:' || b.id AS dedupe_key,
       CASE WHEN s.sold_kg > st.measured_kg * (1 + cfg.high / 100) THEN 'HIGH' ELSE 'MED' END::severity_level AS severity,
       CASE WHEN s.sold_kg > st.measured_kg * (1 + cfg.high / 100)
            THEN least(100, 80 + round((s.sold_kg / st.measured_kg - 1) * 40))
            ELSE 50 + round((s.sold_kg / st.measured_kg - 1) * 200) END::int AS score,
       jsonb_build_object(
         'batch_ids', jsonb_build_array(b.id),
         'batch_codes', jsonb_build_array(b.batch_code),
         'sale_ids', s.sale_ids,
         'measured_kg', st.measured_kg,
         'measured_at_event', st.measured_at_event,
         'sold_kg', s.sold_kg,
         'sales_count', s.n,
         'over_pct', round((s.sold_kg / st.measured_kg - 1) * 100, 1),
         'summary', format('Batch %s weighed %s kg (%s) but %s kg were sold in %s sale(s): %s%% more than it held',
                           b.batch_code, round(st.measured_kg), st.measured_at_event, round(s.sold_kg), s.n,
                           round((s.sold_kg / st.measured_kg - 1) * 100, 1)),
         'fingerprint', s.fp
       ) AS evidence
FROM sold s
JOIN batches b ON b.id = s.batch_id
JOIN batch_stock st ON st.batch_id = s.batch_id
CROSS JOIN cfg
WHERE st.measured_kg IS NOT NULL
  AND s.sold_kg > st.measured_kg * (1 + cfg.tol / 100);
GRANT SELECT ON fraud_candidates_oversold TO app_user;
