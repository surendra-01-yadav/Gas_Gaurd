# GasGuard AI — Overnight Development Report

Date: 2026-11-12/13 · Scope: the items left pending after Pipeline B (live investigation) was built and tested.

## A. Overall status: **NEARLY READY**

The full workflow runs end to end on real providers and passes automated tests: open the Earth → select an area → live investigation → real backend stages → model inference on newly acquired Sentinel-5P data → findings on the map → fly to the ground → ground-anchored plume → explanation → LIVE PDF. The remaining items are listed in section G (for example, OSM infrastructure context was unavailable all night because the public Overpass servers were down).

## B. Work completed

1. **One shared ground-plume module** (`frontend/src/live/groundPlume.ts`), used by every Cesium view: the main globe, the live page and the historical detail view.
   - The origin height comes from `sampleTerrainMostDetailed`, so the plume starts on the terrain surface.
   - Ground features: a concentrated source disc, a pulsing emission ring, and an illustrative affected area (elongated downwind when wind exists, circular otherwise).
   - Particles: three systems (ground jet, a rising column that widens, and a ground-hugging spread). Drift follows real wind at the overpass hour; with no wind record the spread is radial and labelled "Illustrative radial dispersion · no wind data".
   - Visibility was raised at normal zoom (the previous plume was too small and weak), and the particle budget is capped at roughly 560–720 live particles.
2. **Severity bands** applied everywhere: critical (red) ≤0.5th score percentile, high (orange) ≤1st, moderate (yellow) ≤5th, low (blue).
   - Applied to markers, footprints, plume, finding chips, legends, the historical ground view, the main globe and the PDF map.
   - Each place states that severity is a score band, not a leak probability.
3. **The floating 3D chart is replaced by the real Earth:**
   - **Explore (main globe):** clicking a finding, or "View on 3D Earth" in the visual results, flies the same globe down to the ground and mounts the plume there. A compact bar shows HISTORICAL, the severity colour, the label, the observed value and an Exit button. The Three.js panel no longer opens.
   - **Investigation detail:** "View on 3D Earth" opens `HistoricalGroundView` (Cesium Earth, HISTORICAL label) instead of the Three.js modal.
4. **Live investigation is integrated into the existing pages:**
   - Explore has a **"Live investigation · latest data"** button that hands the current state, city, GA, point or drawn polygon to `/live`.
   - The historical "Investigate" button keeps its label (the existing QA scripts depend on it) and gains a caption: "Investigate = historical archive 2024–25".
   - The Investigations and Reports pages show a separate **LIVE** list. The archive lists are labelled **HISTORICAL**.
5. **Real backend progress** (`backend/app/live_jobs.py`).
   - Endpoints:
     - `POST /api/live/jobs` and `GET /api/live/jobs/{id}`
     - `POST /api/live/jobs/{id}/cancel`
     - `POST /api/live/investigations/{id}/refresh-job`
   - The pipeline itself reports six stages as the work happens: acquiring → coverage → preprocessing → ML inference → evidence → geographical results.
   - Handled cases:
     - A duplicate request joins the job already running.
     - A job that runs past 300 s is reported as timed out.
     - Cancellation stores no result.
     - A provider failure marks the stage failed and the later stages "not reached".
     - The UI gives up after 6 failed polls and shows an error instead of loading forever.
   - The timed progress animation is gone.
6. **Separate acquisition and processing dates.**
   - Acquisition is the newest valid overpass. Processing is the L2 timestamp in the S5P `PRODUCT_ID`. Earth Engine ingestion time is also kept.
   - Each finding carries its own processing date and product ID.
7. **Plain-language explanation sections:** What was observed? · Why was it flagged? · Where was it observed? · Possible source · Environmental conditions · Evidence quality · Limitations. Model inputs and other technical detail sit in an expandable "Technical details" block.
8. **LIVE PDF report** (`backend/app/live_report.py`; `GET /api/live/investigations/{id}/report`, `GET /api/live/reports`).
   - It carries a LIVE INVESTIGATION banner.
   - It includes every item requested: ID, investigation time, acquisition and processing dates, area and coordinates, gas, concentration, baseline, deviation, score, model version, severity, evidence quality, provider, wind (modelled and measured), missing data and limitations.
   - The map is a vector drawing of the AOI, the scored cells and the coloured finding footprints.
   - Historical PDFs now carry "HISTORICAL INVESTIGATION".
