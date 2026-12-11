# AgriTrust: Certificate Fraud Detection & Investigation Platform

ADBMS Lab Project 6 (Agriculture). A web system that records agricultural certificates and supply-chain events, automatically flags fraud (certificate reuse, impossible travel, double delivery, weight tampering, inspector bias, mass-balance violations), lets buyers verify certificates via QR, and gives analysts an investigation dashboard with a tamper-evident audit log.

See [plan.md](plan.md) for the full design.

## Documentation

| Document | What it covers |
|---|---|
| [Project report](docs/project-report.md) | Problem, design, database features with SQL, fraud rules, results, testing, limitations |
| [ER diagram](docs/er-diagram.md) | All 18 tables and their relationships, with design notes |
| [Architecture](docs/architecture.md) | System overview, request flow, and sequence diagrams of the main flows |
| [Demo script](docs/demo-script.md) | Step-by-step demo with timings and narration |
| [Detection report](docs/detection-report.md) | Precision and recall per fraud rule |
| [Performance report](docs/performance-report.md) | Indexes vs partitioning, measured with EXPLAIN ANALYZE |

## Tech stack

- **Database:** PostgreSQL 16: triggers, hash-chained audit log, Row-Level Security
- **Backend:** Node.js + Express 5 (JavaScript), node-postgres (plain SQL), Zod, JWT, bcrypt, Ed25519 signatures
- **Frontend:** React 18 (JavaScript), React Router, Vite, Tailwind CSS, jsQR (QR scanning)
- **Testing:** Vitest + Supertest, GitHub Actions CI
- **Cloud (planned):** Render (API + cron), Vercel (frontend), Neon (Postgres), AWS S3

## Project structure

```
agri_fraud/
├── backend/
│   ├── src/
│   │   ├── server.js        starts the HTTP server
│   │   ├── app.js           Express app: middleware, routes, docs, error handler
│   │   ├── config.js        settings from environment variables
│   │   ├── db.js            connection pool + "act as this user" transactions (RLS)
│   │   ├── schemas.js       request validation (Zod)
│   │   ├── openapi.js       API description for /docs
│   │   ├── middleware/      auth (JWT, roles), errors
│   │   ├── lib/             security (bcrypt/JWT), signing (Ed25519), storage, geo
│   │   ├── services/        shared batch queries
│   │   └── routes/          one file per feature (auth, farms, batches, shipments, certificates, verify...)
│   ├── migrations/          migrate.js + sql/ (schema, audit chain, security)
│   ├── scripts/             seed.js, demo_users.md, planted_fraud.json
│   └── tests/               db/ (database rules) and api/ (end-to-end) tests
├── frontend/                React + Vite app
├── docker-compose.yml       local PostgreSQL
├── .env.example             environment variables template
└── plan.md                  project plan
```

## Local setup (Windows / PowerShell)

### 1. Prerequisites
Node.js 20+, Docker Desktop, Git.

### 2. Environment file
```powershell
Copy-Item .env.example .env
```

### 3. Start PostgreSQL (Docker Desktop must be running)
```powershell
docker compose up -d
```
The database is published on host port **55432** (not 5432), because 5432/5433 are often taken by a locally installed PostgreSQL.

### 4. Backend
```powershell
cd backend
npm install
```
Create the schema and load demo data (≈500 batches with planted fraud). Re-run any time to start fresh:
```powershell
npm run seed:reset
npm run scan
```
`npm run scan` runs the fraud engine over the demo data and raises the flags. Demo accounts are listed in [backend/scripts/demo_users.md](backend/scripts/demo_users.md) (password `demo1234`); the planted fraud is in [backend/scripts/planted_fraud.json](backend/scripts/planted_fraud.json).

Run the API (restarts automatically when you edit a file):
```powershell
npm run dev
```
Interactive docs: http://127.0.0.1:8001/docs (the root address redirects there) · Health: http://127.0.0.1:8001/health

