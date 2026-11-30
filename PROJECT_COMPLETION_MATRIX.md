# GasGuard AI: project completion matrix (2026-11-17)

**Status labels used below:**
- **IMPLEMENTED:** code exists.
- **TESTED:** an automated test ran and passed.
- **SCIENTIFICALLY VALIDATED:** independent evidence supports it.
- **BLOCKED:** an external dependency is missing.

## 1. Completed modules

| Module | Implemented | Tested | Scientifically validated | Notes |
|---|---|---|---|---|
| Seven pollutant pipelines (ingest, QC, units, live) | ✔ | ✔ | measurement: O₃, NO₂, SO₂ | 6 archives 2019-01 → 2026-10 (94/94 months); CH₄ 2024–25 |
| Historical/live separation, freshness, live-only workstation | ✔ | ✔ | n/a | no historical substitution |
| Seasonal-baseline detectors (v1.1; CO v1.2) with calibrated thresholds | ✔ | ✔ | NO₂, aerosol index detectors supported | SO₂/CO/HCHO/O₃ detectors inconclusive |
| Methane supervised pipeline (labels, features, temporal split, registry) | ✔ | ✔ | weak skill (ROC-AUC 0.63) | v2.0.1 ACTIVE (experimental) |
| Methane v3 leakage-safe study (5 algorithms, spatial/region/temporal validation, bootstrap CIs) | ✔ | ✔ | — | candidate not better; not promoted |
| Model governance (lifecycle, gated promotion, rollback, experiment log) | ✔ | ✔ | n/a | MLflow not needed |
| Ground-truth connectors (Carbon Mapper, EMIT, ECOSTRESS discovery, **OpenAQ, CPCB**) | ✔ | ✔ | — | 1,207 + 16 + 2,000 + **2,155 + 2,162** real records |
| Independent validation framework (FIRMS, OMI, MODIS, GPPD) | ✔ | ✔ | per-pollutant results | measurement and detector checks separated |
| Verification engine (6 classes, evidence kinds) | ✔ | ✔ | — | uses connector plumes (verify-v4) |
| Drift and data-quality monitoring | ✔ | ✔ | — | reports only |
| Job audit trail (`job_run`, orphan recovery) | ✔ | ✔ | n/a | failed jobs recorded as failed |
| Scheduler (watches, dedupe, lost-job handling) | ✔ | ✔ | n/a | thread off in test mode |
| PDF reports (pollutant-aware, verification, disclaimer) | ✔ | ✔ | n/a | |
| Map/3D (footprints, thermal-inspired, context, Landsat, 7 layers) | ✔ | ✔ | n/a | |
| Geography (7,241 towns, 757 district names, search) | ✔ | ✔ | n/a | |
| Performance (gzip, index, WAL) | ✔ | ✔ (benchmark) | n/a | WAL: 1.9× reads, p95 0.65 ms |
| Security review | ✔ | ✔ (input-safety tests) | n/a | no authentication (local) |
| Governance UI (`/mlops`) | ✔ | ✔ | n/a | |

## 2. Partially completed modules

| Module | Done | Missing | Acceptance criteria to finish |
|---|---|---|---|
| Methane model quality | Rigorous evaluation; honest decision | Better labels: 2026 labels from the 1,207 Carbon Mapper plumes plus EMIT coverage | Build 2026 S5P features and labels; re-evaluate; promote only if the gate passes |
| Validation of SO₂/CO/HCHO/O₃ detectors | Checks run | Significant independent evidence | Ground monitors (OpenAQ/CPCB) or more flags; at least one detector check consistent |
| Gas-infrastructure context | OSM (when Overpass is up), GPPD plants | Reliable infrastructure geometry | An authoritative open dataset; never invented |
| ECOSTRESS | CMR discovery connector | Pixel display | `NASA_EARTHDATA_TOKEN` + a download/render path |

## 3. Missing modules

| Module | Reason | Acceptance criteria |
|---|---|---|
| District boundary geometries | Not integrated this phase (names only) | Polygons from a reputable source (e.g. geoBoundaries ADM2, CC BY 4.0) with a documented boundary disclaimer; district point-in-polygon |
| Authentication | Out of scope for a local research tool | Required before any network exposure |
| Custom live date range | Excluded by design (live-only) | — |

## 4. Broken modules

None known. The final regression results are in `docs/TEST_RESULTS.md`.

## 5–8. Limitations and external dependencies

See:
- `docs/KNOWN_LIMITATIONS.md` (scientific, ML, data);
- `docs/GROUND_TRUTH_INTEGRATION.md` (keys: `OPENAQ_API_KEY`, `DATA_GOV_IN_API_KEY`, `NASA_EARTHDATA_TOKEN`, `MAPILLARY_TOKEN`).

The project also depends on Earth Engine (account) and the Cesium ion token.

## 9. Implementation plan for the next phase (in order)

1. Add OpenAQ/CPCB keys, run the connectors, and add surface-monitor evidence to NO₂/SO₂/CO/O₃ verification and validation.
2. Build a 2026 methane evaluation set (S5P features + Carbon Mapper/EMIT labels), giving a second unseen period.
3. Recalibrate the NO₂ baseline once enough OFFL data from processor 03.00 has accumulated. Treat SO₂ by processor era.
4. Integrate district polygons (geoBoundaries ADM2).
5. Add authentication if the system will ever be exposed beyond localhost.

## 10. Acceptance status of the user's development-complete checklist

| Criterion | Status |
|---|---|
| All existing modules functional | TESTED (`docs/TEST_RESULTS.md`) |
| Seven pollutant pipelines work | TESTED |
| Historical and live separated | TESTED |
| Data provenance traceable | IMPLEMENTED (`docs/DATASET_PROVENANCE.md`) |
| Reproducible methane training pipeline | TESTED (seeded refit identical; artifact hashes) |
| Spatially and temporally defensible ML validation | TESTED |
| Model registry and versioning | TESTED |
| Ground-truth connectors | IMPLEMENTED + TESTED with real data (OpenAQ, CPCB connected 2026-11-18) |
| Independent scientific validation documented | DONE; 2 of 6 detectors supported, 4 inconclusive |
| All justified detector approaches evaluated | DONE |
| Evidence verification | TESTED |
| Live investigations end to end | TESTED |
| Model monitoring | TESTED |
| Automated jobs reliable | TESTED (audit trail, failure recording) |
| Frontend and backend integrated | TESTED |
| Required tests pass | see `docs/TEST_RESULTS.md` |
| Security and database integrity | TESTED |
| Documentation complete | DONE |
| Known limitations documented | DONE |

**Not 100% complete:** surface monitors exist for recent days only. Satellite-vs-surface agreement is weak for NO₂ and absent for SO₂/CO/O₃, and four detectors plus the methane model are not scientifically validated.
