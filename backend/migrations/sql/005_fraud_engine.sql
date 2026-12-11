-- Fraud engine: each rule is a VIEW that lists suspicious things ("candidates"),
-- and fraud_raise_flag() turns candidates into flags without duplicates.
--
-- Every candidate view returns the same 4 columns:
--   dedupe_key  one problem = one key (e.g. 'batch:101'), so it is flagged only once
--   severity    LOW / MED / HIGH
--   score       0-100: base by severity (LOW 25, MED 50, HIGH 80) + how far past the threshold
--   evidence    JSON with the ids involved (batch_ids, certificate_ids, shipment_ids...), the
--               numbers that triggered the rule, a readable summary, and a "fingerprint"
--               (the stable ids) used to recognise a problem an analyst already decided.
-- Thresholds come from fraud_rules.threshold, so an admin can tune them without code changes.
-- The views run with their owner's rights, so detection always sees ALL rows (not just the
-- rows of the user whose action triggered the check).

-- ---------------------------------------------------------------- 1. CERT_REUSE
-- The same certificate file (same SHA-256) attached to more than one batch.
CREATE VIEW fraud_candidates_cert_reuse AS
SELECT 'hash:' || c.cert_hash AS dedupe_key,
       'HIGH'::severity_level AS severity,
       least(100, 85 + 5 * (count(DISTINCT c.batch_id) - 2))::int AS score,
       jsonb_build_object(
         'cert_hash', c.cert_hash,
         'certificate_ids', jsonb_agg(c.id ORDER BY c.id),
         'batch_ids', jsonb_agg(DISTINCT c.batch_id),
         'batch_codes', jsonb_agg(DISTINCT b.batch_code),
         'summary', format('The same certificate file is attached to %s batches: %s',
                           count(DISTINCT c.batch_id), string_agg(DISTINCT b.batch_code, ', ')),
         'fingerprint', string_agg(DISTINCT c.batch_id::text, ',' ORDER BY c.batch_id::text)
       ) AS evidence
FROM certificates c
JOIN batches b ON b.id = c.batch_id
GROUP BY c.cert_hash
HAVING count(DISTINCT c.batch_id) > 1;

-- ---------------------------------------------------------------- 2. DOUBLE_DELIVERY
-- A batch delivered more than once, or sold more than once.
CREATE VIEW fraud_candidates_double_delivery AS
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

-- ---------------------------------------------------------------- 3. IMPOSSIBLE_TRAVEL
-- Delivered faster than the distance allows at max_speed_kmph (default 80).
-- HIGH when the trip took less than high_if_below_pct_of_min % of the minimum time.
CREATE VIEW fraud_candidates_impossible_travel AS
WITH cfg AS (
  SELECT coalesce((threshold->>'max_speed_kmph')::numeric, 80) AS max_speed,
         coalesce((threshold->>'high_if_below_pct_of_min')::numeric, 50) AS high_pct
  FROM fraud_rules WHERE code = 'IMPOSSIBLE_TRAVEL'
), trips AS (
  SELECT s.*, extract(epoch FROM s.delivered_at - s.shipped_at) / 3600 AS hours
  FROM shipments s
  WHERE s.delivered_at IS NOT NULL
)
SELECT 'shipment:' || t.id AS dedupe_key,
       (CASE WHEN t.hours < (t.distance_km / cfg.max_speed) * cfg.high_pct / 100
             THEN 'HIGH' ELSE 'MED' END)::severity_level AS severity,
       least(100, CASE WHEN t.hours < (t.distance_km / cfg.max_speed) * cfg.high_pct / 100
                       THEN 80 + round(5 * (v.speed / cfg.max_speed - 100 / cfg.high_pct))
                       ELSE 50 + round(30 * (v.speed / cfg.max_speed - 1)) END)::int AS score,
       jsonb_build_object(
         'shipment_ids', jsonb_build_array(t.id),
         'batch_ids', jsonb_build_array(t.batch_id),
         'batch_codes', jsonb_build_array(b.batch_code),
         'from', lf.name, 'to', lt.name,
         'distance_km', t.distance_km,
         'hours', round(t.hours, 2),
         'avg_speed_kmph', round(v.speed, 1),
         'max_speed_kmph', cfg.max_speed,
         'summary', format('%s to %s: %s km in %s h = %s km/h (a truck manages at most %s km/h)',
                           lf.name, lt.name, t.distance_km, round(t.hours, 1), round(v.speed), cfg.max_speed),
         'fingerprint', t.id::text
       ) AS evidence
