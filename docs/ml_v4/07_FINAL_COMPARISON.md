# Final comparison — existing model vs best candidate (2026-12-08)

All values are measured, not estimated. They come from these records:
- `experiments/methane_v4_20261207T185633Z.json` (the frozen study);
- `experiments/methane_v4_thresholds_20261207T191011Z.json` (thresholds, false negatives, early stopping).

Thresholds were chosen on validation or out-of-fold development data only. The full threshold tables are in [06_THRESHOLDS_AND_ERRORS_GENERATED.md](06_THRESHOLDS_AND_ERRORS_GENERATED.md).

## 1. Your baseline set — 2025-H2 holdout (2,883 cell-months, 86 plumes, original v2 labels)

| Metric | Existing v2.0.1 (thr 0.0546) | Best candidate v4 (thr 0.0339, out-of-fold max F1) | Change | Always-negative |
|---|---:|---:|---:|---:|
| Accuracy | 0.770 | 0.955 | +0.185 | 0.970 |
| Precision | 0.043 | 0.075 | +0.032 | 0 |
| Recall | 0.314 | 0.046 | **−0.268** | 0 |
| F1-score | 0.075 | 0.058 | −0.017 | 0 |
| ROC-AUC | 0.627 | 0.635 | +0.008 | 0.5 |
| PR-AUC | 0.047 | 0.070 | +0.023 (paired 95% CI [−0.006, +0.060]) | 0.030 |
| MCC | 0.040 | 0.037 | −0.003 | 0 |
| Balanced accuracy | 0.549 | 0.514 | −0.035 | 0.5 |

**Caution:** this set had already been read by v2.0.1, v2.1 and v3 before this study. It is shown because it is the baseline you quoted; it is not the deciding test.

## 2. The deciding test — independent 2026 set (6,513 cell-months, 134 plumes, never read by any earlier model)

| Metric | Existing v2.0.1 (thr 0.0546) | v4, out-of-fold max-F1 thr | v4, recall-constrained thr (out-of-fold recall ≥ 0.60) | Always-negative |
|---|---:|---:|---:|---:|
| Accuracy | 0.751 | 0.960 | 0.486 | **0.979** |
| Precision | 0.036 [0.024, 0.050] | 0.022 [0.000, 0.057] | 0.029 [0.020, 0.040] | 0 |
| Recall | 0.433 [0.347, 0.514] | 0.022 | 0.746 [0.662, 0.822] | 0 |
| F1-score | **0.067** [0.045, 0.091] | 0.022 | 0.056 [0.039, 0.076] | 0 |
| ROC-AUC | 0.613 [0.552, 0.672] | 0.623 [0.576, 0.669] | 0.623 | 0.5 |
| PR-AUC | 0.043 [0.024, 0.081] | 0.044 [0.020, 0.073] | 0.044 | 0.021 |
| MCC | 0.063 | 0.002 | 0.064 | 0 |
| Balanced accuracy | 0.596 | 0.501 | **0.613** | 0.5 |
| TP / FP / FN / TN | 58 / 1,543 / 76 / 4,836 | 3 / 131 / 131 / 6,248 | 100 / 3,316 / 34 / 3,063 | 0 / 0 / 134 / 6,379 |

**Paired difference (v4 − v2.0.1):** PR-AUC [−0.018, +0.016], ROC-AUC [−0.042, +0.056]. There is **no demonstrable improvement**.

## 3. Targets vs reality

| Target | Best defensible result (2026) | Reachable with these data? |
|---|---|---|
| Accuracy ≥ 85% | 0.96–0.98 by predicting almost nothing | Meaningless: always-negative scores 97.9% because 97.9% of rows are negative |
| Precision ≥ 50% | Best 3.6% at the operating point; 6.1% at the very top of the score range | **No** |
| Recall ≥ 60% | 75% (v4 recall-constrained) or 87% (v2.0.1 recall-constrained), at 2.4–2.9% precision | Only by flagging 50–75% of all cells |
| F1 ≥ 0.55 | 0.067 | **No** |
| ROC-AUC ≥ 0.80 | 0.62 | **No** |
| PR-AUC ≥ 0.20 | 0.044 | **No** |

