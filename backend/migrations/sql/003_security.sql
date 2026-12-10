-- =====================================================================
-- Application role, privileges and Row-Level Security (RLS)
-- =====================================================================
-- The API connects as the database owner but runs every request as the
-- limited role "app_user" (SET LOCAL ROLE app_user). Owners and superusers
-- bypass RLS, so this separate role is what makes the policies apply.

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
        CREATE ROLE app_user NOLOGIN;
    END IF;
END;
$$;
-- Let the connecting (migration) user switch into app_user
GRANT app_user TO CURRENT_USER;

GRANT USAGE ON SCHEMA public TO app_user;

-- Normal read/write on business tables (no DELETE: records are never deleted by the app)
GRANT SELECT, INSERT, UPDATE ON
    users, locations, farms, farm_crops, batches, certificates, shipments,
    batch_events, verifications, fraud_flags, cases, case_notes
TO app_user;
GRANT SELECT ON crop_profiles TO app_user;
GRANT SELECT, UPDATE ON fraud_rules TO app_user;

-- Audit log: read only. Writing happens only through audit_append().
GRANT SELECT ON audit_logs TO app_user;
GRANT EXECUTE ON FUNCTION audit_append(BIGINT, TEXT, TEXT, TEXT, JSONB, JSONB, INET) TO app_user;
GRANT EXECUTE ON FUNCTION audit_verify_chain() TO app_user;

GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO app_user;

-- ---------------------------------------------------------------------
-- Who is asking? The API sets these per transaction:
--   set_config('app.current_user_id', '<id>', true)
--   set_config('app.current_role', '<ROLE>', true)   -- or 'SYSTEM' for jobs
-- If nothing is set, app_role() is 'NONE' and the policies return no rows.
-- ---------------------------------------------------------------------
CREATE FUNCTION app_user_id() RETURNS BIGINT
LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('app.current_user_id', true), '')::BIGINT
$$;

CREATE FUNCTION app_role() RETURNS TEXT
LANGUAGE sql STABLE AS $$
    SELECT coalesce(nullif(current_setting('app.current_role', true), ''), 'NONE')
$$;

-- Farms the current farmer owns (SECURITY DEFINER avoids recursive RLS checks)
CREATE FUNCTION app_my_farm_ids() RETURNS SETOF BIGINT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp AS $$
    SELECT id FROM farms WHERE farmer_id = app_user_id()
$$;

-- Roles that may see all supply-chain rows (farmers and transporters are restricted)
CREATE FUNCTION app_sees_all() RETURNS BOOLEAN
LANGUAGE sql STABLE AS $$
    SELECT app_role() IN ('ADMIN', 'ANALYST', 'INSPECTOR', 'WAREHOUSE', 'BUYER', 'SYSTEM')
$$;

GRANT EXECUTE ON FUNCTION app_user_id(), app_role(), app_my_farm_ids(), app_sees_all()
TO app_user;

-- ---------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------

-- FARMS: farmers see and edit only their own farms
ALTER TABLE farms ENABLE ROW LEVEL SECURITY;
CREATE POLICY farms_read ON farms FOR SELECT
    USING (app_sees_all() OR app_role() = 'TRANSPORTER' OR farmer_id = app_user_id());
CREATE POLICY farms_insert ON farms FOR INSERT
    WITH CHECK (app_role() = 'ADMIN' OR (app_role() = 'FARMER' AND farmer_id = app_user_id()));
CREATE POLICY farms_update ON farms FOR UPDATE
    USING (app_role() = 'ADMIN' OR farmer_id = app_user_id());

-- BATCHES: farmers see only batches from their farms
ALTER TABLE batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY batches_read ON batches FOR SELECT
    USING (app_sees_all() OR app_role() = 'TRANSPORTER'
           OR farm_id IN (SELECT app_my_farm_ids()));
CREATE POLICY batches_insert ON batches FOR INSERT
    WITH CHECK (app_role() IN ('ADMIN', 'SYSTEM')
                OR (app_role() = 'FARMER' AND farm_id IN (SELECT app_my_farm_ids())));
CREATE POLICY batches_update ON batches FOR UPDATE
    USING (app_role() <> 'NONE');   -- status changes come from many roles; API checks who

-- SHIPMENTS: transporters see only their own; farmers see shipments of their batches
ALTER TABLE shipments ENABLE ROW LEVEL SECURITY;
CREATE POLICY shipments_read ON shipments FOR SELECT
    USING (app_sees_all()
           OR (app_role() = 'TRANSPORTER' AND transporter_id = app_user_id())
           OR (app_role() = 'FARMER' AND batch_id IN
                (SELECT b.id FROM batches b WHERE b.farm_id IN (SELECT app_my_farm_ids()))));
CREATE POLICY shipments_insert ON shipments FOR INSERT
    WITH CHECK (app_role() IN ('ADMIN', 'SYSTEM')
                OR (app_role() = 'TRANSPORTER' AND transporter_id = app_user_id()));
CREATE POLICY shipments_update ON shipments FOR UPDATE
    USING (app_role() IN ('ADMIN', 'SYSTEM')
           OR (app_role() = 'TRANSPORTER' AND transporter_id = app_user_id()));

-- BATCH EVENTS: farmers see events of their own batches only
ALTER TABLE batch_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY batch_events_read ON batch_events FOR SELECT
    USING (app_sees_all() OR app_role() = 'TRANSPORTER'
           OR batch_id IN (SELECT b.id FROM batches b WHERE b.farm_id IN (SELECT app_my_farm_ids())));
CREATE POLICY batch_events_insert ON batch_events FOR INSERT
    WITH CHECK (app_role() IN ('ADMIN', 'SYSTEM', 'WAREHOUSE', 'TRANSPORTER', 'FARMER')
                AND (app_role() IN ('ADMIN', 'SYSTEM') OR recorded_by = app_user_id()));

-- ---------------------------------------------------------------------
-- Dashboard materialized view (refreshed by the daily job)
-- ---------------------------------------------------------------------
CREATE MATERIALIZED VIEW mv_flag_daily_stats AS
SELECT date_trunc('day', created_at)::date AS day,
       rule_code,
       severity,
       status,
       count(*) AS flag_count
FROM fraud_flags
GROUP BY 1, 2, 3, 4;
-- A unique index is required for REFRESH MATERIALIZED VIEW CONCURRENTLY
CREATE UNIQUE INDEX mv_flag_daily_stats_uq
    ON mv_flag_daily_stats (day, rule_code, severity, status);
GRANT SELECT ON mv_flag_daily_stats TO app_user;
