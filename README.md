# GasGuard AI — India Gas Infrastructure Intelligence

### ▶ Live app: **[gasguard-ai-7hpc.onrender.com](https://gasguard-ai-7hpc.onrender.com)**

> Hosted on Render's free plan. After 15 minutes without visitors the app sleeps, so the first visit can take
> about a minute to load while it wakes up and reloads its database.

A one-day advanced MVP for exploring India's city gas distribution (CGD) and national gas pipeline (NGPL) evidence base, plus a multi-infrastructure investigation workspace backed by real Sentinel-5P methane observations and an unsupervised anomaly model. PNGRB figures are parsed from published data-bank documents and retain their source document and page; satellite records retain their provider, dataset, raw response and retrieval time. Nothing is estimated, imputed or reconciled away.

> This is a descriptive infrastructure intelligence and environmental-evidence tool. It is **not** an accident prediction, leak detection, integrity or safety system, and it does not model or draw underground pipeline routes. Model output is a **statistical atmospheric methane anomaly**, never a confirmed leak.

## Live investigation (Pipeline B)

`/live` investigates any state, GA, place name, coordinates or drawn rectangle with the **newest available observations**, fetched at request time. Full audit and design: [docs/LIVE_INVESTIGATION_ARCHITECTURE.md](docs/LIVE_INVESTIGATION_ARCHITECTURE.md).

Workflow: select location → fetch latest data (Sentinel-5P OFFL CH4 via Earth Engine) → validate freshness/coverage → identical training preprocessing (30-day median composite on the 27.75 km training grid, prior windows for temporal features, India-wide window median) → persisted `s5p_ch4_iforest` (never refitted) → detect (≤5th score percentile with positive deviation) → correlate (Carbon Mapper, NASA EMIT, Open-Meteo wind at the overpass hour, METAR measured wind, OSM infrastructure, stored CAMS as HISTORICAL context) → store → visualise on Cesium → explain.

| Label | Meaning |
| --- | --- |
| `LIVE` | Retrieved for this investigation; newest observation ≤ 7 days old (TROPOMI CH4 has ~3–5 day latency) |
| `DELAYED` | Retrieved for this investigation; newest observation older than 7 days |
| `HISTORICAL` | Stored 2024–2025 archive (Pipeline A): training, baselines, comparison only |
| `UNAVAILABLE` | Provider failed — shown as **LIVE DATA UNAVAILABLE**; historical data are never substituted |

