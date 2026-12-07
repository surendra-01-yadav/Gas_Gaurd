# Thresholds, F-beta operating points, false negatives and early stopping - generated

From `methane_v4_thresholds_20261207T191011Z.json`. Thresholds are chosen on selection data only (active: validation 2025-Q2; v4: development out-of-fold); external 2026 is reported, never used to choose.

## active_v2_0_1 — selection data: validation split 2025-04..06 (2,460 rows, 48 positives)

| Rule | Thr | Sel. P | Sel. R | Sel. F1 | **2026 Acc** | **2026 P** | **2026 R** | **2026 F1** | 2026 Spec | 2026 Bal acc | 2026 MCC | 2026 TP / FP / FN / TN | 2026 P, R, F1 95% CI |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| default_0.5 | 0.5000 | 0.000 | 0.000 | 0.000 | 0.979 | 0.200 | 0.007 | 0.014 | 0.999 | 0.503 | 0.035 | 1 / 4 / 133 / 6,375 | [0.0, 0.6667], [0.0, 0.0222], [0.0, 0.0423] |
| f1_optimal | 0.0546 | 0.182 | 0.167 | 0.174 | 0.751 | 0.036 | 0.433 | 0.067 | 0.758 | 0.596 | 0.063 | 58 / 1,543 / 76 / 4,836 | [0.024, 0.0499], [0.3471, 0.514], [0.0451, 0.0905] |
| f0.5_optimal (precision-weighted) | 0.0546 | 0.182 | 0.167 | 0.174 | 0.751 | 0.036 | 0.433 | 0.067 | 0.758 | 0.596 | 0.063 | 58 / 1,543 / 76 / 4,836 | [0.024, 0.0499], [0.3471, 0.514], [0.0451, 0.0905] |
| f2_optimal (recall-weighted) | 0.0375 | 0.102 | 0.229 | 0.141 | 0.657 | 0.031 | 0.515 | 0.058 | 0.660 | 0.587 | 0.052 | 69 / 2,171 / 65 / 4,208 | [0.0209, 0.0418], [0.4309, 0.6], [0.0402, 0.0776] |
| recall_constrained (recall >= 0.60) | 0.0162 | 0.024 | 0.604 | 0.047 | 0.257 | 0.024 | 0.866 | 0.046 | 0.244 | 0.555 | 0.036 | 116 / 4,822 / 18 / 1,557 | [0.0166, 0.0318], [0.79, 0.9277], [0.0325, 0.0614] |
| precision_constrained (precision >= 3x prevalence = 0.059, >= 5 TP) | 0.0314 | 0.059 | 0.229 | 0.094 | 0.597 | 0.028 | 0.560 | 0.054 | 0.598 | 0.579 | 0.046 | 75 / 2,564 / 59 / 3,815 | [0.0192, 0.0386], [0.4769, 0.6446], [0.037, 0.0725] |
| registered (max F1 on validation) | 0.0546 | 0.182 | 0.167 | 0.174 | 0.751 | 0.036 | 0.433 | 0.067 | 0.758 | 0.596 | 0.063 | 58 / 1,543 / 76 / 4,836 | [0.024, 0.0499], [0.3471, 0.514], [0.0451, 0.0905] |

Ranking on 2026: PR-AUC 0.0428, ROC-AUC 0.6129.

## candidate_v4 — selection data: out-of-fold spatial CV, development 2024-01..2025-06 (12,732 rows, 159 positives)

| Rule | Thr | Sel. P | Sel. R | Sel. F1 | **2026 Acc** | **2026 P** | **2026 R** | **2026 F1** | 2026 Spec | 2026 Bal acc | 2026 MCC | 2026 TP / FP / FN / TN | 2026 P, R, F1 95% CI |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| default_0.5 | 0.5000 | 0.000 | 0.000 | 0.000 | 0.979 | 0.000 | 0.000 | 0.000 | 1.000 | 0.500 | 0.000 | 0 / 0 / 134 / 6,379 | [0.0, 0.0], [0.0, 0.0], [0.0, 0.0] |
| f1_optimal | 0.0339 | 0.059 | 0.063 | 0.061 | 0.960 | 0.022 | 0.022 | 0.022 | 0.980 | 0.501 | 0.002 | 3 / 131 / 131 / 6,248 | [0.0, 0.0569], [0.0, 0.0534], [0.0, 0.0543] |
| f0.5_optimal (precision-weighted) | 0.0518 | 0.161 | 0.031 | 0.053 | 0.976 | 0.080 | 0.015 | 0.025 | 0.996 | 0.506 | 0.026 | 2 / 23 / 132 / 6,356 | [0.0, 0.2069], [0.0, 0.0367], [0.0, 0.0606] |
| f2_optimal (recall-weighted) | 0.0159 | 0.030 | 0.220 | 0.053 | 0.876 | 0.029 | 0.157 | 0.049 | 0.891 | 0.524 | 0.022 | 21 / 696 / 113 / 5,683 | [0.0142, 0.0456], [0.0939, 0.2168], [0.0247, 0.0737] |
| recall_constrained (recall >= 0.60) | 0.0111 | 0.014 | 0.604 | 0.027 | 0.486 | 0.029 | 0.746 | 0.056 | 0.480 | 0.613 | 0.064 | 100 / 3,316 / 34 / 3,063 | [0.0203, 0.0402], [0.6617, 0.8223], [0.0394, 0.0764] |
| precision_constrained (precision >= 3x prevalence = 0.037, >= 5 TP) | 0.0265 | 0.037 | 0.075 | 0.050 | 0.942 | 0.031 | 0.060 | 0.041 | 0.961 | 0.510 | 0.015 | 8 / 251 / 126 / 6,128 | [0.0041, 0.0623], [0.01, 0.1129], [0.0058, 0.0796] |

