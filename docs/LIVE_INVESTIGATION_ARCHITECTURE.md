# GasGuard AI — Live Investigation Architecture (audit + design)

Audit date: 2026-11-12. Every provider statement below was checked against the live endpoint from this machine on that date, not assumed.

## 1. What already works

| Area | State |
| --- | --- |
| Historical Sentinel-5P archive | 72,405 monthly 0.25° XCH4 cell-months (Jan 2024 – Dec 2025) in `external_observation`, retrieved from Google Earth Engine with provenance |
| Carbon Mapper / CAMS / EMIT archive | 828 plumes, 23,040 CAMS context cells, 5 EMIT plume complexes (all 2024–2025) |
| ML model | `s5p_ch4_iforest v1.0.0` — RobustScaler + IsolationForest, 10 features, trained on 2024, evaluated on 2025, persisted joblib + registry row; no labels, no invented accuracy |
| Investigations | `investigation` / `anomaly_finding` / `evidence_observation` tables (94 stored, real and demo separated by `is_demo` / `evidence_mode`) |
| Globe | Cesium with Esri World Imagery, Cesium World Terrain, OSM Buildings, Google Photoreal (ion token configured), AOI tools (state / GA / point / polygon draw), search |
| Reports | ReportLab PDFs per investigation |

## 2. What is missing (before this change)

- **No live path at all.** `create_investigation` only reads the stored 2024–2025 archive and rejects periods outside it. Nothing is fetched at investigation time, so every "result" is historical.
- No observation-time vs. retrieval-time vs. investigation-time distinction; no LIVE / DELAYED / HISTORICAL labelling; no "LIVE DATA UNAVAILABLE" state.
- No provider adapter abstraction; ingestion functions are bulk-sync jobs hard-wired to 2024–2025.
- No wind / meteorology, no infrastructure geometry near a finding.
- 3D view is a floating Three.js panel (`AnomalyAnalysis` / `AnomalyVolume`) on a black background, not anchored to terrain.
- Retraining overwrites `v1.0.0` in place (no controlled versioning).
- No automated backend/API tests.

## 3. Providers that genuinely supply new observations (verified 2026-11-12)

| Provider | Access | Latest data seen | Latency | Spatial res. | Temporal res. | Auth | Rate limits / licence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Sentinel-5P TROPOMI CH4** (`COPERNICUS/S5P/OFFL/L3_CH4` via Earth Engine) | ✅ live query per investigation | overpass **2026-11-08 02:39 UTC** | ~3–5 days (OFFL product; there is no NRTI CH4 product) | native 5.5×7 km, L3 0.01°; scored on the same 27.75 km grid as training | ~daily overpass, cloud/albedo-limited | EE OAuth (configured) | EE quota (concurrent requests); Copernicus open licence |
| **Carbon Mapper** plume catalogue | ✅ live query | India plume **2026-10-13** (92 India-bbox plumes since Jun 2026) | days–weeks after acquisition | ~30–60 m | tasked acquisitions only | public read API | public terms; no published rate limit header |
| **Open-Meteo** (NWP best-match analysis) | ✅ live query | current hour | ~hourly | ~2–11 km model grid | hourly | none | free non-commercial, 10k calls/day |
| **NOAA AviationWeather METAR** | ✅ live query | current (e.g. Rajkot VAHS 10:00 UTC) | minutes | point stations | 30–60 min | none | public; measured station wind |

## 4. Providers that are delayed, sparse or periodic — not real time

| Provider | Finding |
| --- | --- |
| **NASA EMIT** (EMITL2BCH4PLM via CMR) | Search works live, but the newest India plume granule is **2024-10-17**. Targeted, not continuous. Reported as DELAYED/SPARSE with its real date; never used as a live detection unless a granule falls in the observation window. |
| **CAMS** greenhouse-gas inversion (ADS) | Queue-based API (minutes–hours per request) and the inversion lags by months. Not queried per investigation; latest stored month (2025-12) is shown as HISTORICAL model context, never as an observation. |
| **OSM Overpass** (pipelines, industrial sites) | Public servers were at capacity / timing out during the audit. Queried with mirror fallback and a 7-day cache; when it fails the UI says "infrastructure context unavailable" rather than showing nothing silently. Crowd-sourced, context only. |
| **PNGRB** | Monthly publications, state/GA level, no coordinates — context only. |
| **MethaneSAT** | Access pending; no integration claimed. |

## 5. Separation of historical training and live inference

```
PIPELINE A — HISTORICAL (unchanged, read-only for live code)
  external_observation (2024–2025) ──► train_model(version) ──► model_registry + joblib
                                   └─► seasonal baseline per grid cell & calendar month

PIPELINE B — LIVE (new tables only)
  select AOI ─► provider adapters (fetch now) ─► live_provider_request (log, cache)
             ─► live_observation (obs window, latest overpass, retrieval time)
             ─► same preprocessing + persisted model (no refit) ─► live_investigation
             ─► live_investigation_evidence (wind, plumes, infrastructure, EMIT, CAMS)
```

- Live code never writes to `external_observation`, `investigation`, `anomaly_finding` or `model_registry`. A SHA-256 fingerprint of the historical training rows is exposed at `/api/live/integrity` and checked by tests before/after live runs.
- Training reads only `external_observation` (Pipeline A); live rows cannot leak into training.
- Retraining is explicit (`POST /api/ml/train` with a new version), refuses to overwrite an existing version and does not activate the new model unless asked.
- If a live provider fails, the investigation is stored as `LIVE_DATA_UNAVAILABLE` with the error and the newest known observation date — historical rows are never substituted.

**Live preprocessing (identical to training):** a 30-day median composite ending at the newest overpass (training used monthly median composites), sampled at 27.75 km; physical range 1500–2500 ppb; `quality_limited` if uncertainty > 20 ppb or AOD > 0.3; `spatial_deviation_ppb` = value − India-wide median of the same window; `temporal_z` from the previous three available 30-day windows (fetched live, like the training `shift(1).rolling(3)` over available months); `month_sin/cos`; training-period medians for imputation; the persisted scaler and IsolationForest; percentiles from the training score CDF. Deviation is also reported against the Pipeline A seasonal baseline (same cell, same calendar month, 2024–2025 mean).

**Is the Isolation Forest appropriate for live inference?** Yes as a *screening* step on 30-day composites, because that matches its training distribution. It is **not** appropriate on single overpasses (different noise), so single-overpass values are shown as context only. The KS drift between 2024 and 2025 (0.25) shows percentiles are not stable physical thresholds; each live investigation reports its own score distribution against training.

## 6. Ground-anchored 3D visualisation

- Cesium only (no separate Three.js scene): Esri World Imagery + Cesium World Terrain + Cesium OSM Buildings.
- Camera flies to the finding's real coordinates.
- Observed footprint: the actual 27.75 km scored cell drawn as a ground-clamped rectangle; all AOI cells as a ground concentration overlay with a ppb legend.
- Source: a Carbon Mapper / EMIT detection coordinate when one exists inside the cell and time window (labelled "independent detection"); otherwise the cell is the **potential source region** and the emission origin at its centroid is labelled **ILLUSTRATIVE**.
- Plume: Cesium `ParticleSystem` whose model matrix is built from the terrain height sampled at the origin (`sampleTerrainMostDetailed`), so it starts on the ground and follows elevation. Intensity scales with severity. Drift is applied only when wind at the overpass hour is available; otherwise the plume is vertical and the panel states the limitation.
- Measured vs. illustrative values are labelled separately; no emission rate, pressure, height or velocity is invented.
