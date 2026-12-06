# GasGuard AI: multi-pollutant atmospheric intelligence & satellite investigation platform (India)

GasGuard AI is a web platform for investigating **atmospheric methane** over India, extended to NO₂, SO₂, CO, HCHO, O₃ and aerosols (each with its own pipeline, see [§9b](#9b-multi-pollutant-atmospheric-intelligence)). It combines several kinds of evidence:
- satellite observations (Sentinel-5P / TROPOMI);
- high-resolution plume catalogues (Carbon Mapper, NASA EMIT);
- external TROPOMI plume detections (SRON / CAMS);
- weather data;
- machine-learning models.

Everything is presented on an interactive 3D Earth (CesiumJS).

> **Scientific position.** GasGuard detects *atmospheric methane anomalies and plume-like patterns*. It does **not** detect or confirm pipeline leaks. Every result carries this distinction, and confirming a leak always requires field measurement.

This file summarises everything built so far. Detailed technical documents are listed in [§14](#14-documentation-index).

---

## Contents
1. [Quick start](#1-quick-start)
2. [Architecture](#2-architecture)
3. [Data sources](#3-data-sources)
4. [Explore globe (main page)](#4-explore-globe-main-page)
5. [Live investigation (Pipeline B)](#5-live-investigation-pipeline-b)
6. [Historical investigations (Pipeline A)](#6-historical-investigations-pipeline-a)
7. [3D ground plume visualisation](#7-3d-ground-plume-visualisation)
8. [Machine learning](#8-machine-learning)
9. [TROPOMI reference detections and benchmarking (Phase 3)](#9-tropomi-reference-detections-and-benchmarking-phase-3)
   - [9a. Workspace, comparison, timeline, dashboard](#9a-investigation-workspace-comparison-timeline-and-dashboard)
   - [9b. Multi-pollutant atmospheric intelligence](#9b-multi-pollutant-atmospheric-intelligence)
   - [9c. Geography: states, districts, cities and towns](#9c-geography-states-districts-cities-and-towns)
   - [9d. Verification, visualisation modes, live-only workstation](#9d-verification-visualisation-modes-and-the-live-only-workstation)
   - [9e. ML lifecycle, ground truth and monitoring](#9e-ml-lifecycle-ground-truth-and-monitoring)
10. [Reports (PDF)](#10-reports-pdf)
11. [Sources / model information page](#11-sources--model-information-page)
12. [API reference](#12-api-reference)
13. [Testing and QA](#13-testing-and-qa)
14. [Documentation index](#14-documentation-index)
15. [Data safety and integrity](#15-data-safety-and-integrity)
16. [Known limitations and open items](#16-known-limitations-and-open-items)

---

## 1. Quick start

**Requirements**
- Python 3.13 with the packages in `backend/requirements.txt`.
- Node.js and npm.
- Google Earth Engine service credentials in `backend/.env` (server side only, never committed).
- A Cesium ion token for World Terrain, OSM Buildings and Photoreal.

**Start the backend** (port 8001), from `backend/`:

```bash
python -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

**Start the frontend** (port 5173), from `frontend/`:

```bash
npm run dev -- --host 127.0.0.1 --port 5173
```

On Windows, the one-click launcher starts both:

```bash
powershell -ExecutionPolicy Bypass -File start-gasguard.ps1
```

| Page | URL |
|---|---|
| Explore globe | http://localhost:5173/ |
| Live investigation | http://localhost:5173/live |
| Investigations (historical) | http://localhost:5173/analysis |
| Reports | http://localhost:5173/reports |
| Sources and models | http://localhost:5173/sources |
| Investigation workspace | http://localhost:5173/workspace |
| Dashboard | http://localhost:5173/dashboard |
| Compare (from the workspace) | http://localhost:5173/compare |
| Area timeline | http://localhost:5173/timeline |
| Methane events | http://localhost:5173/events |
| About (how GasGuard works, models, validation, limitations) | http://localhost:5173/about |

**Test mode.** Set `GASGUARD_TEST_MODE=1` on the backend to enable provider-outage simulation for QA.

---

## 2. Architecture

| Layer | Technology |
|---|---|
| Frontend | React + TypeScript (Vite), Tailwind, CesiumJS / Resium |
| Backend | Python FastAPI |
| Database | SQLite (`backend/data/gasguard.db`) |
| Satellite access | Google Earth Engine (Sentinel-5P L3 OFFL CH4, ERA5-Land) |
| ML | scikit-learn, XGBoost, joblib artifacts plus a model registry table |
| Reports | ReportLab PDF |

**Two strictly separated data pipelines**
- **Pipeline A, historical archive** (2024–2025 Sentinel-5P monthly composites). Used for training, baselines and historical investigations.
- **Pipeline B, live.** Fetches the **newest** Sentinel-5P observations for each investigation. It never substitutes historical data: if a provider fails, the result is **LIVE DATA UNAVAILABLE**.

**Key backend modules** (`backend/app/`)

| Module | Purpose |
|---|---|
| `main.py` | FastAPI app and all endpoints |
| `live_pipeline.py` | Live investigation pipeline, explanations, storage |
| `live_providers.py` | Provider adapters (S5P, Carbon Mapper, EMIT, Open-Meteo, METAR, OSM, CAMS, ERA5-Land), cache, audit log, outage blocking |
| `live_jobs.py` | Background jobs with real stage progress, cancel, de-duplication, timeout |
| `live_report.py` | LIVE investigation PDF |
| `investigations.py` | Historical investigations and archive PDF |
| `layers.py` | Map evidence layers for the Explore globe |
| `ml_satellite.py` | Isolation Forest (unsupervised) |
| `ml_labels.py` | Labelled dataset construction (Carbon Mapper / EMIT) |
| `ml_supervised.py` | Supervised XGBoost / Random Forest pipeline, v2.0 and v2.1 protocols, prediction |
| `ml_experiments.py` | Phase 2 dataset-quality, leakage and ablation experiments |
| `reference_detections.py` | SRON / CAMS ingestion, de-duplication, globe layer |
| `reference_benchmark.py` | Matching engine and benchmark against GasGuard |

---

## 3. Data sources

Each source is audited (latency, resolution, licence, last request) on the Sources page.

| Source | Role | Independence level |
|---|---|---|
| Sentinel-5P TROPOMI L3 OFFL CH4 (Earth Engine) | Core methane observations (archive and live) | Primary satellite input |
| Carbon Mapper plume catalogue (EMIT + Tanager) | Verified high-resolution plumes (labels, corroboration) | High-resolution satellite (independent sensor) |
| NASA EMIT L2B CH4PLM / CH4ENH (CMR) | Plume complexes and scene coverage (negatives) | High-resolution satellite |
| SRON weekly plume maps | TROPOMI-scale plume detections | **TROPOMI-derived** (shares GasGuard's input) |
| CAMS Methane Hotspot Explorer | Same detections republished by CAMS | **TROPOMI-derived**; a duplicate of SRON |
| ERA5-Land (Earth Engine) | Wind, temperature, precipitation features | Reanalysis |
| Open-Meteo | Wind at the overpass hour (live) | Modelled |
| METAR | Measured station wind | Measured |
| OpenStreetMap Overpass | Nearby infrastructure context | Context (often unavailable) |
| CAMS reanalysis | Historical methane context | Model, historical only |
| PNGRB records | Gas-infrastructure state context | Administrative |

---

## 4. Explore globe (main page)

Route: `/`.

**Area of interest (AOI) selection**
- Area selection by **state**, **GA**, **point plus radius**, or **draw** (rectangle or polygon).
- Search by state, GA or coordinates.
- City-level zoom with real state boundaries.

**Evidence layers** (only real stored data is shown; unavailable layers are declared, not simulated):
- Sentinel-5P methane;
- Carbon Mapper plumes;
- NASA EMIT plumes;
- CAMS context;
- PNGRB infrastructure;
- **TROPOMI reference plumes (SRON / CAMS)**.

**Time and map controls**
- Month timeline with playback.
- Map styles, terrain (Cesium World Terrain), OSM 3D buildings, Photoreal, 2D/3D, reset, fullscreen.

**Investigations from the AOI**
- **Investigate** runs a historical archive investigation; severity-coloured anomaly markers appear on the globe.
- **Live investigation · latest data** passes the selected AOI to the Live page.

**Ground view.** Clicking a finding flies the same globe down to the ground and shows a terrain-anchored plume. A ground-view bar shows the observed value and an Exit button.

**Reference detections layer**
- White-ringed points, distinct from GasGuard severity colours.
- Filters: **source** (SRON+CAMS de-duplicated / SRON only / CAMS only) and **period** (layer month / last 30 days / 2023–2026).
- Clicking a point flies to the estimated plume origin and opens a card showing:
  - date (UTC) and a RECENT / HISTORICAL badge;
  - organisation;
  - rate ± uncertainty and source type;
  - the location-uncertainty caveat;
  - the GasGuard benchmark category and provenance files;
  - a "TROPOMI-derived, not independent validation, not a confirmed leak" note.

**Severity colours** are used everywhere: **Critical** red, **High** orange, **Moderate** yellow, **Low** blue.

---

## 5. Live investigation (Pipeline B)

Route: `/live`.

**Location input:** place search (with OpenStreetMap city boundaries, e.g. Ahmedabad), state, coordinates plus radius, or draw/click on the globe.

**Real backend progress.** Six stages (Acquiring → Validating coverage → Preprocessing → ML inference → Validating evidence → Preparing results) are driven by the actual backend job:
- cancel;
- de-duplication of repeated requests;
- a 300 s timeout;
- network-error handling;
- **Refresh**, which bypasses the cache.

**Result statuses**
- ANOMALY DETECTED
- NO ANOMALY DETECTED (not a clearance)
- INSUFFICIENT EVIDENCE
- LIVE DATA UNAVAILABLE

**Data provenance shown separately**
- investigation time;
- **acquisition time** (newest overpass);
- **satellite processing date** (from the product ID);
- observation age and freshness (LIVE ≤ 7 days / DELAYED);
- observation window;
- retrieval time (cache-aware);
- coverage;
- model and model evaluation.

**Each finding shows**
- **Basic values:** coordinates, observed concentration, regional baseline, deviation.
- **Model output:**
  - predicted class (METHANE PLUME DETECTED / NO VERIFIED PLUME DETECTED);
  - **model plume score** (a ranking score, not a probability);
  - main contributing factors (per-cell TreeSHAP);
  - supplementary Isolation Forest score.
- **Evidence and conditions:** wind (modelled and measured), CAMS context, evidence quality.
- **Plain-language sections:** What was observed · Why flagged · Where · Possible source · Environmental conditions · Evidence quality · Limitations, plus a collapsible technical section.

**Globe tools on this page**
- map modes (Satellite / Hybrid / Street / Photoreal);
- layer toggles (Concentration, Plume, Wind, 3D buildings);
- camera presets (Ground view / Observed cell / Whole area);
- legend.

**Other features**
- LIVE PDF report download.
- A list of previous live investigations.

---

## 6. Historical investigations (Pipeline A)

Routes: `/analysis` and `/analysis/:id`.

- Archive investigations are labelled **HISTORICAL**: "scored from the stored 2024–2025 archive, not live detections".
- The detail page has visual results: concentration, anomaly and relative-enhancement maps; findings; evidence; Carbon Mapper corroboration.
- **View on 3D Earth** opens a full-screen Cesium ground view with a radial (no-wind) illustrative plume and a HISTORICAL label.
- Archive PDF reports are labelled "HISTORICAL INVESTIGATION".

---

## 7. 3D ground plume visualisation

Module: `frontend/src/live/groundPlume.ts`. It is shared by the Explore globe, the Live page and the historical ground view.

- **Ground anchoring:** the plume origin sits at the terrain height (`sampleTerrainMostDetailed`); there is no floating panel.
- **Structure:**
  - three particle systems (jet, column, spread) that rise, widen and fade;
  - a source disc, a pulsing ground ring and a shaded affected area.
- **Dispersion:** drifts with the wind only when real wind data exist; otherwise it spreads radially and is labelled illustrative.
- **Honest labelling:** plume particles, height and spread are marked **ILLUSTRATIVE**. No emission rate or velocity is simulated.

---

## 8. Machine learning

### 8.1 Models in the registry

| Model | Version | Role | Status |
|---|---|---|---|
| `s5p_ch4_plume_xgb` (XGBoost) | **v2.0.1** | **Primary** supervised classifier | **Active, EXPERIMENTAL** (below the promotion criteria) |
| `s5p_ch4_iforest` (Isolation Forest) | v1.0.0 | Supplementary anomaly detector | Active (supplementary) |
| `s5p_ch4_plume_xgb` / `_rf` | v2.0.0 | Superseded (used a location proxy) | Registered, inactive |
| `s5p_ch4_plume_rf` | v2.0.1 | Comparison candidate | Registered, inactive |
| `s5p_ch4_plume_xgb` / `_rf` | v2.1.0 | Phase 2 candidates | Registered, inactive |

Model files are never overwritten. Each artifact has a JSON metadata file covering dataset version, features, split, parameters, threshold, calibration, metrics and limitations. **Rollback** works through `/api/ml/supervised/{id}/activate` or `/deactivate`.

### 8.2 Supervised task (Phase 1)

- **Task:** METHANE PLUME DETECTED / NO VERIFIED PLUME DETECTED for each Sentinel-5P 27.75 km cell and 30-day window. **It is not a leak classifier.**
- **Labels** (`ml_labels.py`):
  - positives come from Carbon Mapper and NASA EMIT verified plumes;
  - negatives come from EMIT-observed scenes with no plume;
  - unobserved cells are excluded, never treated as negatives;
  - result: 245 positives and 15,933 negatives; no synthetic data.
- **Features** (15) use the same code for training and live inference:
  - methane level;
  - deviations from background, neighbours and earlier months;
  - quality;
  - ERA5-Land weather.

  Location and calendar features are deliberately excluded.
- **Evaluation**
  - **Splits:** temporal train / validation / independent test (2025-H2), plus spatial-block cross-validation.
  - **Modelling choices:** class-imbalance handling, Platt calibration, and a threshold chosen on validation.
  - **Metrics:** ROC-AUC, PR-AUC, precision, recall, F1, confusion matrix, error analysis, permutation importance.
- **XGBoost v2.0.1 test results:** ROC-AUC 0.627, PR-AUC 0.047, precision 0.043, recall 0.314 (base rate 3%).
- **Decision:** the model is weak and below the pre-declared promotion criteria, so it is integrated as **experimental** with clear labelling.

### 8.3 Phase 2: dataset quality and spatial generalisation

**Findings**
- **Few sites:** the 245 positives come from only **59 grid cells**, and 4 regions hold 64% of them.
- **The temporal test rewards remembering sites:** a "cell had a plume before" rule with no satellite data scores ROC-AUC 0.94.
- **Single-cell grouping leaks:** cross-validation grouped by single cell is inflated (0.70 vs 0.55 when grouped by region).
- **Most reference plumes are too small** (median 0.7 t/h) for 27.75 km monthly composites.

**Changes**
- **Label policies:** uncertain rows are dropped, never relabelled.
- **Region-blocked development:** model selection uses region-blocked cross-validation.
- **Model constraints:** monotone physical constraints for XGBoost.
- **Calibration:** fitted on out-of-fold predictions.
- **Wording:** the output was renamed **"model plume score"**, because the calibration does not transfer across regions.

**Outcome:** the v2.1.0 candidates improved development cross-validation but **did not improve on the independent test**. They stay registered but inactive; no model is promoted.

---

## 9. TROPOMI reference detections and benchmarking (Phase 3)

**Ingestion** (`reference_detections.py`)
- **Sources:**
  - SRON: 201 weekly CSVs, 2023–2026, via its public FTP;
  - CAMS: the full archive CSV, via a conditional GET.
- **Storage:**
  - original files are kept with SHA-256, URL and retrieval time;
  - records live in separate `reference_*` tables and are never merged into training data;
  - every ingestion run is reported.
- **Processing:**
  - validation, UTC timestamps and rejected-row logging;
  - **idempotent incremental ingestion** (a second run adds 0 records);
  - source-version tracking.
- **SRON and CAMS are the same detection family:** 5,446 of 5,447 CAMS records match SRON, so they are **de-duplicated into 8,866 events** (766 in India).

**India coverage analysis**
- states, source regions (68 clusters) and monthly/weekly counts;
- rates (median 24 t/h);
- missing fields and duplicates;
- new regions compared with the 59 Phase 2 positive cells.

**Matching engine** (`reference_benchmark.py`)
- Assigns each event to an archive grid cell and flags sources near a cell edge.
- Checks coverage and whether the event is in the archive period.
- Records the GasGuard score and flag, plus neighbouring cells.
- Finds co-located Carbon Mapper / EMIT plumes.
- Samples the same overpass at native scale (3.5–28 km radii, background, valid-pixel fraction, downwind sampling with ERA5 wind).

**Benchmark of the active models** (read-only)
- **Categories:**
  - matched;
  - uncertain;
  - unmatched;
  - insufficient coverage;
  - GasGuard-only (unverified, not called false positives).
- **Agreement:** GasGuard v2.0.1 agrees with SRON/CAMS at ROC-AUC 0.73 (test period) and 0.76 in regions away from its training sites. The Isolation Forest is at chance. This is **algorithm agreement on shared input, not independent validation**.
- **Key scale finding:** the same-overpass enhancement (+22.7 ppb within 7 km) is diluted to +3.3 ppb in GasGuard's 30-day, 27.75 km composite.

**Training readiness:** a new supervised experiment is **not justified** as an independent detector. The labels are circular (same sensor) and there is no negative evidence. A protocol for a "TROPOMI plume-detection emulation" experiment is documented but has not been run.

---

## 9a. Investigation workspace, comparison, timeline and dashboard

All four are built on `backend/app/workspace.py`.

- **Workspace** (`/workspace`): one list of live and historical investigations. The two pipelines stay in separate tables, and every row is labelled LIVE or HISTORICAL.
  - **Search:** by ID, place, state, note, or `lat, lon`.
  - **Filters:** pipeline, status, state, date range, evidence quality.
  - **Sorting:** newest, oldest, model plume score (only real stored scores are ranked), location.
  - **Organising:** bookmarks, notes, CSV export.
  - **Archive** hides records with a confirmation step. It is reversible and **never deletes**; metadata lives in the additive `investigation_meta` table.
  - **QA tagging:** automated runs send `X-GasGuard-Origin: qa`, so their investigations can be hidden.
- **Compare** (`/compare`), for 2–4 investigations:
  - summary cards, a parameter table and a findings map;
  - pairwise distance and methane difference;
  - explicit caveats when pipelines, models or aggregation windows differ, and a reminder that a concentration difference is not an emissions change.
- **Area timeline** (`/timeline`):
  - investigations within a radius, ordered by satellite observation date;
  - repeat runs of the same data labelled, and gaps in live coverage shown;
  - an assessment that never infers a persistent source.
- **Dashboard** (`/dashboard`): all figures are database counts, nothing estimated.
  - totals and status counts;
  - a state table, daily or monthly activity, and a map of investigation centres;
  - provider availability and freshness;
  - model status (EXPERIMENTAL shown).
- **Evidence ledger** (Live page, per finding): every evidence item with source, observed and retrieved dates, value, resolution and independence level. Labels used:
  - satellite input;
  - modelled;
  - measured;
  - independent sensor;
  - TROPOMI-derived (not independent), with SRON/CAMS counted once;
  - context;
  - model output.

  The LIVE PDF contains the same provenance table.

## 9b. Multi-pollutant atmospheric intelligence

GasGuard covers seven Sentinel-5P products over India: CH₄, NO₂, SO₂, CO, HCHO, O₃ and the absorbing aerosol index. Each pollutant has its **own** product, quality filter, preprocessing, baseline, threshold and method (`backend/app/pollutants.py`). Nothing is shared with the methane pipeline except the 27.75 km analysis grid. The aerosol index is an indicator of absorbing aerosol (smoke, dust); it is **not** PM2.5 or PM10.

### Pipeline A, historical (per pollutant)
- **Ingestion:** `COPERNICUS/S5P/OFFL/L3_*` monthly median composites for **2019-01 → 2026-10**, sampled at 27.75 km through Earth Engine.
  - All six OFFL products start in mid/late 2018; 2026-10 is the last complete month.
  - Raw CSVs are kept in `backend/data/external/pollutants/<code>/`, each with its SHA-256.
  - Ingestion is idempotent: months already stored are skipped, and several runners can work in parallel safely.
- **Quality control:**
  - pixel cloud mask (`cloud_fraction ≤ 0.3`, or `≤ 0.5` for O₃) where the product has one;
  - physical-range check;
  - duplicate removal (`UNIQUE(pollutant, period, grid_cell)`);
  - every rejected row stored with its reason in `pollutant_rejected`.
- **Unit conversion:**
  - NO₂ and HCHO: µmol/m²;
  - SO₂ and O₃: Dobson units;
  - CO: mmol/m²;
  - aerosol index: unitless.
- **Features** (`feat-pollutant-v2`):
  - the value;
  - deviation from the India-wide monthly median;
  - local enhancement versus neighbouring cells (≤ 0.40°);
  - seasonal deviation and robust z against the same cell and the same calendar month.

### Method: multi-year robust seasonal baseline (v1.1)
This is a statistical detector, *not* supervised ML.
- **Baseline:** per cell and calendar month, the median of up to five archive years. Each value carries its year count `n`.
- **Spread:** the larger of:
  - the cell's own MAD of residuals against the India monthly median;
  - the same-month MAD (once n ≥ 3).

  It is never below half the pollutant-wide median, and is inflated by √(1 + 1/n). The v1.0.0 NO₂ entry, which used the same-month MAD from one year and flagged 24% of cells, is kept in the registry but deactivated. With no variability estimate at all, nothing is flagged.
- **Minimum data:** a cell-month needs **≥ 3 archive years** before it can be flagged. Baseline confidence: high ≥ 4 years, medium = 3, low ≤ 2, insufficient below the minimum.
- **Threshold calibration per pollutant:**
  - The z threshold is the smallest z ≥ 3 that gives ≤ 0.5% alerts on the calibration year (2024), with baselines from 2019–2023.
  - This is an **alert budget**, not a detection limit.
- **Temporal holdout:** 2025-01 → 2026-10 is scored with a 2019–2024 baseline and the calibrated threshold.
  - With no labels, alert rates and their stability are reported.
  - **No precision or recall is claimed.**
- **Operational baseline:** every archive month. Older versions stay in the registry; only the active flag changes.
- **CO v1.2.0 (`anomaly_basis = background_relative`):** each value is expressed relative to the India-wide median of its month before the seasonal comparison.
  - **Why:** CO is long-lived, so nationwide high-background years (2024) raised every cell's z and distorted the calibration. v1.1.0 had z\* 3.54 with a calibration rate of 1.2% but a test rate of 0.022%.
  - **Result:** z\* 3.0, with a calibration rate of 0.061% and a test rate of 0.033%. v1.1.0 is kept, inactive.
- **SO₂ is not homogeneous across processor versions.** OFFL processor 02.07 (2025) halved both the India median and the spread, so the mostly pre-2025 baseline under-flags today. An offset correction cannot fix a scale change, so no new SO₂ version was registered.
- **Details:** see `docs/SCIENTIFIC_VALIDATION.md` §4.

### Independent-reference validation (`backend/app/validation.py`)
- **Inputs:** the stored holdout scores of the **active** method (`data/models/*.holdout.csv`), so each validation result refers to one model version.
- **References** (each extract is cached with provenance in `data/validation/refs/`):

| Reference | Independence | Used for |
|---|---|---|
| OMI/Aura total ozone (`TOMS/MERGED_V4`) | independent instrument, same quantity | O₃ measurement agreement (r, bias, RMSE) |
| MODIS Terra AOD (`MOD08_M3`) | independent instrument, related quantity | aerosol-index association |
| MODIS active fires (FIRMS) | independent sensor | anomaly enrichment for all six pollutants |
| WRI Global Power Plant Database | independent static inventory | NO₂/SO₂ spatial consistency and enrichment |

- **Enrichment statistic:** a Mantel-Haenszel odds ratio, stratified by month, of the independent signal among flagged versus unflagged cell-months, with a 95% CI from a grid-cell cluster bootstrap.
- **Check kinds:** *measurement* checks test the retrieved field; *detector* checks test whether flags coincide with independent evidence.
- **Status rule:** a pollutant's status reads "detector consistent with independent evidence" **only** when a detector check is significantly positive. Nothing is called "validated".
- **Verdicts:**
  - *consistent*: the CI is above 1;
  - *inconsistent*: the CI is below 1;
  - *inconclusive*: otherwise, or fewer than 30 flags.
- **Not available:**
  - **Ground monitors (CPCB/OpenAQ):** they need API keys that are not configured, and they would measure surface concentration, not the column.
  - **Independent NO₂/SO₂/HCHO/CO columns:** none exist in the configured catalogue.

<!-- VALIDATION_TABLE -->
**Validation results** (generated from `/api/pollutants/{code}/validation`):

| Pollutant | Reference | Test | Result | Verdict |
|---|---|---|---|---|
| NO₂ | FIRMS (MODIS Collection 6 active fires, NASA LANCE) | flagged vs unflagged cell-months: odds of >= 1 fire detection, stratified by month | OR 2.784 [2.199, 3.578]; P(signal \| flagged) 0.4865 vs 0.2433; 407 flagged of 101,569 | consistent: flagged cell-months are significantly more often co-located with the independent signal |
| NO₂ | WRI Global Power Plant Database v1.3 | mean holdout column near >= 1000 MW coal capacity vs cells with no coal plant | median column ratio 1.479 (≥1000 MW coal vs none), Mann-Whitney p 3.25e-149, ρ 0.443 | consistent: columns are higher near coal power plants |
| NO₂ | WRI Global Power Plant Database v1.3 | flagged vs unflagged cell-months: odds of >= 1000 MW coal nearby, stratified by month | OR 1.583 [1.129, 2.175]; P(signal \| flagged) 0.1794 vs 0.1213; 407 flagged of 101,569 | consistent: flagged cell-months are significantly more often co-located with the independent signal |
| SO₂ | FIRMS (MODIS Collection 6 active fires, NASA LANCE) | flagged vs unflagged cell-months: odds of >= 1 fire detection, stratified by month | OR 1.645 [0.622, 5.313]; P(signal \| flagged) 0.28 vs 0.2513; 25 flagged of 98,517 | inconclusive (too few flagged cell-months) |
| SO₂ | WRI Global Power Plant Database v1.3 | mean holdout column near >= 1000 MW coal capacity vs cells with no coal plant | median column ratio 2.473 (≥1000 MW coal vs none), Mann-Whitney p 7.48e-107, ρ 0.316 | consistent: columns are higher near coal power plants |
| SO₂ | WRI Global Power Plant Database v1.3 | flagged vs unflagged cell-months: odds of >= 1000 MW coal nearby, stratified by month | OR 1.329 [0.256, 2.976]; P(signal \| flagged) 0.16 vs 0.1255; 25 flagged of 98,517 | inconclusive (too few flagged cell-months) |
| CO | FIRMS (MODIS Collection 6 active fires, NASA LANCE) | flagged vs unflagged cell-months: odds of >= 1 fire detection, stratified by month | OR 1.1 [0.445, 2.24]; P(signal \| flagged) 0.3235 vs 0.2424; 34 flagged of 102,322 | inconclusive: no significant association |
| HCHO | FIRMS (MODIS Collection 6 active fires, NASA LANCE) | flagged vs unflagged cell-months: odds of >= 1 fire detection, stratified by month | OR 1.394 [0.863, 2.089]; P(signal \| flagged) 0.1973 vs 0.2514; 147 flagged of 98,530 | inconclusive: no significant association |
| O₃ | FIRMS (MODIS Collection 6 active fires, NASA LANCE) | flagged vs unflagged cell-months: odds of >= 1 fire detection, stratified by month | OR 1.454 [0.254, 3.379]; P(signal \| flagged) 0.0556 vs 0.244; 72 flagged of 101,712 | inconclusive: no significant association |
| O₃ | TOMS/OMI merged total ozone v4 (NASA) | monthly total ozone per cell: Sentinel-5P vs OMI (OMI on a 1 x 1.25 deg grid) | r 0.956, bias 4.96 DU (1.8%), RMSE 6.47 DU, n 101,712 | consistent: strong agreement with an independent instrument |
| Aerosol index | FIRMS (MODIS Collection 6 active fires, NASA LANCE) | flagged vs unflagged cell-months: odds of >= 1 fire detection, stratified by month | OR 1.136 [0.516, 1.943]; P(signal \| flagged) 0.0506 vs 0.2429; 237 flagged of 102,322 | inconclusive: no significant association |
| Aerosol index | MODIS Terra monthly atmosphere L3 (MOD08_M3, C6.1) | monthly aerosol index vs MODIS AOD per cell | Spearman ρ 0.013, Pearson r 0.008, n 92,556 | inconclusive: no monthly association between the absorbing index and total AOD (different quantities; not a contradiction) |
| Aerosol index | MODIS Terra monthly atmosphere L3 (MOD08_M3, C6.1) | flagged vs unflagged: odds of MODIS AOD in the top decile, stratified by month | OR 5.097 [3.56, 7.852]; P(signal \| flagged) 0.4022 vs 0.0993; 179 flagged of 92,556 | consistent: flagged cell-months are significantly more often co-located with the independent signal |
<!-- /VALIDATION_TABLE -->

**Supervised models for the six non-methane pollutants are not justified.** No independent, time-resolved labelled event dataset is accessible. FIRMS is kept as a validation reference rather than training labels, so the check stays independent. The full assessment is in `docs/POLLUTANT_LABEL_ASSESSMENT.md`.

### Pipeline B, live (per pollutant)
- **Input:** the newest `COPERNICUS/S5P/NRTI/L3_*` passes (about 3 h latency), as a 30-day median ending at the newest overpass.
- **Scoring:** the same feature code with the registered baseline, its calibrated threshold and its minimum-years rule, applied without refitting.
- **Statuses:** the same as methane — LIVE / DELAYED, INSUFFICIENT COVERAGE, INSUFFICIENT EVIDENCE, and LIVE DATA UNAVAILABLE (historical data is never substituted).
- **Display:** non-methane findings show measured cells only; no plume is simulated.
- **PDF:** the report uses the pollutant's units, method, limitations and provenance.

### Scheduled monitoring (`backend/app/scheduler.py`)
- **What a watch is:** it re-runs one live investigation (pollutant + area) every 6 h to 30 days, through the normal job runner. That means the same pipeline, deduplication, cache and storage as a manual run.
- **Tagging:** every run is tagged `origin = scheduled`. Removing a watch deletes only the schedule; its investigations are kept.
- **Minimum interval:** 6 h, because Sentinel-5P passes once a day.
- **Where it runs:** the scheduler thread starts with the API, except in test mode (unless `GASGUARD_SCHEDULER=1`). `POST /api/live/watches/run-due` runs due watches on demand.
- **UI:** the Live page has a "Scheduled monitoring" panel to schedule, pause or remove watches and open the last result.

### Maps (Pipeline C)
- **Explore globe:** each ingested pollutant is a layer, coloured by its own ramp over the p2–p98 of the shown month and area, with a legend card.
- **Data & Preprocessing page:** draws an India map for any month.
- **Compression:** layer responses are gzip-compressed — an all-India layer drops from 1.34 MB to 98 KB.

### UI
- **`/overview`:** platform statistics from the backend:
  - pipelines operational;
  - total observations;
  - live runs;
  - newest observation used;
  - cities, states and districts;
  - a per-pollutant table (archive, rows, method, validation, live runs, newest pass);
  - provider health;
  - recent live investigations.
- **`/pollutants`:** the pollutant registry cards.
- **`/pollutants/data`:** QC report, per-month coverage, monthly map.
- **`/pollutants/models`:** active and previous versions, threshold calibration, baseline confidence, holdout alert rates, and the **validation card** (each check with its reference, independence, statistics, verdict and caveat).
- **`/live`:** a pollutant selector; buttons are disabled until a baseline is registered.

<!-- POLLUTANT_TABLE -->
**Current state** (generated from the API):

| Pollutant | Archive | Months | Valid rows | Rejected | Active method | z threshold | Holdout alert rate (2025-01 → newest) | Validation |
|---|---|---|---|---|---|---|---|---|
| CH₄ | 2024-01 → 2025-12 | 24 | 72,405 | — | s5p_ch4_plume_xgb v2.0.1 (supervised, experimental) | — | see §8 (supervised test metrics) | Phase 3 reference benchmark (TROPOMI-derived, not independent) |
| NO₂ | 2019-01 → 2026-10 | 94/94 | 433,872 | 0 | s5p_no2_baseline v1.1.0 | 3.15 | 0.40% (407 / 101,787) | detector consistent with independent evidence; measurement consistent with an independent reference (v1.1.0, 2026-11-13) |
| SO₂ | 2019-01 → 2026-10 | 94/94 | 421,513 | 0 | s5p_so2_baseline v1.1.0 | 3.5 | 0.03% (25 / 99,327) | detector not validated (inconclusive); measurement consistent with an independent reference (v1.1.0, 2026-11-13) |
| CO | 2019-01 → 2026-10 | 94/94 | 437,194 | 0 | s5p_co_baseline v1.2.0 | 3.0 | 0.03% (34 / 102,322) | detector not validated (inconclusive) (v1.2.0, 2026-11-13) |
| HCHO | 2019-01 → 2026-10 | 94/94 | 425,351 | 0 | s5p_hcho_baseline v1.1.0 | 3.0 | 0.15% (147 / 100,022) | detector not validated (inconclusive) (v1.1.0, 2026-11-13) |
| O₃ | 2019-01 → 2026-10 | 94/94 | 435,315 | 0 | s5p_o3_baseline v1.1.0 | 3.91 | 0.07% (72 / 101,727) | detector not validated (inconclusive); measurement consistent with an independent reference (v1.1.0, 2026-11-13) |
| Aerosol index | 2019-01 → 2026-10 | 94/94 | 437,194 | 0 | s5p_aer_ai_baseline v1.1.0 | 3.0 | 0.23% (237 / 102,322) | detector consistent with independent evidence (v1.1.0, 2026-11-13) |
<!-- /POLLUTANT_TABLE -->

## 9c. Geography: states, districts, cities and towns

- **Source:** GeoNames `cities1000` (CC BY 4.0) — every populated place with **≥ 1,000 inhabitants**. Smaller villages are not included.
- **Coverage:** 7,241 Indian places in 36 states/UTs; 7,197 of them carry a GeoNames district (admin2). That gives 757 districts.
- **Provenance:** raw files and SHA-256 are kept in `backend/data/external/geonames/`.
- **State assignment:** point-in-polygon against the same state boundaries the map draws. Examples: Gujarat 386 places, Uttar Pradesh 527, Tamil Nadu 1,066.
- **Explore hierarchy:** State → District (filters the list) → City (sorted by population, with a filter box).
  - The search box also finds cities, for example "Coimbatore · City / town · Coimbatore, Tamil Nadu". Choosing one sets the state and the city and flies the camera there.
  - The investigation area stays the state boundary; the city only moves the camera.
- **Not included:** district *boundaries* (only names), and district names that GeoNames has not yet updated after recent district splits.

## 9d. Verification, visualisation modes and the live-only workstation

Full methodology: `docs/VERIFICATION_AND_VISUALISATION.md`.

- **Anomaly ≠ leak:** every live finding gets an evidence-based class. The classes are:
  - CONFIRMED EMISSION;
  - HIGH-CONFIDENCE SUSPECTED;
  - POSSIBLE;
  - UNVERIFIED ANOMALY;
  - LIKELY FALSE POSITIVE;
  - INSUFFICIENT DATA.

  They are computed from:
  - observation quality;
  - persistence across *independent* acquisitions;
  - spatial pattern (regional patterns excluded);
  - modelled wind and cloud;
  - independent evidence (Carbon Mapper/EMIT plumes, FIRMS fires);
  - context (power plants, OpenStreetMap, nearest towns).
- **Confirmation:** "Confirmed" requires an authoritative record (`/api/verification/confirmations`); none exists, so nothing is confirmed.
- **No probabilities:** qualitative evidence levels only.
- **Evidence kinds:** every evidence item is labelled direct, independent, contextual, modelled or model-derived.
- **Globe view modes:**
  - **Scientific:** real footprints, verification-coloured outlines.
  - **Thermal-inspired:** palette on anomaly z, labelled *not measured thermal imagery*.
  - **Geographic context:** street basemap with footprint outlines.
- **Measured thermal:** Landsat 8/9 surface temperature, real and dated, through proxied tiles.
- **Street imagery:** Mapillary, only with `MAPILLARY_TOKEN`; otherwise an honest unavailable state.
- **Illustrative plume:** off by default; no decorative origin markers.
- **Live-only:**
  - The Live page no longer lists past investigations; they remain in the database and the Workspace.
  - Old links open with an "archive — not a current detection" banner.
  - Freshness (LIVE / RECENT / DELAYED / STALE / UNAVAILABLE) is recomputed on read, per product.
  - `/api/live/current` returns only current investigations.
  - Scheduled re-runs that see the same overpass store nothing.
- **Plain-language output:** a "What we found" paragraph summarises each investigation.
- **PDF:** includes the verification for every finding and the required disclaimer.

## 9e. ML lifecycle, ground truth and monitoring

Details: `docs/ML_ARCHITECTURE.md`, `docs/MODEL_EVALUATION.md`, `docs/GROUND_TRUTH_INTEGRATION.md`.

**Model governance (`/mlops`)**
- **Lifecycle:** EXPERIMENTAL → CANDIDATE → ACTIVE → RETIRED.
- **Promotion** requires an explicit call, and passes only if the model's documented gate is met. Refusals are logged.
- **Rollback** re-activates the last retired model.
- **Experiments** are recorded with protocol, dataset version, code hash, seeds and library versions.

**Methane v3 study (real data)**
- Five algorithms were compared with spatially blocked CV, leave-one-region-out, forward-in-time and bootstrap CIs on the independent 2025-H2 test.
- Result: the HistGradientBoosting candidate (test ROC-AUC 0.571) is **not better** than the ACTIVE XGBoost v2.0.1 (0.627 [0.572, 0.678]).
- The candidate stays CANDIDATE and the promotion attempt is refused.
- Labels are geographically clustered: a coordinates-only model reaches 6.7× random, so location features are excluded.

**Ground-truth connectors** (incremental, de-duplicated, provenance-tracked)
- Carbon Mapper: 1,207 plumes, to 2026-10-18.
- NASA EMIT: 16 plumes.
- ECOSTRESS: discovery.
- OpenAQ and CPCB: implemented, but **blocked** until API keys are set.

**Drift monitoring** (reports only)
- PSI and KS on methane model inputs, seasonally matched.
- Completeness and processor-version tracking for the six pollutants.
- A new NO₂ processor (03.00.00) has been detected in live data.

**Job audit trail:** every background job is recorded with start, finish, status, attempt and error. Jobs orphaned by a restart are marked lost.

**Database:** SQLite now runs in WAL mode. Benchmarked on a copy: 1.9× read throughput, worst-case read 18 ms vs 146 ms.

## 10. Reports (PDF)

Route: `/reports`.

**LIVE investigation PDF**
- **Status and dates:** status, acquisition and processing dates, retrieval time, coverage.
- **Models:** primary and supplementary model.
- **Map:** a vector map of the area, cells and findings.
- **Per finding:** class, model plume score and factors; wind; and the plain-language sections.
- **Limitations.**

**Archive PDF:** labelled "HISTORICAL INVESTIGATION".

The Reports page lists both types separately.

---

## 11. Sources / model information page

Route: `/sources`.

- **Provider registry and live provider audit table:** latency, resolution, licence, last request, outage status.
- **Supervised classifier comparison table:**
  - every model scored on the same independent test labels;
  - accuracy, precision, recall, F1, ROC-AUC, PR-AUC and spatial cross-validation;
  - training and inference time;
  - PRIMARY / registered status and "below promotion criteria" flags.
- **Isolation Forest panel,** labelled supplementary.

---

## 12. API reference

**Live investigation**

| Endpoint | Purpose |
|---|---|
| `GET /api/live/providers` | Live provider audit |
| `POST /api/live/jobs`, `GET /api/live/jobs/{id}`, `POST /api/live/jobs/{id}/cancel` | Live investigation jobs with real progress |
| `POST /api/live/investigations`, `GET /api/live/investigations[/{id}]` | Run or read live investigations |
| `POST /api/live/investigations/{id}/refresh-job` | Cache-bypassing refresh |
| `GET /api/live/investigations/{id}/report`, `GET /api/live/reports` | LIVE PDFs |
| `GET /api/live/geocode` | Place search with boundaries |
| `POST /api/live/providers/{code}/block` | Outage simulation (test mode only) |

**Map layers and machine learning**

| Endpoint | Purpose |
|---|---|
| `GET /api/layers`, `GET /api/layers/{code}?state&period_start&period_end&source` | Globe evidence layers |
| `GET /api/ml/status` | Primary and supplementary models |
| `GET /api/ml/supervised` | Supervised models and measured comparison |
| `POST /api/ml/supervised/predict` | Classify feature vectors |
| `POST /api/ml/supervised/train?activate=auto\|none` | Retrain as new versions (never overwrites) |
| `POST /api/ml/supervised/{id}/activate`, `POST /api/ml/supervised/deactivate` | Switch version or roll back |

**Reference detections**

| Endpoint | Purpose |
|---|---|
| `GET /api/reference/summary` | Sources, independence levels, counts |
| `POST /api/reference/ingest` | Incremental SRON/CAMS ingestion |
| `GET /api/reference/events` | De-duplicated reference events |
| `GET /api/reference/benchmark` | Stored benchmark outputs |

**Pollutants and cities**

| Endpoint | Purpose |
|---|---|
| `GET /api/pollutants` | Readiness of every pollutant pipeline |
| `GET /api/pollutants/{code}/report` | Preprocessing / QC report |
| `GET /api/pollutants/{code}/model` | Registered methods with holdout evaluation |
| `POST /api/pollutants/{code}/ingest` | Background job: idempotent ingestion + register a new baseline version |
| `GET /api/layers/pollutant_{code}?state&period_start` | Monthly cells with colour-ramp positions (also in `GET /api/layers`) |
| `POST /api/live/jobs` with `{"pollutant": "NO2", ...}` | Live investigation for a pollutant (default CH4) |
| `GET /api/geo/cities?state=`, `GET /api/geo/cities/search?q=` | GeoNames cities and towns |

---

## 13. Testing and QA

**Backend tests** (`backend/tests/`): **79 tests**, all passing in the last full run (2026-11-13 16:13 UTC, 5 min 38 s).

| File | What it covers |
|---|---|
| `test_live_pipeline.py` | Live data, freshness, outage handling, no historical substitution, preprocessing identity, versioning, integrity fingerprint |
| `test_live_jobs_reports.py` | Real progress, cancel, PDF, boundaries |
| `test_supervised.py` | Labels, splits, features, persistence, API, rollback, live inference, Phase 2 policies |
| `test_reference.py` | Parsing, idempotency, versioning, de-duplication, layer API, benchmark honesty |
| `test_workspace.py` | Workspace search/sort, reversible archive, compare caveats, timeline, dashboard |
| `test_pollutants.py` | City index per state + search, pollutant registry honesty, NO₂ QC report, version keeping, z-score calibration, ramp layer, NO₂ live pipeline |
| `test_validation_scheduler.py` | Districts and coverage, watch validation/lifecycle, run-due scheduling, minimum-years rule, calibrated threshold and severity bands, no flag without a spread estimate, Mantel-Haenszel statistic, validation honesty, non-methane PDF, gzip, registry fields |

**Browser QA** (headless Chrome via CDP, screenshots in `qa-overnight/`)

| Script | Coverage | Last result |
|---|---|---|
| `qa-probe.mjs` | Diagnostic probe (no assertions) | exit 0 |
| `qa-plume.mjs` | Ground plume on the Explore globe | 16/16 |
| `qa-explore.mjs` | Explore globe, terrain, buildings, navigation, reference layer, 2D↔3D view kept, fullscreen enter/exit | 58/58 |
| `qa-p0.mjs` | 2D/3D, render recovery, fullscreen fallback on both globes | 13/13 |
| `qa-workspace.mjs` | Workspace, compare, timeline, dashboard, evidence ledger | 18/18 |
| `qa-pollutants.mjs` | Pollutant pages vs API, live selector + NO₂ rendering (units, no plume), cities/districts per state, city search + fly-to, NO₂ globe layer + legend vs API, overview/registry/validation consistency audit | 39/39 |
| `qa-3d.mjs` | 3D modes | 15/15 |
| `qa-perf-layers.mjs` | All seven pollutant layers at once: API latency and size, time to render (≤ 3 s each), frame rate, primitive leaks, heap, legend units, city fly-to | 9/9 |
| `qa-live.mjs` | Live workflow, outage, PDF, ML display, mobile, Sources | 59/59 |

**Run everything:**

```bash
powershell -ExecutionPolicy Bypass -File qa-run-all.ps1
```

This runs type-check, build, backend tests and all browser suites, with logs in `qa-logs/`.

---

## 14. Documentation index

| Document | Content |
|---|---|
| `README.md` | Original project README (data pipeline, configuration, security) |
| `docs/LIVE_INVESTIGATION_ARCHITECTURE.md` | Pipeline B design |
| `docs/OVERNIGHT_DEVELOPMENT_REPORT.md` | Live / ground-plume integration report |
| `docs/SUPERVISED_ML.md` | Supervised pipeline, dataset, evaluation |
| `docs/SUPERVISED_ML_VALIDATION_REPORT.md` | Model validation report |
| `docs/SUPERVISED_ML_PHASE2.md` | Bias, leakage, ablation, v2.1 protocol |
| `docs/PHASE3_REFERENCE_DATA.md` | SRON/CAMS ingestion, matching, benchmark, readiness |
| `docs/SCIENTIFIC_VALIDATION.md` | Multi-pollutant validation against independent references (OMI, MODIS, FIRMS, GPPD) |
| `PROJECT_COMPLETION_MATRIX.md` | Completed / partial / missing / blocked modules and acceptance criteria |
| `PROJECT_EXECUTION_LOG.md` | Execution log (resume point) |
| `docs/ML_ARCHITECTURE.md` | ML lifecycle, approach per pollutant, promotion rule |
| `docs/MODEL_EVALUATION.md` | Methane v3 study and head-to-head (real results) |
| `docs/GROUND_TRUTH_INTEGRATION.md` | Connectors, coverage, credentials needed |
| `docs/DATA_SOURCES.md` | Every data source, licence and independence |
| `docs/DATASET_PROVENANCE.md` | Dataset sizes, periods, hashes, backups |
| `docs/LIVE_INVESTIGATION.md` | Live workflow as implemented |
| `docs/API_DOCUMENTATION.md` | All endpoints (generated from the code) |
| `docs/SECURITY_AUDIT.md` | Security findings |
| `docs/DEPLOYMENT_GUIDE.md` | Run, test, train, update, back up |
| `docs/KNOWN_LIMITATIONS.md` | Scientific, ML, data, engineering limits |
| `docs/TEST_RESULTS.md` | Final regression results |
| `docs/VERIFICATION_AND_VISUALISATION.md` | Verification classes, evidence kinds, view modes, measured vs thermal-inspired, freshness, live-only |
| `docs/POLLUTANT_LABEL_ASSESSMENT.md` | Why supervised models are not justified for the six non-methane pollutants |

---

## 15. Data safety and integrity

- **Methane historical archive unchanged:** 96,278 observations; fingerprint `f4de5ed2…6924f69` verified after every phase (`test_live_pipeline.py`).
- **Pollutant archive extended additively:** 2019-01 → 2026-10; nothing was deleted or overwritten. The database was backed up with SQLite's online backup and integrity-checked before the expansion (`qa-backups/validation-20261113/gasguard.db`).
- **Nothing destroyed:** no historical observation, investigation, model file or label was deleted or overwritten. Schema changes are additive only.
- **Model safety:** no model was automatically promoted. The active configuration is XGBoost v2.0.1 (experimental) plus Isolation Forest v1.0.0.
- **Backups** of the database and edited files are in `qa-backups/`.
- **Database concurrency:** connections use a 30 s busy timeout, so concurrent live jobs, watches and ingestion wait instead of failing. WAL journal mode is recommended for heavier concurrent use but was not switched on.
- **Secrets** stay in `backend/.env` on the server side and are never sent to the browser.

---

## 16. Known limitations and open items

**Scientific**
- Satellite methane anomalies are not leak detections; field verification is required.
- The supervised model has weak skill (precision about 4%) and is experimental.
- SRON/CAMS share GasGuard's sensor, so agreement with them is not validation.
- The labelled sites are geographically concentrated.
- OpenStreetMap infrastructure context is often unavailable (Overpass outages).
- **Non-methane pollutants:**
  - Thresholds are alert budgets, and validation shows consistency with independent references, not accuracy.
  - Ground-monitor validation (CPCB/OpenAQ) is blocked: no API key is configured.
  - No independent NO₂/SO₂/HCHO/CO column product is available.
  - Static power-plant data cannot date events.
  - Satellite columns are not surface concentrations.

**Globe reliability (completed and browser-verified with `qa-p0.mjs`, 13/13)**
- **2D/3D:** switching works on both globes with OSM buildings and Photoreal. 3D Tiles are hidden in 2D, where Cesium cannot project them, and restored in 3D. The view is kept, repeat clicks during a morph are ignored, and Photoreal's hidden globe is shown again in 2D.
- **Render recovery:** a render-loop error no longer freezes the globe. 3D Tiles are hidden and rendering restarts, at most 3 times, with a message.
- **Tile failures:** runtime failures of building and Photoreal tiles are reported.
- **Fullscreen:** when the browser refuses or ignores the Fullscreen API (embedded browsers), the globe expands to fill the window instead; Esc exits.
- **First render:** Natural Earth II base imagery appears within about 1 s; OSM buildings load only within 60 km of the ground. Measured with `qa-perf.mjs` (headless, so indicative only):
  - `/live` imagery: 3.9 s → 1.1 s;
  - `/live` tiles loaded: 17.3 s → 10.1 s.

**From the latest browser audit**
- Fixed:
  - **2D/3D camera:** switching now keeps the investigated area in view.
  - **Mobile Live layout:** the legend is collapsible and controls no longer cover the globe.
  - **Score wording:** finding chips read "score", not "P".
  - **Sources table:** compares every model on the same test labels.
  - **Calm wind:** METAR calm now shows as "calm".
- Not fixed:
  - **Historical title:** now reads "Methane · atmospheric column anomaly", with the infrastructure shown as context only.
  - **Flag counts:** the header now says "N reported findings (the N most anomalous of M model-flagged cell-months)". The month panel says it counts all flagged cells. Both numbers were correct: the archive pipeline reports at most 8 findings.
  - **S5P truncation:** the layer request limit was raised to 20,000, and a visible notice appears whenever a layer is still truncated.
  - **List clutter:** past QA runs can be archived (hidden, reversible) in the workspace. New QA runs are tagged automatically. Existing records were not deleted or reclassified.
- **Still open:**
  - tile load time is still several seconds on slow connections;
  - QA records created before tagging existed are untagged; archive them manually if needed.
