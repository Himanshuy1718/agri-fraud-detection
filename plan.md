# AgriTrust — Certificate Fraud Detection & Investigation Platform

> ADBMS Lab Project 6 (Agriculture): Fake Produce / Certificate Fraud Detection + Investigation Dashboard

---

## 1. Problem Statement

Certified produce (organic, Grade A, pesticide-free) sells for more, which makes certificates a target for fraud. Today buyers mostly rely on paper certificates and manual audits, so:

- one genuine certificate can be shown for many batches,
- fake deliveries and double sales go unnoticed,
- produce is diluted or swapped in transit or storage (weight fraud),
- biased or corrupt inspectors go undetected,
- investigations happen over email and paper, with no trustworthy trail.

**Goal:** Build a web system that records certificates and supply-chain events, **automatically flags suspicious patterns**, lets buyers **verify certificates via QR**, and gives fraud analysts an **investigation tool** with case management and a **tamper-evident audit log**.

**Who benefits:** buyers and exporters, honest farmers (who are undercut by fraudsters), certification bodies and regulators, and consumers.

---

## 2. Scope

### In scope
- 7 roles with role-based access
- Batch lifecycle: Farm → Warehouse → Transport → Market/Buyer
- Certificate issuing (PDF upload, SHA-256 hash, signature, QR code)
- Public QR verification page (no login)
- Fraud detection engine: 6 rules + statistical anomaly scoring
- Fraud dashboard, evidence view, case management
- Tamper-evident (hash-chained) audit log
- Cloud deployment with object storage, a scheduled job, and monitoring

### Out of scope
- Real IoT/GPS hardware (timestamps are entered or simulated)
- Blockchain (a hash-chained Postgres log gives tamper-evidence with a single trusted operator)
- Payments / marketplace transactions
- Mobile app (the web UI is responsive and works on phones for QR scanning)

---

## 3. Users & Roles

| Role | Responsibilities | Access |
|---|---|---|
| **Farmer** | Register farm (location, acreage, crops); create batches (crop, quantity, harvest date) | Own farm + own batches |
| **Warehouse Manager** | Record stored-in / stored-out events with weight | Batches at their warehouse |
| **Inspector** | Inspect batches, issue certificates (PDF upload, grade) | Assigned batches |
| **Transporter** | Record shipment events (picked up, shipped, delivered) with weight | Assigned shipments |
| **Buyer** | Verify certificates via QR; view the batch trace | Public verification + own purchases |
| **Fraud Analyst** | Investigate flags, add notes, decide cases | All flags, cases, evidence |
| **Admin / Auditor** | Manage users and thresholds, view audit logs and analytics | Everything (read-only audit view) |

> Farmer and Warehouse Manager are added beyond the PDF spec because the weight-change and mass-balance rules need data about where a batch started and how long it was stored.

---

## 4. Tech Stack

| Layer | Choice | Why |
|---|---|---|
| Database | **PostgreSQL 16** | Course requirement; JSONB, triggers, RLS, window functions |
| Backend | **Node.js + Express 5 (JavaScript)** | Widely used, matches the resume, simple middleware model |
| DB access / migrations | node-postgres (`pg`) with plain SQL + a small migration runner over `.sql` files | Every query visible for the viva; triggers/RLS stay in SQL |
| Validation | Zod | Rejects bad input (422) before any SQL runs; also generates the API docs |
| Auth | JWT (`jsonwebtoken`) + bcrypt password hashing | Simple, stateless |
| Crypto | Node `crypto`: SHA-256 fingerprints, Ed25519 signatures | Certificate integrity |
| QR / uploads | `qrcode`, `multer` | QR generation, PDF upload |
| Anomaly scoring | Statistical (z-scores, done in SQL window functions + JS) | "Anomaly detection" without a separate ML stack |
| Tests | Vitest + Supertest | Database rules and end-to-end API tests |
| Frontend | **React + Vite (JavaScript)**, Tailwind CSS | Fast UI development; same language as the backend |
| Charts | Recharts | Dashboard |
| Graph/timeline | Custom timeline component | Evidence view |
| QR scanning | `html5-qrcode` | Scan from phone camera |
| Object storage | **AWS S3** (fallback: Supabase Storage / Cloudflare R2) | Certificate PDFs |
| Hosting | **Render** (backend + cron), **Vercel** (frontend) | Free tiers |
| Managed DB | **Neon** or **Supabase** | Free managed Postgres |
| Monitoring | Render logs + Sentry | Logs + error tracking |
| Local dev | Docker Compose (Postgres) | Same DB setup on every machine |
| CI | GitHub Actions (lint + tests) | Quality signal |