9. **City boundaries:** Nominatim search returns OSM boundary polygons, so choosing "Ahmedabad · boundary" investigates the actual city polygon.
10. **Map controls in the live and historical views:** Satellite / Hybrid (Esri roads and labels) / Street / Photoreal, plus 2D/3D, reset camera and fullscreen.
    - Imagery layers are replaced on each switch, never stacked; this is tested.
    - Leaving Photoreal releases its tileset to free GPU memory.
    - Photoreal is labelled as covering only places where Google has data.

## C. Defects fixed

| Defect | Root cause | Fix |
| --- | --- | --- |
| Cesium stopped rendering ("semiMajorAxis must be ≥ semiMinorAxis") | The pulsing ring's two radii came from separately timed callbacks, so occasionally minor > major | One phase value sampled per frame in `scene.preRender` and shared by both radii; the listener is removed on dispose |
| "CH₄" printed as a box in the PDF | The subscript glyph is missing from Helvetica | `_safe()` maps unsupported glyphs (₄ ≤ ≥ ±) to plain text; stored live PDFs regenerated |
| The observed value disappeared from the main-globe finding view | It used to appear only in the removed floating panel | Value shown in the ground-view bar |
| The plume was too small and pale (user report) | Small particle sizes, low alpha, close camera | Larger particles, ground layers, camera at 2.3–3.2 km with −28° pitch |
| Explore → `/live` with a drawn polygon | Polygons are too long for a URL | AOI passed through `sessionStorage` (`?aoi=session`) |

## D. Files modified (backups in `qa-backups/overnight-20261112/`, including a copy of `gasguard.db`)

- **Backend**
  - `app/live_pipeline.py`: progress hooks, cancellation, severity bands, acquisition/processing dates, explanation sections.
  - `app/live_providers.py`: S5P image catalogue (product ID, L2 and ingestion times), Nominatim boundaries.
  - **New** `app/live_jobs.py` and `app/live_report.py`.
  - `app/main.py`: job and report endpoints.
  - `app/investigations.py`: HISTORICAL line in the archive PDF.
  - **New** `tests/test_live_jobs_reports.py`.
- **Frontend**
  - **New** `src/live/groundPlume.ts`, `src/components/HistoricalGroundView.tsx` and `src/components/LiveInvestigationList.tsx`.
  - Rewritten `src/components/LiveEarth.tsx`.
  - `src/pages/LivePage.tsx`, `ExplorePage.tsx`, `InvestigationDetailPage.tsx`, `AnalysisPage.tsx`, `ReportsPage.tsx`.
  - `src/components/CesiumGlobe.tsx`: shared plume, severity palette.
  - `src/components/VisualResults.tsx` (labels) and `src/live/types.ts`.
- **QA**
  - `qa-live.mjs`: real-progress, render-error, map-mode, 2D, Explore hand-off, historical ground view, Reports/Investigations, PDF and multi-viewport checks; screenshots go to `qa-overnight/`.
  - `qa-plume.mjs`: rewritten for the ground view (old version in `qa-backups/qa-plume.mjs.before-groundview`).

## E. Test results (all executed this session; logs in `qa-logs/`)

| Test | Status | Evidence |
| --- | --- | --- |
| TypeScript | PASS | `qa-logs/summary.txt`: `tsc exit=0`; re-run after the last edits: no output |
| Production build | PASS | `qa-logs/build.log`: `✓ built in 14.47s`, `build_exit=0` (chunk-size warning only) |
| Backend tests | PASS | `qa-logs/backend-tests.log`: **21 passed** (15 pipeline + 6 jobs/reports) against the real providers; PDF test re-run after the glyph fix: 1 passed |
| Browser QA (existing) | PASS | qa-probe exit 0 · qa-explore **53/53** · qa-3d **15/15** · qa-plume **16/16** (updated for the ground view) |
| Live pipeline | PASS | qa-live A–D: Gujarat LIVE (obs 2026-11-07, newer than the 2025-12 archive), Himachal 22% coverage disclosed, 86°N INSUFFICIENT_EVIDENCE, blocked provider gives LIVE_DATA_UNAVAILABLE with nothing substituted; stages observed `running→done` on a cache-bypassing refresh |
| 3D visualization | PASS | qa-live F/G: plume origin = source coordinates, origin height = independent terrain sample (< 1 m), 3 systems / 562–720 particles, one plume after each switch, no Cesium error panel, camera ≈ 2.3 km from source, wind drift only with wind, historical plume on terrain with radial dispersion, map modes don't duplicate layers, 2D↔3D |
| Database integrity | PASS | `PRAGMA integrity_check = ok`; historical fingerprint `f4de5ed2bb73…924f69` identical before and after (96,278 rows); model registry unchanged |
| PDF reports | PASS | Live PDF valid (`%PDF-`, ≈17 KB); contains LIVE INVESTIGATION, processing date and limitations, and not HISTORICAL; downloadable from the Reports page (qa-live) |

