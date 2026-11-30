# GasGuard AI: supervised ML, Phase 2 (2026-11-13)

**Outcome.** Phase 2 rebuilt the development protocol around geographic separation. It found and documented three problems:
- the temporal validation split rewards remembering sites;
- the positives are biased toward where Tanager was pointed;
- the reference plumes are much smaller than anything Sentinel-5P can resolve at this scale.

The resulting v2.1.0 candidates improved region-blocked development CV (about 0.55 → 0.64 ROC-AUC). **That improvement did not carry over to the independent July–December 2025 test.** No candidate meets the promotion criteria, and the active configuration is unchanged:
- **XGBoost v2.0.1:** primary, EXPERIMENTAL.
- **Isolation Forest v1.0.0:** supplementary.

Every number below is measured.

Sources:
- `backend/data/processed/supervised/experiments/{dataset_quality,leakage_investigation,ablation}.json`
- `backend/data/processed/supervised/comparison_v21_v2.1.0.json`
- `backend/data/models/*_v2.1.0.json`

## 1. Dataset quality and label reliability

| Finding | Measured |
|---|---|
| Label states kept apart | verified plume = 245 cell-months · no verified plume (EMIT scene, no plume) = 15,933 · not observed / unknown = 55,832 (excluded, never negative) |
| Distinct positive sites | **59 grid cells** supply all 245 positive cell-months (median 4 months per cell, up to 12) |
| Tanager targeting | 124/245 positives have **no** EMIT coverage (train 44/111, validation 23/48, **test 57/86**). The test period is much more Tanager-heavy than training. |
| Plume size vs sensor | Catalogued rates: median 714 kg/h, 90th percentile 2,450 kg/h. Only 44 plumes are ≥ 3 t/h; 165 have no rate. A 27.75 km, 30-day median dilutes such sources below TROPOMI noise. |
| Temporal alignment | Labels are matched by calendar month. A plume seen on a single day may not show in a 30-day median, and intermittent sources are missed by EMIT. |
| Uncertain negatives | 521 development and 128 test no-plume cell-months sit next to a verified plume (neighbouring cell the same month, or the same cell ±1 month). Phase 2 treats them as uncertain. |

**New label policies** (`ml_supervised.LABEL_POLICIES`). Rows judged uncertain are **dropped, never relabelled**. A test confirms this.

| Policy | Definition | Train / validation / test positives | Positive cells |
|---|---|---|---|
| v2_original | v2.0.x definition | 111 / 48 / 86 | 59 |
| matched_coverage | positives must also be EMIT-observed (same observing population as negatives) | 67 / 25 / 29 | 46 |
| pure_negatives | negatives next to a plume → uncertain | 111 / 48 / 86 | 59 |
| **matched_pure** (v2.1) | both of the above | 67 / 25 / 29 | 46 |
| strong_plumes | pure_negatives, plus positives only where the rate is ≥ 1,000 kg/h | 59 / 20 / 36 | 40 |

## 2. Geographic sampling bias

- Positives appear in 29 of 102 two-degree blocks. **Four blocks hold 63.7% of them:**

| Block | Region | Positives |
|---|---|---|
| 13_47 | Assam oil fields | 51 |
| 11_36 | Ahmedabad / Gujarat | 42 |
| 9_36 | Mumbai | 33 |
| 14_38 | Delhi NCR | 30 |

- In the matched_pure test set, 24 of the 29 positives fall in those four blocks.
- These are the places Carbon Mapper / Tanager chose to image (oil and gas fields and city landfills), not a random sample of India.

## 3. Spatial leakage investigation

Development periods only; 5 folds × 3 seeds.

| Model / grouping | Grouped by cell | 2° blocks | 4° blocks | Temporal train → validation |
|---|---|---|---|---|
| v2.0.1 features (XGBoost) | 0.702 | 0.553 | 0.573 | 0.590 |
| **Latitude/longitude only** | 0.710 | 0.457 | 0.501 | **0.934** |
| **"Cell had a plume before" rule (no satellite data)** | — | — | — | **0.974** (precision 66%, recall 96%) |

