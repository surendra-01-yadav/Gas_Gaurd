# Model evaluation (methane supervised, real data)

**Task:** classify each Sentinel-5P 27.75 km cell-month as either:
- **PLUME DETECTED** — a verified Carbon Mapper or NASA EMIT plume; or
- **NO VERIFIED PLUME** — an EMIT scene was observed with no plume.

**This is not a leak label.**

**Dataset:** `plume-ds-fa8c817322e1`, policy `v2_original`.

| Set | Period | Cell-months | Positives | Prevalence |
|---|---|---:|---:|---:|
| Development | 2024-01 → 2025-06 | 13,295 | 159 | 1.20% |
| Independent test | 2025-07 → 2025-12 | 2,883 | 86 | 2.98% |

Study record: `backend/data/processed/supervised/experiments/methane_v3_20261117T082754Z.json` (code SHA-256 in the record).

## 1. Leakage audit

- **Duplicate cell-months:** 0.
- **Location or time in the features:** none — no coordinates, dates, state or cell ID.
- **Coordinates-only model under spatial CV:** average precision 0.081, which is **6.7×** prevalence. Positives are geographically clustered: they come from targeted aircraft and satellite acquisitions. Location-like features would therefore be shortcuts, and they are excluded. This clustering is the main reason the physical features show limited skill.
- **Geographic novelty:** 1,990 of the 2,883 test rows lie in 2° blocks that had no development positive. Only 7 test positives fall in those blocks, so geographic novelty cannot be measured reliably.

## 2. Development: spatially blocked CV

Setup: 5 folds of 2° blocks × 3 seeds, giving 15 folds.

| Model | PR-AUC (mean ± sd) | ROC-AUC (mean ± sd) | PR-AUC lift |
|---|---|---|---|
| Random | 0.012 | 0.50 | 1.0 |
| Spatial deviation alone | 0.016 | 0.60 | 1.4 |
| Logistic regression | 0.024 ± 0.010 | 0.61 ± 0.10 | 2.0 |
| XGBoost | 0.023 ± 0.011 | 0.55 ± 0.12 | 2.0 |
| **HistGradientBoosting (selected)** | **0.030 ± 0.014** | 0.54 ± 0.13 | 2.5 |
| Random forest | 0.021 ± 0.009 | 0.54 ± 0.13 | 1.8 |
| Extra trees | 0.018 ± 0.009 | 0.50 ± 0.12 | 1.5 |

LightGBM and CatBoost are not installed. HistGradientBoosting is the same histogram gradient-boosting family.

## 3. Generalisation of the selected model (development only)

**Leave-one-region-out:**

| Region held out | Positives | PR-AUC | ROC-AUC |
|---|---:|---:|---:|
| West | 67 | 0.046 | 0.65 |
| North | 31 | 0.045 | 0.61 |
| Central | 5 | 0.007 | 0.76 (too few positives to rely on) |
| South | 22 | 0.011 | 0.51 |
| East | 34 | 0.011 | **0.43** |

**Forward in time** (trained on 2024, evaluated on 2025-H1): PR-AUC 0.032, ROC-AUC 0.56.

## 4. Independent test (2025-H2): head-to-head

95% intervals come from a 1,000-resample grid-cell bootstrap.

| Model | PR-AUC [95% CI] | ROC-AUC [95% CI] |
|---|---|---|
| Random | 0.030 | 0.50 |
| Local enhancement alone | 0.039 | 0.58 |
| **ACTIVE s5p_ch4_plume_xgb v2.0.1** | **0.047** [0.031, 0.077] | **0.627** [0.572, 0.678] |
| CANDIDATE s5p_ch4_plume_hgb v3.0.0 | 0.040 [0.027, 0.069] | 0.571 [0.519, 0.625] |

**Candidate at its development threshold:**

| Metric | Value |
|---|---|
| Precision | 16.7% |
| Recall | 2.3% |
| False-positive rate | 0.36% |
| False-negative rate | 97.7% |
| Confusion matrix | TP 2, FP 10, FN 84, TN 2,787 |

**Calibration:** poor (Brier 0.222, ECE 0.44), because class weighting inflates the scores. Scores are rankings, never probabilities.

## 5. Decision

- **Gate:** the candidate fails it (spatial ROC-AUC 0.54 < 0.65), and on the test period it is not better than v2.0.1.
- **Registry:** it stays **CANDIDATE**, and v2.0.1 stays **ACTIVE**. A promotion attempt is refused and logged.
- **Bottom line:** both models have weak skill. The limit is the labels — few, geographically clustered, from targeted acquisitions — not the algorithm. More algorithms or features will not fix it.

**What would genuinely improve the model:** label 2026 cell-months with the 1,207 Carbon Mapper plumes now ingested (through 2026-10-18) and fresh EMIT coverage, building 2026 S5P features. That gives a second, truly unseen period, and more positives outside Gujarat.

**Pollutant detectors:** they have no labels, so they have no precision or recall. Their alert-rate calibration and independent-reference validation are in `docs/SCIENTIFIC_VALIDATION.md`.

## 6. Independent re-evaluation (2026-11-27)

**Tool:** `backend/scripts/reevaluate_supervised.py`. It is read-only and does not retrain, register or promote anything.

