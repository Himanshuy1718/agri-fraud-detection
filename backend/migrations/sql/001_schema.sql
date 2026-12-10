-- =====================================================================
-- AgriTrust schema: core tables, constraints and indexes
-- =====================================================================

-- ---------- ENUM types: the database itself rejects invalid values ----------
CREATE TYPE user_role AS ENUM
    ('FARMER', 'WAREHOUSE', 'INSPECTOR', 'TRANSPORTER', 'BUYER', 'ANALYST', 'ADMIN');
CREATE TYPE location_type AS ENUM ('FARM', 'WAREHOUSE', 'MARKET', 'COLLECTION');
CREATE TYPE batch_status AS ENUM
    ('CREATED', 'IN_STORAGE', 'IN_TRANSIT', 'DELIVERED', 'SOLD', 'FLAGGED');
CREATE TYPE event_type AS ENUM
    ('CREATED', 'STORED_IN', 'STORED_OUT', 'PICKED_UP', 'SHIPPED', 'DELIVERED', 'SOLD');
CREATE TYPE cert_grade AS ENUM ('A', 'B', 'C');
CREATE TYPE cert_status AS ENUM ('VALID', 'REVOKED', 'FLAGGED');
CREATE TYPE severity_level AS ENUM ('LOW', 'MED', 'HIGH');
CREATE TYPE flag_status AS ENUM ('NEW', 'IN_CASE', 'DISMISSED', 'CONFIRMED');
CREATE TYPE detection_source AS ENUM ('REALTIME', 'DAILY_SCAN', 'ML');
CREATE TYPE case_status AS ENUM ('OPEN', 'ASSIGNED', 'INVESTIGATING', 'CLOSED');
CREATE TYPE case_decision AS ENUM ('FRAUD', 'NOT_FRAUD');
CREATE TYPE verification_result AS ENUM ('VALID', 'FLAGGED', 'INVALID');

-- ---------- Users ----------
CREATE TABLE users (
    id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name           TEXT        NOT NULL CHECK (length(trim(name)) > 0),
    email          TEXT        NOT NULL CHECK (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
    password_hash  TEXT        NOT NULL,
    role           user_role   NOT NULL,
    is_active      BOOLEAN     NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Case-insensitive unique email (A@x.com and a@x.com are the same person)
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));