What this shows:
- **The temporal split measures remembering sites.** 46 of 48 validation positives and 76 of 86 test positives are at cells already positive in development. A lookup rule with no satellite data beats every model.
- **Grouping by single cell leaks.** Neighbouring cells of the same source cluster land on both sides of the split: the satellite model scores 0.70 grouped by cell but 0.55–0.57 grouped by 2° or 4° block.
- **Location alone has no transferable skill** (0.46–0.50 under blocks). The v2.0.1 satellite model has a small one (about 0.55–0.57).
- **Consequence:** v2.0.x chose its hyperparameters, calibration and threshold on the temporal validation split, which partly selects for site memory.

## 4. Feature ablation

ROC-AUC for XGBoost with v2.0.1 parameters; 2° / 4° block CV on development data.

| Configuration | v2_original | matched_coverage | matched_pure |
|---|---|---|---|
| all 15 features | 0.556 / 0.567 | 0.622 / 0.637 | 0.575 / 0.624 |
| without methane level | 0.522 / 0.534 | 0.602 / 0.616 | 0.553 / 0.604 |
| without temporal | 0.537 / 0.540 | 0.613 / 0.608 | 0.576 / 0.627 |
| without neighbourhood | 0.519 / 0.512 | 0.576 / 0.601 | 0.531 / 0.584 |
| without weather (ERA5) | 0.566 / 0.577 | 0.612 / 0.606 | 0.566 / 0.623 |
| only weather | 0.497 / 0.479 | 0.530 / 0.536 | 0.489 / 0.529 |
| only temporal | 0.432 / 0.432 | 0.536 / 0.552 | 0.508 / 0.562 |
| only neighbourhood | 0.539 / 0.582 | 0.530 / 0.531 | 0.506 / 0.527 |
| Random Forest, all features | 0.546 / 0.552 | 0.580 / 0.593 | 0.525 / 0.578 |
| **Logistic regression, all features (baseline)** | **0.606 / 0.617** | **0.654 / 0.664** | **0.629 / 0.653** |

Findings:
- **Neighbourhood features** and **methane level** carry the most transferable signal; removing either hurts in every policy.
- **ERA5 weather alone is at chance.** Removing it is neutral or slightly positive under v2_original and pure_negatives, and mixed under matched_coverage. Weather does **not** improve spatial generalisation.
- **Temporal features alone are below chance** under v2_original: their association with labels flips between regions.
- **Matching the coverage** (removing Tanager-only positives) gives the largest development gain.
- **Simple linear and stump models generalise better than deep trees.** Deep trees fit region-specific structure.
- **Not done:** surface pressure and aerosol height were not reintroduced, and no new features were added.

## 5. Improved pipeline (v2.1 protocol, implemented in `ml_supervised.py`)

1. **Labels:** `matched_pure`. Uncertain rows are excluded, not forced into a class.
2. **Features:** `quality_limited` dropped (constant). Weather kept or dropped per algorithm by CV:
   - XGBoost and logistic regression kept all 14 features;
   - Random Forest dropped weather (9 features).
3. **Selection** of hyperparameters and feature set by mean ROC-AUC over 2° and 4° block CV (5 folds × 3 seeds) on development periods only.
4. **XGBoost regularisation:** depth 1–3, `reg_lambda=5`, optional **monotone-increasing constraints** on xch4, spatial deviation and local enhancement (physical prior: more methane than the surroundings cannot lower plume likelihood).
5. **Calibration and threshold:** Platt calibration and the max-F1 threshold fitted on **out-of-fold 4° block predictions**. The final model is refit on all development rows.
6. **Test discipline:** the test set was read **once**, after all candidates were frozen. A crash in a baseline metric stopped the first attempt before any result was printed or saved; the deterministic re-run is the one reported. Nothing was tuned afterwards.
7. **Promotion check:** unchanged criteria, now applied to both 2° and 4° block CV (`meets_criteria_v21`).

