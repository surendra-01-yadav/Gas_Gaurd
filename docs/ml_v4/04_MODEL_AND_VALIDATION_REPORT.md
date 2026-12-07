# Model comparison, validation, thresholds, calibration, false positives and performance (methane v4)

**Study record:** `backend/data/processed/supervised/experiments/methane_v4_20261207T185633Z.json` (code 9cf464664e3f2c2e).

**Exact tables:** [RESULTS_GENERATED.md](RESULTS_GENERATED.md) — every number there is written from the record by code. This document interprets them.

**Runtime:** 280 s on the development laptop (12 CPU threads, RTX 3050 not used).

## 0. Bottom line

1. **No model beats the active v2.0.1 on data it has never seen.** On the untouched 2026 set (134 plumes), the v4 candidate and v2.0.1 rank cell-months equally well:

   | | PR-AUC | ROC-AUC |
   |---|---:|---:|
   | v4 candidate | 0.044 | 0.623 |
   | v2.0.1 | 0.043 | 0.613 |

   The 95% interval of the paired PR-AUC difference is [−0.018, +0.016].
2. **The research targets are not reachable with these labels and this sensor:**

   | Target | 2026 result |
   |---|---|
   | Precision ≥ 40% | 2–6% at every threshold |
   | PR-AUC ≥ 0.20 | 0.04 |
   | ROC-AUC ≥ 0.80 | 0.61–0.62 |

   The reason is physical and statistical, not algorithmic (§8).
3. **What did improve:**
   - label quality (702 contaminated negatives removed, an UNKNOWN class);
   - an honest, independent validation set;
   - calibration (2026 ECE 0.035 → 0.009 with out-of-fold Platt scaling);
   - false-alarm volume when a measured enhancement is required (−71% false positives);
   - input validation (INSUFFICIENT EVIDENCE instead of a guess);
   - feature-pipeline speed (8–26×).

## 1. Protocol (fixed before results)

- **Data:**
  - development = 2024-01 → 2025-06;
  - the 2025-H2 holdout is reported for continuity only, because it was already read by v2.0.1, v2.1 and v3;
  - **2026-01 → 2026-10 is the independent external test.** It was read once, after the freeze.
- **Selection:** on spatially blocked CV only — 2° blocks, 5 folds, selection seeds (42, 7) — then re-scored on fresh confirmation seeds (11, 23, 57) to limit the optimism of picking the best of many trials.
- **Common yardstick:** every development comparison is scored on the same labels (v4 verified positive vs verified negative), whatever labels a model was trained on.
- **Calibration and thresholds:** from out-of-fold development predictions only.
- **Gate:** declared in code (`GATES`). The record timestamps the declaration before the external read; the test suite checks the order.

## 2. Model comparison (stages 1–5)

| Stage | Result on spatial CV (AP on the yardstick, prevalence 1.25%) |
|---|---|
| Label policy | `v4_adequate` 0.025 (XGBoost) ≥ `v2_original` 0.022 ≥ `v4_survey_matched` 0.024 — the differences are well inside fold noise (sd ≈ 0.01). |
| Features | The new features did not help reliably. Only humidity and wind-direction cosine individually beat the base set by more than 0.002, and together they lost the tie to the smaller set. Selected: the 14 v2 features without the constant `quality_limited`. |
| Algorithms (fixed configs) | HistGB 0.029 · XGBoost 0.025 · Logistic 0.025 (best ROC-AUC, 0.60) · RF 0.021 · LightGBM 0.021 · Extra Trees 0.018 · CatBoost 0.018 |
| Imbalance | Unweighted HistGB 0.036 · focal-loss XGBoost 0.033 · unweighted XGBoost 0.031 · class-weighted 0.025–0.029 · hard-negative mining 0.021–0.025 · 10:1 undersampling 0.022–0.025 |
| Hyper-parameters (16 random trials) | Focal-loss XGBoost reached 0.057 on the selection seeds. |
| **Confirmation seeds** | **XGBoost (focal) 0.053 ± 0.055** · HistGB 0.044 ± 0.038 · Logistic 0.025 · RF 0.025 · ET 0.019 · *v2.0.1 configuration 0.022*. The pooled out-of-fold AP is only 0.024: the high mean comes from a few folds. |

**Isolation Forest v1.0.0 against the labels:** ROC-AUC 0.50 on 2026 and 0.44 on 2025-H2. It stays a supplementary anomaly detector and is not a plume classifier.

## 3. Validation

**Spatial and temporal checks on development:**