| Command | What it does |
|---|---|
| `npm run dev` | API with auto-restart |
| `npm start` | API (production mode) |
| `npm run migrate` / `npm run migrate:down` | apply / roll back the database schema |
| `npm run seed:reset` | roll back, re-apply, and load demo data |
| `npm run scan` | fraud scan: run every rule over all data and raise flags (the daily job) |
| `npm run evaluate` | accuracy report: precision / recall against the planted fraud |
| `npm run bench` | performance study: plain vs indexed vs partitioned table, writes `docs/performance-report.md` |
| `npm test` | all tests (on a separate `agri_fraud_test` database) |
| `npm run lint` | ESLint |

### Trying the API in the browser
1. Open http://127.0.0.1:8001/docs.
2. Run **POST /auth/login** with a demo account, e.g. `{"email": "inspector1@agritrust.demo", "password": "demo1234"}`.
3. Copy `access_token` from the response, click **Authorize**, and paste it.
4. Try `GET /certificates/{id}`: the response has a `verify_url`.
5. Put the `id` and the `sig` value from that URL into `GET /verify/{id}`. This is the public page a buyer reaches by scanning the QR code: no login needed.
6. Try a reused certificate (IDs in `planted_fraud.json` under `CERT_REUSE`): the result is `FLAGGED`.
7. **Generate a real certificate:** `POST /certificates/generate` with `{"batch_id": 100, "grade": "A"}`, then open `GET /certificates/{id}/file` to see the PDF with its QR code. See [docs/sample-certificate.pdf](docs/sample-certificate.pdf).
8. **Reuse fraud:** download that PDF and upload it with `POST /certificates` for a *different* batch: `reuse_detected` is `true`, and verifying either certificate shows `FLAGGED`.

| Area | Endpoints | Who |
|---|---|---|
| Auth | `POST /auth/login`, `GET /auth/me`, `POST /auth/signup` (farmer or buyer, stays pending), `POST /auth/change-password` | everyone |
| Admin | `/admin/users` (`?status=PENDING`), `POST /admin/users/{id}/review`, `POST /admin/users/{id}/reset-password`, `/admin/locations` | Admin |
| Farms | `GET/POST /farms`, `PUT /farms/{id}/crops` | Farmer (own farms) |
| Batches | `GET/POST /batches`, `GET /batches/{id}`, `POST /batches/{id}/events` | Farmer creates; warehouse / transporter / buyer add events |
| Shipments | `POST /shipments`, `POST /shipments/{id}/deliver` | Transporter |
| Certificates | `POST /certificates/generate` (system makes the PDF with QR), `POST /certificates` (upload a PDF), `GET /certificates/{id}`, `/qr`, `/file` | Inspector |
| Verification | `GET /verify/{id}?sig=…`, `POST /verify/{id}/file` | **Public** |
| Fraud | `GET /fraud/flags`, `/fraud/flags/{id}`, `/fraud/stats`, `/fraud/rules`, `/fraud/report`, `POST /fraud/scan`, `PATCH /fraud/rules/{code}` | Analyst (tuning rules: Admin) |
| Cases | `POST /cases`, `GET /cases`, `GET /cases/{id}`, `PATCH /cases/{id}`, `POST /cases/{id}/notes`, `POST /cases/{id}/decision` | Analyst |
| Audit | `GET /audit`, `GET /audit/verify`, `GET /audit/summary` | Admin |

### Investigating a flag (cases)
```
flag NEW ──open──► case ASSIGNED ──first note──► INVESTIGATING ──decision──► CLOSED
                                                   FRAUD:     flag CONFIRMED, certificates REVOKED, batches FLAGGED
                                                   NOT_FRAUD: flag DISMISSED
```
- One case per flag; the flag row is locked while the case is opened, so two analysts cannot open it twice.
- Only the assigned analyst (or an admin) can decide, and every decision needs a written reason.
- With FRAUD you can choose which certificates to revoke (`revoke_certificate_ids`), e.g. only the copy and not the genuine original. A revoked certificate verifies as **INVALID**.
- A decided flag is not raised again by the next scan unless new evidence appears.
- `GET /cases/{id}` is the case file: evidence, each batch's journey with suspicious events marked, certificates, notes, and the case's history from the audit log.