Selected in development:

| Candidate | Settings | Spatial CV ROC-AUC (2° / 4°) | PR-AUC lift (2° / 4°) | Temporal validation ROC-AUC |
|---|---|---|---|---|
| XGBoost v2.1.0 | depth-1, monotone, 14 features | 0.618 / 0.666 | 1.93× / 2.10× | 0.669 |
| Random Forest v2.1.0 | depth 8, leaf 40, no weather | 0.565 / 0.608 | 1.70× / 2.03× | 0.593 |
| Logistic regression (baseline, not registered) | C = 0.03 | 0.629 / 0.655 | 2.87× / 2.21× | 0.694 |

## 6–7. Final independent test (2025-07 → 2025-12), before vs after

**A. matched_pure test labels:** 2,698 rows, 29 positives, prevalence 1.08%.

| Model | ROC-AUC (95% bootstrap CI) | PR-AUC | Precision | Recall | F1 | TN/FP/FN/TP |
|---|---|---|---|---|---|---|
| XGB v2.0.1 (current, before) | **0.655** (0.555–0.759) | 0.028 | 0.018 | 0.345 | 0.034 | 2116/553/19/10 |
| RF v2.0.1 | 0.615 (0.499–0.741) | 0.021 | 0.019 | 0.655 | 0.037 | 1700/969/10/19 |
| XGB v2.1.0 (after) | 0.496 (0.391–0.616) | 0.011 | 0.006 | 0.034 | 0.011 | 2513/156/28/1 |
| RF v2.1.0 | 0.533 (0.429–0.642) | 0.030 | 0.250 | 0.034 | 0.061 | 2666/3/28/1 |
| Logistic baseline | 0.543 | 0.015 | 0.015 | 0.138 | 0.026 | 2399/270/25/4 |
| Local enhancement only | 0.522 | 0.012 | — | — | — | — |
| Isolation Forest v1.0.0 | 0.499 | 0.011 | — | — | — | — |
| Site-history rule (no satellite data) | 0.810 | 0.512 | 0.818 | 0.621 | 0.706 | 2665/4/11/18 |

**B. Original v2 test labels:** 2,883 rows, 86 positives, prevalence 2.98%.

| Model | ROC-AUC (95% CI) | PR-AUC | Precision | Recall | F1 | TN/FP/FN/TP |
|---|---|---|---|---|---|---|
| XGB v2.0.1 (before) | **0.627** (0.569–0.681) | 0.047 | 0.043 | 0.314 | 0.075 | 2193/604/59/27 |
| RF v2.0.1 | 0.613 (0.548–0.675) | 0.046 | 0.045 | 0.570 | 0.083 | 1750/1047/37/49 |
| XGB v2.1.0 (after) | 0.603 (0.536–0.671) | **0.057** | **0.075** | 0.163 | **0.103** | **2625/172**/72/14 |
| RF v2.1.0 | 0.575 (0.510–0.643) | 0.047 | 0.167 | 0.012 | 0.022 | 2792/5/85/1 |
| Logistic baseline | 0.614 | 0.046 | 0.056 | 0.209 | 0.089 | 2496/301/68/18 |
| Isolation Forest v1.0.0 | 0.435 | 0.025 | — | — | — | — |
| Site-history rule (no satellite data) | 0.938 | 0.689 | 0.776 | 0.884 | 0.826 | 2775/22/10/76 |

**Subgroups**, for XGBoost v2.0.1 and v2.1.0 on the original labels:

| Subgroup | Positives | v2.0.1 ROC-AUC | v2.1.0 ROC-AUC | v2.0.1 recall | v2.1.0 recall |
|---|---|---|---|---|---|
| New sites | 10 | 0.740 | 0.715 | 0.40 | 0.20 |
| Known sites | 76 | 0.612 | 0.588 | 0.30 | 0.16 |
| Top-4 regions | 58 | 0.487 | 0.536 | — | — |
| Other regions | 28 | 0.649 | 0.663 | — | — |

