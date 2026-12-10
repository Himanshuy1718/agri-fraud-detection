-- Drops everything created by migration 0001 (used by "alembic downgrade base").
DROP MATERIALIZED VIEW IF EXISTS mv_flag_daily_stats;

DROP TABLE IF EXISTS
    audit_logs, case_notes, cases, fraud_flags, fraud_rules, verifications,
    batch_events, shipments, certificates, batches, farm_crops, farms,
    crop_profiles, locations, users
CASCADE;

DROP FUNCTION IF EXISTS
    audit_row_change(), audit_logs_block_changes(), audit_verify_chain(),
    audit_append(BIGINT, TEXT, TEXT, TEXT, JSONB, JSONB, INET),
    audit_row_hash(TEXT, BIGINT, TEXT, TEXT, TEXT, JSONB, JSONB, INET, TIMESTAMPTZ),
    app_sees_all(), app_my_farm_ids(), app_role(), app_user_id();

DROP TYPE IF EXISTS
    verification_result, case_decision, case_status, detection_source, flag_status,
    severity_level, cert_status, cert_grade, event_type, batch_status, location_type,
    user_role;

-- The app_user role is cluster-wide and is left in place on purpose.