### How fraud detection works
Each rule is a SQL **view** in [005_fraud_engine.sql](backend/migrations/sql/005_fraud_engine.sql) that lists suspicious items with a severity, a 0–100 score and evidence (the ids and numbers involved, plus a readable summary). `fraud_raise_flag()` turns them into rows in `fraud_flags`, one per problem (a unique index on open flags prevents duplicates), and skips problems an analyst already dismissed unless the evidence changes.

| Rule | Catches | Severity |
|---|---|---|
| CERT_REUSE | the same certificate file (SHA-256) on more than one batch | HIGH |
| DOUBLE_DELIVERY | a batch delivered twice | HIGH |
| OVERSOLD | more kg sold from a batch or lot than it weighed (2% tolerance; HIGH above 10%) | MED / HIGH |
| MASS_BALANCE | a farm producing more of a crop in a year than area × max yield | HIGH |
| IMPOSSIBLE_TRAVEL | a delivery faster than 80 km/h on average (HIGH if under half the minimum time) | MED / HIGH |
| WEIGHT_ANOMALY | a weight change between weighings beyond the crop's limits (window function `LAG`) | MED |
| INSPECTOR_BIAS | an inspector whose grade-A rate has a z-score above 2 | MED |
| ML_ANOMALY | statistical outlier: shipment speed and weight change far from normal (z-score distance above 3) | LOW, not shown to buyers |

The rules run **in real time** after the action that can trigger them (the API response includes `fraud_flags`), and all together in the **daily scan**. Thresholds live in `fraud_rules.threshold`, so an admin can tune them without code changes. On the demo data the engine catches all 30 planted cases with no false alarms (`npm run evaluate`). The data is synthetic and the planted fraud is clear-cut, so real-world accuracy would be lower.

### Partial sales, trace and recall, live alerts
**Partial sales.** A buyer buys some or all of a delivered batch (`POST /batches/{id}/sales`). Each purchase becomes a **lot**: a child batch (`AGR-2026-00439-1`) with its own QR code, which the buyer can sell on in turn (`-1-1`). The `batch_stock` view gives each batch's weighed, sold and remaining kg. Selling more than a batch held is **recorded and flagged** (OVERSOLD), the same "record, don't refuse" idea as certificate reuse, because that is how cheap produce gets mixed in under one certificate.

**Trace and recall.** Recursive queries (`WITH RECURSIVE` in [010_trace_recall.sql](backend/migrations/sql/010_trace_recall.sql)) walk the lot tree in both directions. `batch_descendants()` lists everything made from a harvest; `batch_ancestors()` walks a lot back to its farm. An analyst can recall any batch or lot: the recall covers everything below it, buyers holding those lots are notified, and every certificate or lot QR scan of that produce shows **INVALID: RECALLED**.

**Live alerts.** Database triggers call `pg_notify` when a HIGH flag is raised or a notification is created ([011_notifications.sql](backend/migrations/sql/011_notifications.sql)). The API holds one `LISTEN` connection and forwards each event over Server-Sent Events (`GET /live`) to the right people: new HIGH flags to analysts (the dashboard refreshes by itself), recalls and revoked certificates to the buyers who hold that produce (the bell in the top bar). The notifications are written by triggers in the same transaction as the recall or revocation, so none can be lost.

**Performance study.** `npm run bench` loads 300,000 events into a plain, an indexed and a monthly-partitioned table and compares three typical queries with `EXPLAIN ANALYZE`, plus archiving a month (`DELETE` vs `DETACH PARTITION`). Results: [docs/performance-report.md](docs/performance-report.md).

### 5. Frontend
```powershell
cd frontend
npm install
npm run dev
```
App: http://localhost:5173 (the API must be running on port 8001). The login page has one-click demo accounts for every role.