| Scheme | v4 candidate | v2.0.1 configuration |
|---|---|---|
| Spatial block CV (confirmation seeds), ROC-AUC | 0.585 ± 0.141 | 0.547 ± 0.118 |
| Leave-one-region-out, mean ROC-AUC | 0.546 | 0.599 |
| Leave-one-region-out, East | 0.375 | 0.444 |
| Forward in time (2024 → 2025-H1) | 0.553 | 0.568 |
| Forward in time, new sites only | 0.600 (29 positives) | 0.527 |

**Independent and continuity tests:**

| Test set | v4 candidate | v2.0.1 configuration |
|---|---|---|
| **External 2026, ROC-AUC [95% CI]** | **0.623 [0.576, 0.669]** | **0.613 [0.552, 0.672]** |
| **External 2026, PR-AUC [95% CI]** | **0.044 [0.020, 0.073]** | **0.043 [0.024, 0.081]** |
| External 2026, new sites only, ROC-AUC | 0.557 | 0.542 |
| 2025-H2 holdout (continuity), ROC-AUC / PR-AUC | 0.635 / 0.070 | 0.627 / 0.047 |

**Baselines on 2026:**

| Ranking | ROC-AUC |
|---|---:|
| Local enhancement alone | 0.619 (AP 0.034) |
| v3.0.0 | 0.637 |
| Spatial deviation | 0.599 |
| Isolation Forest | 0.499 |
| Random | 0.500 |

Neither supervised model is meaningfully better than ranking by the local enhancement alone.

## 4. Threshold optimization and operating modes

Thresholds come from validation or out-of-fold data. Every value below is measured on the untouched 2026 set (prevalence 2.06%).

| Model / mode | Threshold | Precision | Recall | F1 | Specificity | FPR | Flagged |
|---|---:|---:|---:|---:|---:|---:|---:|
| v2.0.1 — balanced (registered) | 0.0546 | 3.6% | 43.3% | 0.067 | 0.758 | 24.2% | 1,601 |
| **v2.0.1 — high confidence** | 0.0621 | 3.8% | 39.6% | 0.069 | 0.788 | 21.2% | 1,407 |
| **v2.0.1 — high sensitivity** | 0.0150 | 2.3% | 88.8% | 0.044 | 0.189 | 81.1% | 5,291 |
| v4 — balanced (out-of-fold max F1) | 0.0339 | 2.2% | 2.2% | 0.022 | 0.980 | 2.1% | 134 |
| v4 — "high confidence" | 0.0159 | 2.9% | 15.7% | 0.049 | 0.891 | 10.9% | 717 |
| v4 — high sensitivity | 0.0105 | 2.5% | 85.1% | 0.049 | 0.315 | 68.5% | 4,487 |

**Threshold sensitivity, v2.0.1 on 2026 (descriptive only; nothing was chosen from it):**

| Share of cells flagged | Precision | Recall | F1 |
|---|---:|---:|---:|
| Top 50% | 2.5% | 61% | 0.048 |
| Top 10% | 4.8% | 23% | 0.079 |
| Top 5% | **6.1%** | 15% | 0.087 |
| Top 1% | 6.1% | 3% | 0.040 |

**Precision never exceeds about 6% at any threshold.** Raising the threshold mostly costs recall.

**Protocol issue found on development data:** for v4, the out-of-fold max-F1 point had recall below 0.10. The high-confidence rule ("best precision with recall ≥ 0.10") therefore landed *below* the balanced threshold. `thresholds_from_oof` now forbids this. The recorded study is left as run, and its v4 "high confidence" row is labelled in quotes above.

**Live use:** v2.0.1's two modes are now active in live inference through `data/models/s5p_ch4_plume_xgb_v2.0.1.modes.json`. The artifact itself is unchanged.

## 5. Calibration

| Model | Brier | Brier skill vs prevalence | ECE (deciles) | Raw development out-of-fold ECE |
|---|---:|---:|---:|---:|
| v2.0.1 (Platt on 2025-Q2 validation) | 0.0254 | < 0 | **0.035** | — |
| v4 (Platt on out-of-fold spatial CV) | 0.0201 | ≈ 0 | **0.009** | 0.313 before calibration |

**Reading the scores:**
- Out-of-fold Platt scaling makes v4's scores honest about the low base rate, which is why the calibration gate passes.
- It cannot add skill: the score is well calibrated *and* barely informative.
- Neither model's score may be shown as the probability of a plume. The UI already labels it a "ranking score". The prevalence drift (1.0% in 2024, 3.0% in 2025-H2, 2.1% in 2026) means any probability is tied to its period.

