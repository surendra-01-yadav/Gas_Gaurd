# GasGuard AI: supervised methane plume classifier

> **Phase 2 update (2026-11-13).** See [SUPERVISED_ML_PHASE2.md](SUPERVISED_ML_PHASE2.md) for:
> - the dataset-quality, bias and leakage study;
> - the feature ablation;
> - the v2.1 spatially separated protocol;
> - the final test comparison.
>
> The v2.1.0 candidates are registered but inactive: they did not beat v2.0.1 on the independent test and do not meet the promotion criteria. Since Phase 2, the model output is presented as a **model plume score**, not a calibrated probability.

Status, 2026-11-13: **implemented, evaluated and integrated as the primary model.** It is **experimental**: its measured skill is weak and it did **not** meet the promotion criteria declared before training. See §7 and §9.

All numbers below are copied from the model metadata written by the training run:
- `backend/data/models/*.json`
- `backend/data/processed/supervised/comparison_*.json`

None are estimated.

## 1. Task definition

| | |
|---|---|
| Unit | One Sentinel-5P grid cell (27.75 km), one 30-day window. Training uses calendar months over India, 2024-01 to 2025-12. |
| Positive: **METHANE PLUME DETECTED** | A verified high-resolution methane plume lies inside the cell that month. Sources: the Carbon Mapper public catalogue (EMIT and Tanager instruments) and NASA EMIT L2B CH4PLM v002. |
| Negative: **NO VERIFIED PLUME DETECTED** | A NASA EMIT L2B CH4ENH v002 scene covered the cell centre that month, and no catalogue reported a plume there. |
| Unlabelled (excluded) | Every other cell-month. An unobserved cell is never called "no plume". |

The classifier detects patterns associated with verified atmospheric plumes. It is **not** a pipeline-leak classifier:
- No public dataset of verified pipeline leaks matched to Sentinel-5P exists.
- A labelled plume may come from a landfill, a coal mine, an oil and gas facility, wastewater or agriculture.
  - Of the Carbon Mapper plumes over India: 417 are solid waste, 374 oil and gas, 10 coal.

## 2. Label sources and provenance

| Source | Role | Records | Access |
|---|---|---|---|
| Carbon Mapper plume catalogue | positives | 828 plumes over India 2024–25 (709 Tanager, 119 EMIT) | public API, stored earlier in `external_observation` |
| NASA EMIT L2B CH4PLM v002 | positives | 14 plume complexes | NASA CMR, `data/external/labels/emit_ch4plm_india_2024_2025.json` |
| NASA EMIT L2B CH4ENH v002 | negative coverage | 10,452 scene footprints | NASA CMR, `data/external/labels/emit_ch4enh_coverage_india_2024_2025.json` (retrieved 2026-11-12T22:34Z) |

Not used:
- **Controlled-release datasets** (e.g. Stanford/Carbon Mapper single-blind tests). They are a few sites in the USA, measured by aircraft. They do not overlap Sentinel-5P over India in space or time, so they cannot label this task.
- **Synthetic data.** None is used (`synthetic_rows = 0`).

### Dataset `plume-ds-fa8c817322e1`

SHA-256 `fa8c8173…9658116`; file `backend/data/processed/supervised/plume-ds-fa8c817322e1.csv`.

**Plume events**
- 842 plume events in total; 603 fall inside a valid Sentinel-5P cell-month.
- The other 239 fall in cells with no valid retrieval that month (cloud or monsoon) or outside the grid.

**Cell-months**

| Cell-months | Count |
|---|---|
| Total in the archive | 72,010 |
| EMIT-covered | 16,054 |
| **Labelled: positives** | **245** |
| **Labelled: negatives** | **15,933** (positive prevalence 1.5%) |
| Excluded as unlabelled | 55,832 |

**Known bias.** 124 of the 245 positives come from targeted Tanager acquisitions with no matching EMIT coverage. Only 63 positives come from the EMIT instrument itself. A planned EMIT-only sensitivity test was not evaluable: the test period holds only 2 EMIT-only positives.

