# Phase 1 intelligence: explainable AI, evidence fusion, methane events (2026-12-05)

Code: `backend/app/intelligence.py`, routes `backend/app/intelligence_api.py`, tests `backend/tests/test_intelligence.py`.
UI: `frontend/src/components/FindingIntelligence.tsx` (live finding panel), `frontend/src/pages/EventsPage.tsx` (`/events`).

All three features read records that already exist. No model is retrained, refitted or promoted, and no observation
table is written. The only new tables are derived (`methane_event`, `methane_event_observation`, `methane_event_build`)
and are rebuilt from stored findings.

Four quantities are reported separately everywhere:

| Quantity | Source | Meaning |
| --- | --- | --- |
| Model score | XGBoost `s5p_ch4_plume_xgb` (Platt-calibrated) | Ranking score of an experimental classifier. Not the probability of a plume or a leak. |
| Evidence strength | verification engine + evidence fusion | What independent observations support the finding. |
| Data quality | the Sentinel-5P observation | Passes, retrieval uncertainty, aerosol, freshness, missing features. |
| Scientific uncertainty | fixed statements | Column average, 28 km cell, weak model skill, clustered labels. |

## 1. Explainable AI

`GET /api/intelligence/findings/{investigation_id}/{ref}/explanation`

- Uses the model **version recorded on the finding** (not whichever model is active now). The artifact path falls back to
  `MODEL_DIR` by file name when the registry path is from another machine.
- Exact TreeSHAP from XGBoost itself (`pred_contribs=True`): no new dependency (`shap` is not installed and not needed).
  Contributions are in log-odds on the uncalibrated booster. Platt calibration is monotonic, so it does not change the
  order of contributions. Local accuracy holds: base value + sum of contributions = model output (tested).
- Inputs come from `live_observation.features_json["supervised"]` (full precision). The finding's own copy is rounded to
  5 decimals, and tiny values (precipitation ≈ 1e-6 m/day) round to 0 and can cross a tree split.
- The recomputed score is checked against the stored one: **1,316 of 1,368** stored supervised findings reproduce within
  0.002. The 52 that do not were all created on or before 2026-11-21; the panel says so and explains the recomputed score.
- Findings scored only by the Isolation Forest return `available: false` with the reason, never an invented explanation.
- Validation shown with the explanation: test ROC-AUC 0.63, PR-AUC 0.047 (prevalence 0.030); region-blocked ROC-AUC 0.55.

## 2. Multi-satellite evidence fusion (rules `fusion-v1`)

`GET /api/intelligence/findings/{investigation_id}/{ref}/evidence`

Search window: the verification engine's plume rule, within 20 km and ±30 days of the latest overpass.

| Source | Role | Counted as independent? |
| --- | --- | --- |
| Sentinel-5P TROPOMI (the finding) | primary observation | — |
| Carbon Mapper (Tanager, AVIRIS-3, republished EMIT) | independent instrument | yes. Detections only: no coverage data, so a missing record is not a negative |
| NASA EMIT plume complexes + EMIT L2B CH4ENH coverage (2024–2025) | independent instrument | yes. Coverage known for 2024–2025 only |
| SRON weekly / CAMS hotspot catalogues | same satellite, different processing | **no** |
| Meteorology (Open-Meteo at the overpass hour) | context | never evidence |

Records are grouped into independent acquisitions with `provenance.group_records` (cross-source duplicates collapse).

| Classification | Rule |
| --- | --- |
| INSUFFICIENT COVERAGE | the S5P observation has < 3 valid passes; or EMIT coverage is known and no independent instrument imaged the cell |
| MULTIPLE SOURCES SUPPORTING | ≥ 2 independent acquisitions, or ≥ 2 independent instruments, detected a plume |
| SINGLE SOURCE SUPPORTING | exactly 1 independent acquisition detected a plume |
| CONFLICTING EVIDENCE | EMIT imaged the cell in the window and published no plume (weakens, does not refute: EMIT's point-source detection limit is above many diffuse enhancements) |
| NO INDEPENDENT EVIDENCE | no detection and independent coverage cannot be determined |

Agreement between satellites is reported as corroboration, never as ground-truth validation.

## 3. Methane events (rules `events-v1`)

`GET /api/intelligence/events` · `GET /api/intelligence/events/{id}` · `POST /api/intelligence/events/rebuild`

- **Spatial unit:** one 0.25° Sentinel-5P analysis cell (~27.75 km), the resolution of the analysis. Finer grouping is
  impossible; merging neighbouring cells would merge sources the data can separate.
- **Temporal link:** consecutive flagged windows of the same cell join one event when the gap is ≤ 120 days (the
  verification engine's repeat look-back). A longer gap starts a new event; `prior_events` counts earlier events in
  the same cell (recurring geography).
- **Independence:** 30-day windows overlapping by ≥ 50% are the same acquisition (verification rule). Re-running an
  investigation on the same window adds a finding record, not an acquisition.
- **Observation frequency:** flagged independent windows ÷ independent windows in which the cell was actually observed
  (`live_observation`, flagged or not). Windows that no investigation covered are unknown, not negative.

| Classification | Rule |
| --- | --- |
| INSUFFICIENT EVIDENCE | no member with Strong/Moderate evidence quality, or every verified member is INSUFFICIENT_DATA / LIKELY_FALSE_POSITIVE |
| PERSISTENT PATTERN | ≥ 3 independent acquisitions and flagged in ≥ 50% of observed windows |
| RECURRING PATTERN | ≥ 2 independent acquisitions |
| NEW OBSERVATION | 1 independent acquisition |

Status: ACTIVE when the latest window ended ≤ 45 days ago, else DORMANT. Event ids are deterministic
(`EVT-CH4-<cell>-<first window start>`), so a rebuild never duplicates an event. The tables rebuild automatically when
the source findings change (fingerprint of `live_investigation` and `live_observation`).

First build on the real database: **149 events from 1,394 finding records in 144 cells** (114 new, 15 recurring,
20 insufficient, 0 persistent: the stored live archive spans Oct–Dec 2026, about two independent windows per cell).

Each event carries the nearest GeoNames town to the cell centre with its distance. That names the area; it is not a
source location.

## Related fix

`ml_supervised.load_active_supervised` used the registry's absolute training-machine path, so on the hosted app the
supervised classifier was silently unavailable (the same bug commit `e12a577` fixed for the Isolation Forest). It now
falls back to `MODEL_DIR` by file name.

## Not done in this phase

See the delivery notes for phases 2–5 (atmospheric layers, temporal analytics, 3D layers, assistant, report sections).
