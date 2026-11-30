# Dataset provenance (counts read from the database on 2026-11-17)

| Dataset | Table / path | Rows | Period | Provenance |
|---|---|---:|---|---|
| Methane archive (S5P CH₄ monthly) | `external_observation` (source `satellite_methane`) | 72,405 (all sources: 96,278) | 2024-01 → 2025-12 | Ingestion runs (`ingestion_run`). Integrity fingerprint test: `test_live_pipeline.py` |
| NO₂ archive | `pollutant_observation` | 433,872 | 2019-01 → 2026-10 (94/94 months) | Raw CSV and SHA-256 per month in `data/external/pollutants/NO2/`; `pollutant_ingest_month` |
| SO₂ archive | same table | 421,513 | 2019-01 → 2026-10 | same; **mixes processor versions** (02.06 → 02.07 → 02.08) |
| CO archive | same table | 437,194 | 2019-01 → 2026-10 | same |
| HCHO archive | same table | 425,351 | 2019-01 → 2026-10 | same |
| O₃ archive | same table | 435,315 | 2019-01 → 2026-10 | same |
| Aerosol index archive | same table | 437,194 | 2019-01 → 2026-10 | same |
| Methane label dataset | `data/processed/supervised/plume-ds-fa8c817322e1.csv` + `.provenance.json` | 16,178 labelled (245 positives) | 2024-01 → 2025-12 | Dataset hash in the provenance file; label sources: Carbon Mapper and EMIT (CMR, 10,452 granules) |
| Reference detections (SRON/CAMS) | `reference_detection` + versions | 14,316 | 2023 onward | Raw files with SHA-256 (`reference_source_file`) |
| Ground truth: Carbon Mapper | `ground_truth_observation` | 1,207 | 2024-01-23 → 2026-10-18 | `ground_truth_run` |
| Ground truth: EMIT plumes | same | 16 | 2024-01-25 → 2026-10-17 | same |
| ECOSTRESS discovery | same | 2,000 | 2026-11-07 → 2026-11-14 | same |
| Validation references (FIRMS, OMI, MODIS) | `data/validation/refs/refs_YYYY-MM.csv` + `.provenance.json` | 22 months × 4,651 cells | 2025-01 → 2026-10 | SHA-256 per file |
| Live investigations | `live_investigation`, `live_observation` | 238 investigations, about 22k observations | 2026-11 | Every provider request in `live_provider_request` |
| Cities and districts | `data/geo/india_cities.json` | 7,241 places, 757 districts | GeoNames dump | `data/external/geonames/*.provenance.json` |
| Model artifacts | `data/models/*.json`, `*.joblib`, `*.baseline.csv`, `*.holdout.csv` | 22 registry entries | — | Artifact SHA-256 and code SHA-256 in the metadata |

**Preservation:**
- Nothing is overwritten. Ingestion is idempotent and skips stored months.
- Model versions are refused if they already exist.
- Every schema change is additive.

**Backups (SQLite online-backup API, integrity-checked):**
- `qa-backups/validation-20261113/gasguard.db`
- `qa-backups/ml-v3-20261117/gasguard.db`

The live database runs in **WAL** journal mode since 2026-11-17. Back it up with the backup API (as the scripts do), not by copying the file.
