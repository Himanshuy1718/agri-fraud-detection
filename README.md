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

### 4. Backend
```powershell
cd backend
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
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

## Status

- [x] Phase 0: project setup (skeletons, Docker Postgres, CI)
- [ ] Phase 1: database schema, triggers, audit hash chain, RLS, seed data
- [ ] Phase 2: core backend (auth, batches, events, certificates, verification)
- [ ] Phase 3: fraud engine
- [ ] Phase 4: cases & audit
- [ ] Phase 5: frontend pages
- [ ] Phase 6: testing
- [ ] Phase 7: deployment
- [ ] Phase 8: docs & demo
