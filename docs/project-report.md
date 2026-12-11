# AgriTrust: Certificate Fraud Detection and Investigation Platform

**Course:** Advanced Database Management Systems: Project 6 (Agriculture Fake Produce / Certificate Fraud Detection + Investigation Dashboard)
**Author:** Himanshu Yadav
**Repository:** github.com/Himanshuy1718/agri-fraud-detection
**Stack:** PostgreSQL 16 · Node.js + Express · React · Docker · GitHub Actions

---

## Abstract

Certified produce (organic, Grade A, pesticide-free) sells at a premium, so certificates are an
attractive target for fraud: one genuine certificate is copied onto cheap produce, deliveries
are recorded that never happened, and lots are diluted or oversold. AgriTrust records every step
of a batch's journey from farm to buyer, issues digitally signed certificates with QR codes, and
runs seven fraud rules plus a statistical anomaly score over the data, in real time and in a
daily scan. Analysts investigate flags as cases and record decisions; buyers verify a
certificate or a lot by scanning its QR code. Most of the logic lives in PostgreSQL: rules are
SQL views using window functions, lineage uses recursive CTEs, access is enforced by row-level
security, and every change is written to a tamper-evident, hash-chained audit log by triggers.
On synthetic data with 30 planted fraud cases across 996 batches and lots, the engine finds all
30 with no false alarms. 160 automated tests cover 92% of backend lines.

---

## 1. Problem

| Fraud in the real world | Example |
|---|---|
| Certificate reuse | A genuine organic certificate is photocopied and attached to uncertified produce |
| Fake or impossible transport | A delivery recorded Nashik → Kolkata in 3 hours, or a shipment that never moved |
| Weight tampering | Water or stones added in storage; produce swapped |
| Double delivery / overselling | One lot sold to two buyers, or 6,000 kg sold under a 2,700 kg certificate |
| Over-production | A farm "producing" more than its land can grow (cheap produce relabelled) |
| Inspector bias | One inspector grading nearly everything Grade A |

Today these checks are mostly paper and phone calls. The buyer, who pays the premium, cannot
check any of it.

## 2. Objectives

1. Record every batch's journey (harvest, storage, transport, delivery, sale) with time, place, weight and the responsible person.
2. Issue certificates that cannot be forged or silently edited, and that anyone can verify by QR code.
3. Detect the fraud patterns above automatically, both as they happen and in a daily scan.
4. Give analysts a case workflow (evidence, notes, decisions) with consequences (revocation, notifications).
5. Make every change accountable and tamper-evident.
6. Use advanced database features where they are the right tool, and measure them.

## 3. Users and roles

| Role | Does | Created by |
|---|---|---|
| Farmer | Registers farms and land per crop, records harvests as batches | Self sign-up, admin approves |
| Warehouse | Weighs batches into and out of storage | Admin |
| Transporter | Records pick-ups and deliveries | Admin |
| Inspector | Grades batches and issues certificates (generated PDF or upload) | Admin |
| Buyer | Verifies, buys whole batches or parts of them, sells lots on | Self sign-up, admin approves |
| Analyst | Works the fraud dashboard, investigates cases, traces and recalls produce | Admin |
| Admin | Accounts and approvals, rule thresholds, audit log | Admin |
| Public | Verifies a certificate or lot by QR code, no login | — |

Farmer and Warehouse roles were added to the original brief because the weight and
mass-balance rules need data from the origin and from storage. Roles with authority (inspector,
analyst) can only be created by an admin; otherwise a fraudster could certify their own produce.

## 4. System design

The architecture and flow diagrams are in [architecture.md](architecture.md); the ER diagram is
in [er-diagram.md](er-diagram.md).