| Page | Who | What it does |
|---|---|---|
| `/verify`, `/verify/{id}` | **public** | Scan a QR code (camera or image) or paste the link: VALID / FLAGGED / INVALID, checks, batch journey, PDF check |
| `/farmer` | farmer | Register farms, declare land per crop, record harvests as batches |
| `/inspector` | inspector | Issue certificates (generated PDF with QR, or upload), open PDF and QR |
| `/transporter` | transporter | Start shipments and record deliveries (distance and speed calculated) |
| `/warehouse` | warehouse | Weigh batches in and out of storage |
| `/buyer` | buyer | Verify, then buy some or all of a batch; my purchases with lot QR codes |
| `/lot/{id}` | **public** | What a lot's QR code opens: chain back to the farm, certificates, recall warning |
| `/batches/{id}` | logged in | Batch or lot: stock (weighed / sold / left), journey, shipments, sales and lots, certificates (and flags for analysts) |
| `/batches/{id}/trace`, `/recalls` | analyst | Lot tree, who holds what, issue a recall; list of recalls |
| `/fraud` | analyst | Dashboard: open flags by severity and rule, daily trend, flag list with filters, run a scan |
| `/cases`, `/cases/{id}` | analyst | Case file: evidence, journeys with suspicious steps in red, notes, assignment, decision |
| `/signup` | **public** | Farmers and buyers request an account |
| `/admin/audit`, `/admin/rules`, `/admin/users` | admin | Audit log with tamper check, rule thresholds, accounts and sign-up approvals |

When an action triggers a fraud rule (for example reusing a certificate file), the page shows the alert straight away.

#### Accounts and sign-up
- **Farmers and buyers can sign up themselves** at `/signup`. The account stays **pending** and cannot log in until an admin checks the details (land record, trade licence, phone) and approves it on the Users page. A rejected user sees the admin's reason when they try to log in.
- **Inspectors, analysts, admins, warehouse staff and transporters are created by the admin only**, because these roles carry authority (an inspector issues certificates). The database enforces this too: a pending account can only be a farmer or a buyer.
- **Why approval matters:** without it, one person could open many fake farmer accounts and spread a fraudulent supply across them, so no single farm would exceed the mass-balance limit.
- **Passwords belong to their owner.** Every user can change their password (link under their name in the top bar); the current password is required. Accounts the admin creates start with a temporary password and the user **must choose their own at first login** before they can do anything else, so the admin never knows it and every action in the audit log really is that user's.
- **Forgotten password:** the admin sets a new temporary password (Users page, "Reset password"); the user must change it at the next login. Nobody can see an existing password (bcrypt hashes cannot be reversed).
- **Changing or resetting a password logs out every other session.** Each login token carries a "token version"; a password change increases the user's version, so older tokens (for example a thief's) stop working at once.
- The demo accounts keep `demo1234` without a forced change, so the demo works out of the box.
- The demo data includes two pending sign-ups (`meena.patil@` and `arif.traders@agritrust.demo`) for the approval demo.

### 6. Tests and lint
```powershell
cd backend
npm test
npm run lint
```
Backend tests run against a separate database, `agri_fraud_test`, recreated on every run, so your demo data is never touched.

| Test file | What it proves |
|---|---|
| `tests/db/rules.test.js` | Every fraud rule catches its fraud **and** leaves normal data alone (positive and negative cases) |
| `tests/db/audit.test.js`, `rls.test.js`, `schema.test.js` | Audit hash chain and tamper detection, row-level security, database constraints |
| `tests/api/permissions.test.js` | Role-permission matrix: every protected endpoint refuses exactly the roles it should |
| `tests/api/demo-script.test.js` | The demo script (plan.md §16) end to end, step by step |
| `tests/api/flow.test.js`, `events.test.js`, `fraud.test.js`, `cases.test.js` | Batches, shipments, events, certificates and verification, real-time flags, case workflow |
| `tests/api/auth.test.js`, `signup.test.js`, `password.test.js`, `rate-limit.test.js` | Login, sign-up approval, passwords and sessions, rate limits |
| `tests/api/sales.test.js`, `trace.test.js`, `live.test.js` | Partial sales and lots, OVERSOLD, trace and recall, lot verification, live stream and notifications |

```powershell
cd backend
npm run test:coverage
```
prints how much of `src/` the tests run (about 92% of lines) and writes an HTML report to `backend/coverage/`.

