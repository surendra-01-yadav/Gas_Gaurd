# Project execution log

Resume from this file and the repository state. Newest entries are at the bottom.

## Earlier phases (2026-11-12 → 2026-11-16)

Summarised in `GASGUARD_README.md`:
- seven pollutant pipelines;
- 2019–2026 archives;
- calibrated baselines;
- independent validation;
- the verification engine;
- the live-only workstation;
- visual modes;
- Landsat thermal;
- PDF reports.

The regression then passed: backend 96/96 and every browser suite.

## 2026-11-17: ML lifecycle phase

### 1. Audit and backup

- **Changes:** inventory of modules, tables and TODOs (none found).
- **Backup:** `qa-backups/ml-v3-20261117/gasguard.db`, integrity checked "ok".
- **Next:** methane ML.

### 2. Governance

- **Module:** `app/governance.py`.
- **Changes:** registry lifecycle columns (additive) with back-fill, `ml_experiment`, `job_run`, `model_promotion_log`; gated `promote()`, `rollback()`, `register_model()`.
- **Tests:** `test_mlops.py` lifecycle, refusal, promotion/rollback on a test pipeline — pass.

### 3. Methane v3 study

- **Module:** `app/ml_methane_v3.py`.
- **Protocol:** declared in code before the run.
- **Results (real data):**
  - Development spatial CV: HistGB PR-AUC 0.030 (2.5×), ROC-AUC 0.54.
  - Independent test: PR-AUC 0.040 [0.027, 0.069], ROC-AUC 0.571 [0.519, 0.625].
  - Active v2.0.1: PR-AUC 0.047 [0.031, 0.077], ROC-AUC 0.627 [0.572, 0.678].
  - Leakage audit: 0 duplicates; a coordinates-only model reaches 6.7× random (labels are clustered).
- **Decision:** CANDIDATE `s5p_ch4_plume_hgb` v3.0.0 is registered, the gate fails, the promotion attempt is refused, and v2.0.1 stays ACTIVE.
- **Fix found:** the gate originally treated a failed active-model comparison as a pass. Corrected in code, with the correction recorded in the candidate's metadata.

### 4. Ground truth

- **Module:** `app/ground_truth.py`.
- **Real runs:**
  - Carbon Mapper: 1,207 plumes, 2024-01 → 2026-10-18; an incremental re-run found 0 new and 4 duplicates.
  - EMIT: 16 plumes (the first attempt hit an SSL error, recorded as FAILED; the re-run passed).
  - ECOSTRESS: 2,000 granules.
  - OpenAQ and CPCB: CREDENTIAL_REQUIRED (HTTP 401 / 400 without keys).
- **Verification:** `verify-v4` uses connector plumes.

### 5. Monitoring

- **Module:** `app/monitoring.py`.
- **Real report:** methane XCH₄ +11 ppb (PSI 0.60, seasonally matched); NO₂ live processor 03.00.00; SO₂/O₃/aerosol-index major shift vs the same months of earlier years.
- **Fixes:** null `features_json` handling; seasonal matching and de-duplication added after the first unmatched run, which mostly reflected seasonality.

### 6. API and UI

- **API:** `/api/ml/registry`, `/api/ml/experiments[/{id}]`, `/api/ml/methane/v3/run`, `/api/ml/models/{id}/promote`, `/api/ml/pipelines/{p}/rollback`, `/api/ground-truth/status`, `/api/ground-truth/{source}/run`, `/api/monitoring/drift`, `/api/monitoring/run`, `/api/jobs`.
- **UI:** `/mlops` Model Governance page.
- **Tests:** `qa-mlops.mjs` 8/8.

### 7. SQLite WAL

- **Benchmark on a copy:** 1.9× read throughput; p95 0.65 ms vs 1.22 ms; worst read 18 ms vs 146 ms; 0 lock errors.
- **Change:** WAL enabled on the live database with the backend stopped. Integrity "ok"; record counts unchanged.

### 8. Documentation

- **Created:** `PROJECT_COMPLETION_MATRIX.md` and, under `docs/`: ML_ARCHITECTURE, MODEL_EVALUATION, GROUND_TRUTH_INTEGRATION, DATA_SOURCES, DATASET_PROVENANCE, LIVE_INVESTIGATION, SECURITY_AUDIT, DEPLOYMENT_GUIDE, KNOWN_LIMITATIONS, API_DOCUMENTATION (generated: 101 endpoints).
- **Updated:** SCIENTIFIC_VALIDATION §6.

### 9. Final regression

| Check | Result |
|---|---|
| TypeScript, build | pass |
| Backend | 109/112 in the consolidated run, then **112/112** on a full re-run after fixing 2 contract gaps (v3 metadata) and 1 wrong data assumption (SRON test) |
| Browser | Explore 57/58 (external HTTP 429 from Cesium ion tiles); Pollutants 36/39 in the run, 39/39 in isolation; 3D 15/15; P0 13/13; Workspace 18/18; Performance 9/9; Live 69/69; Verification 21/21; Governance 8/8 |

Details are in `docs/TEST_RESULTS.md`.

### Next tasks

See `PROJECT_COMPLETION_MATRIX.md` §9.


## 2026-11-18: keys added; ground monitors connected

- **Credentials:** `backend/.env` holds the OpenAQ, data.gov.in and Earthdata keys (git-ignored; presence verified, values never printed). **Rotate them**, because they were pasted into a chat.
- **OpenAQ:** the v3 latest endpoint ignores the country filter, so the connector was rewritten to page each parameter and filter to India. Result: 2,155 readings from about 540 stations per gas.
- **CPCB:** the portal intermittently returns 502 or times out; a later run succeeded with 2,162 readings. 1,863 feed rows were out-of-scope pollutants, now counted as `skipped_out_of_scope`. The unit label is corrected to "as published".
- **Verification (`verify-v5`):** surface monitors within 20 km are independent measurements, compared like-for-like (1.5× the India median). They never confirm a leak.
- **Validation (satellite column vs surface):**
  - NO₂: weak but significant (OpenAQ ρ 0.207, p 1.5e-6; CPCB ρ 0.160, p 0.001).
  - SO₂, CO and O₃: no association.
  - CPCB SO₂ and O₃: not possible, because the NRTI data predates the snapshot.
- **Fixes:**
  - the verdict wording for weak-but-significant results;
  - live-input storage precision;
  - status reports the last successful run;
  - test isolation and cleanup.
- **Environment:** intermittent HTTPS interception (a self-signed chain for `oauth2.googleapis.com`). Retries succeeded; TLS verification was not disabled.
