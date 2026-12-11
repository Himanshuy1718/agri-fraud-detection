-- Trace and recall.
--
-- Lots form a tree: harvest batch -> lots bought from it -> lots bought from those...
-- Recursive queries (WITH RECURSIVE) walk that tree in both directions:
--   down: "this batch is contaminated: which lots came from it, and who has them?"
--   up:   "where did this retail lot come from?"

-- Every lot made from a batch, at any depth (the batch itself is depth 0)
CREATE FUNCTION batch_descendants(p_root BIGINT)
RETURNS TABLE (batch_id BIGINT, parent_batch_id BIGINT, depth INT, path BIGINT[])
LANGUAGE sql STABLE AS $$
    WITH RECURSIVE tree AS (
        SELECT b.id, b.parent_batch_id, 0 AS depth, ARRAY[b.id] AS path
        FROM batches b
        WHERE b.id = p_root
        UNION ALL
        SELECT c.id, c.parent_batch_id, t.depth + 1, t.path || c.id
        FROM batches c
        JOIN tree t ON c.parent_batch_id = t.id
        WHERE NOT c.id = ANY (t.path)        -- never loop, even if bad data made a cycle
    )
    SELECT id, parent_batch_id, depth, path FROM tree
$$;

-- The chain from a lot back to its original harvest batch (the lot itself is depth 0,
-- the harvest batch has the highest depth)
CREATE FUNCTION batch_ancestors(p_lot BIGINT)
RETURNS TABLE (batch_id BIGINT, depth INT)
LANGUAGE sql STABLE AS $$
    WITH RECURSIVE up AS (
        SELECT b.id, b.parent_batch_id, 0 AS depth
        FROM batches b
        WHERE b.id = p_lot
        UNION ALL
        SELECT p.id, p.parent_batch_id, u.depth + 1
        FROM batches p
        JOIN up u ON p.id = u.parent_batch_id
        WHERE u.depth < 50
    )
    SELECT id, depth FROM up
$$;

GRANT EXECUTE ON FUNCTION batch_descendants(BIGINT), batch_ancestors(BIGINT) TO app_user;

-- ---------------------------------------------------------------- recalls
-- A recall covers the batch and everything made from it (downstream), never the batch
-- it came from or its sibling lots.
CREATE TABLE recalls (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id      BIGINT       NOT NULL REFERENCES batches (id),
    reason        TEXT         NOT NULL CHECK (length(trim(reason)) >= 10),
    initiated_by  BIGINT       NOT NULL REFERENCES users (id),
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX recalls_batch_idx ON recalls (batch_id);

CREATE TRIGGER recalls_audit AFTER INSERT OR UPDATE OR DELETE ON recalls
    FOR EACH ROW EXECUTE FUNCTION audit_row_change();

-- Recalls are public safety information: anyone may read them; analysts and admins issue them
ALTER TABLE recalls ENABLE ROW LEVEL SECURITY;
CREATE POLICY recalls_read ON recalls FOR SELECT USING (app_role() <> 'NONE');
CREATE POLICY recalls_insert ON recalls FOR INSERT
    WITH CHECK (app_role() IN ('ANALYST', 'ADMIN') AND initiated_by = app_user_id());
GRANT SELECT, INSERT ON recalls TO app_user;

-- Is this lot, or anything it came from, under recall? (the earliest recall wins)
CREATE FUNCTION batch_recall(p_batch BIGINT)
RETURNS TABLE (recall_id BIGINT, recalled_batch_id BIGINT, reason TEXT, created_at TIMESTAMPTZ)
LANGUAGE sql STABLE AS $$
    SELECT r.id, r.batch_id, r.reason, r.created_at
    FROM batch_ancestors(p_batch) a
    JOIN recalls r ON r.batch_id = a.batch_id
    ORDER BY r.created_at, r.id
    LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION batch_recall(BIGINT) TO app_user;
