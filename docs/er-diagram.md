# ER diagram

The AgriTrust database: 18 tables in PostgreSQL 16. The diagram is drawn from the real schema
(`backend/migrations/sql/`). GitHub renders it as a picture; to export an image, paste the code
block into [mermaid.live](https://mermaid.live).

PK = primary key, FK = foreign key, UK = unique.

```mermaid
erDiagram
    users ||--o{ farms : "owns (farmer)"
    users ||--o{ certificates : "issues (inspector)"
    users ||--o{ shipments : "drives (transporter)"
    users ||--o{ sales : "buys (buyer)"
    users ||--o{ batch_events : records
    users ||--o{ cases : "opened by / assigned to"
    users ||--o{ case_notes : writes
    users ||--o{ recalls : initiates
    users ||--o{ notifications : receives
    users ||--o{ audit_logs : "actor of"
    users |o--o{ locations : manages

    locations ||--o{ farms : "located at"
    locations ||--o{ batch_events : "where"
    locations ||--o{ shipments : "from / to"
    locations ||--o{ sales : "market"

    farms ||--o{ farm_crops : "declares land for"
    farms ||--o{ batches : harvests
    crop_profiles ||--o{ farm_crops : limits
    crop_profiles ||--o{ batches : limits

    batches |o--o{ batches : "lot of (parent_batch_id)"
    batches ||--o{ batch_events : "journey"
    batches ||--o{ shipments : "moved by"
    batches ||--o{ certificates : "certified by"
    batches ||--o{ sales : "sold in"
    batches ||--o{ recalls : "recalled by"
    batches ||--o{ notifications : about
    sales |o--|| batches : "creates lot (lot_batch_id)"
    sales ||--|| batch_events : "SOLD event"
    shipments ||--o{ batch_events : "pick-up / delivery"

    certificates ||--o{ verifications : "scanned in"

    fraud_rules ||--o{ fraud_flags : raises
    fraud_flags ||--o| cases : "investigated in"
    cases ||--o{ case_notes : has

    users {
        bigint id PK
        text name
        text email UK
        text password_hash "bcrypt"
        user_role role "7 roles"
        account_status status "PENDING / ACTIVE / REJECTED"
        boolean is_active
        boolean must_change_password
        int token_version "ends old sessions"
        bigint reviewed_by FK
    }
    locations {
        bigint id PK
        text name
        location_type type "FARM / WAREHOUSE / MARKET / COLLECTION"
        numeric lat
        numeric lon
        bigint managed_by FK
    }
    farms {
        bigint id PK
        bigint farmer_id FK
        bigint location_id FK
        text name
        numeric acreage_ha
    }
    crop_profiles {
        text crop_type PK
        numeric max_yield_kg_per_ha "mass balance"
        numeric max_weight_loss_pct "weight anomaly"
        numeric max_weight_gain_pct
    }
    farm_crops {
        bigint farm_id PK, FK
        text crop_type PK, FK
        numeric area_ha
    }
    batches {
        bigint id PK
        text batch_code UK "AGR-2026-00001, lots -1, -1-1"
        bigint farm_id FK
        bigint parent_batch_id FK "NULL = harvest batch"
        text crop_type FK
        numeric initial_weight_kg
        date harvest_date
        batch_status status
        bigint created_by FK
    }
    batch_events {
        bigint id PK
        bigint batch_id FK
        event_type event_type "CREATED ... SOLD"
        bigint location_id FK
        numeric weight_kg
        timestamptz event_time
        bigint shipment_id FK
        bigint recorded_by FK
    }
    shipments {
        bigint id PK
        bigint batch_id FK
        bigint transporter_id FK
        bigint from_location_id FK
        bigint to_location_id FK
        numeric distance_km
        timestamptz shipped_at
        timestamptz delivered_at
    }
    sales {
        bigint id PK
        bigint batch_id FK "bought from"
        bigint buyer_id FK
        numeric quantity_kg
        bigint location_id FK
        bigint event_id FK, UK
        bigint lot_batch_id FK, UK "the lot it became"
        timestamptz sold_at
    }
    certificates {
        bigint id PK
        bigint batch_id FK
        bigint inspector_id FK
        cert_grade grade "A / B / C"
        char cert_hash "SHA-256 of the PDF (not unique: reuse is flagged)"
        text signature "Ed25519"
        text s3_key
        cert_status status "VALID / REVOKED / FLAGGED"
        timestamptz valid_until
    }
    verifications {
        bigint id PK
        bigint certificate_id FK
        verification_result result
        char provided_hash
        inet ip
        timestamptz verified_at
    }
    fraud_rules {
        text code PK
        text name
        severity_level severity
        jsonb threshold "tunable without code"
        boolean enabled
    }
    fraud_flags {
        bigint id PK
        text rule_code FK
        severity_level severity
        smallint score "0-100"
        jsonb evidence "batch_ids, numbers, summary"
        text dedupe_key "unique while open"
        flag_status status
        detection_source detected_by "REALTIME / DAILY_SCAN / ML"
    }
    cases {
        bigint id PK
        bigint flag_id FK, UK
        bigint opened_by FK
        bigint assigned_to FK
        case_status status
        case_decision decision "FRAUD / NOT_FRAUD"
    }
    case_notes {
        bigint id PK
        bigint case_id FK
        bigint author_id FK
        text note
    }
    recalls {
        bigint id PK
        bigint batch_id FK "covers every lot below it"
        text reason
        bigint initiated_by FK
    }
    notifications {
        bigint id PK
        bigint user_id FK
        text kind "RECALL / CERT_REVOKED"
        text title
        bigint batch_id FK
        timestamptz read_at
    }
    audit_logs {
        bigint id PK
        bigint actor_id FK
        text action
        text entity_type
        text entity_id
        jsonb old_value
        jsonb new_value
        char prev_hash "hash chain"
        char row_hash "SHA-256"
    }
```

## Design notes

| Decision | Why |
|---|---|
| **`cert_hash` is not UNIQUE** | A unique constraint would silently reject a reused certificate. We want the attempt **recorded and flagged** as evidence (CERT_REUSE), so the fingerprint is indexed but repeats are allowed. |
| **Lots are batches** (`batches.parent_batch_id`, self-reference) | A lot bought from a batch is itself sold, shipped and verified like a batch, so it reuses every table and rule. The tree is walked with recursive CTEs. |
| **`sales` links three rows** | The batch it was bought from, the SOLD event in that batch's journey (`event_id`), and the lot it created (`lot_batch_id`). Both links are UNIQUE: one event and one lot per sale. |
| **Quantities sold are not weights** | `sales.quantity_kg` is kept apart from `batch_events.weight_kg`, so a 500 kg sale from a 2,700 kg batch is not mistaken for an 80% weight loss. |
| **`audit_logs` is append-only and hash-chained** | Each row stores the previous row's hash. Editing or deleting any row breaks the chain, which `audit_verify_chain()` reports. |
| **Enums for fixed vocabularies** | Roles, statuses and event types are PostgreSQL ENUM types, so a typo can never be stored. |
| **`crop_profiles` holds the physical limits** | Max yield per hectare and normal weight change per crop: the fraud rules read them instead of hard-coded numbers. |

### Views and functions (not tables)

| Object | What it is |
|---|---|
| `batch_stock` | View: weighed, sold and remaining kg per batch (from the latest weighed event and the sales) |
| `fraud_candidates_*` (8 views) | One view per fraud rule (7 rules + the statistical anomaly score); each lists suspicious items with severity, score and evidence |
| `mv_flag_daily_stats` | Materialized view behind the dashboard's daily trend, refreshed by the daily scan |
| `batch_descendants()`, `batch_ancestors()`, `batch_recall()` | Recursive CTE functions for the lot tree and recall inheritance |
| `audit_verify_chain()` | Recomputes every audit hash and reports the first broken row |
