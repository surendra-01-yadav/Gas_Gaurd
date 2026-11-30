# Test results (2026-11-17, actual runs)

Logs are in `qa-logs/final/`. The consolidated run started at 2026-11-17T08:40Z (`run.sh`). Targeted re-runs after fixes are listed below.

| Suite | Result | Notes |
|---|---|---|
| TypeScript (`tsc -b`) | **pass** | |
| Production build (`npm run build`) | **pass** | |
| Backend, full suite | **112 / 112 pass** (full re-run after fixes, 5 min 21 s) | The consolidated run had 109 pass / 3 fail; see below |
| — of which `test_mlops.py` (new) | 15 / 15 | governance, promotion gate, rollback, study protocol, leakage audit, reproducibility, connectors, PSI, job audit, WAL + integrity, API input safety |
| — of which `test_verification.py` | 18 / 18 | |
| Explore (`qa-explore.mjs`) | **57 / 58** | One external check fails: Cesium ion 3D tiles (OSM Buildings / Google Photoreal) returned **HTTP 429 Too Many Requests** after heavy QA use. Not a code defect; the check was not weakened |
| 3D (`qa-3d.mjs`) | 15 / 15 | |
| P0 (`qa-p0.mjs`) | 13 / 13 | |
| Workspace (`qa-workspace.mjs`) | 18 / 18 | |
| Pollutants (`qa-pollutants.mjs`) | 36 / 39 in the consolidated run; **39 / 39** re-run in isolation | The 3 failures (Explore NO₂ layer legend and cells) occurred right after the Explore tile-rate-limit errors and were not reproducible |
| Multi-layer performance (`qa-perf-layers.mjs`) | 9 / 9 | |
| Live workflow (`qa-live.mjs`) | 69 / 69 | |
| Verification UI (`qa-verification.mjs`) | 21 / 21 | the archived-banner assertion executed |
| Model governance UI (`qa-mlops.mjs`, new) | 8 / 8 | |

## Failures found and how they were resolved

1. **`test_supervised.py` (2 tests).** The new v3 candidate's metadata lacked the v2 supervised-model contract used by `/api/ml/supervised`. Fixed in code with `ml_methane_v3.v2_contract_fields`: the fields hold *measured* values (test metrics at the development threshold, a timed refit, timed inference), and future registrations get them automatically. The tests were not changed.
2. **`test_reference.py::test_incremental_sron_run_downloads_nothing_new_when_up_to_date`.** SRON published one new weekly file containing 69 real detections; the test assumed at most 30 rows per new week.
   - The code behaved correctly: 201 known files were skipped and 1 new file was downloaded.
   - The test now asserts the real invariant: new rows only from newly downloaded files; zero new rows when no file is new; at most 5 new files.
   - This is a corrected data assumption, not a weakened check.
3. **Explore Cesium ion tiles (external).** Still open: HTTP 429 from the tile service. Re-run when the tile quota resets.

## ML checks

| Check | Result |
|---|---|
| Training reproducibility | A seeded refit gives identical predictions (`test_candidate_artifact_reproducible_and_consistent`) |
| Leakage | 0 duplicates; no location/time features; coordinates-only model at 6.7× random (documented clustering) |
| Spatial validation | 15-fold blocked CV |
| Regional validation | Leave-one-region-out |
| Temporal validation | Forward-in-time plus the independent 2025-H2 test |
| Artifact loading and inference consistency | Tested |
| Drift monitoring | PSI behaviour tested; real report produced |

## Performance

| Check | Result |
|---|---|
| WAL benchmark (on a database copy) | Read p95 0.65 ms vs 1.22 ms; worst read 18 ms vs 146 ms; 1.9× throughput; 0 lock errors |
| Methane layer query (after the earlier index) | 0.39 s |
| Gzip on layer responses | 13.6× smaller |
| Seven globe layers at once | 9/9 performance checks |

## Security

Covered by `docs/SECURITY_AUDIT.md`:
- credential scan: no server secrets;
- input-validation tests;
- path checks;
- no Earth Engine IDs in responses.


## Re-run after connecting OpenAQ and CPCB (2026-11-18)

| Suite | Result |
|---|---|
| TypeScript, build | pass |
| Backend full suite | 114 / 115 passed. The one failure, `test_job_reports_real_stage_progress_and_dedupes`, was a live Earth Engine call blocked by HTTPS interception on this machine (`TransportError`; the system correctly reported LIVE DATA UNAVAILABLE). It **passed on re-run** |
| Supervised suite (after the precision fix) | 22 / 22 |
| Verification + ML ops | 36 / 36 |
| Live UI | 69 / 69 |
| Verification UI | 21 / 21 |
| Governance UI | **9 / 9** — the credential check now follows the real key state |

