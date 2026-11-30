# ML architecture

GasGuard uses **supervised ML only where defensible labels exist** (methane), and documented statistical detectors elsewhere (`docs/POLLUTANT_LABEL_ASSESSMENT.md`). Isolation Forest is supplementary for methane.

## Detection approach per pollutant

| Pollutant | Approach | Why |
|---|---|---|
| CH₄ | **Supervised** plume classifier (ACTIVE: XGBoost v2.0.1, experimental), plus Isolation Forest v1.0.0 (supplementary) | Independent labels exist: Carbon Mapper and NASA EMIT plume detections (positives), EMIT scene coverage (negatives) |
| NO₂, SO₂, HCHO, O₃, aerosol index | Robust multi-year seasonal baseline v1.1 | No independent, time-resolved labelled events for India |
| CO | Seasonal baseline v1.2, background-relative | CO is long-lived and nationwide high-background years distort the anomaly (`docs/SCIENTIFIC_VALIDATION.md` §4) |

## Lifecycle (as implemented)

```
data acquisition     ingestion.py, pollutants.ingest, ground_truth connectors (incremental, provenance, retries)
data validation      per-month QC and rejection table; connector validation (id, India bounds); integrity checks
preprocessing        unit conversion, cloud/QA masks, 27.75 km monthly medians (archive) / 30-day medians (live)
feature engineering  ml_supervised FEATURES (no coordinates, dates or location proxies); pollutant baselines
label validation     ml_labels: verified plumes vs EMIT-observed no-plume; label policies; leakage audit
split                temporal: 2024-01..2025-03 train, 2025-04..06 validation, 2025-07..12 independent test
training             ml_methane_v3.run_study (5 algorithms, fixed configurations, 3 seeds)
evaluation           spatial-block CV, leave-one-region-out, forward-in-time, bootstrap CIs, calibration
comparison           head-to-head vs the ACTIVE artifact on the independent test (compare_with_active)
registry             governance: EXPERIMENTAL / CANDIDATE / ACTIVE / RETIRED, metadata and reproducibility
controlled deploy    promote() only if the stored gate passed; rollback() re-activates the last RETIRED model
live inference       live_pipeline (methane) and pollutants.run_investigation, applied without refit
evidence             verification.assess_result (6 classes), ground-truth plumes, FIRMS, context
report               live_report PDF; all live inputs and outputs stored (live_observation.features_json)
monitoring           monitoring.run_monitoring: PSI/KS drift, completeness, processor versions (reports only)
```

## Reproducibility

Every study writes a JSON record (`backend/data/processed/supervised/experiments/`) and an `ml_experiment` row containing:
- the protocol text;
- the dataset version;
- the code SHA-256;
- the seeds;
- the library versions.

Every registered model stores:
- its artifact SHA-256;
- the feature schema and label definition;
- the validation methodology and metrics;
- its limitations.

MLflow is not installed. A file-plus-SQLite tracker covers the same need without new infrastructure. Versions are never overwritten: `register_model` refuses a duplicate name and version.

## Promotion rule (declared before training)

A candidate can become ACTIVE only through `POST /api/ml/models/{id}/promote`, and only if all of these hold:
1. spatial-CV ROC-AUC ≥ 0.65;
2. spatial-CV average precision ≥ 2 × prevalence;
3. it beats the active model family on development CV;
4. its test PR-AUC lower confidence bound is not below the active model's PR-AUC.

A comparison that could not be made counts as **not met**. Refusals are logged in `model_promotion_log`.

## Commands

```bash
cd backend
python -c "from app.ml_methane_v3 import run_study; run_study()"
python -c "from app.ml_methane_v3 import compare_with_active; print(compare_with_active('data/models/s5p_ch4_plume_hgb_v3.0.0.json')['outcome'])"
python -c "from app.monitoring import run_monitoring; run_monitoring()"
```

The same actions are available through the API:
- `POST /api/ml/methane/v3/run`
- `POST /api/monitoring/run`
- `GET /api/ml/registry`, `GET /api/ml/experiments`, `GET /api/jobs`