## 3. Features (identical code for training and live inference)

Each feature comes from `ml_supervised.FEATURES` and is computed by the same functions in both paths:
- `_engineer_features`
- `neighbour_features`
- `finish_features`
- `era5_sample`

| Feature | Definition |
|---|---|
| xch4_ppb | Median of the Sentinel-5P XCH4 composite for the window |
| uncertainty_ppb, aod | Median retrieval uncertainty and aerosol optical depth (observation quality) |
| quality_limited | 1 if uncertainty > 20 ppb or AOD > 0.3 (constant 0 in the labelled archive, so it carries no information) |
| spatial_deviation_ppb | Cell minus the India-wide median for the same window (background enhancement) |
| local_enhancement_ppb, neighbour_std_ppb, neighbour_count | Cell versus valid cells within 0.40° in the same window (neighbourhood statistics) |
| temporal_z, temporal_delta_ppb | Cell versus the previous 3 windows (temporal variation, historical-baseline deviation) |
| wind_speed_ms, wind_u_ms, wind_v_ms | ERA5-Land 10 m wind: window mean of daily means |
| temperature_2m_k, precipitation_m | ERA5-Land window means |

**Excluded on purpose.** These were excluded for physical or design reasons, not because of test-set scores:
- **Latitude, longitude, calendar month and date.** They would let the model learn where and when imagers were tasked.
- **aerosol_height_m.** It is a near-constant retrieval prior (median 3000.2 m, standard deviation 4.2 m). v2.0.0 split on sub-metre noise in it.
- **surface_pressure_pa.** It is a terrain-elevation, and therefore location, proxy. v2.0.0 ranked it as a top feature, and in a live Gujarat run it made coastal Gujarat look "plume-like".

**Not used as features:**
- **Observation freshness.** It is meaningless for archive rows, so it is enforced as an evidence gate (LIVE ≤ 7 days) instead.
- **Number of overpasses.** It is not stored in the historical archive.

**Missing values.** XGBoost handles NaN natively. Random Forest uses training-split medians. Missing features are listed for every live cell.

## 4. Splits and protocol (leakage control)

**Splits**
- **Temporal:**
  - Train 2024-01 → 2025-03: 10,835 rows, 111 positives.
  - Validation 2025-04 → 2025-06: 2,460 rows, 48 positives.
  - **Independent test 2025-07 → 2025-12:** 2,883 rows, 86 positives, prevalence 2.98%.
- **Geographical:** 5-fold StratifiedGroupKFold over 2°×2° blocks, run on the train and validation periods only. No block appears in both the training and held-out folds.

**Procedure**
- **Class imbalance:** `scale_pos_weight` for XGBoost and `class_weight=balanced_subsample` for Random Forest (negatives/positives = 96.6).
- **Hyper-parameters:** a small grid for each model, chosen by validation average precision.
- **Calibration:** Platt (sigmoid) on the validation split, with the fitted model frozen.
- **Decision threshold:** maximum F1 on validation.

**Rules declared before training**
- **Selection:** highest mean spatial-CV average precision. Ties within 0.005 go to fewer validation false positives. The test set is read only after selection.
- **Promotion:** on validation and spatial CV, ROC-AUC ≥ 0.65 and average precision ≥ 2× prevalence.

## 5. Model comparison (independent test set, 2025-07 → 2025-12)

The current versions are **v2.0.1**, with 15 features. XGBoost v2.0.1 was selected.

