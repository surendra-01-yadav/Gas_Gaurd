# GasGuard AI: supervised ML validation report (2026-11-13)

**Verdict.** The supervised plume classification pipeline is implemented, integrated and validated end to end. **Neither candidate meets the promotion criteria declared before training.** XGBoost v2.0.1 is wired in as the primary classifier, but it is labelled **EXPERIMENTAL** everywhere: in the API, the user interface and the PDF. Automatic promotion (`activate=auto`) promoted nothing.

All figures below are measured values, copied from `backend/data/models/*.json`.

## 1. Completed tasks

- **Label pipeline** (`ml_labels.py`):
  - Positives come from Carbon Mapper (EMIT and Tanager) and NASA EMIT CH4PLM.
  - Negatives come from cells covered by NASA EMIT CH4ENH scenes (10,452 granules) where no plume was reported.
  - Unobserved cells are excluded, never treated as negatives.
  - 245 positives and 15,933 negatives; no synthetic data.
- **Features** (`ml_supervised.py`): 15 model features. The same code builds them for training and for live inference:
  - satellite methane level and quality;
  - background, neighbourhood and temporal deviations;
  - ERA5-Land wind, temperature and precipitation.
- **Training:**
  - XGBoost and Random Forest share one temporal split and spatial-block cross-validation.
  - Platt calibration and the decision threshold are both fitted on validation.
  - The test set is read only after selection.
- **Versioning:**
  - v2.0.0 and v2.0.1 are registered and never overwritten; training refuses an existing version.
  - Rollback works by activating another id, or by deactivating to return to the Isolation Forest only.
- **Live integration:**
  - New ERA5-Land provider.
  - The supervised model is primary; the Isolation Forest v1.0.0 is supplementary and unchanged.
  - Each observation stores its probability, class and model.
- **API:** `/api/ml/supervised` (list, predict, train, activate, deactivate); `/api/ml/status` updated.
- **Frontend:**
  - Live page: model name, version, test metrics and status; per finding, the class, calibrated probability and main factors.
  - Sources page: comparison table.
- **PDF:** primary and supplementary model rows; class, probability and factors for each finding.
- **Docs:** `docs/SUPERVISED_ML.md`.

## 2. Measured model comparison

Splits:
- **Independent test:** 2025-07 → 2025-12, n = 2,883, 86 positives (prevalence 2.98%).
- **Temporal validation:** 2025-04 → 2025-06, n = 2,460, 48 positives.
- **Spatial cross-validation:** 5 folds over 2° blocks, using the training and validation periods.

PR-AUC is average precision.

| | XGB v2.0.0 | RF v2.0.0 | **XGB v2.0.1 (primary)** | RF v2.0.1 |
|---|---|---|---|---|
| Features | 17 | 17 | 15 | 15 |
| **Test** ROC-AUC | 0.6675 | 0.6708 | 0.6269 | 0.6131 |
| **Test** PR-AUC | 0.0730 | 0.0520 | 0.0473 | 0.0460 |
| **Test** precision | 0.0666 | 0.0526 | 0.0428 | 0.0447 |
| **Test** recall | 0.4651 | 0.6744 | 0.3140 | 0.5698 |
| **Test** F1 | 0.1164 | 0.0976 | 0.0753 | 0.0829 |
| **Test** accuracy | 0.7895 | 0.6278 | 0.7700 | 0.6240 |
| Test confusion matrix, TN/FP/FN/TP | 2236/561/46/40 | 1752/1045/28/58 | 2193/604/59/27 | 1750/1047/37/49 |
| Test false-positive rate | 20.1% | 37.4% | 21.6% | 37.4% |
| Test Brier score | 0.0414 | 0.0293 | 0.0327 | 0.0403 |
| Temporal validation ROC-AUC / PR-AUC | 0.6028 / 0.0583 | 0.6111 / 0.0353 | 0.5896 / 0.0508 | 0.5788 / 0.0486 |
| Temporal validation precision / recall / F1 | 0.102 / 0.125 / 0.112 | 0.090 / 0.167 / 0.117 | 0.182 / 0.167 / 0.174 | 0.106 / 0.188 / 0.135 |
| Spatial CV ROC-AUC (mean ± sd) | 0.560 ± 0.090 | 0.543 ± 0.112 | 0.550 ± 0.124 | 0.541 ± 0.123 |
| Spatial CV PR-AUC (lift over prevalence 1.2%) | 0.0188 (1.57×) | 0.0222 (1.85×) | 0.0191 (1.60×) | 0.0196 (1.64×) |
| Training time (final fit) | 0.111 s | 1.245 s | 0.088 s | 1.182 s |
| Inference time | 0.0017 ms/cell | 0.0316 ms/cell | 0.0015 ms/cell | 0.0277 ms/cell |
| Meets promotion criteria | no | no | no | no |