`qa-live`: **65/65 checks passed**, no uncaught exceptions or console errors, at 390, 768, 1366 and 1440 px wide. The first full run had 3 qa-live and 1 qa-plume failures (section C and the QA fixes); both suites were re-run and pass.

## F. Scientific limitations (unchanged and shown in the UI and PDF)

- Sentinel-5P CH₄ is offline-only: about a 3–5 day delay, roughly one overpass a day, and gaps under cloud, snow and water. The newest data is never instantaneous.
- It measures column-averaged methane over 5.5 × 7 km footprints, scored as 30-day medians on 27.75 km cells. It cannot locate a pipeline, building or leak point. Plume origins are illustrative unless Carbon Mapper detected a plume inside the cell.
- The Isolation Forest has no labelled leaks, so no accuracy or leak probability is claimed; severity is a score-percentile band. A cell can be flagged while sitting below its seasonal baseline (it is flagged against the India-wide window median), and the explanation says so.
- NASA EMIT is sparse over India (newest India plume granule 2024-10). CAMS is HISTORICAL model context only. Wind is modelled (Open-Meteo); METAR is measured but only at airports and only for the current hour.

## G. Remaining work

- **OSM infrastructure context:** Overpass servers were at capacity or timing out all night, so every finding shows "infrastructure context unavailable". The adapter, mirror fallback and caching are in place; nothing was faked.
- Photoreal 3D: coverage over Indian cities is sparse, and GPU memory wasn't re-measured on an RTX 3050; the tileset is released when leaving the mode.
- The Explore main globe shows the live result only after handing off to `/live`. Live findings are not drawn as markers on the Explore globe itself.
- The `AnomalyAnalysis` / `AnomalyVolume` Three.js components are still in the codebase but no longer reached from any UI flow; they can be deleted later.
- In-memory jobs are lost if the API restarts. The UI reports "unknown or expired job" rather than hanging.
- The production bundle is over 3 MB (Cesium); code-splitting wasn't attempted.

## H. Screenshots (`qa-overnight/`, all from the running application)

| # | File |
| --- | --- |
| 1 | `01-global-3d-earth.png` |
| 2 | `02-city-3d-buildings-mumbai.png`, `02b-city-3d-buildings-delhi.png` |
| 3 | `03-terrain-himalaya-garhwal.png` |
| 4 | `04-live-workflow-progress.jpg` |
| 5 | `05-ground-plume.jpg` (West Bengal, critical, wind-driven) |
| 6 | `06-selected-anomaly-explanation.jpg` |
| 7 | `09-live-report-page1.png`, `09-live-report-page2.png` (rendered from the generated PDF) |
| 8 | `08-mobile-layout.jpg`, `J-mobile-finding-panel.jpg` |
| extra | `07-historical-ground-view.jpg`, `A–D` live outcome states, `F-*` footprint and area overlay, `FG-*` switching between findings |

## I. Database preservation

| Item | Before | After |
| --- | --- | --- |
| `PRAGMA integrity_check` | ok | ok |
| Historical training rows (`external_observation`, non-demo) | 96,278 | 96,278 |
| Historical fingerprint (SHA-256) | `f4de5ed2…6924f69` | identical |
| Model registry | `s5p_ch4_iforest v1.0.0`, active, created 2026-11-10 | unchanged (no retraining) |
| `investigation` / `anomaly_finding` / `evidence_observation` | 94 / 553 / 6,481 | 98 / 585 / 6,801 — additions only, made by the existing QA scripts' archive "Investigate" runs; all earlier IDs kept |
| `generated_report` (historical PDFs) | 11 | 11 |
| `live_investigation` / `live_observation` | 34 / 3,874 | 57 / 5,992 — additions from tests and live runs, in separate tables |

Schema changes: none to existing tables. Backup: `qa-backups/overnight-20261112/gasguard.db.bak`.
