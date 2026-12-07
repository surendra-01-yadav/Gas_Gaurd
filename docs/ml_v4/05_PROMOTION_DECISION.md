# Model promotion decision (methane v4) — 2026-12-08

**Decision: do not promote.**
- `s5p_ch4_plume_xgb v2.0.1` (registry id 4) stays **ACTIVE**.
- The v4 model `s5p_ch4_plume_xgb v4.0.0` (registry id 65) is registered as **EXPERIMENTAL**, inactive, for the record.
- Nothing was activated, retired or overwritten.

## Gate (declared in `ml_methane_v4.GATES` before the 2026 read; all required)

| Gate | Result | Evidence |
|---|---|---|
| External PR-AUC gain, paired 95% CI above 0 | **Fail** | v4 − v2.0.1 = [−0.018, +0.016] |
| External ROC-AUC ≥ 0.65 | **Fail** | 0.623 |
| Precision **and** recall improved at the balanced thresholds | **Fail** | v4: P 2.2%, R 2.2%. v2.0.1: P 3.6%, R 43.3%. |
| Spatial CV meets the v2 criteria (ROC-AUC ≥ 0.65, AP lift ≥ 2) | **Fail** | ROC-AUC 0.585 (lift 4.2 rests on a few folds; pooled AP 0.024) |
| Temporal generalisation improved | **Fail** | Forward-in-time ROC-AUC 0.553 vs 0.568 |
| Calibration reliable (ECE ≤ 0.02, Brier skill > 0) | Pass | ECE 0.009 |
| Sufficient independent positives | Pass | 134 positives, 56 cells, 21 in new cells |
| Features computable live | Pass | Uses only the v2 live features |

The governance API enforces the decision. `governance.promote()` accepts only CANDIDATE models whose stored gate has `eligible_for_promotion: true`. Model 65 is EXPERIMENTAL and its gate is false.

## Why keep v2.0.1 rather than "upgrade to something no worse"?

1. The two models are statistically indistinguishable on 2026.
2. Swapping models without evidence would change every stored investigation's explanation baseline, and it would break the reproducibility of 1,368 stored findings for no measured benefit.
3. The real improvements of this phase do not need a new model. They are in place for v2.0.1 now:
   - the input guard;
   - the operating modes;
   - the four-state screening outcome;
   - honest uncertainty;
   - faster features.

## Rollback

| Path | How |
|---|---|
| Active model | Unchanged, so no rollback is needed. |
| Code | `predict_frame` falls back to the unsupervised Isolation Forest on any exception (existing path). |
| Model files | Backups of every model and dataset are in `backend/data/backups/ml_2026-12-08/` with `SHA256SUMS`. |
| Previous stable models | Every earlier model remains in the registry and can be re-activated with `POST /api/ml/supervised/{id}/activate`. |

## When to revisit

Revisit when either of these exists, and run `scripts/methane_v4_study.py run` on the new period:
- **scene-coverage negatives for Tanager or GHGSat**; or
- **at least 12 more months of independent labels with 30 or more new-site positives**.

The gate stays the same.