**Detection report:** `npm run report` writes [docs/detection-report.md](docs/detection-report.md) (precision and recall per rule against the planted fraud). Run it after `npm run seed:reset` and `npm run scan`, so your own demo actions do not count as false alarms.

**Rate limits:** login (10 tries per 15 minutes for one email from one address), sign-up (5 per hour per address) and password change (5 tries per 15 minutes) answer `429 Too Many Requests` when exceeded. Set `RATE_LIMIT=off` in `.env` to disable them while practising the demo.
```powershell
cd frontend
npm run lint
npm run build
```

## How a request works

1. **`requireAuth`** checks the JWT and loads the user (a deactivated user is locked out at once).
2. **`requireRoles(...)`** checks the role (403 otherwise).
3. **Zod** validates the input (422 otherwise).
4. **`asUser(...)`** opens a transaction as the limited `app_user` database role and tells PostgreSQL who the user is. **Row-Level Security** then filters rows inside the database, and the **audit triggers** record who changed what.
5. Errors (from the code or from database constraints) become clean JSON responses in `middleware/errors.js`.

## Database highlights

The SQL lives in readable files under [backend/migrations/sql](backend/migrations/sql):

- **[001_schema.sql](backend/migrations/sql/001_schema.sql):** 15 tables, ENUM types, CHECK constraints, partial and GIN indexes, default fraud rules
- **[002_audit.sql](backend/migrations/sql/002_audit.sql):** tamper-evident audit log: triggers on every table, SHA-256 hash chain, append-only protection, advisory lock against concurrent forks, `audit_verify_chain()`
- **[003_security.sql](backend/migrations/sql/003_security.sql):** `app_user` role, least-privilege grants, Row-Level Security policies, dashboard materialized view
- **[004_batch_code_seq.sql](backend/migrations/sql/004_batch_code_seq.sql):** sequence for unique batch codes
- **[005_fraud_engine.sql](backend/migrations/sql/005_fraud_engine.sql):** fraud rules as views, window functions, flag deduplication
- **[009_sales.sql](backend/migrations/sql/009_sales.sql):** sales, lots (self-referencing `parent_batch_id`), `batch_stock` view, OVERSOLD rule
- **[010_trace_recall.sql](backend/migrations/sql/010_trace_recall.sql):** recursive CTE functions for the lot tree, recalls
- **[011_notifications.sql](backend/migrations/sql/011_notifications.sql):** notification triggers (`SECURITY DEFINER`), `pg_notify` for live alerts

Check the audit chain at any time:
```powershell
docker exec agri_fraud_db psql -U agri -d agri_fraud -c "SELECT * FROM audit_verify_chain();"
```

## Troubleshooting (Windows)

- **Use `127.0.0.1`, not `localhost`, in `DATABASE_URL`:** on Windows, `localhost` tries IPv6 first and each connection can take ~20 s before falling back.
- **"password authentication failed":** another PostgreSQL is answering on that port. Check with `Get-NetTCPConnection -LocalPort 5432` and keep using port 55432.
- **Port 8001 already in use:** set another port for one run with `$env:PORT=8002; npm run dev`.

## Status

- [x] Phase 0: project setup (skeletons, Docker Postgres, CI)
- [x] Phase 1: database schema, triggers, audit hash chain, RLS, seed data
- [x] Phase 2: core backend (auth, batches, events, certificates, verification)
- [x] Phase 3: fraud engine (6 rules + statistical anomaly score, real-time checks, daily scan, accuracy report)
- [x] Phase 4: cases & audit (investigation workflow, decisions, audit log viewer and chain check)
- [x] Phase 5: frontend pages (all roles, public QR verify page, fraud dashboard, case investigation, audit log)
- [x] Phase 6: testing (rule unit tests, permission matrix, demo-script test, coverage, detection report, rate limits)
- [x] Extras: partial sales and lots, OVERSOLD rule, trace and recall (recursive queries), live alerts (LISTEN/NOTIFY + SSE), performance study (partitioning)
- [ ] Phase 7: deployment
- [x] Phase 8: docs (report, ER and architecture diagrams, demo script); demo video still to record