**Output:** `backend/data/processed/supervised/reevaluation_2026-11-27.json`. Regression test: `backend/tests/test_model_reevaluation.py`.

**Model:** the active `s5p_ch4_plume_xgb v2.0.1` (registry id 4, XGBoost, primary), loaded from its artifact. Dataset: `plume-ds-fa8c817322e1`, the exact snapshot it was trained on.

**Dataset:**
- 16,178 cell-months: **245 positives** (59 positive cells) and **15,933 negatives**.
- 0 duplicate cell-months.
- All negatives are from EMIT-observed scenes (0 unobserved locations used as negatives).
- Positive label sources:

  | Source | Positives |
  |---|---|
  | Carbon Mapper Tanager | 182 |
  | Carbon Mapper EMIT | 49 |
  | Both catalogues | 13 |
  | NASA EMIT only | 1 |

**Independent test (2025-07 → 2025-12; 2,883 cell-months, 86 positives, prevalence 0.030).** Recomputed from the artifact, these **reproduce the registry exactly**:

| Metric | Value |
|---|---|
| ROC-AUC | **0.627** |
| PR-AUC (average precision) | **0.047** (1.6× prevalence) |
| Precision / recall / F1 (plume class, threshold 0.0546) | 0.043 / 0.314 / 0.075 |
| Class "no verified plume" | precision 0.974, recall 0.784, F1 0.869 (n 2,797) |
| Confusion matrix | TN 2,193 · FP 604 · FN 59 · TP 27 |

**Validation designs:**

| Design | ROC-AUC | Average precision |
|---|---|---|
| Temporal (forward: train ≤ 2025-03, validation 2025-04 to 06, test from 2025-07) | 0.627 | 0.047 |
| Region-blocked 5-fold CV (2° blocks, train + validation periods) | **0.550 ± 0.124** | 0.019 ± 0.007 (lift 1.6) |

**Baselines on the same test set (ROC-AUC):**
- XGBoost: 0.627;
- local enhancement alone: 0.582;
- spatial deviation alone: 0.521;
- XCH₄ alone: 0.499;
- Isolation Forest v1.0.0: 0.435.

**Leakage checks:**
- no identifier or location-proxy features (lat/lon, cell, month and surface pressure are excluded);
- a strictly forward time split;
- 0 feature vectors identical between train and test;
- threshold and calibration fitted on validation only.

**Label bias (diagnostic, not a candidate):** a model given **only lat/lon** ranks the test labels at ROC-AUC **0.924** and AP **0.540** (18× prevalence), and 32 of the 42 positive test cells were already positive in training. The labels mostly encode **where** high-resolution imagers were tasked. The production model deliberately excludes location, which is why its honest skill is low.

**Gain importance (top 6):**
1. XCH₄ (0.100)
2. 2 m temperature (0.095)
3. wind v (0.088)
4. neighbour std (0.078)
5. wind u (0.077)
6. temporal delta (0.068)

**Conclusion:**
- XGBoost remains the **primary** model; Isolation Forest stays supplementary (it is worse than every supervised baseline against plume labels).
- The model is **experimental and not production-ready**:
  - it beats simple baselines on the temporal test;
  - its region-blocked skill is near chance;
  - its score is a ranking, not a verified probability.
- No new model was trained or promoted.

## 7. Methane v4 study and independent 2026 validation (2026-12-08)

Full material: [ml_v4/](ml_v4/README.md).

**Setup:**
- A new external set was built: 2026-01 → 2026-10, 6,513 labelled cell-months, 134 verified plumes in 56 cells. No earlier model had ever read it.
- Labels now have three categories (verified positive / verified negative under ≥ 50% EMIT coverage / unknown).
- Seven algorithms, four imbalance strategies (including focal loss), feature ablation and a hyper-parameter search were compared on spatially blocked CV only.
- A frozen candidate and the active model were each scored once on 2026.

**Results on 2026:**

| Model | PR-AUC | ROC-AUC | Precision / recall at its threshold |
|---|---:|---:|---|
| v2.0.1 (active) | 0.043 [0.024, 0.081] | 0.613 [0.552, 0.672] | 3.6% / 43.3% |
| v4 candidate (focal-loss XGBoost, 14 features) | 0.044 [0.020, 0.073] | 0.623 [0.576, 0.669] | 2.2% / 2.2% |
| Local enhancement alone | 0.034 | 0.619 | — |
| Coordinates only (diagnostic) | 0.700 | 0.927 | — |

**Decision:** the paired PR-AUC difference is [−0.018, +0.016], so the gate fails. **v2.0.1 stays ACTIVE.** v4.0.0 is EXPERIMENTAL (registry id 65).

**Why the targets cannot be met:**
- The median 2026 plume is 777 kg/h.
- At a positive cell, the median local excess is 2.3 ppb, against 1.9 ppb retrieval uncertainty.
- Precision tops out at about 6% at any threshold.

**Production changes made instead:**
- input validation (INSUFFICIENT EVIDENCE);
- validated-conditions reporting;
- high-confidence and high-sensitivity modes;
- a four-state screening outcome;
- 8–26× faster feature computation.