**Score drift (from `figures/threshold_sweep_active_v2_0_1.png`):**
- On its 2025-Q2 validation split, v2.0.1 never scores above about 0.09.
- On 2026 its scores reach 0.44, and the best 2026 F1 (about 0.09) would sit near threshold 0.23 — a region with no validation data.
- Choosing that threshold would mean tuning on the test set, so it is reported, not used. The drift itself is a reason to monitor score distributions; the existing KS-vs-training check covers the Isolation Forest only.

## 4. What was tried, and what it did (development spatial CV unless stated)

| Lever | Effect |
|---|---|
| Cleaner labels (702 contaminated negatives become unknown) | AP 0.022 → 0.025 (within fold noise) |
| Survey-matched positives | No gain (0.024) |
| 7 new physical features, ablation | Only humidity and wind-direction cosine helped individually; the full set did not beat 14 features |
| 7 algorithms | Best fixed config: HistGB 0.029. CatBoost and LightGBM 0.018–0.021 |
| Class weights, unweighted, undersampling, hard-negative mining, focal loss | Focal-loss and unweighted boosting were best (0.031–0.036). Hard-negative mining and undersampling did not help |
| Hyper-parameter search (16 trials × 2 families) | 0.057 on selection seeds → 0.053 ± 0.055 on fresh seeds (pooled out-of-fold AP only 0.024) |
| Early stopping (block-disjoint inner validation) | AP 0.027 ± 0.030 vs 0.025 ± 0.015 for fixed rounds — no gain |
| Out-of-fold Platt calibration | 2026 ECE 0.035 → 0.009 (real improvement; it does not change the ranking) |
| Threshold rules (default 0.5, F1, F0.5, F2, precision- or recall-constrained) | Default 0.5 flags almost nothing. Every rule trades along the same flat precision curve (2–4%). |
| Measured-enhancement requirement (screening tier) | 2026 false positives −71% (1,543 → 454); precision unchanged; recall 43% → 12% |

## 5. Why positives are missed (false-negative analysis, v2.0.1, 2026: 76 missed of 134)

**Cloud and observation density:**
- Missed plumes have a median of **6.5 valid TROPOMI retrievals** in their month, against **19** for detected ones.
- They fall mostly in Mar–Jun and Sep (pre-monsoon and monsoon cloud).
- Detected plumes are concentrated in Jan–Mar.

**Weak local contrast:**
- Missed plumes have a median local enhancement of 1.3 ppb (detected: 3.0 ppb).
- 38% have none at all.

**Not explained by source size:** missed and detected plumes have similar emission rates (median 732 vs 812 kg/h). Both are far below TROPOMI's single-overpass detection limit. A detection happens when cloud-free sampling averages enough excess into the 28 km cell, not when the source is bigger.

**Recall vs false positives:** recall can only be raised by flagging more cells. The recall-constrained thresholds above show the cost.

## 6. Recommendation

**Keep v2.0.1 active at its registered threshold.** It has the best 2026 F1 (0.067) of any validation-chosen operating point. Its balanced accuracy (0.596) is within noise of the best (0.613).

Use the production reliability layer that is now in place:
- the input guard;
- the high-confidence and high-sensitivity modes;
- the four-state screening outcome;
- calibrated uncertainty.

That layer makes the output honest and reduces false alarms. It does not make the classifier accurate.

**What would genuinely move these metrics** is data, not more model search (detail in [04 §8](04_MODEL_AND_VALIDATION_REPORT.md)):
- scene-coverage negatives for targeted instruments;
- a detection product matched to the source size (single overpass, finer pixels);
- more independent, geographically diverse labels.

## Figures

| Figure | File |
|---|---|
| Precision-recall and ROC curves (2026, 2025-H2) | `figures/pr_roc_external_2026.png`, `figures/pr_roc_holdout_2025h2_v2_labels.png` |
| Precision, recall and F1 vs threshold | `figures/threshold_sweep_active_v2_0_1.png`, `figures/threshold_sweep_candidate_v4.png` |
| Confusion matrices | `figures/confusion_external_2026.png` |
| Calibration | `figures/calibration_external_2026.png` |
| Feature importance | `figures/feature_importance_external_2026.png` |
| Ablation | `figures/feature_ablation_cv.png` |
| Model comparison | `figures/model_comparison_cv.png` |