**Reference baselines on the same test set (ROC-AUC):**

| Ranking by | ROC-AUC | PR-AUC |
|---|---|---|
| local_enhancement alone | 0.582 | — |
| spatial_deviation alone | 0.521 | — |
| **Isolation Forest v1.0.0** | **0.435** | 0.025 |

The Isolation Forest is worse than random at ranking verified plumes.

**Why v2.0.0's higher test score is not used.** v2.0.0 gets its extra test skill from surface pressure, which stands in for terrain elevation and therefore location. In a live Gujarat run, that feature made coastal oil and gas areas look plume-like, because Tanager targeted them. v2.0.0 also split on noise in the aerosol-height prior (standard deviation 4 m). Spatial cross-validation, the measure of generalisation to new regions, is no better for v2.0.0 (0.560 vs 0.550). Selecting the version with the better test score after looking at test results would itself be test-set leakage.

## 3. Best model

**XGBoost v2.0.1**, chosen under the declared rule:
- Spatial-CV PR-AUC: 0.0191 vs 0.0196 for Random Forest. The gap of 0.0005 counts as a tie.
- The tie goes to fewer validation false positives: 36 vs 76.

On test, XGBoost raises about 40% fewer false alarms than Random Forest (604 vs 1,047) at a similar F1. It is also about 18× faster at inference.

## 4. Promotion criteria

The criteria, on validation and on spatial CV: **ROC-AUC ≥ 0.65 and PR-AUC ≥ 2× prevalence.** **No model meets them.** Spatial-CV ROC-AUC is at most 0.56, and the PR-AUC lift is at most 1.85×.

The supervised integration is complete, but the model remains **experimental**. Its status string is:

```
EXPERIMENTAL - below the pre-declared promotion criteria (weak skill); activated as primary by explicit decision
```

To revert to the Isolation Forest only, call `POST /api/ml/supervised/deactivate`. If you prefer that, tell me and I'll do it.

### Impact of class imbalance

- **The imbalance is large.** Only 1.5% of labelled cell-months are positive (2.98% in test). Negatives outnumber positives about 97 to 1 in the training split.
- **Accuracy is misleading.** A model that predicts "no plume" for everything would score **97.0% test accuracy**, higher than every model above, while finding nothing. Accuracy is reported only because it was requested.
- **PR-AUC is the honest metric.** Its random baseline equals the prevalence (0.030), so the real skill is the lift over that baseline: 1.6× for the primary model.
- **Compensating for the imbalance during training** (`scale_pos_weight` for XGBoost, `class_weight=balanced_subsample` for Random Forest) inflates raw scores. Platt calibration on validation maps them back to real frequencies. That is why the decision threshold is only 5.5%, and why a "high" 19% probability still means mostly no plume.
- **With so few positives, metrics are unstable.** There are 86 test positives and 48 validation positives. One extra true positive moves precision by about 0.1–0.2 points, and spatial-CV ROC-AUC varies by ±0.12 between folds.