FROM trips t
CROSS JOIN cfg
CROSS JOIN LATERAL (SELECT t.distance_km / t.hours AS speed) v
JOIN batches b ON b.id = t.batch_id
JOIN locations lf ON lf.id = t.from_location_id
JOIN locations lt ON lt.id = t.to_location_id
WHERE t.hours < t.distance_km / cfg.max_speed;

-- ---------------------------------------------------------------- 4. WEIGHT_ANOMALY
-- Weight between two consecutive weighings changed beyond the crop's allowed loss/gain.
-- LAG() (a window function) gives each weighing the previous weighing of the same batch.
CREATE VIEW fraud_candidates_weight_anomaly AS
WITH weighings AS (
  SELECT e.id, e.batch_id, e.event_type, e.weight_kg,
         lag(e.weight_kg)  OVER w AS prev_weight,
         lag(e.id)         OVER w AS prev_id,
         lag(e.event_type) OVER w AS prev_type
  FROM batch_events e
  WHERE e.weight_kg IS NOT NULL
  WINDOW w AS (PARTITION BY e.batch_id ORDER BY e.event_time, e.id)
), changes AS (
  SELECT wg.*, b.batch_code, b.crop_type, cp.max_weight_loss_pct, cp.max_weight_gain_pct,
         round((wg.weight_kg - wg.prev_weight) / wg.prev_weight * 100, 2) AS change_pct
  FROM weighings wg
  JOIN batches b ON b.id = wg.batch_id
  JOIN crop_profiles cp ON cp.crop_type = b.crop_type
  WHERE wg.prev_weight IS NOT NULL
), excess AS (
  SELECT c.*, greatest(-c.change_pct - c.max_weight_loss_pct, c.change_pct - c.max_weight_gain_pct) AS excess_pct
  FROM changes c
)
SELECT DISTINCT ON (x.batch_id)              -- one flag per batch: its worst change
       'batch:' || x.batch_id AS dedupe_key,
       'MED'::severity_level AS severity,
       least(100, 50 + round(x.excess_pct * 2))::int AS score,
       jsonb_build_object(
         'batch_ids', jsonb_build_array(x.batch_id),
         'batch_codes', jsonb_build_array(x.batch_code),
         'event_ids', jsonb_build_array(x.prev_id, x.id),
         'crop', x.crop_type,
         'from_event', x.prev_type, 'to_event', x.event_type,
         'from_weight_kg', x.prev_weight, 'to_weight_kg', x.weight_kg,
         'change_pct', x.change_pct,
         'allowed_loss_pct', x.max_weight_loss_pct, 'allowed_gain_pct', x.max_weight_gain_pct,
         'summary', format('%s (%s): weight changed by %s%% between %s and %s (%s -> %s kg); allowed: -%s%% / +%s%%',
                           x.batch_code, x.crop_type, x.change_pct, x.prev_type, x.event_type,
                           x.prev_weight, x.weight_kg, x.max_weight_loss_pct, x.max_weight_gain_pct),
         'fingerprint', x.prev_id || ',' || x.id
       ) AS evidence
FROM excess x
WHERE x.excess_pct > 0
ORDER BY x.batch_id, x.excess_pct DESC;

