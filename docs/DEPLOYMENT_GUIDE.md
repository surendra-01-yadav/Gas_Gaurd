# Deployment and operations guide (local research deployment)

## Prerequisites

- Python 3.11 or later, with the packages in `backend/requirements.txt`.
- Node 18 or later.
- An authenticated Earth Engine account (`earthengine authenticate`, plus `GEE_PROJECT` if needed).

## Start

```bash
cd backend
python -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

```bash
cd frontend
npx vite --host 127.0.0.1 --port 5173
```

Open http://localhost:5173. Set `GASGUARD_TEST_MODE=1` only for QA: it enables outage simulation and disables the scheduler thread.

## Tests

```bash
cd backend
python -m pytest tests -q
```

```bash
cd frontend
npx tsc -b
```

```bash
cd frontend
npm run build
```

```bash
bash qa-logs/final/run.sh
```

The last command is the full regression: it needs headless Chrome on port 9223 and runs every `qa-*.mjs` suite.

## Data updates (idempotent: completed months are skipped)

```bash
cd backend
python -c "from app.pollutants import ingest; print(ingest('NO2', '2026-11', '2026-11'))"
```

```bash
cd backend
python -c "from app.ground_truth import CONNECTORS; print(CONNECTORS['carbon_mapper'].run())"
```

Through the API:
- `POST /api/pollutants/{code}/ingest`
- `POST /api/ground-truth/{source}/run`

## Models

```bash
cd backend
python -c "from app.ml_methane_v3 import run_study; run_study()"
```

```bash
cd backend
python -c "from app.pollutants import evaluate_and_register; evaluate_and_register('NO2')"
```

```bash
cd backend
python -c "from app.validation import validate; validate('NO2')"
```

The first registers a CANDIDATE, the second a new baseline version, and the third runs independent validation. Promotion is explicit and gated (`POST /api/ml/models/{id}/promote`). Rollback is `POST /api/ml/pipelines/{pipeline}/rollback`.

## Monitoring and reports

```bash
cd backend
python -c "from app.monitoring import run_monitoring; run_monitoring()"
```

This is also available as `POST /api/monitoring/run`. Live PDFs are at `GET /api/live/investigations/{id}/report`.

## Backups

```bash
python -c "import sqlite3; s=sqlite3.connect('backend/data/gasguard.db'); d=sqlite3.connect('qa-backups/manual.db'); s.backup(d)"
```

Use the SQLite backup API, because the database runs in WAL mode. Do not copy the file while the API is running.

## Optional credentials

Set these in `backend/.env`, which is never committed: `OPENAQ_API_KEY`, `DATA_GOV_IN_API_KEY`, `NASA_EARTHDATA_TOKEN`, `MAPILLARY_TOKEN`.

## Not a production deployment

There is no authentication, and the API is bound to localhost (see `docs/SECURITY_AUDIT.md`).