- Storage is separate: `live_investigation`, `live_observation`, `live_investigation_evidence`, `live_provider`, `live_provider_request`, `live_provider_cache`; the view `historical_training_observation` exposes Pipeline A. Live code never writes to `external_observation`, `investigation`, `anomaly_finding` or `model_registry`.
- Every investigation stores investigation time, observation time (newest valid overpass), observation window, provider retrieval time (a cache hit keeps the original retrieval time), coverage, model version/score/percentile, methane, seasonal baseline, deviation, evidence quality and missing data.
- 3D: Esri World Imagery + Cesium World Terrain + OSM Buildings. The observed 27.75 km cell is draped on terrain; the illustrative plume is a Cesium `ParticleSystem` whose origin is the terrain height sampled at the source. The origin is a Carbon Mapper detection coordinate when one lies in the cell; otherwise it is the cell centroid labelled **ILLUSTRATIVE ORIGIN**. Drift is applied only when wind for the overpass hour exists.
- Retraining is controlled: `POST /api/ml/train?version=v1.0.1&activate=false` writes a new immutable version; `POST /api/ml/models/{id}/activate` switches.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/live/providers` | Provider audit (latency, resolution, auth, limits, licence) and last request status |
| `POST /api/live/investigations` | Run a live investigation: `{"location": {"kind": "state", "state": "Gujarat"}, "refresh": false}` (kinds: state, ga, point, bbox, polygon) |
| `GET /api/live/investigations[/{id}]` | Stored live investigations, with provider request log |
| `POST /api/live/investigations/{id}/refresh` | Bypass the cache; new linked investigation |
| `GET /api/live/geocode?q=` | Place search (OSM Nominatim) |
| `GET /api/live/integrity` | SHA-256 fingerprint of the historical training data |
| `POST /api/live/providers/{code}/block` | Outage simulation, only with `GASGUARD_TEST_MODE=1` (or set `GASGUARD_BLOCK_PROVIDERS`) |

Tests: `cd backend && python -m pytest tests -v` (calls the real providers) and `node qa-live.mjs` (headless Chrome on 9223; screenshots in `qa-live/`).

## Investigation workspace

The primary navigation follows the investigation workflow:

| Route | Module | What it shows |
| --- | --- | --- |
| `/` | Explore | Level 1 workspace: full-height interactive Cesium globe with GIS toolbar, state/GA/point/draw AOI, real search, evidence layers, 2024–2025 timeline and investigation entry; a completed run opens the visual result workspace in place |
| `/overview` | Overview | Entry point, evidence-base summary, six infrastructure categories, recent investigations |
| `/investigate` | Investigate | Infrastructure category, gas, location (state, GA or map point), availability check and evidence mode |
| `/analysis` | Analysis | Stored investigations with real/demonstration filters and text search |
| `/analysis/:id` | Investigation detail | Level 2: embedded real-data visual gallery (concentration, anomaly, false colour, plume evidence), satellite model inference, per-finding anomaly evidence, scored grid cells, availability and map reference; **Open 3D analysis** renders the volumetric atmospheric view |
| `/reports` | Reports | Server-generated PDF reports and investigations awaiting one |
| `/sources` | Data Sources | Live provider access, ingestion history, model metrics, real datasets, demonstration pack and planned integrations |

The previous infrastructure-context modules keep their URLs and remain under the **Infrastructure context** menu:

| Route | Module | What it shows |
| --- | --- | --- |
| `/national` | National Overview | National PNG/CNG/inch-km KPIs, growth series, state leaders, NGPL ledger summary, reconciliation health |
| `/gis` | India GIS Explorer | State/UT choropleth of reported CGD and NGPL totals, state detail panel, GA coverage table, metric definitions |
| `/ngpl` | NGPL Register | 37 pipelines across operational, partially commissioned and under-construction sections; filters, sort, CSV export, per-pipeline source page |
| `/cgd` | CGD Intelligence | 309 GAs for the latest month; period/state/entity filters, search, sort, pagination, CSV export, 30-month GA drawer |
| `/analytics` | Infrastructure Analytics | Growth series, national snapshot, state additions, entity delivery, GA target scatter, NGPL utilisation |
| `/data` | Data Observatory | Source registry, validation/reconciliation log, extraction runs, known gaps, and the preserved 175 km NGPL discrepancy |
| `/ml` | ML Research Lab | Experimental straight-line baseline on monthly PNG additions, six-month holdout; clearly labelled and excluded from operational KPIs |

### Globe tools

The Explore globe carries a vertical GIS toolbar on its left edge:

| Tool | Behaviour |
| --- | --- |
| Select | Default mode: click a scored grid cell or evidence feature to inspect it |
| Measure distance | Click two points; the line is sampled along the WGS84 ellipsoid and labelled with geodesic surface distance |
| Measure area | Click three or more vertices and right-click to finish; the outline is geodesic and the area is spherical (Chamberlain–Duquette excess, R = 6,371.0088 km) |
| Coordinate inspector | Live WGS84 cursor readout; click to pin, copy the pinned coordinate, type latitude/longitude and fly to it |
| Clear | Removes measurement graphics, the pinned marker, the current measurement and the active feature selection |

Measurements are display-only and never become an investigation AOI. AOI drawing remains separate: choose State, GA, Point or Draw, then use the AOI panel. A drawn polygon needs at least three vertices and is completed with right-click; Esc cancels. The measurement and coordinate panels state their own assumptions, and the inspector never labels a coordinate as a verified asset location.

Search and fly-to is available in the main top bar: results are restricted to verified PNGRB states, GAs and pipelines, plus a validated `lat, lon` or `lon, lat` coordinate pair. Press Enter to fly to the first result.

### Visual investigation outputs

Selecting an AOI and running an investigation opens a visual workspace over the globe; the same gallery is embedded in `/analysis/:id`. The flow is **location → investigation → visual anomaly maps → click an anomaly → live 3D field → assessment**.

| Output | Source | Labelling |
| --- | --- | --- |
| Methane concentration map | Real stored Sentinel-5P XCH4 cell values; colour scale stretches the 5th–95th percentile | `REAL OBSERVATIONS`, `0.25° sampling grid` |
| Methane anomaly map | Isolation Forest positive-anomaly bands; flagged cells highlighted, all other cells still shown | `MODEL-FLAGGED`, `statistical anomaly ≠ leak` |
| Methane Enhancement — False Colour | Interpolated surface between real cell values | `INTERPOLATED`, `derived from real XCH4 values · not thermal imagery` |
| Independent plume evidence | Carbon Mapper / NASA EMIT detections attached to findings | `ATMOSPHERIC DETECTION`, no fabricated plume polygon |
| Interactive 3D anomaly field | Real cell values mapped to an illustrative vertical column and soft volumetric haze | `VERTICAL EXTENT — ILLUSTRATIVE`, column-average caveat in the viewport |
| Evidence image gallery | Enlarged figures with colour bars, scale bars and click-to-inspect | every figure keeps its provenance badge |

Rules applied by the visual layer:

- Colour is computed from stored methane values, never from temperature or a thermal sensor. The words "thermal satellite image" and any heat-signature claim are absent by design.
- Grid cells are drawn as their real 0.25° footprints. Soft haze between cells is explicitly labelled as smoothing, and no continuous plume polygon or emission boundary is inferred from scattered cells.
- The 3D vertical axis is illustrative only. Satellites measure a column-average enhancement; the view never claims a plume height, vertical profile or underground source depth.
- Demo investigations render their own synthetic values behind a `demonstration data` badge and are never mixed with real cells.
- Assessment statuses are `ANOMALY DETECTED` (amber), `NO ANOMALY DETECTED` (blue, never green or "safe"), `INSUFFICIENT EVIDENCE` (neutral), plus an `INDEPENDENT EVIDENCE AVAILABLE` block when a plume detection is attached.


### Evidence and demonstration policy

- **Real evidence only** is the default. For methane investigations on natural gas, sewer, biogas and landfill infrastructure, the backend retrieves stored Sentinel-5P monthly methane observations and scores them with the active unsupervised model. For gases or categories without a compatible real dataset (for example LPG/propane), the investigation is stored as an **evidence gap** with zero findings.
- **Demonstration** generates a deterministic synthetic scenario per infrastructure category. Demonstration records carry `is_demo = 1`, are excluded from real evidence and model training, and never replace a missing real reading.
- A demonstration reading is shown only with an explicit synthetic label. It is not a sensor measurement, satellite detection or leak.
- Location basis is always recorded: verified state/GA selections use the state boundary for evidence, while map clicks and lat/lon inputs use a 60 km radius and are marked **user-selected and unverified**. GA polygons, city boundaries, asset coordinates and pipeline routes are never invented.
- Model findings are **statistical atmospheric methane anomalies**. They are not leak probabilities and are not validated against labelled leaks. Only low-score cells with a positive deviation from the monthly spatial median become findings; negative statistical outliers are retained as observations but are not treated as emission signals.
- Detection confidence is qualitative. It rises only when an independent Carbon Mapper plume is detected within 50 km and ±30 days; it is never a probability. Hazard severity is an anomaly-percentile band, not a certified safety limit. Investigation priority is not assigned automatically.
- Reports are generated by ReportLab on the API, stored per investigation under `data/reports/`, and include model metadata, metrics and data-quality caveats. Demonstration reports are watermarked **DEMONSTRATION DATA**.

## Real data and machine-learning pipeline

The ML path is a real retrieval → validation → preprocessing → feature engineering → unsupervised training → evaluation → persisted inference pipeline. Demonstration rows are never used at any stage.

### Retrieved datasets

| Provider | Dataset | Coverage | Stored records | Access |
| --- | --- | --- | --- | --- |
| Google Earth Engine | `COPERNICUS/S5P/OFFL/L3_CH4`, monthly 0.25° India composite | Jan 2024 – Dec 2025 | 72,405 observations, 4,088 grid cells, 24 months | Verified OAuth; server-side |
| Carbon Mapper | Public methane plume catalogue (`/api/v1/catalog/plume-csv`) | 2024–2025, India bounding box | 828 plume records (677 with emission estimates), 24 months | Public read API |
| CAMS / ADS | `cams-global-greenhouse-gas-inversion`, mean column methane | Jan 2024 – Dec 2025 | 23,040 observations, 960 grid cells, 24 months | Key verified; model context only |
| NASA Earthdata | EMIT L2B CH4 plume (`EMITL2BCH4PLM`) and enhancement (`EMITL2BCH4ENH`) | India · targeted 2024–2025 overpasses | 16 plume + 3,092 enhancement granules indexed; **5 plume complexes inside India stored** | Bearer token verified against protected EMIT granule |
| MethaneSAT | — | — | 0 | Access pending |
| PNGRB | CGD and NGPL records | Mar 2024 – Aug 2026 | Context only | Local published documents |

Raw provider responses are retained per run under `backend/data/external/raw/`; ingestion metadata is stored in `ingestion_run`, and observations in `external_observation` with provider, dataset, coordinates, value, unit, uncertainty, quality flag, external ID and retrieval timestamp. Duplicate `(provider, dataset, external_id)` rows are upserted, never multiplied.

### Preprocessing and features

- Sentinel-5P monthly composites are sampled in Earth Engine and downloaded as CSV; `.geo` coordinates are parsed and grid cells are normalised.
- Physically implausible XCH4 values outside 1500–2500 ppb are excluded; duplicate grid-cell/month rows are removed; missing uncertainty, aerosol optical depth and aerosol height are median-imputed from the **training period only**.
- Features (10): `xch4_ppb`, `uncertainty_ppb`, `aod`, `aerosol_height_m`, `spatial_deviation_ppb`, `temporal_z`, `quality_limited`, `aerosol_missing`, `month_sin`, `month_cos`.
- Temporal features use only prior months (`shift(1).rolling(3)`); no future observation contributes to a past feature.
- Time-based split: **train 2024** (28,049 rows, 4,029 cells), **test 2025** (35,846 rows, 4,080 cells). Train and test never share an observation.
- `RobustScaler` and `IsolationForest(n_estimators=250, max_samples=8192, contamination="auto", random_state=42)` are persisted together with the training score distribution.

### Primary model: supervised plume classifier (since 2026-11-13)

The primary model is the supervised **XGBoost `s5p_ch4_plume_xgb` v2.0.1**, compared against Random Forest `s5p_ch4_plume_rf` v2.0.1.

- **Task:** METHANE PLUME DETECTED / NO VERIFIED PLUME DETECTED for each Sentinel-5P cell and window.
- **Labels:** verified Carbon Mapper and NASA EMIT plume detections; EMIT scenes without a reported plume serve as negatives.
- **Not a leak classifier.** There are no pipeline-leak labels.

Measured on the independent 2025-H2 test set:

| XGBoost v2.0.1 | Value |
|---|---|
| ROC-AUC | 0.63 |
| Precision | 4.3% |
| Recall | 31% |
| Base rate | 3.0% |

The model is **experimental**: it is below the promotion criteria declared before training. Full dataset, protocol, comparison, versioning, rollback and limitations are in [docs/SUPERVISED_ML.md](docs/SUPERVISED_ML.md). The Isolation Forest below is now the supplementary anomaly detector, and the text below describes it.

### Reference detections and benchmarking (Phase 3)

GasGuard ingests the SRON weekly TROPOMI plume maps and the CAMS Methane Hotspot Explorer into separate `reference_*` tables, idempotently and with provenance. The two sources publish the same detections, so they are de-duplicated into events. The existing models are benchmarked against these events, and the events appear on the Explore globe as the layer "TROPOMI reference plumes".

These detections share GasGuard's Sentinel-5P input, so agreement with them is not independent validation. Details: [docs/PHASE3_REFERENCE_DATA.md](docs/PHASE3_REFERENCE_DATA.md).

Re-run the pipeline:

```bash
python -c "from app.reference_detections import ingest_all; print(ingest_all())"
```

```bash
python -c "from app.reference_benchmark import run_all; run_all()"
```

Run both commands from `backend/`.

### Supplementary model: Isolation Forest, evaluation and persistence

- Registered as `s5p_ch4_iforest` version `v1.0.0`, pipeline `satellite_methane`.
- Artifact: `backend/data/models/s5p_ch4_iforest_v1.0.0.joblib`; metadata: `..._v1.0.0.json`; registry row: `model_registry`. Inference loads the artifact without retraining.
- The JSON metadata records name, version, pipeline, algorithm, dataset, training/test periods, creation time, train/test rows and cells, features, parameters, metrics, score distribution, training medians and limitations.
- **No labelled leak dataset exists.** No accuracy, precision, recall, F1 or leak probability is reported. Evaluation reports score distributions: training quantiles, fixed-threshold anomaly rates on 2025 (q0.5 = 0.9485%, q1 = 1.8384%, q5 = 6.6814%), KS distance between 2024 and 2025 score distributions (0.2497), monthly test summaries and permutation score sensitivity.
- The KS value indicates distribution drift between years (including monsoon-driven retrieval quality and coverage changes); it is not an accuracy metric.
- Inference assigns score percentiles from the training score CDF. Bands: ≤1st percentile = elevated positive anomaly; ≤5th = positive anomaly below elevated band; negative-deviation low outliers are explicitly labelled as not emission signals.
- Each investigation stores its model ID and inference metadata (in-sample vs out-of-sample, area basis, period), and each scored observation stores score, percentile and band. Carbon Mapper corroboration within 50 km and ±30 days is attached to findings as independent atmospheric evidence, never as pipeline ground truth.

### Interpreting model output

Atmospheric column methane is influenced by wetlands, agriculture, waste, industry, transport and retrieval quality. A 0.25° monthly cell cannot identify a specific buried pipeline or distinguish a leak from other methane sources. A finding means “this cell-month is statistically unusual and enhanced relative to its monthly spatial context”; field verification with calibrated instruments is required before any safety conclusion. Absence of an anomaly is not a clearance.

## Evidence base

- 30 PNGRB Monthly CGD Progress Reports (March 2024 – August 2026): **9,211 GA-month records**
- 1 NGPL MIS register (August 2026, as-on June 2026): **37 pipelines** — 22 operational, 9 partially commissioned, 6 under construction
- 1 June 2026 NGPL Network report retained as a cross-document reference
- 1 geoBoundaries India ADM1 boundary file (CC BY 2.5 IN, generalised; not survey-accurate)
- 41 validation checks: 33 recorded discrepancies and 8 matches — all retained, none adjusted

### Known source discrepancies (not resolved)

- **175 km NGPL length gap.** The August 2026 MIS header reports 34,978 km authorised (33,202 km common carrier + 997 km tie-in + 779 km dedicated). The June 2026 Network report states 34,803 km. Both figures are stored; the difference is not allocated to any pipeline.
- **CGD inch-km totals.** In every report the parsed GA row sum differs from the printed national total by 1–9 inch-km (under 0.004%). Printed totals feed national KPIs; row sums feed GA-level views. The gap is displayed in the Data Observatory.
- **Unavailable values.** A dash in a source is stored as unavailable, never zero. Missing targets are shown as "no target".

## Architecture

```
backend/
  app/main.py            FastAPI API (raw sqlite3, no ORM)
  app/config.py          Server-side configuration and credential lookup
  app/providers.py       Provider registry, external observations, model registry, predictions
  app/ingestion.py       Sentinel-5P, Carbon Mapper, CAMS and NASA retrieval and normalisation
  app/ml_satellite.py    Preprocessing, feature engineering, training, evaluation and inference
  app/investigations.py  Investigation schema, availability, real/demo evidence and ReportLab PDF
  app/db.py              SQLite connection helpers
  scripts/sync_providers.py Provider access checks and 2024–2025 synchronisation
  scripts/parse_cgd.py   PDF word-position extraction for 30 CGD reports
  scripts/parse_ngpl.py  NGPL register + cross-document checks
  scripts/prepare_geo.py Normalise geoBoundaries ADM1 to app GeoJSON
  scripts/build_db.py    Schema, provenance chain and validation log
  data/gasguard.db       Built SQLite database
  data/raw/              PNGRB PDFs and boundary download
  data/external/raw/     Preserved provider responses per ingestion run (git-ignored)
  data/external/processed/ Cleaned per-provider extracts (git-ignored)
  data/models/           Persisted model artifact and JSON metadata (joblib git-ignored)
  data/reports/          Generated investigation PDFs