Ranking on 2026: PR-AUC 0.0436, ROC-AUC 0.6233.

## Always-negative baseline (2026)

Accuracy **0.9794**, precision 0, recall 0, F1 0, balanced accuracy 0.5, MCC 0 (TN 6,379, FN 134).

## False-negative analysis (2026)

### active_v2_0_1_registered_threshold (threshold 0.05455): 76 missed, 58 found

| Median | Missed (FN) | Found (TP) |
|---|---:|---:|
| max_emission_kg_h | 732.3231 | 811.9919 |
| local_enhancement_ppb | 1.3438 | 3.0027 |
| spatial_deviation_ppb | 5.5196 | 6.2502 |
| hist12_deviation_ppb | -8.6563 | -1.3853 |
| uncertainty_ppb | 1.9442 | 1.8686 |
| n_valid_retrievals | 6.5 | 19.0 |
| aod | 0.0732 | 0.0466 |
| neighbour_std_ppb | 5.8175 | 5.6149 |
| precipitation_m | 0.0009 | 0.0001 |
| wind_speed_ms | 0.8098 | 1.2259 |
| share_new_site | 0.1974 | 0.1034 |
| share_emit_survey | 0.4079 | 0.3966 |
| share_no_local_enhancement | 0.3816 | 0.2759 |
| share_emission_below_500_kg_h | 0.2763 | 0.2586 |

By month — missed {'2026-01': 6, '2026-02': 3, '2026-03': 11, '2026-04': 13, '2026-05': 16, '2026-06': 5, '2026-07': 1, '2026-08': 1, '2026-09': 10, '2026-10': 10}; found {'2026-01': 17, '2026-02': 15, '2026-03': 17, '2026-04': 4, '2026-09': 1, '2026-10': 4}.

### candidate_v4_f2_threshold (threshold 0.01594): 113 missed, 21 found

| Median | Missed (FN) | Found (TP) |
|---|---:|---:|
| max_emission_kg_h | 701.9493 | 1002.3781 |
| local_enhancement_ppb | 2.3517 | 2.1016 |
| spatial_deviation_ppb | 5.8957 | 7.5373 |
| hist12_deviation_ppb | -7.8178 | 5.8434 |
| uncertainty_ppb | 1.8701 | 2.0638 |
| n_valid_retrievals | 12.0 | 19.0 |
| aod | 0.063 | 0.0398 |
| neighbour_std_ppb | 6.0084 | 4.027 |
| precipitation_m | 0.0005 | 0.0 |
| wind_speed_ms | 0.841 | 1.6191 |
| share_new_site | 0.1681 | 0.0952 |
| share_emit_survey | 0.4248 | 0.2857 |
| share_no_local_enhancement | 0.3363 | 0.3333 |
| share_emission_below_500_kg_h | 0.3009 | 0.0952 |

By month — missed {'2026-01': 12, '2026-02': 15, '2026-03': 27, '2026-04': 17, '2026-05': 13, '2026-06': 5, '2026-07': 1, '2026-08': 1, '2026-09': 11, '2026-10': 11}; found {'2026-01': 11, '2026-02': 3, '2026-03': 1, '2026-05': 3, '2026-10': 3}.

## Early stopping (development spatial CV only)

| Variant | AP mean ± sd | ROC-AUC mean | Folds |
|---|---:|---:|---:|
| fixed_400_rounds | 0.025 ± 0.0149 | 0.5586 | 15 |
| early_stopping | 0.0274 ± 0.0302 | 0.5464 | 15 |

Rounds chosen by early stopping: median 19, range [1, 83].

## Figures

- `docs/ml_v4/figures/threshold_sweep_active_v2_0_1.png`
- `docs/ml_v4/figures/threshold_sweep_candidate_v4.png`
