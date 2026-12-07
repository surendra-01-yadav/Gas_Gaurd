# Methane v4 study - generated results

Generated from `methane_v4_20261207T185633Z.json` (code 9cf464664e3f2c2e). Every number below is copied by code from that record.

Development yardstick: 12,732 labelled rows, 159 positives in 50 cells.

## Stage 1 - label policy (spatial CV AP on the common yardstick)

| Policy | Train pos | Train neg | XGBoost AP | XGBoost AUC | LightGBM AP | LightGBM AUC |
|---|---:|---:|---:|---:|---:|---:|
| v2_original | 159 | 13,136 | 0.022 | 0.549 | 0.020 | 0.557 |
| v4_adequate | 159 | 12,573 | 0.025 | 0.556 | 0.021 | 0.540 |
| v4_survey_matched | 107 | 12,573 | 0.024 | 0.548 | 0.021 | 0.535 |

Chosen: **v4_adequate**.

## Stage 2 - feature ablation (XGBoost base configuration)

| Feature set | Features | AP mean ± sd | ROC-AUC mean ± sd |
|---|---:|---:|---:|
| v2_clean_plus_wind_dir_cos | 15 | 0.030 ± 0.017 | 0.573 ± 0.121 |
| v2_clean_plus_relative_humidity_pct | 15 | 0.027 ± 0.011 | 0.589 ± 0.100 |
| all_minus_observation_quality | 17 | 0.027 ± 0.014 | 0.602 ± 0.071 |
| v2_clean_plus_pressure_anomaly_pa | 15 | 0.027 ± 0.014 | 0.557 ± 0.136 |
| v2_clean_plus_hist12_deviation_ppb | 15 | 0.027 ± 0.012 | 0.582 ± 0.136 |
| v2_clean_plus_helpful | 16 | 0.027 ± 0.009 | 0.604 ± 0.090 |
| v2_clean_plus_wind_dir_sin | 15 | 0.027 ± 0.014 | 0.554 ± 0.127 |
| all_v4_21 | 21 | 0.026 ± 0.009 | 0.619 ± 0.072 |
| all_minus_neighbourhood | 18 | 0.026 ± 0.015 | 0.583 ± 0.070 |
| v2_active_15 | 15 | 0.026 ± 0.012 | 0.554 ± 0.129 |
| all_minus_anomalies | 17 | 0.025 ± 0.014 | 0.596 ± 0.068 |
| all_minus_concentration | 20 | 0.025 ± 0.010 | 0.593 ± 0.078 |
| v2_clean_plus_solar_zenith_deg | 15 | 0.025 ± 0.013 | 0.564 ± 0.127 |
| v2_clean_14 | 14 | 0.025 ± 0.011 | 0.556 ± 0.132 |
| v2_clean_plus_n_valid_retrievals | 15 | 0.022 ± 0.008 | 0.563 ± 0.127 |
| methane_only | 8 | 0.020 ± 0.005 | 0.595 ± 0.068 |
| all_minus_meteorology | 12 | 0.019 ± 0.006 | 0.591 ± 0.091 |

Chosen: **v2_clean_14** (14 features). New features that helped individually: relative_humidity_pct, wind_dir_cos.

## Stage 3 - algorithms (fixed configurations, selection seeds)

| Algorithm | AP mean ± sd | AP lift | ROC-AUC mean ± sd |
|---|---:|---:|---:|
| hist_gb | 0.029 ± 0.014 | 2.33 | 0.554 ± 0.138 |
| xgboost | 0.025 ± 0.011 | 2.03 | 0.556 ± 0.132 |
| logistic | 0.025 ± 0.011 | 2.01 | 0.602 ± 0.112 |
| random_forest | 0.021 ± 0.008 | 1.72 | 0.537 ± 0.130 |
| lightgbm | 0.021 ± 0.008 | 1.64 | 0.540 ± 0.122 |
| extra_trees | 0.018 ± 0.008 | 1.44 | 0.503 ± 0.128 |
| catboost | 0.018 ± 0.005 | 1.41 | 0.542 ± 0.117 |

## Stage 4 - imbalance strategies

| Algorithm / strategy | AP mean | ROC-AUC mean |
|---|---:|---:|
| hist_gb|unweighted | 0.036 | 0.564 |
| xgboost|focal_loss | 0.033 | 0.554 |
| xgboost|unweighted | 0.031 | 0.559 |
| hist_gb|weighted | 0.029 | 0.554 |
| xgboost|weighted | 0.025 | 0.556 |
| xgboost|hard_negative_mining | 0.025 | 0.546 |
| xgboost|undersample_10to1 | 0.025 | 0.550 |
| hist_gb|undersample_10to1 | 0.022 | 0.528 |
| hist_gb|hard_negative_mining | 0.021 | 0.535 |