frontend/
  src/pages/             Overview, Investigate, Analysis, Reports, Sources and context modules
  src/components/        Shell, CesiumGlobe (GIS toolbar, AOI, measurement, coordinate inspector), AnomalyAnalysis (Three.js), investigation map, badges, drawers
  src/api.ts             Typed fetch hooks against /api
  vite.config.ts         Dev proxy /api -> 127.0.0.1:8001
```

PNGRB provenance chain: `source_document` → `extraction_run` → fact tables (`ga`, `cgd_monthly`, `pipeline`, `national_stat`) → `validation_result`.

Real-data provenance chain: `data_provider` → `ingestion_run` → `external_observation` → `model_registry` → `model_prediction`. Each external observation retains its provider, dataset, retrieval timestamp, external ID, coordinates and unit; each prediction retains its model name and version.

The investigation layer is additive. `init_investigation_schema()` creates `investigation`, `evidence_observation`, `anomaly_finding` and `generated_report` tables if they do not exist; existing CGD/NGPL tables are untouched. Every investigation stores `evidence_mode` and every observation/finding stores `is_demo` so synthetic and real records can never be merged silently.

## Run the app

Prerequisites: Python 3.11+ (tested on 3.13), Node.js 18+ (tested on 24), npm.

### 0. Server-side configuration

Copy the template and fill in only the providers you can access:

```bash
cd backend
cp .env.example .env
```

- Google Earth Engine uses the credential store created by `earthengine authenticate`; set `GEE_PROJECT` in `.env`.
- NASA Earthdata expects a bearer token in `NASA_EARTHDATA_TOKEN`, not an account password.
- CAMS uses the ADS URL and key from `backend/.secrets/cdsapirc` or `~/.cdsapirc`.
- Carbon Mapper's catalogue is a public read API; no token is required.
- `.env`, `.env.*` (except `.env.example`), `backend/.secrets/`, downloaded provider data and model artifacts are git-ignored.

All credentials are read by the backend only. `/api/providers` reports a configured/not-configured boolean, never a token, and credentials are never sent to the frontend or written into PDF reports.

### 1. Backend API (port 8001)

Port 8000 is intentionally avoided because it is used by an unrelated local service.

```bash
cd backend
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