-- ---------------------------------------------------------------- 5. INSPECTOR_BIAS
-- An inspector whose share of grade A is far above the others (z-score).
CREATE VIEW fraud_candidates_inspector_bias AS
WITH cfg AS (
  SELECT coalesce((threshold->>'min_certificates')::int, 20) AS min_n,
         coalesce((threshold->>'z_threshold')::numeric, 2) AS z_min
  FROM fraud_rules WHERE code = 'INSPECTOR_BIAS'
), per_inspector AS (
  SELECT c.inspector_id, count(*) AS n, avg((c.grade = 'A')::int) AS a_rate
  FROM certificates c
  GROUP BY c.inspector_id
  HAVING count(*) >= (SELECT min_n FROM cfg)
), scored AS (
  SELECT p.*, avg(p.a_rate) OVER () AS mean_rate,
         (p.a_rate - avg(p.a_rate) OVER ()) / nullif(stddev_samp(p.a_rate) OVER (), 0) AS z
  FROM per_inspector p
)
SELECT 'inspector:' || s.inspector_id AS dedupe_key,
       'MED'::severity_level AS severity,
       least(100, 50 + round((s.z - cfg.z_min) * 20))::int AS score,
       jsonb_build_object(
         'inspector_ids', jsonb_build_array(s.inspector_id),
         'inspector', u.name,
         'certificates', s.n,
         'grade_a_rate', round(s.a_rate, 3),
         'average_grade_a_rate', round(s.mean_rate, 3),
         'z_score', round(s.z, 2),
         'summary', format('%s gave grade A on %s%% of %s certificates (average %s%%), z-score %s',
                           u.name, round(s.a_rate * 100), s.n, round(s.mean_rate * 100), round(s.z, 2)),
         'fingerprint', s.inspector_id::text
       ) AS evidence
FROM scored s
CROSS JOIN cfg
JOIN users u ON u.id = s.inspector_id
WHERE s.z > cfg.z_min;

-- ---------------------------------------------------------------- 6. MASS_BALANCE
-- A farm produced more of a crop in a year than its land can grow (area x max yield).
CREATE VIEW fraud_candidates_mass_balance AS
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

-- ---------------------------------------------------------------- 7. ML_ANOMALY (statistical)
-- Anomaly score for each delivered shipment from two features: average speed and the
-- weight change between departure and arrival. Each feature is turned into a z-score
-- (how many standard deviations from the average shipment); the anomaly score is the
-- distance sqrt(z_speed^2 + z_weight^2). Shipments above z_threshold are unusual.
UPDATE fraud_rules
SET name = 'Statistical anomaly',
    description = 'A shipment''s speed and weight change are far from normal (z-score anomaly score).',
    threshold = '{"z_threshold": 3}'
WHERE code = 'ML_ANOMALY';

CREATE VIEW fraud_candidates_statistical AS
WITH cfg AS (
  SELECT coalesce((threshold->>'z_threshold')::numeric, 3) AS z_min
  FROM fraud_rules WHERE code = 'ML_ANOMALY'
), features AS (
  SELECT s.id, s.batch_id,
         s.distance_km / (extract(epoch FROM s.delivered_at - s.shipped_at) / 3600) AS speed,
         (SELECT e.weight_kg FROM batch_events e            -- last weighing before departure
          WHERE e.batch_id = s.batch_id AND e.weight_kg IS NOT NULL AND e.event_time <= s.shipped_at
          ORDER BY e.event_time DESC, e.id DESC LIMIT 1) AS departure_kg,
         (SELECT e.weight_kg FROM batch_events e            -- first weighing at the destination
          WHERE e.batch_id = s.batch_id AND e.weight_kg IS NOT NULL
            AND e.location_id = s.to_location_id AND e.event_time >= s.delivered_at
          ORDER BY e.event_time, e.id LIMIT 1) AS arrival_kg
  FROM shipments s
  WHERE s.delivered_at IS NOT NULL
), with_change AS (
  SELECT f.*, (f.arrival_kg - f.departure_kg) / f.departure_kg * 100 AS change_pct
  FROM features f
  WHERE f.departure_kg IS NOT NULL AND f.arrival_kg IS NOT NULL
), zscores AS (
  SELECT w.*,
         (w.speed - avg(w.speed) OVER ()) / nullif(stddev_samp(w.speed) OVER (), 0) AS z_speed,
         (w.change_pct - avg(w.change_pct) OVER ()) / nullif(stddev_samp(w.change_pct) OVER (), 0) AS z_weight
  FROM with_change w
)
SELECT 'shipment:' || z.id AS dedupe_key,
       'LOW'::severity_level AS severity,
       least(100, 25 + round((a.score - cfg.z_min) * 10))::int AS score,
       jsonb_build_object(
         'shipment_ids', jsonb_build_array(z.id),
         'batch_ids', jsonb_build_array(z.batch_id),
         'batch_codes', jsonb_build_array(b.batch_code),
         'avg_speed_kmph', round(z.speed, 1),
         'weight_change_pct', round(z.change_pct, 2),
         'z_speed', round(z.z_speed, 2),
         'z_weight', round(z.z_weight, 2),
         'anomaly_score', round(a.score, 2),
         'summary', format('Unusual shipment of %s: %s km/h (z %s), weight change %s%% (z %s); anomaly score %s',
                           b.batch_code, round(z.speed), round(z.z_speed, 1), round(z.change_pct, 1),
                           round(z.z_weight, 1), round(a.score, 1)),
         'fingerprint', z.id::text
       ) AS evidence