---

## 5. System Architecture

```
          ┌──────────────┐        ┌──────────────────────┐
 Users ──►│ React (Vercel)│──API──►│ Express (Render)     │
          └──────────────┘        │  ├─ Auth / RBAC       │
  Buyer ──► /verify/:id (public)  │  ├─ Certificates      │──► S3 (PDFs, private)
                                  │  ├─ Events/Shipments  │
                                  │  ├─ Fraud Engine      │
                                  │  └─ Cases / Audit     │
                                  └─────────┬────────────┘
                                            │
                                  ┌─────────▼────────────┐
                                  │ PostgreSQL (Neon)     │
                                  │  triggers, RLS, JSONB │
                                  │  hash-chained audit   │
                                  └─────────▲────────────┘
                                            │
                                  ┌─────────┴────────────┐
                                  │ Render Cron (daily)   │
                                  │  full fraud scan +    │
                                  │  refresh mat. views   │
                                  └──────────────────────┘
```

**Detection runs in two places:**
1. **Real-time:** when an event or certificate is inserted, the relevant rules run immediately.
2. **Daily batch scan:** all rules plus statistical/ML checks run over all data (this catches patterns such as inspector bias, which only show up across many records).

---

## 6. Database Design

### 6.1 Tables

```
users              (id, name, email UNIQUE, password_hash, role, created_at, is_active)
farms              (id, farmer_id → users, name, lat, lon, acreage_ha, created_at)
farm_crops         (farm_id → farms, crop_type, max_yield_kg_per_ha)     -- for mass balance
crop_profiles      (crop_type PK, max_weight_loss_pct, max_weight_gain_pct, max_yield_kg_per_ha)
locations          (id, name, type [FARM/WAREHOUSE/MARKET/COLLECTION], lat, lon)
batches            (id, batch_code UNIQUE, farm_id → farms, crop_type, initial_weight_kg,
                    harvest_date, status, created_by, created_at)
certificates       (id, batch_id → batches, inspector_id → users, grade [A/B/C],
                    issued_at, valid_until, cert_hash CHAR(64), signature, s3_key,
                    status [VALID/REVOKED/FLAGGED])
                    -- cert_hash is NOT unique: a reused certificate is simply a second
                    -- row with the same hash, which the CERT_REUSE rule finds
shipments          (id, batch_id, transporter_id, from_location, to_location,
                    distance_km, shipped_at, delivered_at)
batch_events       (id, batch_id, event_type [CREATED/STORED_IN/STORED_OUT/PICKED_UP/
                    SHIPPED/DELIVERED/SOLD], location_id, weight_kg, event_time,
                    recorded_by, shipment_id NULL)
verifications      (id, certificate_id, verified_at, ip, user_agent, result)
fraud_rules        (code PK, name, severity, threshold JSONB, enabled)  -- admin-tunable
fraud_flags        (id, rule_code → fraud_rules, severity, score 0-100, evidence JSONB,
                    status [NEW/IN_CASE/DISMISSED], detected_by [REALTIME/DAILY_SCAN/ML],
                    created_at)
cases              (id, flag_id → fraud_flags, assigned_to → users,
                    status [OPEN/ASSIGNED/INVESTIGATING/CLOSED],
                    decision [FRAUD/NOT_FRAUD] NULL, opened_at, closed_at)
case_notes         (id, case_id, author_id, note, created_at)
audit_logs         (id BIGSERIAL, actor_id, action, entity_type, entity_id,
                    old_value JSONB, new_value JSONB, ip, created_at,
                    prev_hash CHAR(64), row_hash CHAR(64))
```

### 6.2 Advanced DBMS features (graded focus)