Health check: <http://127.0.0.1:8001/api/health>

The database is already built at `backend/data/gasguard.db`. `requirements.txt` includes ReportLab for server-side PDF reports plus the Earth Engine, CAMS, pandas and scikit-learn dependencies used by ingestion and the methane model. The CGD/NGPL endpoints only read; the investigation and provider endpoints write new rows in additive tables. The trained model is loaded from `backend/data/models/` at inference time and is not retrained on startup.

### 2. Frontend (port 5173)

In a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open <http://127.0.0.1:5173> (pinned to IPv4 loopback; on this machine `localhost` resolves to `::1`, where another project's dev server can answer). Vite proxies `/api` to `http://127.0.0.1:8001`.

The globe uses the CesiumJS build shipped with the frontend and the bundled Natural Earth II imagery at `/cesium`; no Cesium ion token is configured. The 3D anomaly view is built with Three.js from stored S5P cell observations. Its vertical columns are an **illustrative** height encoding — satellite XCH4 is a column-average measurement, not a vertical profile or an underground source depth — and the UI states this in the legend and inspector.

### One-click launcher (Windows)

`start-gasguard.ps1` starts the existing backend and frontend, waits for both health checks and opens <http://127.0.0.1:5173>. It reuses a service that is already responding instead of starting a duplicate, and it never installs packages, rebuilds the database or retrains the model.

