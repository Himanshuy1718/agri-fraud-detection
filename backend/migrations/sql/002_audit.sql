-- =====================================================================
-- Tamper-evident audit log (hash chain) + automatic audit triggers
-- =====================================================================

CREATE TABLE audit_logs (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_id     BIGINT,                 -- who did it (NULL = system / seed)
    action       TEXT        NOT NULL,   -- INSERT / UPDATE / DELETE / VIEW / VERIFY / ...
    entity_type  TEXT        NOT NULL,   -- table or object name
    entity_id    TEXT,
    old_value    JSONB,
    new_value    JSONB,
    ip           INET,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    prev_hash    CHAR(64)    NOT NULL,
    row_hash     CHAR(64)    NOT NULL
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id);
CREATE INDEX audit_logs_actor_idx ON audit_logs (actor_id, created_at);

-- ---------------------------------------------------------------------
-- The text that gets hashed for one row. Kept in ONE function so that
-- writing and verifying always hash exactly the same thing.
-- Epoch seconds (not a formatted date) so the timezone setting can't change it.
-- ---------------------------------------------------------------------
CREATE FUNCTION audit_row_hash(
    p_prev_hash  TEXT,
    p_actor_id   BIGINT,
    p_action     TEXT,
    p_entity     TEXT,
    p_entity_id  TEXT,
    p_old        JSONB,
    p_new        JSONB,
    p_ip         INET,
    p_created_at TIMESTAMPTZ
) RETURNS CHAR(64)
LANGUAGE sql IMMUTABLE AS $$
    SELECT encode(sha256(convert_to(
        concat_ws('|',
            p_prev_hash,
            coalesce(p_actor_id::text, ''),
            p_action,
            p_entity,
            coalesce(p_entity_id, ''),
            coalesce(p_old::text, ''),
            coalesce(p_new::text, ''),
            coalesce(host(p_ip), ''),
            extract(epoch FROM p_created_at)::text
        ), 'UTF8')), 'hex')
$$;

-- ---------------------------------------------------------------------
-- The ONLY way to add an audit row. SECURITY DEFINER: runs with the owner's
-- rights, so the app role can append through it but cannot INSERT directly.
-- ---------------------------------------------------------------------
CREATE FUNCTION audit_append(
    p_actor_id   BIGINT,
    p_action     TEXT,
    p_entity     TEXT,
    p_entity_id  TEXT,
    p_old        JSONB,
    p_new        JSONB,
    p_ip         INET
) RETURNS BIGINT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp AS $$
DECLARE
    v_prev  TEXT;
    v_now   TIMESTAMPTZ := clock_timestamp();
    v_id    BIGINT;
BEGIN
    -- Serialize appends: without this, two concurrent transactions could read
    -- the same previous hash and fork the chain. Released at transaction end.
    PERFORM pg_advisory_xact_lock(hashtext('audit_logs_chain'));

    SELECT row_hash INTO v_prev FROM audit_logs ORDER BY id DESC LIMIT 1;
    v_prev := coalesce(v_prev, repeat('0', 64));   -- genesis row

    INSERT INTO audit_logs
        (actor_id, action, entity_type, entity_id, old_value, new_value, ip,
         created_at, prev_hash, row_hash)
    VALUES
        (p_actor_id, p_action, p_entity, p_entity_id, p_old, p_new, p_ip,
         v_now, v_prev,
         audit_row_hash(v_prev, p_actor_id, p_action, p_entity, p_entity_id,
                        p_old, p_new, p_ip, v_now))
    RETURNING id INTO v_id;

    RETURN v_id;
END;
$$;

-- ---------------------------------------------------------------------
-- Walk the whole chain and report the first row that does not match.
-- ---------------------------------------------------------------------
CREATE FUNCTION audit_verify_chain()
RETURNS TABLE (is_valid BOOLEAN, rows_checked BIGINT, first_broken_id BIGINT)
LANGUAGE plpgsql STABLE AS $$
DECLARE
    r         audit_logs%ROWTYPE;
    v_prev    TEXT := repeat('0', 64);
    v_count   BIGINT := 0;
BEGIN
    FOR r IN SELECT * FROM audit_logs ORDER BY id LOOP
        v_count := v_count + 1;
        IF r.prev_hash <> v_prev
           OR r.row_hash <> audit_row_hash(r.prev_hash, r.actor_id, r.action,
                                           r.entity_type, r.entity_id, r.old_value,
                                           r.new_value, r.ip, r.created_at) THEN
            RETURN QUERY SELECT FALSE, v_count, r.id;
            RETURN;
        END IF;
        v_prev := r.row_hash;
    END LOOP;
    RETURN QUERY SELECT TRUE, v_count, NULL::BIGINT;
END;
$$;

-- ---------------------------------------------------------------------
-- Append-only: block UPDATE / DELETE / TRUNCATE on the audit table.
-- (A superuser could still disable this trigger; the hash chain is what
--  then exposes the tampering.)
-- ---------------------------------------------------------------------
CREATE FUNCTION audit_logs_block_changes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only (% blocked)', TG_OP
        USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER audit_logs_no_update_delete
    BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION audit_logs_block_changes();

CREATE TRIGGER audit_logs_no_truncate
    BEFORE TRUNCATE ON audit_logs
    FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_block_changes();

-- ---------------------------------------------------------------------
-- Generic row-change trigger for business tables.
-- The app tells the database who the user is, per transaction:
--   SELECT set_config('app.current_user_id', '42', true);
--   SELECT set_config('app.client_ip', '1.2.3.4', true);
-- ---------------------------------------------------------------------
CREATE FUNCTION audit_row_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    v_actor  BIGINT := nullif(current_setting('app.current_user_id', true), '')::BIGINT;
    v_ip     INET   := nullif(current_setting('app.client_ip', true), '')::INET;
    v_old    JSONB;
    v_new    JSONB;
BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        v_old := to_jsonb(OLD) - 'password_hash';   -- never log password hashes
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        v_new := to_jsonb(NEW) - 'password_hash';
    END IF;

    -- Skip no-op updates (nothing actually changed)
    IF TG_OP = 'UPDATE' AND v_old = v_new THEN
        RETURN NULL;
    END IF;

    PERFORM audit_append(v_actor, TG_OP, TG_TABLE_NAME,
                         coalesce(v_new, v_old) ->> 'id', v_old, v_new, v_ip);
    RETURN NULL;   -- AFTER trigger: return value is ignored
END;
$$;

-- Attach the audit trigger to every business table
DO $$
DECLARE
    t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'users', 'locations', 'farms', 'farm_crops', 'crop_profiles', 'batches',
        'certificates', 'shipments', 'batch_events', 'fraud_rules', 'fraud_flags',
        'cases', 'case_notes'
    ] LOOP
        EXECUTE format(
            'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I
             FOR EACH ROW EXECUTE FUNCTION audit_row_change()',
            t || '_audit', t);
    END LOOP;
END;
$$;
-- Note: verifications are not row-audited here; the verify endpoint writes a
-- dedicated VERIFY audit entry (with the buyer's IP) via audit_append().