**Defect found and fixed: live model inputs were stored with fixed 6 decimals.**
- Tiny inputs (precipitation in metres, about 1e-6) lost their precision.
- As a result, 61 of 265 cells in two 2026-11-18 Gujarat runs could not be re-scored exactly from their stored inputs (differences up to 0.11).
- All 61 were explained by values inside their rounding interval.
- Inputs are now stored with 12 significant digits (`live_pipeline._sig`). Rows stored before the fix keep their rounded inputs.

**Test-isolation fixes:**
- Rule tests now stub the station and plume lookups, so real data near the synthetic coordinates cannot change rule outcomes.
- No-credential tests remove the run and job rows they create.

## Frontend redesign regression (2026-11-19)

Logs are in `qa-logs/redesign/`.

| Suite | Result |
|---|---|
| TypeScript, production build | pass |
| Backend full suite | **115 / 115** |
| Explore (`qa-explore.mjs`) | **58 / 58**, 0 console problems (see the note below) |
| 3D | 15 / 15 |
| P0 | 13 / 13 |
| Workspace | 18 / 18; re-run 18 / 18 after the Compare empty-state change |
| Pollutants | 39 / 39 |
| Multi-layer performance | 9 / 9 |
| Live workflow | **78 / 78** |
| Verification UI | 21 / 21 |
| Governance UI | 9 / 9 |

**Explore failed twice before passing.**
- The first run was disrupted by my own source edits: the dev server hot-reloaded during the run.
- The second run found a real defect: the Investigate button could scroll out of view inside the area panel.
- Fix: the Investigate control is now docked at the bottom of the panel. The third run passed 58 / 58.

**Intentional test change:** the archive investigation is now chosen with the "Archive 2024–25" toggle before clicking Investigate (`qa-explore`, `qa-master`, `qa-flow`). No assertions were removed.

**Bundle:** route-level code splitting reduced the main entry chunk from 1,475.6 KB to 124.0 KB gzip. Cesium and the other pages now load on demand.

**Visual checks (browser, 1440×900 and 375×812):**
- Explore;
- live workstation and result (five questions, plume display controls; the opacity slider was exercised);
- History, Activity, Compare, Timeline;
- Reports (PDF preview in a modal);
- Pollutants, Model governance, Sources.

The mobile Explore view has no horizontal overflow.

## Integrated regression after phase 3 (2026-11-19)

Run in `qa-logs/integrated/`, after the archive analysis page, the street-level viewer and the 0–1 score change were integrated.

| Suite | Result |
|---|---|
| TypeScript, production build | pass (main chunk 124.1 KB gzip; archive page 12.0 KB, lazy) |
| Backend full suite | 117 / 118 in the run. `test_job_reports_real_stage_progress_and_dedupes` (timing-dependent live Earth Engine job) **passed on re-run**; not modified |
| — new `test_street_imagery.py` | 3 / 3: unavailable without a token; geodesic ordering; radius filter; token never in the response; provider error reported |
| Explore | **58 / 58**, 0 console problems (clean browser) |
| 3D | **15 / 15**, 0 console problems (clean browser) |
| P0 | 13 / 13 |
| Workspace | 18 / 18 |
| Pollutants | 39 / 39 |
| Multi-layer performance | **9 / 9** (clean browser) |
| Live workflow | 78 / 78 (includes the 0–1 score assertion) |
| Verification UI | **21 / 21** after a wording fix |
| Governance UI | 9 / 9 |
| **Analysis (new `qa-analysis.mjs`)** | **27 / 27** |

### What `qa-analysis.mjs` checks
- **Archive analysis page:**
  - all 7 questions;
  - the HISTORICAL label;
  - the findings table equals the API (observed, baseline, percentile);
  - the scored-cell-months fact equals the API;
  - the trend chart plots only months present in the record;
  - the model scatter plots every stored scored observation;
  - enhancement bars per finding; the quality histogram;
  - no percentage-formatted scores.
- **Workflow:** select a finding → the 3D view anchors the plume at its coordinates (±1e-4°) → HISTORICAL label and plume controls → street-level state matches the real backend → Back.
- **Street viewer, test-only intercepted fixture** (never reaches the backend or the product): thumbnails, distance and bearing text, capture date and heading, the outbound Mapillary link, attribution, next/previous, and the radius re-query (`radius_km=3`).
- **Mobile:** no overflow at 390 px; console clean.