```powershell
cd D:\gas_gaurd_qoder
powershell -File .\start-gasguard.ps1
```

If your execution policy blocks unsigned scripts, launch it from an already-permitted PowerShell session or right-click the file and choose **Run with PowerShell**. The script prints the stop command when it finishes:

```powershell
Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 8001,5173 -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
```

### Production build check

```bash
cd frontend
npm run build
```

### 3. External data and model (optional)

The shipped database already contains the 2024–2025 Sentinel-5P, Carbon Mapper and CAMS retrievals and the trained model. To refresh them, from `backend/`:

```bash
python scripts/sync_providers.py --provider s5p  --start 2024-01 --end 2025-12
python scripts/sync_providers.py --provider cm   --start 2024-01-01 --end 2025-12-31
python scripts/sync_providers.py --provider cams --start 2024-01 --end 2025-12
python scripts/sync_providers.py --provider nasa
python -c "from app.ml_satellite import train_model; print(train_model())"
```

The same actions are available from the Data Sources page (`Verify access`, `Sync 2024–2025`) and through `POST /api/providers/{code}/sync` and `POST /api/ml/train`. Synchronisation upserts on `(provider, dataset, external_id)`, so repeating a run does not duplicate observations. Training refuses to run without the two calendar years of real observations and writes a new versioned artifact plus registry metadata; inference always uses the persisted artifact.

