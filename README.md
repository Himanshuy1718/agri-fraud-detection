# AgriTrust: Certificate Fraud Detection & Investigation Platform

ADBMS Lab Project 6 (Agriculture). A web system that records agricultural certificates and supply-chain events, automatically flags fraud (certificate reuse, impossible travel, double delivery, weight tampering, inspector bias, mass-balance violations), lets buyers verify certificates via QR, and gives analysts an investigation dashboard with a tamper-evident audit log.

See [plan.md](plan.md) for the full design.

## Tech stack

- **Database:** PostgreSQL 16
- **Backend:** Python 3.13, FastAPI, SQLAlchemy 2, Alembic
- **Frontend:** React 18 + TypeScript, Vite, Tailwind CSS
- **Cloud (planned):** Render (API + cron), Vercel (frontend), Neon (Postgres), AWS S3

## Project structure

```
agri_fraud/
├── backend/          FastAPI app (app/), tests/, Dockerfile
├── frontend/         React + Vite app
├── docker-compose.yml  local PostgreSQL
├── .env.example      environment variables template
└── plan.md           project plan
```

## Local setup (Windows / PowerShell)

### 1. Prerequisites
Python 3.11+, Node.js 20+, Docker Desktop, Git.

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
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
```
Create the schema, then load demo data (≈500 batches with planted fraud):
```powershell
.\.venv\Scripts\python.exe -m alembic upgrade head
.\.venv\Scripts\python.exe -m scripts.seed --reset
```
Demo accounts are listed in [backend/scripts/demo_users.md](backend/scripts/demo_users.md); the planted fraud is in [backend/scripts/planted_fraud.json](backend/scripts/planted_fraud.json).

Run the API:
```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
```
API: http://localhost:8000 · Interactive docs: http://localhost:8000/docs · Health: http://localhost:8000/health

### 5. Frontend
```powershell
cd frontend
npm install
npm run dev
```
App: http://localhost:5173

### 6. Tests and lint
```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m ruff check .
```
```powershell
cd frontend
npm run lint
npm run build
```

## Database highlights

The SQL lives in readable files under [backend/migrations/sql](backend/migrations/sql):

- **[001_schema.sql](backend/migrations/sql/001_schema.sql):** 15 tables, ENUM types, CHECK constraints, partial and GIN indexes, default fraud rules
- **[002_audit.sql](backend/migrations/sql/002_audit.sql):** tamper-evident audit log: triggers on every table, SHA-256 hash chain, append-only protection, advisory lock against concurrent forks, `audit_verify_chain()`
- **[003_security.sql](backend/migrations/sql/003_security.sql):** `app_user` role, least-privilege grants, Row-Level Security policies, dashboard materialized view

Check the audit chain at any time:
```powershell
docker exec agri_fraud_db psql -U agri -d agri_fraud -c "SELECT * FROM audit_verify_chain();"
```

## Troubleshooting (Windows)

- **`python` doesn't work:** use `py` (the Python launcher) or the venv's `.\.venv\Scripts\python.exe`.
- **Use `127.0.0.1`, not `localhost`, in `DATABASE_URL`:** on Windows, `localhost` tries IPv6 first and each connection can take ~20 s before falling back.
- **"password authentication failed":** another PostgreSQL is answering on that port. Check with `Get-NetTCPConnection -LocalPort 5432` and keep using port 55432.

## Status

- [x] Phase 0: project setup (skeletons, Docker Postgres, CI)
- [x] Phase 1: database schema, triggers, audit hash chain, RLS, seed data
- [ ] Phase 2: core backend (auth, batches, events, certificates, verification)
- [ ] Phase 3: fraud engine
- [ ] Phase 4: cases & audit
- [ ] Phase 5: frontend pages
- [ ] Phase 6: testing
- [ ] Phase 7: deployment
- [ ] Phase 8: docs & demo