## Stage 5 - hyper-parameter search (best trial per family, selection seeds)

| Family | Strategy | Trials | Best AP | Best AUC | Params |
|---|---|---:|---:|---:|---|
| hist_gb | unweighted | 17 | 0.043 | 0.581 | `{"max_depth": 2, "learning_rate": 0.02, "max_iter": 150, "l2_regularization": 0.0}` |
| xgboost | focal_loss | 17 | 0.057 | 0.583 | `{"n_estimators": 100, "max_depth": 2, "learning_rate": 0.02, "min_child_weight": 1, "subsample": 0.9, "colsample_bytree": 0.6, "reg_lambda": 1.0}` |

## Confirmation (fresh seeds) - the selection table

| Model | AP mean ± sd | AP lift | ROC-AUC mean ± sd | Pooled OOF AP | Pooled OOF AUC |
|---|---:|---:|---:|---:|---:|
| xgboost | 0.053 ± 0.055 | 4.22 | 0.585 ± 0.141 | 0.024 | 0.566 |
| hist_gb | 0.044 ± 0.038 | 3.49 | 0.583 ± 0.134 | 0.024 | 0.565 |
| logistic | 0.025 ± 0.009 | 2.03 | 0.612 ± 0.105 | 0.019 | 0.603 |
| random_forest | 0.025 ± 0.014 | 2.00 | 0.541 ± 0.124 | 0.018 | 0.530 |
| extra_trees | 0.019 ± 0.010 | 1.51 | 0.501 ± 0.115 | 0.014 | 0.487 |
| *v2.0.1 configuration (v2 labels, 15 features)* | 0.022 ± 0.009 | 1.78 | 0.547 ± 0.118 | 0.018 | 0.541 |

Best single-feature ranking on development: AP 0.0172. Coordinates-only diagnostic under spatial CV: AP 0.090, AUC 0.555.

## Frozen candidate

`xgboost` · strategy `focal_loss` · labels `v4_adequate` · calibration `platt` · 14 features · frozen 2026-12-07T19:00:49Z

Thresholds (from out-of-fold development predictions): balanced_max_f1 = 0.03388, high_confidence = 0.01594, high_sensitivity = 0.01049

Calibration (2-fold cross-fitted on OOF scores): platt Brier 0.012358, ECE 0.00298, isotonic Brier 0.012443, ECE 0.0016; raw OOF ECE 0.31295.

Out-of-fold development performance at each threshold:

| Threshold | Precision | Recall | F1 | Specificity | Flagged |
|---|---:|---:|---:|---:|---:|
| balanced_max_f1 (0.0339) | 0.059 | 0.063 | 0.061 | 0.987 | 169 |
| high_confidence (0.0159) | 0.030 | 0.220 | 0.053 | 0.910 | 1,171 |
| high_sensitivity (0.0105) | 0.013 | 0.704 | 0.025 | 0.315 | 8,724 |

## Generalisation on development

| Check | v4 candidate | v2.0.1 configuration |
|---|---|---|
| leave-region-out: west | AUC 0.633, AP 0.044 (67 pos) | AUC 0.641, AP 0.051 (67 pos) |
| leave-region-out: north | AUC 0.568, AP 0.029 (31 pos) | AUC 0.671, AP 0.030 (31 pos) |
| leave-region-out: central | AUC 0.590, AP 0.004 (5 pos) | AUC 0.722, AP 0.008 (5 pos) |
| leave-region-out: south | AUC 0.565, AP 0.010 (22 pos) | AUC 0.517, AP 0.010 (22 pos) |
| leave-region-out: east | AUC 0.375, AP 0.015 (34 pos) | AUC 0.444, AP 0.011 (34 pos) |
| leave-region-out: _mean | AUC 0.546, AP lift 1.65 | AUC 0.599, AP lift 1.91 |
| forward in time (2024 -> 2025-H1) | AUC 0.553, AP 0.048 | AUC 0.568, AP 0.070 |
| forward in time, new sites only | AUC 0.600 (29 pos) | AUC 0.527 |

## external_2026

6,513 rows · 134 positives in 56 cells · prevalence 0.02057 · 21 positives in cells never positive in development