## Rebuild the data (optional)

Source PDFs are under `backend/data/raw/`. From `backend/`, run in this order:

```bash
python scripts/parse_ngpl.py
python scripts/parse_cgd.py
python scripts/prepare_geo.py
python scripts/build_db.py
```

`prepare_geo.py` expects `data/geo/india_states_geoboundaries.geojson`; the repository includes the downloaded source file. Rebuilding overwrites `data/gasguard.db` and the processed JSON extracts.

`build_db.py` recreates the database, so external observations, investigations, reports and the model registry are removed. Run it before provider sync and training, or re-run the sync and training commands afterwards. Raw provider responses and the model artifact remain on disk.

## Security and credentials

- Credentials live only in `backend/.env`, `backend/.secrets/` or the provider's own store (`~/.config/earthengine/`, `~/.cdsapirc`). They are never compiled into the frontend bundle, returned by an API, logged in full or embedded in a PDF.
- `.gitignore` excludes `.env`, `.env.*` (except `.env.example`), `backend/.secrets/`, downloaded provider data, model binaries and generated reports. `.env.example` documents variable names with empty values.
- `/api/providers` and `/api/ml/status` return access state and whether a credential is configured, never the value.
- The NASA Earthdata bearer token is stored in `backend/.secrets/nasa_earthdata_token.txt` (or `NASA_EARTHDATA_TOKEN` in `backend/.env`) and is verified against a protected EMIT granule. A token pasted into chat must be treated as compromised. To rotate it:
  1. Sign in at Earthdata Login, open the profile's token page and delete the exposed token.
  2. Generate a replacement token and write it to `backend/.secrets/nasa_earthdata_token.txt` (or set `NASA_EARTHDATA_TOKEN`); do not paste it into chat, source files or the frontend.
  3. Restart the backend so the token is re-read.
  4. Call `POST /api/providers/nasa_earthdata/verify` and confirm the response reports verified access. The API returns status only, never the token.
  5. If verification fails, leave the provider shown as unavailable; do not fabricate a credential or claim the integration works.