| Feature | Where it's used |
|---|---|
| **Triggers** | Audit trigger on every business table; `AFTER INSERT` on `batch_events` / `certificates` runs real-time checks |
| **Hash-chained audit log** | `row_hash = SHA256(prev_hash ‖ row data)`; `REVOKE UPDATE, DELETE` on `audit_logs`; a verify function walks the chain |
| **JSONB + GIN index** | `fraud_flags.evidence`, `fraud_rules.threshold`, audit old/new values |
| **Window functions** | `LAG()` for weight change; `AVG/STDDEV OVER()` for inspector z-score |
| **CTEs / aggregates** | Mass balance, double delivery, dashboard stats |
| **Materialized views** | Dashboard stats (flags by type/severity/day), refreshed by the cron job |
| **Row-Level Security** | Farmers see only their batches; transporters only their shipments |
| **Transactions / locking** | `SELECT … FOR UPDATE` on the batch when recording delivery (prevents race conditions) |
| **Indexes** | `cert_hash`, `(batch_id, event_time)`, `(status, severity)` on flags |
| **Constraints** | CHECKs on weights > 0, `delivered_at > shipped_at`, enums for status |
| **Partitioning (discussion/optional)** | `batch_events` / `audit_logs` by month for scale |

> **Design decision:** `cert_hash` is **not** a plain UNIQUE constraint. A reuse attempt would then fail with an error, and nothing would be recorded. Instead the duplicate certificate row is stored, and the reuse is **flagged** so an analyst can investigate it. (Phase 1 dropped the separate `certificate_uploads` table: the duplicate rows in `certificates` already record every reuse.)

### 6.3 ER diagram
- Draw with dbdiagram.io or draw.io → export to `docs/er-diagram.png`.

---

## 7. Fraud Detection Rules

| Code | Rule | Logic | Severity |
|---|---|---|---|
| `CERT_REUSE` | Certificate reused | Same `cert_hash` linked to > 1 distinct batch | HIGH |
| `DOUBLE_DELIVERY` | Batch delivered/sold twice | > 1 `DELIVERED` or `SOLD` event per batch | HIGH |
| `IMPOSSIBLE_TRAVEL` | Too-fast transit | `hours_taken < distance_km / max_speed_kmph` (default 80) → MED; < 50% of minimum → HIGH | MED/HIGH |
| `WEIGHT_ANOMALY` | Abnormal weight change | Change between consecutive events outside the crop's `[−max_loss%, +max_gain%]` | MED |
| `INSPECTOR_BIAS` | Suspicious grading | Inspector with ≥ 20 certs whose %Grade-A has z-score > 2 vs. all inspectors | MED |
| `MASS_BALANCE` | Sold more than possible | Farm's total certified output > `acreage × max_yield` for that crop | HIGH |
| `ML_ANOMALY` (optional) | Statistical outlier | z-score anomaly score on (km/h, weight change %, events count) compared with similar shipments | LOW/MED |

**Score (0–100):** each rule produces a base score by severity (HIGH 80, MED 50, LOW 25) and adds points for how far past the threshold the value is, capped at 100.

**Output per flag:**
```json
{
  "rule_code": "CERT_REUSE",
  "severity": "HIGH",
  "score": 92,
  "evidence": { "certificate_ids": [12], "batch_ids": [101, 205], "upload_ids": [31, 47] }
}
```

**Deduplication:** the same rule plus the same evidence key must not create a second open flag (enforced with a partial unique index on a computed `dedupe_key`).

---

## 8. Certificate & Verification Flow

1. Inspector uploads PDF for batch B.
2. Backend computes `cert_hash = SHA256(pdf_bytes)`.
3. PDF stored in S3 at `certificates/{cert_id}.pdf` (private bucket).
4. Backend signs `cert_id | batch_id | cert_hash | issued_at` with an Ed25519 private key → `signature`.
5. QR code encodes `https://<frontend>/verify/{cert_id}?sig={short_sig}`.
6. **Public verification page** shows:
   - ✅ **VALID**: signature OK, cert status VALID, no open HIGH flags
   - ⚠️ **FLAGGED**: genuine, but open fraud flags exist on this cert/batch
   - ❌ **INVALID**: bad signature, revoked, or uploaded PDF hash ≠ stored hash
   - Batch trace timeline (farm → warehouse → transport → market)
   - Optional: buyer uploads the PDF they received → hash compared
7. Every verification is logged in `verifications` + `audit_logs`.

---

## 9. Case Management Workflow

```
Flag (NEW) ──► Case OPEN ──► ASSIGNED (to analyst) ──► INVESTIGATING ──► CLOSED
                                                         │  notes         ├─ FRAUD     → cert REVOKED, batch FLAGGED
                                                         │                └─ NOT_FRAUD → flag DISMISSED
```
- Case detail page: evidence timeline (conflicting events in red), certificate details + hash, time/distance check, weight chart, notes, decision buttons.
- Every state change is written to the audit log.

