-- Self sign-up for farmers and buyers, with admin approval.
--
-- Farmers and buyers can request an account themselves. It stays PENDING (cannot
-- log in) until an admin checks it, e.g. the farmer's land record, and approves it.
-- Without approval one person could open many fake farmer accounts and split a
-- fraudulent supply between them, which would hide it from the per-farm
-- mass-balance rule. Roles with authority (inspector, analyst, admin, warehouse,
-- transporter) are still created only by an admin.

CREATE TYPE account_status AS ENUM ('PENDING', 'ACTIVE', 'REJECTED');

ALTER TABLE users
    ADD COLUMN status      account_status NOT NULL DEFAULT 'ACTIVE',
    ADD COLUMN phone       TEXT CHECK (phone ~ '^\+?[0-9][0-9 -]{8,16}[0-9]$'),
    ADD COLUMN signup_note TEXT CHECK (length(signup_note) <= 500),
    ADD COLUMN reviewed_by BIGINT REFERENCES users (id),
    ADD COLUMN reviewed_at TIMESTAMPTZ,
    ADD COLUMN review_note TEXT CHECK (length(review_note) <= 500);

-- The database itself refuses a pending inspector, even if the API had a bug
ALTER TABLE users ADD CONSTRAINT users_selfsignup_roles_ck
    CHECK (status = 'ACTIVE' OR role IN ('FARMER', 'BUYER'));

-- "Who reviewed" and "when" are recorded together, and only once a decision is made
ALTER TABLE users ADD CONSTRAINT users_review_ck
    CHECK ((reviewed_by IS NULL) = (reviewed_at IS NULL)
           AND (status <> 'PENDING' OR reviewed_by IS NULL));

-- The admin's "waiting for approval" list (partial index: only pending rows)
CREATE INDEX users_pending_idx ON users (created_at) WHERE status = 'PENDING';