- **Frontend (React):** one page per role, a public verify page with a camera QR scanner, a public lot page, the fraud dashboard, the case file, trace and recall, the audit log, and live alerts.
- **API (Express):** authentication (JWT), role checks, input validation (Zod), rate limits, certificate signing and PDF generation, the real-time fraud checks, and a Server-Sent Events stream.
- **Database (PostgreSQL 16):** 18 tables, 13 ENUM types, rule views, a materialized view, recursive functions, triggers, row-level security.

Every request runs in one transaction as the limited database role `app_user`, with the user's
id and role set in the session, so the database itself enforces who may see and change what.

## 5. Database design and ADBMS features

### 5.1 Schema and integrity
- **18 tables** in third normal form; reference data (`crop_profiles`) holds each crop's physical limits (maximum yield per hectare, normal weight loss and gain), so rules read data instead of hard-coded numbers.
- **ENUM types** for roles, statuses and event types; **CHECK constraints** (positive weights, delivery after shipping, reason length); **foreign keys** everywhere.
- **Self-referencing batches:** a lot bought from a batch is itself a batch (`parent_batch_id`), so lots are sold, shipped, verified and checked by the same tables and rules.
- **Deliberate non-constraint:** `certificates.cert_hash` is indexed but **not UNIQUE**. A unique constraint would silently reject a reused certificate; we need the attempt recorded and flagged as evidence.

### 5.2 Tamper-evident audit log (triggers + hash chain)
An `AFTER INSERT OR UPDATE OR DELETE` trigger on every table writes who changed what (old and new
values as JSONB) to `audit_logs`. Each audit row stores the SHA-256 of its content plus the
previous row's hash. The table is append-only (UPDATE and DELETE revoked, and blocked by a
trigger), and an advisory lock stops two concurrent writers from forking the chain.
`audit_verify_chain()` recomputes every hash and names the first broken row. A test plays a
malicious DBA: it disables the protection, edits an old row, and checks that the break is
reported at exactly that row.

### 5.3 Row-level security
Policies on each table, evaluated as `app_user`: a farmer sees only their own farms and batches,
a buyer only their own purchases, a user only their own notifications. If the API forgets to
set the user, the role is `NONE` and **zero rows** come back, so it fails safe.

```sql
CREATE POLICY batches_read ON batches FOR SELECT
    USING (app_sees_all() OR app_role() = 'TRANSPORTER'
           OR farm_id IN (SELECT app_my_farm_ids()));
```

### 5.4 Fraud rules as views (window functions, aggregates, statistics)
Each rule is a view returning `(dedupe_key, severity, score, evidence)`. `fraud_raise_flag()`
inserts one flag per problem; a partial unique index on open flags prevents duplicates, and a
dismissed problem is raised again only if its evidence changes. Thresholds live in
`fraud_rules.threshold` (JSONB), so an admin can tune them without code changes.

```sql
-- WEIGHT_ANOMALY: compare each weighing with the previous one of the same batch
SELECT e.id, e.batch_id, e.weight_kg,
       lag(e.weight_kg) OVER w AS prev_weight
FROM batch_events e
WHERE e.weight_kg IS NOT NULL
WINDOW w AS (PARTITION BY e.batch_id ORDER BY e.event_time, e.id)
```

### 5.5 Recursive queries for lineage
```sql
WITH RECURSIVE tree AS (
    SELECT b.id, b.parent_batch_id, 0 AS depth, ARRAY[b.id] AS path
    FROM batches b WHERE b.id = p_root
    UNION ALL
    SELECT c.id, c.parent_batch_id, t.depth + 1, t.path || c.id
    FROM batches c JOIN tree t ON c.parent_batch_id = t.id
    WHERE NOT c.id = ANY (t.path)     -- cycle guard
)
SELECT id, parent_batch_id, depth, path FROM tree;
```
`batch_descendants()` (downward) drives the trace page and recalls; `batch_ancestors()`
(upward) walks a lot back to its farm for the public lot page; `batch_recall()` finds a recall
on a lot or anything it came from.

