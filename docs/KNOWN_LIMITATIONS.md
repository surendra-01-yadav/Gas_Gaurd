# Known limitations (2026-11-17)

## Scientific

- **No anomaly is a confirmed leak, emission source, violation or health hazard.** There are no authoritative confirmation records (`emission_confirmation` is empty).
- **No source location.** Sentinel-5P is analysed on 27.75 km cells (pixels 3.5–7 km), so a source cannot be located within a cell.
- **Columns, not surface air.** Satellite columns are not surface concentrations, and the aerosol index is not PM2.5/PM10.
- **Detector validation:** independent evidence supports the detectors for NO₂ and the aerosol index only. The SO₂, CO, HCHO and O₃ detectors are **not validated** (inconclusive). SO₂ and O₃ *measurements* agree with independent references.
- **SO₂ archive mixes processor versions.** Processor 02.07 (2025) halved the values and their spread, so the mostly pre-2025 baseline under-flags. No harmonised record exists in the catalogue.
- **CO responds to nationwide background years.** The v1.2 background-relative method mitigates this.
- **Thresholds are alert budgets** (≤ 0.5% on the calibration year), not detection limits.

## Machine learning

- **The methane supervised model has weak skill.** Active v2.0.1: test ROC-AUC 0.627 [0.572, 0.678], PR-AUC 0.047 against 0.030 for random. The v3 candidate is not better.
- **Labels are geographically clustered.** They come from targeted acquisitions (a coordinates-only model reaches 6.7× random), which limits transfer to unseen regions. East-India leave-region-out ROC-AUC is 0.43.
- **Scores are rankings, not calibrated probabilities**, and are never shown as leak probabilities.
- **No supervised model for the other six pollutants:** no independent labelled events exist (`docs/POLLUTANT_LABEL_ASSESSMENT.md`).
- **Drift.** Live methane inputs drift from the 2024–25 development data:
  - XCH₄ is about +11 ppb, consistent with global growth;
  - ERA5-Land wind may cover fewer days at the end of live windows.

  Model performance on 2026 cannot be measured until 2026 labels are matched to features.
- **Missing libraries:** LightGBM, CatBoost and MLflow are not installed. HistGradientBoosting and the file/SQLite experiment tracker are used instead.

## Data and integrations

- **Ground monitors (OpenAQ/CPCB):** connected since 2026-11-18, but only recent days exist. OpenAQ's latest endpoint has no history; the CPCB feed is a snapshot. OpenAQ largely republishes CPCB, so the two are not independent. Upstream unit labels are unreliable (OpenAQ CO "ppb" 0–4), so only like-for-like comparisons are used.
- **Satellite vs surface:** NO₂ is weakly associated (ρ 0.16–0.21); SO₂, CO and O₃ show no association.
- **NRTI lag:** SO₂ and O₃ NRTI data lag several days, so they cannot be compared with same-day station snapshots.
- **Intermittent HTTPS interception on this machine:** a self-signed certificate was presented once for `oauth2.googleapis.com`. Retries succeeded; verification was not disabled.
- **ECOSTRESS:** granules are discoverable. Pixel data needs an Earthdata token, so the Landsat surface temperature is used for display.
- **Street imagery:** needs a Mapillary token.
- **OpenStreetMap infrastructure (Overpass):** often unavailable.
- **District boundary geometries:** not integrated. There are 757 district *names* from GeoNames, and the state boundaries are drawn.
- **Pipeline routes:** none. No authoritative open pipeline geometry for India is available, and none is invented.

## Engineering

- Live model inputs stored before 2026-11-18 were rounded to 6 decimals, so some of those older rows cannot reproduce their stored score exactly. New rows keep 12 significant digits.

- **No authentication;** local deployment only.
- **Scheduler** runs only in non-test mode, inside the API process (no external queue).
- **Headless QA renders with SwiftShader,** so frame rates there are lower bounds.

## Update 2026-11-27

- **Re-evaluated methane model** (`docs/MODEL_EVALUATION.md` §6):
  - the test metrics reproduce the registry (ROC-AUC 0.627, PR-AUC 0.047);
  - region-blocked CV ROC-AUC is 0.55 ± 0.12, i.e. no demonstrated skill in unseen regions;
  - a lat/lon-only diagnostic reaches ROC-AUC 0.92 on the test labels, which quantifies the tasking bias of the labels.
- **Live investigations interrupted by an API restart** are recorded as `interrupted` (never as results) and can be retried from the start. They are not resumed automatically mid-stage: a partial Earth Engine acquisition cannot be continued safely.
- **Report snapshots** are user-captured images of the application view. 3D snapshots are captioned as illustrative. Headless capture (SwiftShader) is slow, so capture after the view has settled.
- **PNGRB infrastructure** (37 NGPL pipelines, 309 CGD Geographical Areas) is tabular, with source document and page. There are still no pipeline route geometries; none are drawn or invented.

## Update 2026-12-05 (Phase 1 intelligence)

- **Explanations reproduce 1,316 of 1,368 stored supervised scores** (within 0.002). The 52 that do not were created on or
  before 2026-11-21; their panel explains the recomputed score and says so.
- **Evidence fusion coverage:** Carbon Mapper publishes detections only, so its coverage is unknown. EMIT coverage is
  stored for 2024–2025 only; later findings report independent coverage as unknown, never as "not covered".
- **Events cover only windows that investigations retrieved.** No event is PERSISTENT yet: the live archive spans
  Oct–Dec 2026 (about two independent 30-day windows per cell).

## Update 2026-12-08 (methane v4 study)

- **No supervised model reaches useful precision.** On the independent 2026 set, the best precision at any threshold is about 6%, and PR-AUC is 0.04. Both operating modes are screening aids for prioritising verification, not detections (`docs/ml_v4/04_MODEL_AND_VALIDATION_REPORT.md`).
- **Label geography dominates.** Coordinates alone rank 2026 plumes at ROC-AUC 0.93. Targeted Tanager positives (60% of 2026 positives) have no published coverage, so they have no matching negatives.
- **The validated-conditions check uses development-data ranges** (`data/models/validated_ranges_plume-ds-fa8c817322e1.json`). It flags unusual inputs; it is not a full out-of-distribution detector.
- **The four-state screening outcome (`screening-v1`) uses evidence already on each finding.** A POTENTIAL PLUME still has roughly the model's precision. The tier reduces false alarms by requiring a measured enhancement (−71% false positives on 2026), not by making positives more reliable.
- **EMIT coverage for evidence fusion is still the 2024–2025 file** (`intelligence.EMIT_COVERAGE`). The 2026 coverage file (`emitl2bch4enh_india_2026.json`) is used by the study only. Wiring it into fusion is a separate change.
- **v2.0.1's operating-mode thresholds come from its own 2025-Q2 validation split** (the split its registered threshold already used). On 2026, high-confidence improves precision only from 3.6% to 3.8%.
