# Architecture

How AgriTrust is put together, and how the main flows travel through it. Diagrams are Mermaid
(GitHub renders them; [mermaid.live](https://mermaid.live) exports images).

## 1. System overview

```mermaid
flowchart TB
    Users["<b>Users</b><br/>farmer · warehouse · transporter · inspector<br/>buyer · analyst · admin<br/>+ anyone with a QR code (no login)"]

    subgraph Frontend["React frontend (Vite)"]
        UI[Role pages<br/>dashboard, cases, audit]
        VP[Public verify &amp; lot pages<br/>QR scanner]
        LV[Live alerts<br/>bell + pop-ups]
    end

    subgraph API["Express API (Node.js)"]
        MW[requireAuth → requireRoles<br/>→ Zod validation → rate limits]
        RT[Routes: auth, farms, batches,<br/>shipments, sales, certificates,<br/>verify, fraud, cases, trace, audit]
        FE[Fraud engine<br/>real-time checks]
        SG[Signing &amp; PDFs<br/>Ed25519, SHA-256, pdfkit, QR]
        LS[Live hub<br/>LISTEN → SSE]
    end

    subgraph DB["PostgreSQL 16"]
        TB[(18 tables)]
        RLS[Row-Level Security]
        TR[Triggers:<br/>audit hash chain,<br/>notifications, pg_notify]
        VW[Rule views, batch_stock,<br/>recursive CTE functions,<br/>materialized view]
    end

    ST[(File storage<br/>certificate PDFs)]
    JOB[[Daily scan job<br/>npm run scan]]

    Users --> Frontend
    UI -- "REST + JWT" --> MW
    VP -- "REST, no login" --> RT
    LV -- "GET /live (SSE)" --> LS
    MW --> RT
    RT --> FE
    RT --> SG
    RT -- "asUser(): SET LOCAL ROLE app_user" --> DB
    FE --> VW
    SG --> ST
    TR -- "NOTIFY agritrust_live" --> LS
    JOB --> VW
```

**Where the logic lives.** The database does the heavy lifting: integrity (constraints, enums),
access control (RLS), the audit trail (triggers), fraud detection (rule views) and lineage
(recursive functions). The API checks identity and input, and orchestrates. The frontend only
displays and submits.

## 2. One request, step by step

```mermaid
sequenceDiagram
    autonumber
    participant U as Browser
    participant M as Express middleware
    participant R as Route handler
    participant P as PostgreSQL

    U->>M: POST /batches/439/sales (Bearer JWT, JSON body)
    M->>M: requireAuth: verify JWT, load user,<br/>check active + token_version
    M->>M: requireRoles('BUYER') → else 403
    M->>M: Zod schema → else 422
    M->>R: req.user, validated body
    R->>P: BEGIN, SET LOCAL ROLE app_user,<br/>set_config('app.user_id', ...)
    R->>P: SELECT ... FOR UPDATE (lock the batch)
    R->>P: INSERT event, lot, sale
    Note over P: RLS policies check every row.<br/>Audit triggers write hash-chained rows.
    R->>P: SELECT * FROM fraud_candidates_oversold → fraud_raise_flag()
    R->>P: COMMIT
    R-->>U: 201 { sale, lot, stock, fraud_flags }
```

If anything fails, the whole transaction rolls back: no half-recorded sale, no orphan audit row.
Database errors (constraint violations, RLS refusals) become clean JSON in
`middleware/errors.js`.

## 3. Certificate reuse: from upload to "FLAGGED"

```mermaid
sequenceDiagram
    autonumber
    actor Ins as Inspector
    participant API
    participant DB as PostgreSQL
    actor Buy as Buyer (QR scan)

    Ins->>API: POST /certificates (batch B2, PDF already used for B1)
    API->>API: SHA-256 of the PDF → cert_hash
    API->>API: Ed25519 signature over the record
    API->>DB: INSERT certificate (hash repeats are allowed)
    API->>DB: fraud_candidates_cert_reuse → new HIGH flag
    DB-->>API: NOTIFY (HIGH flag) → analysts get a live pop-up
    API-->>Ins: 201 + reuse_detected: true + fraud_flags
    Buy->>API: GET /verify/{id}?sig=... (public)
    API->>API: check QR token, signature, expiry, revocation
    API->>DB: open flags on this batch? other batches with this hash?
    API->>DB: INSERT verification (audited)
    API-->>Buy: FLAGGED: "also attached to batch B1"
```

## 4. Investigation: flag → case → decision

```mermaid
stateDiagram-v2
    [*] --> NEW: rule raises a flag
    NEW --> IN_CASE: analyst opens a case
    NEW --> DISMISSED: (re-raised only if evidence changes)
    IN_CASE --> CONFIRMED: decision FRAUD<br/>chosen certificates revoked,<br/>batches marked FLAGGED,<br/>holders notified
    IN_CASE --> DISMISSED: decision NOT_FRAUD
    CONFIRMED --> [*]
    DISMISSED --> [*]
```

Cases move OPEN → ASSIGNED → INVESTIGATING → CLOSED. The flag and case rows are locked
(`FOR UPDATE`), so two analysts cannot open the same flag or decide the same case at once.

## 5. Partial sales, trace and recall

```mermaid
flowchart TD
    H["AGR-2026-00439<br/>harvest batch, 2,000 kg"]
    L1["AGR-2026-00439-1<br/>300 kg, buyer1"]
    L2["AGR-2026-00439-2<br/>900 kg, buyer2"]
    L11["AGR-2026-00439-1-1<br/>120 kg, retailer"]
    H -- "sale 300 kg" --> L1
    H -- "sale 900 kg" --> L2
    L1 -- "resale 120 kg" --> L11
    R{{"Recall on 00439-1"}} -.covers.-> L1
    R -.covers.-> L11
```

- `batch_descendants(root)` (recursive CTE, downward) lists the whole tree for the trace page.
- `batch_ancestors(lot)` (upward) walks a lot back to its farm for the public lot page.
- `batch_recall(batch)` finds a recall on the batch or any ancestor: a recall on `00439-1`
  covers `00439-1-1` but not its sibling `00439-2`.
- OVERSOLD compares the kg sold from each node with what it weighed.

## 6. Live alerts

```mermaid
sequenceDiagram
    autonumber
    actor An as Analyst
    participant DB as PostgreSQL
    participant Hub as API live hub (one LISTEN connection)
    actor By as Buyer (bell)

    An->>DB: INSERT recall (POST /batches/439/recall)
    DB->>DB: trigger notify_recall: lot_holders() →<br/>INSERT notifications (same transaction)
    DB->>DB: trigger live_push_notification → pg_notify('agritrust_live', json)
    DB-->>Hub: NOTIFY delivered after COMMIT
    Hub->>Hub: route by user_id (notifications)<br/>or role (HIGH flags → analysts)
    Hub-->>By: SSE "event: notification" → pop-up + unread count
```

Notifications are rows written **inside** the recall's transaction, so they can never be lost:
a user who is offline sees them in the bell later. `pg_notify` is only the doorbell, and it rings
only if the transaction commits.

## 7. Security layers

| Layer | What it stops |
|---|---|
| bcrypt password hashes, JWT with `token_version` | Stolen database dumps; old sessions after a password change |
| Rate limits (login, sign-up, password change) | Password guessing, sign-up spam |
| Role checks + Zod validation | Wrong role (403), malformed input (422) |
| Row-Level Security as `app_user` | A farmer reading another farmer's data, even through an API bug |
| Ed25519 signatures + signed QR tokens | Forged QR codes, edited certificate records |
| SHA-256 file hash | Edited PDFs, reused certificates |
| Append-only, hash-chained audit log | Silent changes to history, by anyone including an admin |

## 8. Code layout

| Path | Contents |
|---|---|
| `backend/migrations/sql/` | All SQL: schema, audit, security, fraud rules, sales, trace/recall, notifications |
| `backend/migrations/migrate.js` | Migration runner (each migration in its own transaction, with a down file) |
| `backend/src/routes/` | One file per feature; endpoints and role checks |
| `backend/src/services/` | Batch journey, sales, lineage, fraud engine, evaluation |
| `backend/src/lib/` | Signing, PDFs, storage, distance, live hub |
| `backend/scripts/` | Seed with planted fraud, daily scan, evaluation report, benchmark |
| `backend/tests/` | Database tests (rules, RLS, audit, schema) and API tests |
| `frontend/src/pages/` | One page per screen; `components/` for shared pieces |