-- ---------- Places: farms, warehouses, markets ----------
CREATE TABLE locations (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        TEXT          NOT NULL,
    type        location_type NOT NULL,
    lat         NUMERIC(9, 6) NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lon         NUMERIC(9, 6) NOT NULL CHECK (lon BETWEEN -180 AND 180),
    managed_by  BIGINT        REFERENCES users (id),
    created_at  TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- Crop-specific limits used by the fraud rules (weight change, mass balance)
CREATE TABLE crop_profiles (
    crop_type            TEXT          PRIMARY KEY,
    max_yield_kg_per_ha  NUMERIC(10, 2) NOT NULL CHECK (max_yield_kg_per_ha > 0),
    max_weight_loss_pct  NUMERIC(5, 2)  NOT NULL CHECK (max_weight_loss_pct BETWEEN 0 AND 100),
    max_weight_gain_pct  NUMERIC(5, 2)  NOT NULL CHECK (max_weight_gain_pct BETWEEN 0 AND 100)
);

CREATE TABLE farms (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    farmer_id    BIGINT        NOT NULL REFERENCES users (id),
    location_id  BIGINT        NOT NULL UNIQUE REFERENCES locations (id),
    name         TEXT          NOT NULL,
    acreage_ha   NUMERIC(10, 2) NOT NULL CHECK (acreage_ha > 0),
    created_at   TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX farms_farmer_idx ON farms (farmer_id);

-- How much land of each crop a farm grows (needed for the mass-balance rule)
CREATE TABLE farm_crops (
    farm_id    BIGINT        NOT NULL REFERENCES farms (id) ON DELETE CASCADE,
    crop_type  TEXT          NOT NULL REFERENCES crop_profiles (crop_type),
    area_ha    NUMERIC(10, 2) NOT NULL CHECK (area_ha > 0),
    PRIMARY KEY (farm_id, crop_type)
);

-- ---------- Batches: one lot of produce moving through the chain ----------
CREATE TABLE batches (
    id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_code         TEXT          NOT NULL UNIQUE,
    farm_id            BIGINT        NOT NULL REFERENCES farms (id),
    crop_type          TEXT          NOT NULL REFERENCES crop_profiles (crop_type),
    initial_weight_kg  NUMERIC(12, 2) NOT NULL CHECK (initial_weight_kg > 0),
    harvest_date       DATE          NOT NULL,
    status             batch_status  NOT NULL DEFAULT 'CREATED',
    created_by         BIGINT        NOT NULL REFERENCES users (id),
    created_at         TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX batches_farm_idx ON batches (farm_id);
CREATE INDEX batches_status_idx ON batches (status);

-- ---------- Certificates ----------
-- cert_hash is intentionally NOT unique: a reuse attempt must be stored so the
-- fraud engine can flag it, not rejected with an error and lost.
CREATE TABLE certificates (
    id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id      BIGINT      NOT NULL REFERENCES batches (id),
    inspector_id  BIGINT      NOT NULL REFERENCES users (id),
    grade         cert_grade  NOT NULL,
    issued_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    valid_until   TIMESTAMPTZ NOT NULL,
    cert_hash     CHAR(64)    NOT NULL CHECK (cert_hash ~ '^[0-9a-f]{64}$'),
    signature     TEXT,                       -- Ed25519 signature, added in Phase 2
    s3_key        TEXT        NOT NULL,       -- where the PDF lives in object storage
    status        cert_status NOT NULL DEFAULT 'VALID',
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (valid_until > issued_at)
);
CREATE INDEX certificates_hash_idx ON certificates (cert_hash);   -- reuse detection
CREATE INDEX certificates_batch_idx ON certificates (batch_id);
CREATE INDEX certificates_inspector_idx ON certificates (inspector_id);

-- ---------- Shipments and events ----------
CREATE TABLE shipments (
    id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id          BIGINT        NOT NULL REFERENCES batches (id),
    transporter_id    BIGINT        NOT NULL REFERENCES users (id),
    from_location_id  BIGINT        NOT NULL REFERENCES locations (id),
    to_location_id    BIGINT        NOT NULL REFERENCES locations (id),
    distance_km       NUMERIC(8, 2) NOT NULL CHECK (distance_km > 0),
    shipped_at        TIMESTAMPTZ   NOT NULL,
    delivered_at      TIMESTAMPTZ,
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
    CHECK (from_location_id <> to_location_id),
    -- A delivery can be suspiciously fast (that is a fraud flag), but never before shipping
    CHECK (delivered_at IS NULL OR delivered_at > shipped_at)
);
CREATE INDEX shipments_batch_idx ON shipments (batch_id);
CREATE INDEX shipments_transporter_idx ON shipments (transporter_id);

-- Every step in a batch's journey, append-style (event-based tracking)
CREATE TABLE batch_events (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id     BIGINT        NOT NULL REFERENCES batches (id),
    event_type   event_type    NOT NULL,
    location_id  BIGINT        NOT NULL REFERENCES locations (id),
    weight_kg    NUMERIC(12, 2) CHECK (weight_kg > 0),
    event_time   TIMESTAMPTZ   NOT NULL,
    recorded_by  BIGINT        NOT NULL REFERENCES users (id),
    shipment_id  BIGINT        REFERENCES shipments (id),
    note         TEXT,
    created_at   TIMESTAMPTZ   NOT NULL DEFAULT now()
);
-- Timeline queries and LAG() over a batch's events use this order
CREATE INDEX batch_events_batch_time_idx ON batch_events (batch_id, event_time);
-- Partial index: only delivery/sale events, used by the double-delivery rule
CREATE INDEX batch_events_delivered_idx ON batch_events (batch_id)
    WHERE event_type IN ('DELIVERED', 'SOLD');

-- ---------- Public certificate verifications (QR scans) ----------
CREATE TABLE verifications (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    certificate_id  BIGINT              NOT NULL REFERENCES certificates (id),
    verified_at     TIMESTAMPTZ         NOT NULL DEFAULT now(),
    ip              INET,
    user_agent      TEXT,
    provided_hash   CHAR(64),           -- hash of a PDF the buyer uploaded, if any
    result          verification_result NOT NULL
);
CREATE INDEX verifications_cert_idx ON verifications (certificate_id, verified_at);

-- ---------- Fraud rules, flags, cases ----------
CREATE TABLE fraud_rules (
    code         TEXT           PRIMARY KEY,
    name         TEXT           NOT NULL,
    description  TEXT           NOT NULL,
    severity     severity_level NOT NULL,
    threshold    JSONB          NOT NULL DEFAULT '{}'::jsonb,   -- admin-tunable numbers
    enabled      BOOLEAN        NOT NULL DEFAULT TRUE
);

CREATE TABLE fraud_flags (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    rule_code    TEXT             NOT NULL REFERENCES fraud_rules (code),
    severity     severity_level   NOT NULL,
    score        SMALLINT         NOT NULL CHECK (score BETWEEN 0 AND 100),
    evidence     JSONB            NOT NULL,   -- IDs of batches/certs/events involved
    dedupe_key   TEXT             NOT NULL,   -- e.g. 'batch:101' so one problem = one open flag
    status       flag_status      NOT NULL DEFAULT 'NEW',
    detected_by  detection_source NOT NULL,
    created_at   TIMESTAMPTZ      NOT NULL DEFAULT now()
);
-- Partial unique index: at most one OPEN flag per (rule, problem); closed ones can repeat
CREATE UNIQUE INDEX fraud_flags_open_dedupe_uq ON fraud_flags (rule_code, dedupe_key)
    WHERE status IN ('NEW', 'IN_CASE');
-- GIN index lets us search inside the JSON, e.g. evidence @> '{"batch_ids":[101]}'
CREATE INDEX fraud_flags_evidence_gin ON fraud_flags USING GIN (evidence jsonb_path_ops);
CREATE INDEX fraud_flags_status_sev_idx ON fraud_flags (status, severity);

CREATE TABLE cases (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    flag_id      BIGINT        NOT NULL UNIQUE REFERENCES fraud_flags (id),
    opened_by    BIGINT        NOT NULL REFERENCES users (id),
    assigned_to  BIGINT        REFERENCES users (id),
    status       case_status   NOT NULL DEFAULT 'OPEN',
    decision     case_decision,
    opened_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
    closed_at    TIMESTAMPTZ,
    -- A case has a decision and close time exactly when it is CLOSED
    CHECK ((status = 'CLOSED') = (decision IS NOT NULL AND closed_at IS NOT NULL)),
    CHECK (status = 'OPEN' OR assigned_to IS NOT NULL)
);
CREATE INDEX cases_assigned_idx ON cases (assigned_to, status);

CREATE TABLE case_notes (
    id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    case_id     BIGINT      NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
    author_id   BIGINT      NOT NULL REFERENCES users (id),
    note        TEXT        NOT NULL CHECK (length(trim(note)) > 0),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX case_notes_case_idx ON case_notes (case_id, created_at);

-- ---------- Default fraud rules (thresholds editable by admin later) ----------
INSERT INTO fraud_rules (code, name, description, severity, threshold) VALUES
 ('CERT_REUSE', 'Certificate reused',
  'The same certificate file (same SHA-256 hash) is attached to more than one batch.',
  'HIGH', '{}'),
 ('DOUBLE_DELIVERY', 'Batch delivered or sold twice',
  'A batch has more than one DELIVERED event, or more than one SOLD event.',
  'HIGH', '{}'),
 ('IMPOSSIBLE_TRAVEL', 'Impossible travel time',
  'Delivery happened faster than the distance allows at a realistic truck speed.',
  'MED', '{"max_speed_kmph": 80, "high_if_below_pct_of_min": 50}'),
 ('WEIGHT_ANOMALY', 'Abnormal weight change',
  'Weight between two consecutive events changed beyond the crop''s allowed loss/gain.',
  'MED', '{}'),
 ('INSPECTOR_BIAS', 'Suspicious inspector grading',
  'An inspector gives grade A far more often than other inspectors (z-score).',
  'MED', '{"min_certificates": 20, "z_threshold": 2}'),
 ('MASS_BALANCE', 'Sold more than the farm can grow',
  'Total batch weight for a farm and crop exceeds area x max yield.',
  'HIGH', '{}'),
 ('ML_ANOMALY', 'Statistical outlier',
  'Isolation Forest marks the shipment pattern as unusual.',
  'LOW', '{"contamination": 0.02}');