---

## 10. API Endpoints (draft)

| Method | Path | Role |
|---|---|---|
| POST | `/auth/login`, `/auth/register` | public / admin |
| GET/POST | `/farms`, `/farms/{id}/crops` | farmer |
| GET/POST | `/batches`, `/batches/{id}` | farmer, all (read per RLS) |
| POST | `/batches/{id}/events` | warehouse, transporter |
| POST/PATCH | `/shipments`, `/shipments/{id}` | transporter |
| POST | `/certificates` (multipart PDF) | inspector |
| GET | `/certificates/{id}/qr` | inspector |
| GET | `/verify/{cert_id}` | **public** |
| POST | `/verify/{cert_id}/file` | **public** |
| GET | `/flags?type=&severity=&status=` | analyst, admin |
| POST | `/cases`, PATCH `/cases/{id}` | analyst |
| POST | `/cases/{id}/notes` | analyst |
| GET | `/dashboard/stats` | analyst, admin |
| GET | `/audit-logs`, `/audit-logs/verify-chain` | admin/auditor |
| GET/PATCH | `/admin/rules`, `/admin/users` | admin |
| POST | `/jobs/daily-scan` (cron-secured) | system |

---

## 11. Frontend Pages

| Page | Role |
|---|---|
| Login | all |
| Farmer: My farm + create batch | farmer |
| Warehouse: record stored-in/out | warehouse |
| Transporter: shipments + update events | transporter |
| Inspector portal: issue certificate + download QR | inspector |
| **Public verify page** `/verify/:id` + QR scanner | buyer / public |
| **Fraud dashboard**: KPIs, charts by type/severity/day, flag table with filters | analyst, admin |
| **Case detail / investigation** | analyst |
| Audit logs + chain verification badge | admin/auditor |
| Admin: users, rule thresholds | admin |

---

## 12. Cloud Integration

| Requirement | Implementation |
|---|---|
| Host backend | Render Web Service (Docker) |
| Managed Postgres | Neon (or Supabase) |
| Object storage | AWS S3 private bucket, presigned URLs (15 min) |
| Background job | Render Cron Job, daily 02:00 → full fraud scan + refresh materialized views |
| Logs + monitoring | Structured JSON logs (Render), Sentry for errors, `/health` endpoint |
| Frontend | Vercel |
| Secrets | `.env` locally; Render/Vercel environment variables in production (never committed) |

---

## 13. Seed / Demo Data

A script (`backend/scripts/seed.js`) generates realistic synthetic data:
- ~10 farms, ~5 warehouses, ~8 markets with real Indian city coordinates
- ~500 batches, ~3,000 events, ~400 certificates
- **Planted fraud** (known ground truth, used to measure detection):
  - 5 certificate reuses, 4 double deliveries, 6 impossible trips,
    8 weight anomalies, 1 biased inspector, 2 mass-balance violations
- Demo users for each role (credentials stored in `scripts/demo_users.md`, not committed with real secrets)

**Detection report:** precision/recall of each rule against the planted fraud (for the report and resume).

---

## 14. Repository Structure

```
agri_fraud/
├── plan.md
├── README.md
├── docker-compose.yml
├── .github/workflows/ci.yml
├── backend/
│   ├── src/
│   │   ├── server.js, app.js, config.js, db.js, schemas.js
│   │   ├── middleware/  (auth, errors)
│   │   ├── lib/         (security, signing, storage, geo)
│   │   ├── routes/      (auth, farms, batches, shipments, certificates, verify, flags, cases, audit, admin)
│   │   ├── fraud/       (rules/*.js, scoring.js, engine.js)
│   │   └── jobs/        (dailyScan.js)
│   ├── migrations/      (migrate.js + sql/: schema, triggers, RLS, views)
│   ├── scripts/         (seed.js, demo_users.md, planted_fraud.json)
│   ├── tests/           (db/, api/)
│   └── Dockerfile
├── frontend/
│   └── src/ (pages, components, api, auth)
└── docs/ (er-diagram.png, architecture.png, report.md, screenshots/)
```

---

## 15. Implementation Phases & Timeline