- If a credential has ever been shared in chat, a screenshot, a commit or a terminal transcript, regenerate it at the provider before continuing.

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Service and database status |
| `GET /api/meta` | Coverage, periods, source documents, ML availability |
| `GET /api/overview` | National KPIs, growth series, leaders, NGPL composition |
| `GET /api/states` | State/UT aggregates for map and tables |
| `GET /api/states/{state}` | State detail: totals, series, GAs, pipelines |
| `GET /api/cgd` | GA-month records with period, state, entity, search, sort, pagination |
| `GET /api/cgd/{ga_id}` | One GA with full history and source reports |
| `GET /api/pipelines` | Pipeline register with filters and sort |
| `GET /api/pipelines/{section}/{sno}` | One pipeline row plus source document |
| `GET /api/analytics` | Descriptive growth, delivery, utilisation series |
| `GET /api/documents` | Source registry, validation log, extraction runs |
| `GET /api/ml/trend` | Experimental straight-line holdout metrics and forecast (separate from the methane model) |
| `GET /api/ml/status` | Persisted methane model metadata, metrics, training periods and label availability |
| `POST /api/ml/train` | Retrain the methane pipeline on real observations and register a new artifact |
| `GET /api/providers` | Provider access states, observation counts, periods, model registry, bounds, recent runs and jobs; credential booleans only |
| `POST /api/providers/{code}/verify` | Check access for `earth_engine`, `carbon_mapper`, `nasa_earthdata`, `cams`, `methanesat` or `pngrb` |
| `POST /api/providers/{code}/sync` | Background synchronisation for one provider with `start` / `end` |
| `GET /api/providers/jobs/{key}` | State and result of a background sync or training job |
| `GET /api/observations` | External observations filtered by source, period and bounding box, with provenance |
| `GET /api/search` | States, GAs and pipelines for the global search |
| `GET /api/geo` | Normalised India ADM1 GeoJSON |
| `GET /api/infrastructure/types` | Six infrastructure categories, gases, units and evidence modules |
| `GET /api/infrastructure/locations` | Verified states with centroids and, with `?state=`, verified PNGRB GAs |
| `GET /api/evidence/availability` | Per-source availability for a state / GA / point in `real` or `demo` mode |
| `GET /api/sources` | Real datasets, demonstration pack and planned integrations |
| `POST /api/investigations` | Create a real evidence-gap or labelled demonstration investigation |
| `GET /api/investigations` | Stored investigations with mode and status |
| `GET /api/investigations/{id}` | Investigation detail, findings, observations and report state |
| `GET /api/investigations/{id}/findings` | Findings for one investigation |
| `POST /api/investigations/{id}/report` | Generate and store a PDF report |
| `GET /api/investigations/{id}/report` | Report metadata, generating the PDF if absent |
| `GET /api/reports` | Generated reports |
| `GET /api/reports/{id}/download` | Download the stored investigation PDF |