## 5. Live inference verification

| Check | Evidence | Result |
|---|---|---|
| New observations reach the classifier | Fresh, cache-bypassing Gujarat run: every cell has `plume_probability`; ERA5-Land fetched for the same window | pass |
| Correct model version loaded | The investigation's `model_id` and version equal the active registry row (xgb v2.0.1); Isolation Forest v1.0.0 is supplementary | pass |
| Predictions stored | `live_observation` gets `plume_probability`, `predicted_class` and `supervised_model` (3,039 rows so far). Re-scoring the stored inputs reproduces the stored probability within 1e-3 | pass |
| Missing features handled | ERA5-Land blocked: the classifier still runs, the wind and temperature inputs are null (not filled), and the gap is listed as missing. An all-NaN vector through the API returns a valid probability | pass |
| Insufficient evidence | Area with no valid retrieval returns `INSUFFICIENT_EVIDENCE` (pytest C and qa-live C) | pass |
| No silent historical substitution | Sentinel-5P blocked returns `LIVE_DATA_UNAVAILABLE` with no cells (pytest D and qa-live D, after a re-run) | pass |
| Not presented as leaks | Each finding says "not the probability of a gas leak"; the class names never mention leaks; the PDF says "not a confirmed leak" | pass |
| Experimental not shown as promoted | The status string equals EXPERIMENTAL exactly when the criteria are not met (tested). The Sources page reads "below promotion criteria" | pass |

## 6. Production build

- `npx tsc -b`: exit 0.
- `npm run build`: exit 0.

## 7. Backend tests

The full run had **36 passed, 1 failed**. The failure was `test_live_pdf_report`: it asserted the old PDF label "Model anomaly score", which was renamed on purpose to "Supplementary anomaly score".

I updated that test to check the new supervised rows and the EXPERIMENTAL label, and added 2 tests:
- experimental label and no leak claims;
- missing ERA5-Land handled without substitution.

Re-run of the changed files: **24/24 passed** (`test_live_jobs_reports.py` and `test_supervised.py`). The 15 tests in `test_live_pipeline.py` all passed in the full run. **Total: 39 tests, all passing.**

## 8. Browser QA

| Suite | Full regression | After fix |
|---|---|---|
| qa-probe | pass | — |
| qa-plume | 16/16 | — |
| qa-3d | 15/15 | — |
| qa-explore | 52/53 | **53/53** |
| qa-live | 70 pass, 4 fail | **57/57** |

**qa-explore.** One check failed: "Buildings sit on the terrain" saw only one terrain hit, meaning terrain tiles had not finished loading under SwiftShader. No code involved was changed. The single re-run passed 53/53, with 48 terrain hits and buildings 3–5 m above the ground.

**qa-live.**
- **Cause of the 4 failures:** an environment slip on my part. When I restarted the backend to load the new code, it came up without `GASGUARD_TEST_MODE=1`. The outage-simulation call was refused with 403, so the D checks never actually simulated an outage.
- **Fix:**
  - Restarted the backend in test mode.
  - The script now checks that blocking was accepted, so this cannot pass or fail misleadingly again.
- **Re-run:** 57/57, including D (`LIVE_DATA_UNAVAILABLE`, no cells substituted) and 9 new checks for the supervised display.
- **Fewer checks than before:** per-finding checks run once per finding, and the newest investigation with findings has one.

## 9. Database integrity

- `PRAGMA integrity_check`: ok.
- Historical training data unchanged: 96,278 rows, SHA-256 `f4de5ed2…6924f69`, the same value recorded before the overnight work.
- The Isolation Forest v1.0.0 artifact is unchanged (file dated 2026-11-10) and still active in its own pipeline.
- Record counts only increased:

| Table | Baseline | Now |
|---|---|---|
| investigation | 94 | 101 (added by the existing QA scripts) |
| live_investigation | 34 | 86 |