| Phase | Deliverables | Est. effort |
|---|---|---|
| **0. Setup** | Repo, Docker Postgres, Express + React skeletons, CI | 0.5 day |
| **1. Database** | Schema, constraints, indexes, audit trigger + hash chain, RLS, seed script | 1 day |
| **2. Core backend** | Auth/RBAC, farms, batches, events, shipments, certificates (hash, sign, S3, QR), verify | 1.5 days |
| **3. Fraud engine** | 6 rules, scoring, dedupe, real-time hooks, daily scan, optional ML | 1 day |
| **4. Cases & audit** | Case workflow, notes, audit log API + chain verification | 0.5 day |
| **5. Frontend** | All pages in §11, charts, evidence timeline, QR scanner | 2 days |
| **6. Testing** | Unit tests per rule, API tests, detection precision/recall report | 0.5 day |
| **6b. Extras (Tier 1)** | Partial sales and lots + OVERSOLD rule; trace and recall with recursive CTEs; live alerts with LISTEN/NOTIFY + SSE; partitioning performance study | 1 day |
| **7. Deployment** | Neon, S3, Render (API + cron), Vercel, Sentry | 0.5 day |
| **8. Docs & demo** | README, ER + architecture diagrams, report, demo video | 0.5–1 day |

**Total:** ~8–9 working days at student pace with AI assistance (I can do the coding much faster; most of the time goes to cloud setup, testing, and understanding the code).

---

## 16. Demo Script (required by the PDF)

1. Login as **Farmer** → create batch B1 (1,000 kg tomatoes).
2. **Inspector** issues certificate for B1 → QR generated.
3. **Inspector/attacker** uploads the **same PDF for batch B2** → `CERT_REUSE` HIGH flag appears.
4. **Buyer** scans the QR on their phone → ⚠️ **FLAGGED** warning + batch trace.
5. **Transporter** records a 1,400 km delivery in 1 hour → `IMPOSSIBLE_TRAVEL` flag.
6. **Analyst** opens the dashboard → opens case → sees the evidence timeline (conflicts in red) → adds a note → closes as **FRAUD** → certificate auto-revoked.
7. Buyer re-scans → ❌ **INVALID (revoked)**.
8. **Auditor** opens the audit log → sees verification + decision; runs **chain verification** ✅. (Optional: tamper with a row directly in SQL → the chain check shows ❌ BROKEN.)
9. Show the **cloud deployment link**, S3 bucket, cron job logs, and Sentry.

---

## 17. Testing Plan

- **Unit tests:** each fraud rule with positive and negative cases.
- **DB tests:** audit trigger fires; UPDATE/DELETE on `audit_logs` is denied; RLS blocks cross-farmer reads.
- **API tests:** role permissions (e.g., a transporter cannot issue certificates).
- **Detection evaluation:** precision/recall vs. the planted fraud in the seed data.
- **Manual:** run the full demo script on the deployed URL before submission.

---

## 18. Real-World Alignment & Known Limitations

- **Aligned:** per-shipment certificates (like the USDA NOP Import Certificate), public verification databases (USDA Organic Integrity Database, EU TRACES, APEDA TraceNet), the rules → analyst → decision workflow used by fraud teams, and tamper-evident audit logs.
- **Limitations (state these honestly in the report/viva):**
  - A hash proves the **file** is unchanged, not that its **content** is true; a bribed inspector issuing a genuine certificate is caught only statistically (`INSPECTOR_BIAS`).
  - Timestamps are self-reported (no GPS); distance is straight-line (upgrade: road distance via the OSRM API).
  - The data is synthetic.
  - Single trusted operator; a multi-party consortium would need PKI per organization or a shared ledger.

---

## 19. Open Decisions (to confirm)

- [ ] Submission deadline
- [ ] Solo or team (if team, split by phase/module)
- [x] Stack confirmed: Node.js + Express (JavaScript) + React + PostgreSQL (switched from FastAPI to match the resume)
- [ ] AWS S3 available, or use Supabase Storage / R2 instead
- [ ] Extra deliverables required by the professor (report, PPT, ER diagram format)
- [ ] Include optional anomaly-score layer (z-scores)

---

## 20. Prerequisites Checklist

**Local software:** Node.js 20+, Docker Desktop (or PostgreSQL 16), Git.

**Accounts (free tiers):** GitHub, Neon or Supabase, AWS (S3), Render, Vercel, optional Sentry + Resend.