## Limitations

- No pipeline route geometry exists in the PNGRB sources used here. The GIS shows state boundaries and reported totals only; no indicative underground routes are drawn.
- State totals use primary-state attribution for national figures. The GIS state view counts every GA touching a state, so multi-state GAs appear in more than one state; NGPL lengths are not apportioned between states.
- CGD reporting revisions are taken as published; the series is not seasonally adjusted.
- The separate `/api/ml/trend` baseline is a straight-line fit on 29 monthly change observations. It cannot represent commissioning schedules, policy shifts or entity constraints, and it is not a safety prediction. It is refitted only at database build time and is unrelated to the methane anomaly model.
- The geoBoundaries file is generalised for web display and is not a survey-accurate depiction of India's borders.
- PNGRB records remain infrastructure context only. They contain no hazard observations, sensor readings, asset coordinates or pipeline route geometry. Real hazard evidence comes from the external atmospheric datasets described above; PNGRB records are never presented as a detection.
- The methane model operates on monthly 0.25° column-methane composites (roughly 25–28 km cells). That resolution cannot identify a specific pipeline, distinguish a leak from wetlands, agriculture, waste, industry or transport, or quantify an emission rate. A finding is a statistical anomaly requiring field verification, not a confirmed leak.
- No labelled leak dataset exists in this build. The model is unsupervised, so no accuracy, precision, recall, F1 or leak-probability figure is reported. Reported values are score distributions, fixed-threshold anomaly rates and a KS drift statistic between years.
- Sentinel-5P retrieval coverage is uneven: cloud, aerosol and quality filtering leave some months with far fewer cells than others. The 2024–2025 score distributions differ (KS 0.2497), so percentile bands should not be read as a stable physical threshold. Missing uncertainty and aerosol fields are median-imputed from the training period and flagged.
- Negative statistical outliers are retained as observations but are not emission signals. Only low-score cells with a positive deviation from the monthly spatial median are converted into findings.
- CAMS fields are first-guess model context, not independent methane measurements, and are not model features or labels. Carbon Mapper plumes are independent atmospheric detections, not pipeline ground truth; proximity corroboration is shown but no plume-to-pipeline attribution is claimed.
- NASA EMIT retrieval covers the targeted L2B plume-complex metadata: 16 India granules were downloaded and 5 plume complexes whose maximum-concentration point falls inside India are stored as separate `nasa_emit` evidence. Enhancement rasters are indexed but not downloaded. EMIT coverage is targeted and sparse, a plume is not pipeline ground truth, and these records are never used as Sentinel-5P training data or labels. MethaneSAT access is pending. These gaps are shown as-is and are not filled with synthetic data.
- State selections use the full state boundary polygon. GA selections and map clicks use a 60 km radius around a centroid or point, marked as unverified. A GA polygon, city boundary or asset location is not available and is not drawn.
- Demonstration scenarios are deterministic and synthetic. They exist to demonstrate the workflow and are labelled everywhere they appear; they are never used for training, evaluation or real findings, and they are not measurements or leak detections.