| Metric | XGBoost v2.0.1 | Random Forest v2.0.1 |
|---|---|---|
| Accuracy | 0.770 | 0.624 |
| Precision | 0.043 | 0.045 |
| Recall | 0.314 | 0.570 |
| F1-score | 0.075 | 0.083 |
| ROC-AUC | 0.627 | 0.613 |
| Average precision (prevalence 0.030) | 0.047 | 0.046 |
| Brier score | 0.0327 | 0.0403 |
| Confusion matrix (TN / FP / FN / TP) | 2193 / 604 / 59 / 27 | 1750 / 1047 / 37 / 49 |
| False-positive rate | 21.6% | 37.4% |
| Validation ROC-AUC / AP | 0.590 / 0.051 | 0.579 / 0.049 |
| Spatial-block CV ROC-AUC (mean ± sd) | 0.550 ± 0.124 | 0.541 ± 0.123 |
| Spatial-block CV AP (lift over prevalence) | 0.0191 (1.60×) | 0.0196 (1.64×) |
| Training time (final fit) | 0.088 s | 1.182 s |
| Inference time | 0.0015 ms/cell | 0.028 ms/cell |
| Meets promotion criteria | no | no |

**Why XGBoost.** The spatial-CV average precision of the two models differs by 0.0005, which is a tie under the declared rule. The tie went to fewer validation false positives (36 vs 76). On the test set, XGBoost also produces about half as many false positives at a similar F1. Fewer false alarms matter for an investigation tool.

**Superseded v2.0.0 (17 features, includes aerosol height and surface pressure).**
- Test results:
  - XGBoost: ROC-AUC 0.668, AP 0.073.
  - Random Forest: ROC-AUC 0.671, AP 0.052.
- Spatial CV was no better: ROC-AUC 0.560 and 0.543.
- Its extra test skill came mostly from the location proxy. It stays registered (ids 2 and 3) and can be reactivated.

**Reference baselines on the same test set**
- local_enhancement_ppb alone: ROC-AUC 0.582.
- spatial_deviation_ppb alone: ROC-AUC 0.521.
- Isolation Forest v1.0.0 anomaly score: **ROC-AUC 0.435, AP 0.025**, worse than random against verified plumes.

**Most important features** (XGBoost v2.0.1, permutation drop in AP on test): neighbour_std_ppb, temporal_delta_ppb, temporal_z, wind_u_ms. Each live finding also shows its own TreeSHAP contributions.

**Error analysis**
- All 59 false negatives are Carbon Mapper plumes. Most are Tanager point sources of tens to hundreds of kg/h, which a 27.75 km, 30-day composite cannot resolve.
- False positives are EMIT-observed cells with no reported plume. Some may be real emissions that the imager missed (cloud, sensitivity), so they are not proven clean.

**Experiment log** (kept for transparency)
1. v2.0.0 dry run, then registration. Test metrics for v2.0.0 were seen.
2. A dry run without surface pressure, judged on validation and CV only. It showed no CV gain; its snapshot is `plume-ds-6dc933709661.csv`.
3. A feature audit found the aerosol-height prior and the pressure location proxy, which led to v2.0.1.
4. The first two heredoc edits to the module failed to apply. As a result, v2.0.1 still contains `quality_limited` (constant, no effect).

## 6. Integration

**Live pipeline** (Pipeline B, `live_pipeline.run_live_investigation`), for each newly acquired Sentinel-5P window:
1. The training feature code builds the features.
2. ERA5-Land is fetched for the same window. It is a new provider, `era5_land`, with its own cache and audit log.
3. The active supervised model predicts each cell without refitting:
   - calibrated plume probability;
   - predicted class;
   - TreeSHAP contributions;
   - missing features.
4. Cells classed METHANE PLUME DETECTED become findings.

The Isolation Forest still scores every cell and is shown as the **supplementary** model. If no supervised model is active, the pipeline falls back to the Isolation Forest and says so.

**Severity bands** follow the calibrated probability: critical ≥ 20%, high ≥ 10%, moderate ≥ threshold (5.5%). This is a visual band, not a leak probability.

**Storage**
- `live_investigation` stores the supervised model name and version.
- `live_observation` gains three additive columns: `plume_probability`, `predicted_class` and `supervised_model`.
- `features_json` keeps the exact supervised inputs.

The pipeline never substitutes historical data, and provider provenance and acquisition and processing dates are unchanged.

