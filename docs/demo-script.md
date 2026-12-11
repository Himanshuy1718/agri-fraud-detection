# Demo video script (about 7 minutes)

A step-by-step script for recording the demo, or for presenting it live. Every step uses the
demo data and demo accounts (password `demo1234` for all).

## Before you record

```powershell
cd D:\agri_fraud\backend; npm run seed:reset; npm run scan
```

Then start the backend (`npm run dev` in `backend`) and the frontend (`npm run dev` in
`frontend`), and open http://localhost:5173.

- Put `RATE_LIMIT=off` in `backend/.env` while practising, so repeated logins are not blocked.
- Have a sample PDF ready for the reuse step: `docs/sample-certificate.pdf`.
- Use two browser windows (one normal, one private) to show two users at once, e.g. the analyst receiving a live alert while the inspector acts.
- Screen at 100% zoom, 1080p; close other tabs and notifications.

## Script

| # | Time | Screen | Do | Say |
|---|---|---|---|---|
| 1 | 0:00 | Login page | — | "AgriTrust detects fake certificates and supply-chain fraud for agricultural produce. Certified produce sells at a premium, so certificates get copied, shipments get faked and lots get oversold. Seven roles use the system; I'll follow one batch." |
| 2 | 0:30 | Farmer → My farm & batches | Log in as **farmer1**. Create a batch: onion, 1,500 kg, today. | "The farmer records the harvest. The crop must be declared on the farm's land, which is what the mass-balance rule checks later." |
| 3 | 1:00 | Inspector → Issue certificates | Log in as **inspector1**. Generate a certificate for the new batch, grade A. Open the PDF and the QR code. | "The inspector chooses only the batch and the grade. Everything else comes from the recorded batch. The PDF is fingerprinted with SHA-256 and the record is signed with Ed25519." |
| 4 | 1:45 | Inspector | Upload the **same PDF** for a different batch. Point at the fraud alert. | "Now someone reuses that certificate on another batch. The database could block this with a UNIQUE constraint, but then we'd lose the evidence. Instead it's recorded and flagged HIGH immediately." (Second window as analyst: the live pop-up appears.) |
| 5 | 2:30 | Verify page (phone or second window, not logged in) | Scan or paste the first certificate's QR link. | "A buyer scans the QR code without logging in. The certificate is genuine, but it shows FLAGGED: the same file is attached to another batch. Below is the whole journey." |
| 6 | 3:00 | Analyst → Fraud dashboard | Log in as **analyst1**. Show the counters, the rule chart, the 100% detection report, then filter to HIGH. | "The analyst sees every open flag. On the demo data the engine catches all 30 planted fraud cases with no false alarms; the data is synthetic, so I'd expect less in reality." |
| 7 | 3:30 | Case file | Open the reuse flag → **Open investigation case**. Show both batches' journeys, add a note, decide **FRAUD**, revoking only the copy. | "The case file has the evidence. With reuse, the original may be genuine, so I revoke only the copy. Every decision needs a reason." |
| 8 | 4:15 | Verify page | Re-scan the revoked certificate. | "The same QR code now says INVALID, revoked." |
| 9 | 4:30 | Buyer → Purchases | Log in as **buyer1**. Buy 300 kg of a delivered batch. Show "My purchases" and the lot QR. | "Buyers often take only part of a batch. Each purchase becomes a lot with its own QR code, so whoever buys from them can trace it to the farm." |
| 10 | 5:00 | Analyst → batch → Trace & recall | As analyst, open that batch → Trace & recall. Issue a recall ("Lab test found pesticide residue above the legal limit"). | "A recursive query finds every lot made from this harvest and who holds it. A recall covers all of them." (Buyer's window: the bell and pop-up appear live.) |
| 11 | 5:45 | Lot page | Open the lot's QR link. | "The lot now shows INVALID: recalled, do not sell." |
| 12 | 6:00 | Admin → Audit log | Log in as **admin**. Filter by certificates, show the decision and verifications. Click **Verify the hash chain**. | "Every change was written by database triggers into a hash-chained log. The chain check recomputes every hash: intact." |
| 13 | 6:30 | Terminal (optional) | Tamper with a row (below), then click **Verify the hash chain** again. | "Even an administrator editing the database directly is caught: the chain breaks at exactly that row." |
| 14 | 6:50 | — | — | "PostgreSQL does the heavy lifting: constraints, row-level security, triggers, window functions, recursive queries and a measured indexing study. Thank you." |

### Tamper demonstration (step 13)

Only on the local demo database. Afterwards, `npm run seed:reset` restores a clean chain.

```powershell
docker exec agri_fraud_db psql -U agri -d agri_fraud -c "ALTER TABLE audit_logs DISABLE TRIGGER USER; UPDATE audit_logs SET new_value = '{\"grade\":\"A\"}' WHERE id = 100; ALTER TABLE audit_logs ENABLE TRIGGER USER;"
```

## Where each project requirement appears

| Requirement from the project PDF | Step |
|---|---|
| Certificate issuing with hash / signature | 3 |
| Certificate reuse detection | 4 |
| Public QR verification | 5, 8 |
| Fraud dashboard and flags | 6 |
| Case investigation, notes, decision | 7 |
| Audit log and tamper evidence | 12, 13 |
| Real-time detection | 4 (alert on upload), 10 (live recall alert) |
| Cloud deployment, background job, logs | Add after Phase 7: show the live URL and the scheduled scan's log |

## If something goes wrong

| Problem | Fix |
|---|---|
| "Too many login attempts" | `RATE_LIMIT=off` in `backend/.env`, restart the backend |
| "Cannot reach the API" | Backend not running, or the frontend is on 5174 instead of 5173 |
| Dashboard shows old numbers | Click **Run scan now** on the dashboard |
| Demo data looks messy after practice | `npm run seed:reset; npm run scan` |