FROM zscores z
CROSS JOIN cfg
CROSS JOIN LATERAL (SELECT sqrt(coalesce(z.z_speed, 0) ^ 2 + coalesce(z.z_weight, 0) ^ 2) AS score) a
JOIN batches b ON b.id = z.batch_id
WHERE a.score > cfg.z_min;

-- ---------------------------------------------------------------- raising flags
-- Turns one candidate into a flag, safely:
--   1. an OPEN flag for the same problem exists -> refresh its evidence (UPDATED) or leave it (UNCHANGED)
--   2. an analyst already DISMISSED/CONFIRMED the same problem (same fingerprint) -> skip (ALREADY_DECIDED)
--   3. otherwise -> new flag (CREATED). ON CONFLICT covers two scans racing each other.
CREATE FUNCTION fraud_raise_flag(p_rule TEXT, p_severity severity_level, p_score INT,
                                 p_evidence JSONB, p_dedupe TEXT, p_source detection_source)
RETURNS TABLE (flag_id BIGINT, outcome TEXT)
LANGUAGE plpgsql AS $$
DECLARE
  v_id BIGINT;
  v_evidence JSONB;
BEGIN
  SELECT f.id, f.evidence INTO v_id, v_evidence
  FROM fraud_flags f
  WHERE f.rule_code = p_rule AND f.dedupe_key = p_dedupe AND f.status IN ('NEW', 'IN_CASE')
  FOR UPDATE;

  IF FOUND THEN
    IF v_evidence IS DISTINCT FROM p_evidence THEN
      UPDATE fraud_flags
      SET evidence = p_evidence,
          score = greatest(score, p_score),
          severity = greatest(severity, p_severity)
      WHERE id = v_id;
      RETURN QUERY SELECT v_id, 'UPDATED'::text;
    ELSE
      RETURN QUERY SELECT v_id, 'UNCHANGED'::text;
    END IF;
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM fraud_flags f
             WHERE f.rule_code = p_rule AND f.dedupe_key = p_dedupe
               AND f.status IN ('DISMISSED', 'CONFIRMED')
               AND f.evidence->>'fingerprint' = p_evidence->>'fingerprint') THEN
    RETURN QUERY SELECT NULL::bigint, 'ALREADY_DECIDED'::text;
    RETURN;
  END IF;

  INSERT INTO fraud_flags (rule_code, severity, score, evidence, dedupe_key, detected_by)
  VALUES (p_rule, p_severity, greatest(0, least(100, p_score)), p_evidence, p_dedupe, p_source)
  ON CONFLICT (rule_code, dedupe_key) WHERE status IN ('NEW', 'IN_CASE') DO NOTHING
  RETURNING id INTO v_id;

  RETURN QUERY SELECT v_id, CASE WHEN v_id IS NULL THEN 'UNCHANGED' ELSE 'CREATED' END;
END $$;

-- The app role may read the candidate views and raise flags (not create or drop anything)
GRANT SELECT ON fraud_candidates_cert_reuse, fraud_candidates_double_delivery,
                fraud_candidates_impossible_travel, fraud_candidates_weight_anomaly,
                fraud_candidates_inspector_bias, fraud_candidates_mass_balance,
                fraud_candidates_statistical TO app_user;
GRANT EXECUTE ON FUNCTION fraud_raise_flag(TEXT, severity_level, INT, JSONB, TEXT, detection_source) TO app_user;