Reliability plot: `figures/calibration_external_2026.png`.

## 6. Feature importance (v4 candidate, permutation on 2026, drop in AP)

| Feature | AP drop |
|---|---:|
| precipitation | 0.0135 |
| XCH₄ | 0.0124 |
| wind v | 0.0065 |
| temporal delta | 0.0033 |
| neighbour std | 0.0032 |
| local enhancement | 0.0024 |
| spatial deviation | 0.0015 |
| All others | < 0.0012 |

**Precipitation and meridional wind rank at the top.** Physically these mark season and dry-season acquisition conditions: Tanager and EMIT task more in dry months, and 2026 false positives cluster in Jan–Mar and Oct. They are not plume physics. Ablation agrees: removing meteorology hurts spatial-CV AP the most (0.026 → 0.019), but this is consistent with a season or tasking proxy.

Figure: `figures/feature_importance_external_2026.png`. Live TreeSHAP explanations (`intelligence.explain_finding`) already show the per-cell version of the same contributions.

## 7. False-positive analysis (v2.0.1 at its registered threshold, 2026: 1,543 false positives)

| Candidate reason | Share of all false positives | FP rate inside that group |
|---|---:|---:|
| **No local enhancement** (local enhancement ≤ 0) | **38.8%** | 18.8% |
| Low observation density (bottom quartile of retrieval count) | 9.5% | 9.6% |
| High AOD (> 0.1) | 8.4% | 7.6% |
| High neighbour variability (std > 10 ppb) | 5.4% | 11.9% |
| Cell was a plume site in development (site memory) | 1.0% | **36.4%** |

**Median feature values:**

| | Local enhancement | Spatial deviation | Retrievals | AOD |
|---|---:|---:|---:|---:|
| False positives | 1.1 ppb | 4.9 ppb | 16 | 0.040 |
| True negatives | −0.4 ppb | 0.2 ppb | 10 | 0.070 |
| True positives | 3.0 ppb | 6.3 ppb | 19 | 0.047 |

**Seasonality:** false positives cluster in Jan–Feb (888) and Oct (261), when EMIT observes most.

**What the analysis shows:**
- **False positives and true positives look alike.** A 1–3 ppb local excess at 28 km cannot separate a 0.8 t/h point source from background variability.
- **Requiring a measured enhancement** (the 12-month baseline deviation at least 2× the uncertainty, and a local enhancement above 0) cuts v2.0.1's false positives from 1,543 to 454 (−71%). But true positives fall from 58 to 16, and precision is unchanged (3.6% → 3.4%).
- **What GasGuard does with this:** the rule is the **POTENTIAL PLUME** tier of the new screening outcome (§9), which reduces analyst workload. It is not presented as higher accuracy.
- **Caveat:** "false positive" means EMIT observed the cell adequately without a catalogued plume. EMIT misses diffuse and sub-detection-limit emissions, so some of these may be real enhancements.

## 8. Why the targets cannot be met with the available data

1. **Physical scale:**
   - median plume 777 kg/h against a 28 km × 30-day composite;
   - median positive-cell local excess 2.3 ppb against 1.9 ppb retrieval uncertainty.

   TROPOMI's single-overpass detection limit is several t/h; the monthly composite dilutes it further.
2. **Labels encode tasking, not methane:**
   - coordinates alone reach ROC-AUC 0.93;
   - 41% (development) to 60% (2026) of positives are targeted Tanager scenes outside the EMIT survey, without published coverage, so they have no matching negatives.
3. **Few independent positives:**
   - 245 in development (59 cells, 64% in 4 blocks);
   - 134 in 2026, of which only 21 are in new cells.

   Fold-level AP standard deviations are as large as the means.
4. **Prevalence drift** as the Tanager catalogue grows: 1.0% → 3.0% → 2.1%.

**What would genuinely help** (requires data, not code):
- Tanager or GHGSat scene-coverage footprints, which give true negatives for the targeted population.
- A higher-resolution or single-overpass detection product (TROPOMI daily or WFMD plume masks, the SRON weekly plume list as a target rather than a feature, or PRISMA/EnMAP retrievals) to match the sensor to the source size.
- Two to three more years of independent labels outside Gujarat, Assam, Mumbai and Delhi.

## 9. Production reliability changes (implemented)

