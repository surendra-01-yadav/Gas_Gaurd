# Phase 1 — ML audit (methane plume screening)

**Date:** 2026-12-08.

**Scope:**
- the supervised methane pipeline (`ml_labels.py`, `ml_supervised.py`, `ml_methane_v3.py`, `scripts/reevaluate_supervised.py`);
- its dataset snapshot `plume-ds-fa8c817322e1`;
- every registered model;
- the live inference path (`live_pipeline._supervised_inputs` → `ml_supervised.predict_frame`).

Nothing was changed by this audit.

## 1. What the model actually predicts

| Item | Finding |
|---|---|
| Unit | Sentinel-5P XCH₄ monthly median composite, sampled on a 27.75 km grid (India, 2024-01 → 2025-12). |
| Positive | A Carbon Mapper (EMIT or Tanager) or NASA EMIT CH4PLM plume point falls inside the 0.25° cell box that month. |
| Negative | A NASA EMIT CH4ENH scene footprint covers the **cell centre** that month, and no plume falls in the cell. |
| Unlabelled | Everything else (55,832 cell-months). These are excluded, never turned into negatives. ✔ |
| What it is not | A leak label. A plume can come from a landfill, coal mine, oil and gas site, wastewater plant or agriculture. |

## 2. Data inventory

**Dataset:**

| | Rows | Positives | Negatives | Prevalence | Negatives per positive |
|---|---:|---:|---:|---:|---:|
| Train (2024-01 → 2025-03) | 10,835 | 111 | 10,724 | 1.02% | 96.6 |
| Validation (2025-04 → 2025-06) | 2,460 | 48 | 2,412 | 1.95% | 50.2 |
| Test (2025-07 → 2025-12) | 2,883 | 86 | 2,797 | 2.98% | 32.5 |

**Positives:**
- 245 positives in total, across 59 cells and 29 two-degree blocks.
- **4 blocks hold 156 of the 245 positives (64%):** Assam, Ahmedabad, Mumbai and Delhi.
- Positive sources:
  - Carbon Mapper Tanager: 182;
  - Carbon Mapper EMIT: 49;
  - both: 13;
  - NASA EMIT only: 1.
- Only 22 calendar months contain any positive. 2024-08 and 2024-09 have none.

**Registered methane models:**

| id | Model | Status | Note |
|---|---|---|---|
| 4 | s5p_ch4_plume_xgb v2.0.1 | **ACTIVE** | Primary since 2026-11-13. Below its own promotion criteria; activated by explicit decision. |
| 2 | xgb v2.0.0 | RETIRED | |
| 3, 5 | rf v2.0.0, v2.0.1 | EXPERIMENTAL | |
| 6, 7 | xgb, rf v2.1.0 | EXPERIMENTAL | Spatially honest protocol; did not pass. |
| 22 | hgb v3.0.0 | CANDIDATE | Failed the gate; not better than v2.0.1 on test. |
| — | s5p_ch4_iforest v1.0.0 | Unsupervised | Separate pipeline. Uses calendar month (sin/cos) as features. |

## 3. Findings

Severity: **H** = changes conclusions, **M** = biases metrics, **L** = hygiene.