- Schema change: three columns added to `live_observation`; nothing dropped or rewritten.
- Backup taken before changes: `qa-backups/supervised-20261113/gasguard.db.bak`.

## 10. Remaining limitations

1. **Resolution mismatch.** Labels come from 30–60 m imagers detecting point sources. Features come from a 27.75 km, 30-day composite. This is the main reason skill is weak, and more model tuning cannot fix it.
2. **Few, spatially biased positives.** 124 of 245 positives are targeted Tanager acquisitions with no EMIT coverage. The EMIT-only check could not be evaluated: the test period has only 2 EMIT-only positives.
3. **"No verified plume" is not proof of no emission.** EMIT misses plumes under cloud and below its sensitivity.
4. **Low precision.** About 4% on the test set, so most flagged cells will not have a verified plume. The probability is not a leak probability.
5. **Live neighbour features see only the selected area.** Edge cells have fewer neighbours than in training.
6. **ERA5-Land lags 5–7 days**, so the newest days of a live window may be missing.
7. **v2.0.1 still contains `quality_limited`.** It is constant in training and has no effect on predictions.
8. **OpenStreetMap infrastructure context** is still unavailable (Overpass outage, as before).
9. **Better targets would help most:**
   - TROPOMI-resolution plume lists (for example SRON's weekly super-emitter product);
   - more EMIT coverage;
   - real field-verified leak records.

## 11. Files changed

**New: code and documentation**
- `backend/app/ml_labels.py`
- `backend/app/ml_supervised.py`
- `backend/tests/test_supervised.py`
- `docs/SUPERVISED_ML.md`
- `docs/SUPERVISED_ML_VALIDATION_REPORT.md`

**New: data and artifacts** (nothing existing overwritten)
- `backend/data/external/labels/emit_ch4enh_coverage_india_2024_2025.json`
- `backend/data/external/labels/emit_ch4plm_india_2024_2025.json`
- `backend/data/processed/supervised/plume-ds-fa8c817322e1.csv` and `.provenance.json`
- `backend/data/processed/supervised/plume-ds-6dc933709661.csv` and `.provenance.json` (snapshot from the experiment without surface pressure)
- `backend/data/processed/supervised/era5_land_cell_month.csv`
- `backend/data/processed/supervised/comparison_s5p_ch4_plume_xgb_v2.0.0.json`
- `backend/data/processed/supervised/comparison_s5p_ch4_plume_xgb_v2.0.1.json`
- `backend/data/models/s5p_ch4_plume_{xgb,rf}_v2.0.{0,1}.{joblib,json}` (8 files)
- `qa-backups/supervised-20261113/` (database and file backups)

**Modified: backend**
- `backend/app/live_pipeline.py`: supervised primary model, ERA5 features, storage, explanations.
- `backend/app/live_providers.py`: `era5_land` catalogue entry and `era5_window`.
- `backend/app/live_report.py`: PDF model rows.
- `backend/app/main.py`: `/api/ml/supervised*` endpoints and `/api/ml/status`; the providers model list is filtered to the Isolation Forest pipeline.
- `backend/app/investigations.py`: the same model-list filter.
- `backend/requirements.txt`: adds xgboost and scipy.
- `backend/tests/test_live_pipeline.py`: test_E reads the supplementary Isolation Forest.
- `backend/tests/test_live_jobs_reports.py`: PDF assertions updated for the supervised rows.

**Modified: frontend and QA**
- `frontend/src/live/types.ts`
- `frontend/src/pages/LivePage.tsx`
- `frontend/src/pages/SourcesPage.tsx`
- `qa-live.mjs`: supervised display checks, plus a check that the outage simulation was accepted.
- `README.md`

**Database** (additive only)
- `model_registry` rows 2–5.
- `live_observation` columns `plume_probability`, `predicted_class`, `supervised_model`.
- `live_provider` entry `era5_land`.