### 5.6 Views, materialized view and stock
`batch_stock` gives each batch's last weighed kg, kg sold and kg remaining.
`mv_flag_daily_stats` (materialized) feeds the dashboard trend and is refreshed by the daily scan.

### 5.7 Concurrency
Two people acting at once must not corrupt the data:
- `SELECT ... FOR UPDATE` on the batch before a delivery or sale (no double recording),
- on the flag and case rows before opening or deciding a case (no two analysts deciding at once),
- on the user row before approving a sign-up,
- an advisory lock on the audit chain.

### 5.8 Triggers that act: notifications and LISTEN/NOTIFY
When a certificate is revoked or a batch is recalled, `SECURITY DEFINER` triggers find every
buyer holding produce from it (through the lot tree) and insert notifications **in the same
transaction**. Another trigger calls `pg_notify`; the API holds one `LISTEN` connection and
streams events to browsers over Server-Sent Events. New HIGH flags reach analysts the same way.

### 5.9 Indexes and partitioning: a measured study
`npm run bench` loads 300,000 events into a plain, an indexed and a monthly-partitioned table
and compares typical queries with `EXPLAIN ANALYZE` (median of 5 runs):

| Query | plain | indexed | partitioned |
|---|---|---|---|
| Journey of one batch | 8.34 ms | **0.08 ms** | 0.34 ms |
| Deliveries in one month | 11.1 ms | 4.58 ms | **1.63 ms** |
| Weight check (LAG) over one month | 29.3 ms | 21.2 ms | **18.2 ms** |
| Archive the oldest month | DELETE 10.3 ms | | **DETACH 0.98 ms** |

The index makes the per-batch lookup 108× faster; partition pruning wins on month-window
scans; `DETACH PARTITION` archives a month in constant time. **Decision:** the real schema
indexes exactly the access paths it uses; partitioning is not used yet, because at thousands of
rows it only adds complexity. It becomes worthwhile for `batch_events` and `audit_logs` at
millions of rows. Full results: [performance-report.md](performance-report.md).

## 6. Certificates and verification

1. The inspector picks a batch and a grade. All other details come from the recorded batch and the inspector's login, so they cannot be typed in falsely.
2. The API generates the PDF (or accepts an upload) and stores its **SHA-256 fingerprint**.
3. The record is signed with an **Ed25519** private key; the QR code carries a short signed token.
4. Verification (public) checks the token, the signature, expiry, revocation, recalls, other batches with the same fingerprint, and open fraud flags. Result: **VALID**, **FLAGGED** (genuine but under suspicion) or **INVALID**. A buyer can also upload their PDF copy to prove it is the original file.
5. Every check is recorded in `verifications` and in the audit log.

Lots have their own signed QR codes, which open a public page showing the chain back to the farm.

## 7. Fraud detection

| Rule | Catches | How | Severity |
|---|---|---|---|
| CERT_REUSE | Same certificate file on more than one batch | Group by `cert_hash` | HIGH |
| DOUBLE_DELIVERY | A batch delivered twice | Count DELIVERED events | HIGH |
| IMPOSSIBLE_TRAVEL | Delivery faster than a truck can drive | Distance ÷ time > 80 km/h | MED / HIGH |
| WEIGHT_ANOMALY | Weight change beyond the crop's limits | `LAG()` window function | MED |
| INSPECTOR_BIAS | Inspector's Grade-A rate far above peers | z-score > 2 | MED |
| MASS_BALANCE | Farm sold more than area × max yield | Aggregate per farm, crop, year | HIGH |
| OVERSOLD | More kg sold from a batch than it weighed | `batch_stock` vs sales | MED / HIGH |
| Statistical anomaly | Unusual speed + weight change combination | z-score distance > 3 | LOW (not shown to buyers) |

Rules run **in real time** after the action that can trigger them (the API response includes
the flags) and all together in the **daily scan** (`npm run scan`, about 0.2 s on the demo data).