| Change | Where | Effect |
|---|---|---|
| Input guard `guard-v1` | `app/inference_guard.py`, called in `ml_supervised.predict_frame` | Schema check (registry vs artifact names and order); physically impossible inputs set to missing; INSUFFICIENT EVIDENCE when XCH₄ or every spatial contrast is missing, or more than 40% of inputs are missing; per-cell *outside validated conditions* report against the development 0.5–99.5 percentiles (`data/models/validated_ranges_plume-ds-fa8c817322e1.json`). An insufficient cell is never flagged and never called negative. |
| Operating modes | `operating_modes()` plus the `.modes.json` sidecar | Each cell reports its balanced, high-confidence and high-sensitivity class. High-confidence refuses a positive when 2 or more inputs are outside validated conditions. |
| Four-state screening outcome `screening-v1` | `verification.screening_outcome`, applied to every methane finding | INDEPENDENTLY CORROBORATED PLUME / POTENTIAL PLUME / ATMOSPHERIC ANOMALY / INSUFFICIENT EVIDENCE. A plume tier needs a measured enhancement, valid inputs and adequate observation quality; corroboration needs an independent instrument. Never a leak. |
| Prediction API | `POST /api/ml/supervised/predict` | Returns `input_validation` and `operating_modes` per observation. |
| Live UI | `LivePage.tsx` | Shows the screening outcome and any out-of-range inputs on each finding. |
| Robustness | `predict_frame` | Duplicated input columns are refused. Missing feature columns become missing values, never a crash. A schema mismatch falls back to the Isolation Forest with a visible message (the existing fallback path). |

**Already present and unchanged:**
- LIVE DATA UNAVAILABLE when acquisition fails (never a historical substitute);
- evidence fusion that keeps same-instrument catalogues (SRON/CAMS TROPOMI) out of the independent count;
- TreeSHAP explanations recomputed from stored inputs;
- the historical/live separation.

## 10. Computational performance

Measured with `scripts/benchmark_ml.py` (median of 5 runs, real archive data). Raw files: `benchmarks/before.json`, `benchmarks/after.json`.

| Step | Before | After | Change |
|---|---:|---:|---:|
| DB load of S5P history (72k rows) | 0.53 s | 0.53 s | — (already one indexed query) |
| Temporal / spatial features (72k rows) | 1.109 s | 0.138 s | **8.0×** (vectorised grouped rolling) |
| Neighbourhood features, one month (4k cells) | 0.077 s | 0.0036 s | **21×** (pair list + bincount instead of a per-cell loop) |
| Neighbourhood features, 24 months (72k cells) | 1.428 s | 0.055 s | **26×** |
| `predict_frame`, 2,000 cells (guard + model + TreeSHAP) | 0.176 s | 0.160 s | — (0.08 ms per cell; the guard costs 0.036 s) |
| API predict, 200 observations | 0.054 s | 0.052 s | — |
| API GET /api/ml/supervised | 0.053 s | 0.052 s | — |
| Process RSS after the benchmark | 396 MB | 393 MB | — |

**Notes:**
- **Exactness:** both vectorisations reproduce the original outputs (maximum difference 7×10⁻¹³ ppb). `tests/test_perf_equivalence.py` recomputes the stored v2.0.1 training snapshot from the archive and matches it.
- **GPU:** not used. The models are trees on fewer than 20k rows; a full spatial-CV fit takes about 1 s on CPU, and GPU transfer would dominate.
- **"Before" includes the guard:** the "before" `predict_frame` figure was measured after the guard was added, so the guard cost is listed separately in `benchmarks/*.json`.

## 11. Tests added

**`tests/test_methane_v4.py` (15 tests):**
- three label categories, with missing coverage never negative;
- policy relabelling never flips a label;
- metric definitions;
- threshold ordering;
- no location features;
- gate completeness;
- the original snapshot and its test split are byte-identical;
- v4 labels only remove negatives;
- 2026 is disjoint in time and fully provenanced;
- the missingness time-proxy guard;
- the external read happens after the freeze;
- registry status follows the gate, with no auto-promotion;
- figures exist.

**`tests/test_inference_guard.py` (10 tests):** valid input; missing methane; no spatial contrast; impossible values; too many missing inputs; outside validated conditions in each mode; schema mismatch; the active model never flags an insufficient cell; the API reports validation; the four screening states.

**`tests/test_perf_equivalence.py` (3 tests):** both vectorisations match the original code, and the stored snapshot is reproduced.

**Updated test:** `tests/test_supervised.py::test_prediction_api` now accepts the new INSUFFICIENT EVIDENCE class and requires reasons when it is returned.
