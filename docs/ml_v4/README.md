# Methane ML v4 — improvement study (2026-12-08)

| # | Deliverable | File |
|---|---|---|
| 1 | ML audit report | [01_ML_AUDIT.md](01_ML_AUDIT.md) |
| 2 | Improved dataset documentation | [02_DATASET.md](02_DATASET.md) |
| 3 | Feature-engineering documentation | [03_FEATURE_ENGINEERING.md](03_FEATURE_ENGINEERING.md) |
| 4–5 | Model comparison and validation report | [04_MODEL_AND_VALIDATION_REPORT.md](04_MODEL_AND_VALIDATION_REPORT.md) |
| 6–8 | Precision-recall curves, ROC curves, confusion matrices | [figures/](figures/) |
| 9 | Feature-importance analysis | [04 §6](04_MODEL_AND_VALIDATION_REPORT.md) and `figures/feature_importance_external_2026.png` |
| 10 | Model promotion decision | [05_PROMOTION_DECISION.md](05_PROMOTION_DECISION.md) |
| 11 | Updated scientific documentation | This folder; `docs/MODEL_EVALUATION.md` §7; `docs/KNOWN_LIMITATIONS.md` |
| 12 | Automated regression tests | `backend/tests/test_methane_v4.py`, `test_inference_guard.py`, `test_perf_equivalence.py` |
| — | Prediction reliability, false positives, thresholds and modes, calibration | [04 §4–§9](04_MODEL_AND_VALIDATION_REPORT.md) |
| — | Computational benchmarks (before and after) | [04 §10](04_MODEL_AND_VALIDATION_REPORT.md), `benchmarks/before.json`, `benchmarks/after.json` |
| — | Updated production inference pipeline | `backend/app/inference_guard.py`; `ml_supervised.predict_frame` / `operating_modes`; `verification.screening_outcome`; `data/models/s5p_ch4_plume_xgb_v2.0.1.modes.json` |
| — | Every number, generated from the study record | [RESULTS_GENERATED.md](RESULTS_GENERATED.md) |
| — | Threshold system, F-beta operating points, false-negative analysis, early stopping (generated) | [06_THRESHOLDS_AND_ERRORS_GENERATED.md](06_THRESHOLDS_AND_ERRORS_GENERATED.md) |
| — | **Final comparison: existing model vs best candidate, and targets vs reality** | [07_FINAL_COMPARISON.md](07_FINAL_COMPARISON.md) |

## Code

| File | Role |
|---|---|
| `backend/app/ml_v4_data.py` | Labels (3 categories), the 2026 external set, and the new features. Never writes to the database or to existing datasets. |
| `backend/app/ml_methane_v4.py` | The protocol, the stages, the evaluation and the promotion gate. |
| `backend/app/ml_v4_report.py` | Figures, and the results tables generated from the record. |
| `backend/scripts/methane_v4_study.py` | `build`, `run` and `report` commands. |
| `backend/requirements-ml-research.txt` | LightGBM, CatBoost and matplotlib. These are needed for the study only, not by the API. |

## Backups (made before any modification)

The backups are in `backend/data/backups/ml_2026-12-08/`, which git ignores:
- every `s5p_ch4_*` model file;
- the supervised datasets and experiment records;
- the label files;
- a JSON export of the `model_registry`, `model_promotion_log` and `ml_experiment` tables;
- `SHA256SUMS` for all of the above.