| Model @ threshold | Thr | Acc | Prec | Recall | F1 | Spec | Bal acc | MCC | FPR | ROC-AUC | PR-AUC | Brier | ECE | TN / FP / FN / TP |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| v4 balanced_max_f1 | 0.0339 | 0.960 | 0.022 | 0.022 | 0.022 | 0.980 | 0.501 | 0.002 | 0.021 | 0.623 | 0.044 | 0.0201 | 0.0086 | 6,248 / 131 / 131 / 3 |
| v4 high_confidence | 0.0159 | 0.876 | 0.029 | 0.157 | 0.049 | 0.891 | 0.524 | 0.022 | 0.109 | 0.623 | 0.044 | 0.0201 | 0.0086 | 5,683 / 696 / 113 / 21 |
| v4 high_sensitivity | 0.0105 | 0.326 | 0.025 | 0.851 | 0.049 | 0.315 | 0.583 | 0.051 | 0.685 | 0.623 | 0.044 | 0.0201 | 0.0086 | 2,006 / 4,373 / 20 / 114 |
| v2.0.1 active (own threshold) | 0.0546 | 0.751 | 0.036 | 0.433 | 0.067 | 0.758 | 0.596 | 0.063 | 0.242 | 0.613 | 0.043 | 0.0254 | 0.0351 | 4,836 / 1,543 / 76 / 58 |

Cell-bootstrap 95% CIs: v4 AP [0.0204, 0.0734], AUC [0.5762, 0.6687]; v2.0.1 AP [0.0243, 0.0809], AUC [0.5518, 0.672]; paired difference (v4 - v2.0.1) AP [-0.0181, 0.0161], AUC [-0.0421, 0.056].

| Ranking (no threshold) | PR-AUC | ROC-AUC |
|---|---:|---:|
| coordinates_only_diagnostic | 0.700 | 0.927 |
| candidate_v4 | 0.044 | 0.623 |
| active_v2_0_1 | 0.043 | 0.613 |
| single_feature:local_enhancement_ppb | 0.034 | 0.619 |
| candidate_v3_0_0_hgb | 0.032 | 0.637 |
| single_feature:spatial_deviation_ppb | 0.030 | 0.599 |
| single_feature:xch4_ppb | 0.024 | 0.569 |
| isolation_forest_v1_0_0 | 0.023 | 0.499 |
| random | 0.021 | 0.500 |

New sites only (positives in cells never positive in development, vs all negatives): v4 AUC 0.557, AP 0.004; v2.0.1 AUC 0.542, AP 0.004.

## holdout_2025h2_v4_labels

2,744 rows · 86 positives in 42 cells · prevalence 0.03134 · 10 positives in cells never positive in development

| Model @ threshold | Thr | Acc | Prec | Recall | F1 | Spec | Bal acc | MCC | FPR | ROC-AUC | PR-AUC | Brier | ECE | TN / FP / FN / TP |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| v4 balanced_max_f1 | 0.0339 | 0.954 | 0.083 | 0.046 | 0.060 | 0.983 | 0.515 | 0.040 | 0.017 | 0.637 | 0.074 | 0.0304 | 0.0188 | 2,614 / 44 / 82 / 4 |
| v4 high_confidence | 0.0159 | 0.830 | 0.066 | 0.337 | 0.111 | 0.846 | 0.592 | 0.087 | 0.154 | 0.637 | 0.074 | 0.0304 | 0.0188 | 2,248 / 410 / 57 / 29 |
| v4 high_sensitivity | 0.0105 | 0.216 | 0.034 | 0.872 | 0.065 | 0.195 | 0.533 | 0.030 | 0.805 | 0.637 | 0.074 | 0.0304 | 0.0188 | 518 / 2,140 / 11 / 75 |
| v2.0.1 active (own threshold) | 0.0546 | 0.777 | 0.047 | 0.314 | 0.081 | 0.792 | 0.553 | 0.045 | 0.208 | 0.633 | 0.052 | 0.0334 | 0.0274 | 2,105 / 553 / 59 / 27 |

Cell-bootstrap 95% CIs: v4 AP [0.0427, 0.1183], AUC [0.5734, 0.7013]; v2.0.1 AP [0.0331, 0.0855], AUC [0.5778, 0.6804]; paired difference (v4 - v2.0.1) AP [-0.01, 0.0574], AUC [-0.0626, 0.0685].

| Ranking (no threshold) | PR-AUC | ROC-AUC |
|---|---:|---:|
| coordinates_only_diagnostic | 0.896 | 0.942 |
| candidate_v4 | 0.074 | 0.637 |
| active_v2_0_1 | 0.052 | 0.633 |
| candidate_v3_0_0_hgb | 0.042 | 0.573 |
| single_feature:local_enhancement_ppb | 0.042 | 0.585 |
| single_feature:spatial_deviation_ppb | 0.031 | 0.520 |
| random | 0.031 | 0.500 |
| single_feature:xch4_ppb | 0.031 | 0.497 |
| isolation_forest_v1_0_0 | 0.026 | 0.435 |

New sites only (positives in cells never positive in development, vs all negatives): v4 AUC 0.633, AP 0.010; v2.0.1 AUC 0.746, AP 0.016.

## holdout_2025h2_v2_labels

2,883 rows · 86 positives in 42 cells · prevalence 0.02983 · 10 positives in cells never positive in development