**Results** ([detection-report.md](detection-report.md)): on 996 batches and lots with 30
planted cases, the engine caught **30 of 30 (100% recall) with 0 false alarms (100% precision)**.
The statistical score marked 14 shipments, all on batches with planted fraud. The data is
synthetic and the planted cases are clear-cut, so real-world accuracy would be lower.

## 8. Investigation workflow

Flag (NEW) → the analyst opens a case → the **case file** shows the evidence, each batch's
journey with the suspicious steps marked, certificates, notes, and the case history from the
audit log → decision:
- **FRAUD:** the flag is confirmed, the certificates the analyst chooses are revoked (with reuse, the original may be genuine and only the copy fraudulent), the batches are marked FLAGGED, and holders are notified.
- **NOT_FRAUD:** the flag is dismissed.

Only the assigned analyst (or an admin) can decide, every decision needs a written reason, and
closed cases cannot be edited.

## 9. Partial sales, trace and recall

Buyers rarely buy a whole batch. Each purchase records a quantity and creates a lot that the
buyer can sell on. The trace page shows the whole tree and who holds how much. A **recall**
on any batch or lot covers everything below it (not its siblings); holders are notified at
once, and every scan of a recalled certificate or lot shows **INVALID: RECALLED**.

## 10. Security

bcrypt password hashes; JWT sessions that end when the password changes (`token_version`);
forced password change on first login for admin-created accounts (so the admin never knows a
user's password); rate limits on login, sign-up and password change; role checks and input
validation on every endpoint; row-level security in the database; digital signatures on
certificates; and the hash-chained audit log. Password hashes are never shown in the audit
viewer.

## 11. Testing

| Suite | What it proves |
|---|---|
| Rule tests (database) | Each rule catches its fraud **and** ignores normal data (positive and negative cases, e.g. 500 km in 2 h is HIGH, in 8 h is fine) |
| Audit, RLS, schema tests | Hash chain and tamper detection, data isolation, constraints |
| Permission matrix | Every protected endpoint refuses exactly the right roles |
| Demo script test | The whole demonstration (plan §16) runs end to end |
| Flow, sales, trace, live tests | Journeys, certificates, verification, partial sales, recalls, the live stream |
| Auth tests | Login, sign-up approval, passwords and sessions, rate limits |

**160 tests, 92.5% line coverage** (Vitest + Supertest), on a separate test database that is
rebuilt for each run. GitHub Actions runs lint, migrations, seed, fraud scan with an accuracy
check, all tests, migration rollback, and the frontend build on every push.

## 12. Limitations

- **Synthetic data.** Real fraud is subtler than the planted cases; accuracy would be lower.
- **Self-reported data.** Weights and times are entered by people. If everyone in the chain colludes, the cross-checks agree and nothing is flagged; weighbridges, GPS trackers and surprise audits would close that gap.
- **Straight-line distances** with a road factor, not real routes.
- **Authenticity, not quality.** The system proves a certificate is genuine and used once; whether the produce is really organic is the inspector's judgement (which the bias rule watches).
- **Single operator.** A hash-chained log gives tamper-evidence without blockchain because one organisation runs the system; parties that distrust each other would need a shared ledger.
- **No email.** Password resets go through the admin; notifications are in-app only.

## 13. Future work

Map view of journeys; signed case-report PDFs for authorities; risk profiles per farm,
transporter and inspector; point-in-time history rebuilt from the audit log; partitioning
`batch_events` and `audit_logs` once they reach millions of rows; integration with weighbridges
and GPS trackers.

## 14. Conclusion

AgriTrust shows that the database can do much more than store rows. Constraints keep the data
valid, row-level security keeps it private, triggers keep an untamperable history and push live
alerts, views and window functions find fraud, recursive queries trace produce through any
number of resales, and measured indexing decisions keep it fast. On top of that sits a complete
workflow, from harvest to buyer and from flag to decision, that a real certification body or
mandi could recognise.