| # | Sev | Finding | Evidence | Consequence |
|---|---|---|---|---|
| A1 | H | **The "independent" 2025-H2 test set has been read at least four times.** | v2.0.1 selection report; v2.1 final read; v3 head-to-head; 2026-11-27 re-evaluation. Each was used to compare or retain models. | It is no longer an unbiased estimate for choosing between models. A new, untouched period is required. |
| A2 | H | **Observation-selection bias between the classes.** | 124 of 245 positives (51%) lie in cell-months EMIT did *not* observe (targeted Tanager acquisitions). Every negative comes from the EMIT survey. | Anything that separates "Tanager-tasked place" from "EMIT survey swath" can score as plume skill. |
| A3 | H | **Site memory.** | 33 of the 42 positive test cells were already positive in development. A coordinates-only model reaches ROC-AUC 0.92 on the test set. | Temporal splits reward remembering places. Only spatial and new-site checks measure transferable skill. |
| A4 | H | **Few, clustered positives.** | 245 positive cell-months in 59 cells; 64% in 4 blocks. | Every metric has wide uncertainty. Spatial-CV folds hold 5–60 positives each. |
| A5 | M | **Weak negative evidence.** | A negative needs only the cell *centre* to be inside an EMIT scene. A 0.25° cell can be mostly unobserved. Cloud inside the scene is not considered. Plumes in the next cell, or in the same cell a month earlier or later, do not stop a "no plume" label. | Some negatives are really unknowns, which adds noise to both training and evaluation. |
| A6 | M | **Prevalence drift.** | Prevalence rises from 1.0% (train) to 3.0% (test) as the Tanager catalogue grows. | A probability calibrated in 2025-Q2 is not transferable. Precision at a fixed threshold depends on the period. |
| A7 | M | **v2.0.1 threshold and calibration come from the temporal validation split (2025-Q2).** | `ml_supervised.train_supervised`. The v2.1 study showed that split rewards site memory. | The operating threshold is tuned to remembered sites. |
| A8 | M | **`quality_limited` is constant 0** in all 16,178 rows. | The L3 product has no `qa_value` band, and no row exceeds the uncertainty or AOD rules. | A dead feature in v2.0.1. Harmless, but it signals that the quality information is not reaching the model. |
| A9 | M | **The temporal features use the previous *available* windows, not the previous calendar months.** | `ml_satellite._engineer_features` uses `shift(1)` per cell. 13.6% of rows have a gap of more than one month (monsoon cloud); 8.6% have a gap of more than three. 165 rows have \|temporal_z\| > 20 (maximum 989) because a tiny previous standard deviation inflates z. | Noisy, partly stale anomaly features. Tree models tolerate this; linear models do not. |
| A10 | L | **No cloud or observation-density feature.** | Only uncertainty and AOD describe retrieval quality. The number of valid retrievals per month is not used. | The model cannot tell a 3-retrieval composite from a 60-retrieval one. |
| A11 | L | **The EMIT coverage file is a 2026-11-12 snapshot.** | NASA CMR now lists 13,469 CH4ENH granules for 2024–2025, compared with 10,452 in the file. | Coverage — and so negative adequacy — is under-counted in the stored labels. |
| A13 | H | **Live inference had no input gate** (found in the second audit pass, 2026-12-08). | `predict_frame` returned a plume class for any row, even with every feature missing or physically impossible (for example XCH₄ = 3,900 ppb). The schema was not checked against the registry, and nothing flagged inputs outside the training conditions. | A "NO VERIFIED PLUME" verdict could come from no data at all. **Fixed:** `inference_guard.py` (guard-v1); see report §9. |
| A14 | M | **The first draft of a new feature carried a time proxy.** | `hist12_deviation_ppb` with ≥ 6 prior months was missing for all of 2024-H1, and its missingness alone gave ROC-AUC 0.62. | **Fixed** before any model used it; the guard `missingness_audit` now runs before every study. |
| A12 | L | **Missing values.** | temporal_z 7.3%, temporal_delta 2.8%, neighbour_std 1.2%, ERA5 0.4%. Handled natively (XGBoost) or by train medians (RF and v3). | Acceptable. Imputation statistics come from the training split, so there is no leakage. |

## 4. Leakage checks

| Check | Result |
|---|---|
| Duplicate cell-months | 0 ✔ |
| Identifier, coordinate or date features | None (lat/lon, cell, block, month and surface pressure are all excluded) ✔ |
| Identical feature vectors in train and test | 0 ✔ |
| Future information in features | None. Temporal features use earlier windows only; spatial deviation and local enhancement use the same month's composite, which is available at the end of that month. ✔ |
| Split order | Train < validation < test strictly ✔ |
| Threshold / calibration source | Validation (v2.0.1). Never the test set ✔, but see A7. |
| Test reuse | ✘ — see A1. |
| Label geography | ✘ — see A2 and A3. This is not leakage in the narrow sense, but it inflates any temporal estimate. |

## 5. What the audit changes

1. **A1:** build an external 2026 set (2026-01 → 2026-10) and read it once, after every v4 choice is frozen. The 2025-H2 split stays untouched on disk. It is reported only "for continuity" and is no longer used to decide anything.
2. **A2, A5, A11:** add three-category labels with an explicit UNKNOWN class:
   - "adequate" negatives need at least 50% EMIT area coverage, from the current CMR coverage;
   - a plume nearby, or in the same cell in an adjacent month, makes the row unknown;
   - a survey-matched policy removes targeted positives.
3. **A3, A4:** select on spatially blocked CV only, with fresh confirmation seeds. Report new-site performance separately. Keep the coordinates-only model as a diagnostic.
4. **A7:** take calibration and thresholds from out-of-fold spatial predictions, never from a temporal split.
5. **A8–A10:** drop `quality_limited`. Add the retrieval count and solar zenith angle (observation quality), a 12-month causal baseline deviation, humidity, a pressure anomaly, and wind direction. Test each one by ablation, not by assumption.