| Model @ threshold | Thr | Acc | Prec | Recall | F1 | Spec | Bal acc | MCC | FPR | ROC-AUC | PR-AUC | Brier | ECE | TN / FP / FN / TP |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| v4 balanced_max_f1 | 0.0339 | 0.955 | 0.075 | 0.046 | 0.058 | 0.983 | 0.514 | 0.037 | 0.018 | 0.635 | 0.070 | 0.0289 | 0.0165 | 2,748 / 49 / 82 / 4 |
| v4 high_confidence | 0.0159 | 0.827 | 0.062 | 0.337 | 0.104 | 0.842 | 0.590 | 0.083 | 0.158 | 0.635 | 0.070 | 0.0289 | 0.0165 | 2,356 / 441 / 57 / 29 |
| v4 high_sensitivity | 0.0105 | 0.214 | 0.032 | 0.872 | 0.062 | 0.193 | 0.533 | 0.028 | 0.807 | 0.635 | 0.070 | 0.0289 | 0.0165 | 541 / 2,256 / 11 / 75 |
| v2.0.1 active (own threshold) | 0.0546 | 0.770 | 0.043 | 0.314 | 0.075 | 0.784 | 0.549 | 0.040 | 0.216 | 0.627 | 0.047 | 0.0327 | 0.0285 | 2,193 / 604 / 59 / 27 |

Cell-bootstrap 95% CIs: v4 AP [0.0418, 0.1162], AUC [0.5708, 0.6948]; v2.0.1 AP [0.0305, 0.077], AUC [0.5718, 0.6775]; paired difference (v4 - v2.0.1) AP [-0.0055, 0.0595], AUC [-0.058, 0.073].

| Ranking (no threshold) | PR-AUC | ROC-AUC |
|---|---:|---:|
| coordinates_only_diagnostic | 0.682 | 0.937 |
| candidate_v4 | 0.070 | 0.635 |
| active_v2_0_1 | 0.047 | 0.627 |
| candidate_v3_0_0_hgb | 0.040 | 0.571 |
| single_feature:local_enhancement_ppb | 0.039 | 0.582 |
| single_feature:spatial_deviation_ppb | 0.030 | 0.521 |
| random | 0.030 | 0.500 |
| single_feature:xch4_ppb | 0.029 | 0.499 |
| isolation_forest_v1_0_0 | 0.025 | 0.435 |

New sites only (positives in cells never positive in development, vs all negatives): v4 AUC 0.631, AP 0.009; v2.0.1 AUC 0.740, AP 0.013.

## Permutation importance (external 2026, AP drop)

| Feature | AP drop | sd |
|---|---:|---:|
| precipitation_m | 0.0135 | 0.0024 |
| xch4_ppb | 0.0124 | 0.0045 |
| wind_v_ms | 0.0065 | 0.0015 |
| temporal_delta_ppb | 0.0033 | 0.0009 |
| neighbour_std_ppb | 0.0032 | 0.0007 |
| local_enhancement_ppb | 0.0024 | 0.0005 |
| spatial_deviation_ppb | 0.0015 | 0.0011 |
| temperature_2m_k | 0.0011 | 0.0002 |
| wind_speed_ms | 0.0003 | 0.0002 |
| uncertainty_ppb | 0.0002 | 0.0001 |
| wind_u_ms | 0.0002 | 0.0003 |
| aod | 0.0001 | 0.0000 |
| neighbour_count | 0.0000 | 0.0000 |
| temporal_z | -0.0000 | 0.0001 |

## Promotion gate

| Gate | Passed |
|---|---|
| external_pr_auc_gain_ci_above_zero | **no** |
| external_roc_auc_ge_0.65 | **no** |
| external_precision_and_recall_improved | **no** |
| spatial_cv_meets_v2_criteria | **no** |
| temporal_generalisation_improved | **no** |
| calibration_reliable | yes |
| sufficient_independent_positives | yes |
| features_computable_live | yes |

**Decision:** Gate NOT passed: v2.0.1 stays ACTIVE; the v4 model is registered as EXPERIMENTAL for the record.

Registry: id 65, `s5p_ch4_plume_xgb v4.0.0`, status **EXPERIMENTAL**.

## Figures

- `docs/ml_v4/figures/pr_roc_external_2026.png`
- `docs/ml_v4/figures/pr_roc_holdout_2025h2_v2_labels.png`
- `docs/ml_v4/figures/confusion_external_2026.png`
- `docs/ml_v4/figures/calibration_external_2026.png`
- `docs/ml_v4/figures/model_comparison_cv.png`
- `docs/ml_v4/figures/feature_ablation_cv.png`
- `docs/ml_v4/figures/feature_importance_external_2026.png`