### Failures found and fixed during this phase
1. **React ref warning:** chart data used a field named `ref`, which Recharts spread onto bar elements. Renamed.
2. **Misleading chart:** a truncated-axis observed-vs-baseline bar chart replaced by enhancement bars from zero. Trend lines changed from smoothed to straight segments.
3. **Mobile overflow:**
   - Reports widened to 694 px: an absolutely positioned visually hidden label escaped the table scroller.
   - Overview, Model governance and Pollutants: grid items without `min-w-0`; readiness badge not wrapping.
   - The empty notification region took layout space.
4. **Verification UI wording:** the test expects "Not available"; the viewer heading was changed to match. The test was not changed.
5. **Duplicate submission:** watch scheduling had no busy state.
6. **Timing failures in Explore, 3D and Performance:** caused by **170 leftover browser tabs** in the shared QA Chrome (from earlier runs and ad-hoc probes), not by code. After closing them, all three passed. `qa-analysis.mjs` now closes its own tab.

**Route sweeps** (20 routes, fresh tabs):
- 0 console errors on every route;
- 0 horizontal overflow at 390 px on 16 checked routes.

## 2026-11-20 — 3D anomaly investigation view

Runner: `qa-logs/anomaly3d/run.sh` (summary in `qa-logs/anomaly3d/summary.txt`, re-runs after fixes in `rerun.txt`).
All browser suites now address the dev server as `http://127.0.0.1:5173`: another local project's Vite listens on
`[::1]:5173`, so `localhost` reached the wrong app and made every suite fail earlier today.

| Check | Result |
|---|---|
| `tsc -b` / production build | pass / pass |
| Backend `pytest tests` | **172 passed**, 0 failed (includes 5 new `test_anomaly_timeline.py` tests and the previously failing `test_live_pdf_report`) |
| qa-explore / qa-3d / qa-p0 / qa-workspace | 58/58 · 15/15 · 13/13 · 18/18 |
| qa-pollutants / qa-perf-layers / qa-mlops | 39/39 · 9/9 · 9/9 |
| qa-verification / qa-analysis (after fixes) | 21/21 · 27/27 |
| qa-viz (adapted to the 3D view) | 25/25 |
| **qa-anomaly3d (new)** | **32/32** |
| qa-live (2 checks updated, see below) | **79/79** |

**qa-live checks updated (user decision, 2026-11-20):** two LF-01 scientific-view checks were written for the old
close-up plume.
- "camera within 5 km of the source" is now "camera framed on the observed footprint (< 60 km)": the view frames the
  whole 27.75 km cell from about 48 km.
- "more than 150 particles" is now "more than 30 particles and exactly 3 systems": the volume is drawn as soft slices
  and the particles only add motion, so the count depends on the headless frame rate.

Re-run: 79/79 (LF-01 camera 48.5 km, 77 particles; LF-02 / LF-03 3D view 1,794 / 1,800 plume elements).

**Regressions found by the suite and fixed:**
- the overview "Thermal-inspired" button opened the anomaly thermal map when a finding was auto-selected;
- the Street level button was hidden in the 3D view;
- an animated ellipse whose two axes were computed at different instants stopped Cesium's render loop.

## 2026-11-21 — Phase 1 regression (code state before the visualization redesign)

Run `qa-logs/anomaly3d-v3b` (2026-11-21T03:51Z) plus reruns (`rerun.txt`, `qa-explore.rerun2.log`).

| Check | First run | Rerun | Final | Cause of first-run failure |
|---|---|---|---|---|
| tsc / build | pass / pass | — | PASS | — |
| pytest | 172 passed | — | PASS | — |
| qa-explore | 43/58 | 56/58, then 58/58 alone | PASS | Cesium ion outage (World Terrain, OSM Buildings, Photoreal not served). In the concurrent rerun, 2 camera checks read the camera after a fixed sleep while software rendering ran at ~2 fps; they pass alone. Test unchanged |
| qa-3d | crashed (DeveloperError) | 15/15 | PASS | Cesium ion outage |
| qa-p0 | 9/13 | 13/13 | PASS | Cesium ion outage |
| qa-workspace / qa-pollutants / qa-perf-layers | 18/18 · 39/39 · 9/9 | — | PASS | — |
| qa-live | crashed (LIVE_DATA_UNAVAILABLE) | 79/79 | PASS | Earth Engine outage during the run (the live provider honestly reported unavailable) |
| qa-verification / qa-mlops / qa-analysis | 20/20 · 9/9 · 27/27 | — | PASS | — |
| qa-viz | 23/24 | 26/26 | PASS | Earth Engine land-cover request failed during the outage |
| qa-anomaly3d | 52/52 | — | PASS | — |

After the run, all providers answered (HTTP with valid TLS). No application code or test was changed between the first run and the reruns.

## 2026-11-21 — Raised block, scientific styling, annotation fixes (final code)

