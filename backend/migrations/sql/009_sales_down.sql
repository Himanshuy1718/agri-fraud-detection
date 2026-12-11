-- Undo 009_sales.sql: the two rule views go back to their 005 definitions
-- (sold twice counts again; mass balance without the parent filter), then the
-- sales table, the stock view and the sub-lot column are removed.
DROP VIEW fraud_candidates_oversold;
DELETE FROM fraud_flags WHERE rule_code = 'OVERSOLD';
DELETE FROM fraud_rules WHERE code = 'OVERSOLD';
UPDATE fraud_rules SET name = 'Batch delivered or sold twice',
       description = 'A batch has more than one DELIVERED event, or more than one SOLD event.'
WHERE code = 'DOUBLE_DELIVERY';

CREATE OR REPLACE VIEW fraud_candidates_double_delivery AS
SELECT 'batch:' || e.batch_id AS dedupe_key,
       'HIGH'::severity_level AS severity,
       least(100, 85 + 5 * (greatest(count(*) FILTER (WHERE e.event_type = 'DELIVERED'),
                                     count(*) FILTER (WHERE e.event_type = 'SOLD')) - 2))::int AS score,
       jsonb_build_object(
         'batch_ids', jsonb_build_array(e.batch_id),
         'batch_codes', jsonb_build_array(b.batch_code),
         'event_ids', jsonb_agg(e.id ORDER BY e.event_time, e.id),
         'delivered_count', count(*) FILTER (WHERE e.event_type = 'DELIVERED'),
         'sold_count', count(*) FILTER (WHERE e.event_type = 'SOLD'),
         'locations', jsonb_agg(l.name ORDER BY e.event_time, e.id),
         'summary', format('Batch %s has %s DELIVERED and %s SOLD events (%s)', b.batch_code,
                           count(*) FILTER (WHERE e.event_type = 'DELIVERED'),
                           count(*) FILTER (WHERE e.event_type = 'SOLD'),
                           string_agg(e.event_type::text || ' at ' || l.name, ', ' ORDER BY e.event_time, e.id)),
         'fingerprint', string_agg(e.id::text, ',' ORDER BY e.id)
       ) AS evidence
FROM batch_events e
JOIN batches b ON b.id = e.batch_id
JOIN locations l ON l.id = e.location_id
WHERE e.event_type IN ('DELIVERED', 'SOLD')
GROUP BY e.batch_id, b.batch_code
HAVING count(*) FILTER (WHERE e.event_type = 'DELIVERED') > 1
    OR count(*) FILTER (WHERE e.event_type = 'SOLD') > 1;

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
GROUP BY b.farm_id, f.name, b.crop_type, extract(year FROM b.harvest_date), fc.area_ha, cp.max_yield_kg_per_ha
HAVING sum(b.initial_weight_kg) > fc.area_ha * cp.max_yield_kg_per_ha;

DROP VIEW batch_stock;
DROP TABLE sales;
DROP POLICY batches_insert_lot ON batches;
ALTER TABLE batches DROP COLUMN parent_batch_id;