Monthly ROC-AUC ranges from 0.29 to 0.89, so a single month is not interpretable.

**Calibration (v2.1.0).** Out-of-fold Platt scaling under-predicts on the test set: predicted 0.2–1.6% against observed 1.4–6.4%. It does not transfer.

**Interpretation**
- Development spatial CV and the test measure different things:
  - **Spatial CV:** new regions, development period.
  - **Test:** a later period, mostly at sites already seen.
- With 29–86 test positives, the confidence intervals of all versions overlap.
- **v2.1.0 is not better than v2.0.1 on the independent test.** It trades recall for fewer false alarms: −71% false positives on the original labels.
- The dominant source of "skill" in this problem is knowing where plumes were before, which needs no satellite data.

## 8. Promotion

Criteria (unchanged): validation ROC-AUC ≥ 0.65; PR-AUC ≥ 2× prevalence; spatial CV must support generalisation, now required on both 2° and 4° blocks.

| Candidate | Temporal ROC ≥ 0.65 | Temporal AP ≥ 2× | Spatial ROC ≥ 0.65 (2° and 4°) | Spatial AP ≥ 2× (2° and 4°) | Meets |
|---|---|---|---|---|---|
| XGB v2.1.0 | yes (0.669) | yes | **no** (0.618 at 2°) | **no** (1.93× at 2°) | **no** |
| RF v2.1.0 | no | no | no | no | **no** |
| Logistic regression (baseline) | yes | no | no | yes | **no** |
| XGB v2.0.1 / RF v2.0.1 | (see SUPERVISED_ML.md) | | | | **no** |

**No candidate meets the criteria.** XGBoost v2.0.1 remains primary and EXPERIMENTAL. v2.1.0 (ids 6 and 7) is registered **inactive**, and nothing was activated, deactivated or overwritten.

## 9. Application integration

**Unchanged**
- Active models (xgb v2.0.1 primary, Isolation Forest v1.0.0 supplementary).
- API contracts and data keys (`plume_probability` is still the field name).
- Live pipeline, Cesium, PDF structure.
- Historical data.

**Changed**
- The output is now called **"model plume score"** in the explanation, the live page, the PDF and the predict API, with an explicit note. Phase 2 showed the calibration does not transfer across regions, so calling it a probability over-claimed.
- The application already keeps these apart:
  - experimental model prediction ("Predicted class", "Model plume score", EXPERIMENTAL status);
  - supplementary anomaly detection (Isolation Forest score);
  - observed satellite evidence (MEASURED values, acquisition and processing dates);
  - verified plume reference data (Carbon Mapper "independent detection");
  - confirmed pipeline leak (never claimed: "not a confirmed leak", "not the probability of a gas leak").
- v2.1 artifacts use the same artifact contract (`PlattOverModel` calibrator), and a test confirms the unchanged live prediction path runs with them.

## 10. Remaining scientific limitations

1. **Resolution mismatch** (30–60 m reference vs 27.75 km, 30-day features) is the main limit. Feature engineering cannot recover sub-pixel point sources.
2. **Only 59 positive sites, 46 under coverage matching,** concentrated in four regions. Every metric has wide uncertainty.
3. **Tanager-targeted sampling.** No public Tanager coverage archive was available to build matched negatives for Tanager scenes, so those positives can only be dropped, not balanced.
4. **The temporal test is dominated by known sites**, so it cannot assess discovery of new sources. Spatial CV can, but at the cost of small folds.
5. **Probability calibration is not transferable.** The output is a ranking score.
6. **Most useful next data:**
   - TROPOMI-scale plume detections (e.g. SRON weekly super-emitter lists) as resolution-matched labels;
   - Tanager scene footprints for matched negatives;
   - longer time series for more independent sites.