**API**
- `GET /api/ml/supervised`: models, measured comparison, dataset, criteria, limitations.
- `POST /api/ml/supervised/predict`: feature vectors in, class, probability and contributions out. Missing features are allowed; unknown ones are rejected.
- `POST /api/ml/supervised/train?activate=auto|none`: new versions, never overwrites.
- `POST /api/ml/supervised/{id}/activate`: switch version, or roll back.
- `POST /api/ml/supervised/deactivate`: return to the Isolation Forest only.
- `GET /api/ml/status`: now reports the primary and supplementary models.

**Frontend**
- **Live page:**
  - The provenance block shows the ML model, its version and the independent test metrics.
  - Each finding shows the predicted class, calibrated probability, main factors and the supplementary anomaly score.
  - The technical section lists per-feature contributions and missing features.
- **Sources page:** "Supervised methane plume classifier" comparison table, plus the Isolation Forest relabelled as supplementary.
- **Live PDF:** primary and supplementary model rows, plus class, probability and factors for each finding.

## 7. Versioning, safety and rollback

| id | Model | Version | State |
|---|---|---|---|
| 1 | s5p_ch4_iforest | v1.0.0 | unchanged; active in its own pipeline (supplementary) |
| 2 / 3 | s5p_ch4_plume_xgb / _rf | v2.0.0 | registered, inactive |
| 4 | s5p_ch4_plume_xgb | v2.0.1 | **active primary (experimental)** |
| 5 | s5p_ch4_plume_rf | v2.0.1 | registered, inactive |

**Safety rules**
- Every artifact (joblib) has a JSON with:
  - dataset version and provenance;
  - features and their definitions;
  - split, parameters, threshold and calibration;
  - all metrics;
  - timestamp and seed.
- Training refuses an existing version.
- No historical observation, investigation or model file was modified or deleted. A database backup is at `qa-backups/supervised-20261113/`.

**Promotion decision.** Under the declared rule, `activate=auto` did **not** promote either candidate. The brief also requires supervised learning to be the primary approach, so XGBoost v2.0.1 was activated as primary with the label `EXPERIMENTAL – below the pre-declared promotion criteria`. That label appears in the API, the UI and the PDF. To revert, call `POST /api/ml/supervised/deactivate`.

## 8. Tests

`backend/tests/test_supervised.py` has 16 tests. They cover:
- dataset loading and provenance;
- label validation:
  - negatives always have EMIT coverage;
  - positives always cite a plume event;
  - no unlabelled rows are treated as negative;
- temporal disjointness of splits;
- no location or date features;
- neighbour-feature definition;
- persistence and metadata;
- no overwrite;
- loading and missing-feature handling;
- Isolation Forest preserved;
- prediction API;
- measured-metrics listing;
- rollback;
- live inference:
  - supervised primary;
  - stored probability reproduced exactly from stored inputs;
  - model version stored;
- historical investigations still served.

## 9. Limitations

1. **Resolution mismatch.** Labels come from 30–60 m imagers that see point sources of hundreds of kg/h. The features come from a 27.75 km, 30-day TROPOMI composite, which mostly cannot see such sources. This is the main reason skill is weak.
2. **Few positives** (245, of which 86 are in the test set), concentrated where Tanager was tasked. Spatial-CV ROC-AUC (about 0.55) shows little generalisation to unseen regions.
3. **Negative labels are not proof of absence.** EMIT can miss plumes under cloud or below its sensitivity.
4. **What the probability means.** It is calibrated on the 2025-Q2 labelled population. It says how often similar cells had a verified plume. It is **not** the probability of a gas leak, and precision on the test set is about 4%.
5. **Live neighbour features use only the cells inside the selected area.** Edge cells have fewer neighbours than in training; `neighbour_count` records this.
6. **ERA5-Land lags about 5–7 days.** The newest days of a live window can be missing; the number of days used is reported.
7. **Better data would help most**, for example:
   - more EMIT coverage;
   - a sensor-resolution-matched target (TROPOMI plume lists such as SRON's weekly super-emitter product);
   - ground-truth leak reports.