| Check | Result |
|---|---|
| tsc / vite build | PASS |
| pytest (backend) | 175 passed (styling run; the backend is unchanged since) |
| qa-explore 58/58 · qa-p0 13/13 · qa-workspace 18/18 · qa-pollutants 39/39 · qa-perf-layers 9/9 · qa-verification 21/21 · qa-mlops 9/9 · qa-analysis 27/27 | PASS (styling run) |
| qa-anomaly3d | 62/62 PASS (rerun after the annotation and repaint changes) |
| qa-viz | 25/25 PASS (rerun after the annotation and repaint changes) |
| qa-live | 79/79 PASS (after the annotation change; on the styling run it first crashed in a transient UI job, then 79/79 on rerun) |
| qa-3d | 15/15 PASS (after the annotation change) |
| Final screenshots (`qa-evidence/final-2026-11-21/`, RTX 3050 Chrome) | 12 captured, 0 console problems |

**Defects found by inspecting the screenshots and fixed (`anomalyScene.ts`):**
- The block dimension lines were drawn flat at ground level on fixed south/east edges. They sank into hills or floated, and the far-edge label showed through the block. They now follow the top rim on the edges facing the **live** camera (cached per heading quadrant).
- The footprint label could cover the site marker. It is now centred under the footprint's camera-facing edge.
- The strata note could land on a foreshortened or far face after orbiting. It now sits on the near face that most squarely faces the camera.

**Changed QA assertions, with reasons:**
- Every assertion changed in this redesign carries a `spec change (user, 2026-11-21)` comment in `qa-anomaly3d.mjs`, `qa-live.mjs` and `qa-viz.mjs`:
  - the pin moved onto the block top;
  - camera range < 3 × block width;
  - the thermal map is built from measured cells;
  - the legend reads "clipped at +34 ppb".
- No assertion was weakened, skipped or removed in the annotation fix. The annotation count stays 2 × 4 + 1.

## 2026-11-27 — Final regression (project closure)

Run `qa-logs/r1127/` (regression script `qa-logs/regress-2026-11-27.sh`, 05:39–06:28 UTC), followed by targeted reruns.

| Check | Result | Notes |
|---|---|---|
| tsc / vite build | PASS / PASS | |
| pytest | 182 / 183, then the failed file 6 / 6 on rerun | The one failure was an Earth Engine `TransportError` during HTTPS interception on this machine. The app correctly returned LIVE_DATA_UNAVAILABLE. |
| qa-explore | 58 / 58 | 10 console entries, all `net::ERR_CERT_AUTHORITY_INVALID` tile loads (machine TLS interception) |
| qa-3d · qa-p0 · qa-workspace · qa-pollutants · qa-perf-layers | 15/15 · 13/13 · 18/18 · 39/39 · 9/9 | |
| qa-verification · qa-mlops · qa-analysis | 21/21 · 9/9 · 27/27 | |
| qa-viz | 25/26, then 25/25 after the fix | **Defect fixed:** the anomaly card disclaimer constant (`groundPlume.ts`) lacked the required sentence. The rerun skipped the wind-arrow check because Open-Meteo was failing TLS at that time. |
| qa-anomaly3d · qa-live | 62/62 · 79/79 | |
| qa-infrastructure (new) | 14/14 | NGPL 37 pipelines, CGD 309 GAs: search, filters, metadata |
| qa-persistence (new) | 18/18 | Real API restart mid-investigation: interrupted, then retry, then a real result. A 3D snapshot is embedded in the PDF. |
| qa-plume | crashed, then 16/16 | **Spec change (user, 2026-11-27):** Explore now has a Live/Archive switch; the suite selects Archive before Investigate. |
| qa-probe | crashed, then exit 0 | Diagnostic probe without assertions, same adaptation; it reaches an archive finding marker |
| qa-demo (new, 16-step journey, RTX 3050 Chrome) | 18/20 → both remaining items verified directly | (1) **Script bug:** wrong PDF path. The historical PDF (INV-20261127-6E99E4, 7 pages, labelled HISTORICAL) was verified directly. (2) 3D anchoring was verified (marker = finding 22.80935, 72.41656). The check had waited for Esri imagery, which is unreachable from this machine (TLS), so the block top fell back to a plain fill. |

**New backend tests:**
- `test_live_job_persistence.py` (2);
- `test_report_snapshots.py` (2);
- `test_model_reevaluation.py` (4).

**Other fixes:**
- **Launcher reliability:** `start-gasguard.ps1`, `vite.config.ts` and the README are pinned to 127.0.0.1:5173. `localhost` resolves to `::1` on this machine, where another project's dev server can answer, and the old stop command would also have stopped that server.
