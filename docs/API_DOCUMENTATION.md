# API documentation

Generated from the running FastAPI route table (`qa-logs/gen_api_doc.py`). Base URL: `http://127.0.0.1:8001`. Interactive schema: `http://127.0.0.1:8001/docs`. No endpoint returns credentials; Earth Engine tiles are proxied.

101 endpoints in 28 groups.

## /api/analytics

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/analytics` | — | — |

## /api/cgd

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/cgd` | period, q, state, entity, sort, order, limit, offset | — |
| GET | `/api/cgd/{ga_id}` | — | — |

## /api/context

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/context/location` | lat, lon | — |
| GET | `/api/context/street` | lat, lon | — |
| GET | `/api/context/thermal` | lat, lon, days | — |
| GET | `/api/context/thermal/tiles/{token}/{z}/{x}/{y}` | — | — |

## /api/documents

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/documents` | — | — |

## /api/evidence

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/evidence/availability` | infrastructure_code, state, ga_id, lat, lon, mode, gas_code, period_start, period_end, aoi, aoi_type, radius_km | — |
| GET | `/api/evidence/compare` | period_start, period_end, aoi, state, lat, lon, radius_km | — |
| GET | `/api/evidence/timeline` | period_start, period_end, aoi, state, lat, lon, radius_km | — |

## /api/geo

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/geo` | — | — |
| GET | `/api/geo/cities` | state, min_population, limit, district | — |
| GET | `/api/geo/cities/search` | q, limit | — |
| GET | `/api/geo/coverage` | — | — |
| GET | `/api/geo/districts` | state | — |

## /api/ground-truth

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/ground-truth/status` | — | — |
| POST | `/api/ground-truth/{source}/run` | — | — |

## /api/health

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/health` | — | — |

## /api/infrastructure

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/infrastructure/locations` | state | — |
| GET | `/api/infrastructure/types` | — | — |

## /api/investigations

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| POST | `/api/investigations` | JSON body | — |
| GET | `/api/investigations` | limit, mode | — |
| GET | `/api/investigations/{inv_id}` | — | — |
| GET | `/api/investigations/{inv_id}/findings` | — | — |
| POST | `/api/investigations/{inv_id}/report` | — | — |
| GET | `/api/investigations/{inv_id}/report` | — | — |

## /api/jobs

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/jobs` | limit | — |

## /api/layers

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/layers` | — | — |
| GET | `/api/layers/pollutant/{code}` | period, state, lat, lon, radius_km, aoi | Historical monthly cells for one pollutant with a colour-ramp position (p2-p98 of the returned set). |
| GET | `/api/layers/{layer_code}` | period_start, period_end, aoi, state, lat, lon, radius_km, limit, source | — |

## /api/live

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/live/current` | hours | Only investigations created in the last `hours` whose observation is not stale (the live workstation view). |
| GET | `/api/live/geocode` | q | — |
| GET | `/api/live/integrity` | — | — |
| POST | `/api/live/investigations` | JSON body | — |
| GET | `/api/live/investigations` | limit | — |
| GET | `/api/live/investigations/{inv_id}` | — | — |
| POST | `/api/live/investigations/{inv_id}/refresh` | — | Re-request the newest observations for the same area as a NEW investigation. |
| POST | `/api/live/investigations/{inv_id}/refresh-job` | — | — |
| GET | `/api/live/investigations/{inv_id}/report` | regenerate | — |
| POST | `/api/live/jobs` | JSON body | Start a live investigation in the background; poll /api/live/jobs/{id} for real stage progress. |
| GET | `/api/live/jobs/{job_id}` | — | — |
| POST | `/api/live/jobs/{job_id}/cancel` | — | — |
| GET | `/api/live/providers` | — | — |
| POST | `/api/live/providers/{code}/block` | blocked | Outage simulation for testing; only enabled when GASGUARD_TEST_MODE=1. |
| GET | `/api/live/reports` | — | — |
| GET | `/api/live/watches` | — | — |
| POST | `/api/live/watches` | JSON body | — |
| POST | `/api/live/watches/run-due` | — | Run every due watch now (the background thread does this every minute when enabled). |
| PATCH | `/api/live/watches/{wid}` | JSON body | — |
| DELETE | `/api/live/watches/{wid}` | — | Deletes the schedule only; investigations it produced are kept. |

## /api/meta

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/meta` | — | — |

## /api/ml

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/ml/experiments` | limit | — |
| GET | `/api/ml/experiments/{exp_id}` | — | — |
| POST | `/api/ml/methane/v3/run` | — | — |
| POST | `/api/ml/models/{model_id}/activate` | — | — |
| POST | `/api/ml/models/{model_id}/promote` | JSON body | — |
| POST | `/api/ml/pipelines/{pipeline}/rollback` | JSON body | — |
| GET | `/api/ml/registry` | — | — |
| GET | `/api/ml/status` | — | — |
| GET | `/api/ml/supervised` | — | Registered supervised models, the active (primary) one, and the measured comparison. |
| POST | `/api/ml/supervised/deactivate` | — | — |
| POST | `/api/ml/supervised/predict` | JSON body | Classify feature vectors with the active supervised model. Missing features are allowed (handled as missing). |
| POST | `/api/ml/supervised/train` | activate | Retrain both candidates under new version ids (never overwrites). 'auto' promotes only if criteria are met. |
| POST | `/api/ml/supervised/{model_id}/activate` | — | — |
| POST | `/api/ml/train` | version, activate | Controlled retraining: a new version is written; existing versions are never overwritten. |
| GET | `/api/ml/trend` | — | — |

## /api/monitoring

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/monitoring/drift` | — | — |
| POST | `/api/monitoring/run` | — | — |

## /api/observations

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/observations` | source_code, period_start, period_end, bbox, limit | — |

## /api/overview

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/overview` | — | — |

## /api/pipelines

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/pipelines` | q, section, entity, state, sort, order | — |
| GET | `/api/pipelines/{section}/{sno}` | — | — |

## /api/pollutants

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/pollutants` | — | — |
| POST | `/api/pollutants/{code}/ingest` | — | — |
| GET | `/api/pollutants/{code}/model` | — | — |
| GET | `/api/pollutants/{code}/report` | — | — |
| POST | `/api/pollutants/{code}/validate` | — | — |
| GET | `/api/pollutants/{code}/validation` | — | — |

## /api/providers

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/providers` | — | — |
| GET | `/api/providers/jobs/{key}` | — | — |
| POST | `/api/providers/{code}/sync` | start, end | — |
| POST | `/api/providers/{code}/verify` | — | — |

## /api/reference

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/reference/benchmark` | — | Stored outputs of app.reference_benchmark.run_all (nothing is recomputed on request). |
| GET | `/api/reference/events` | period_start, period_end, source, state, limit | — |
| POST | `/api/reference/ingest` | — | Idempotent incremental ingestion of SRON weekly CSVs and the CAMS archive (background job). |
| GET | `/api/reference/summary` | — | — |

## /api/reports

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/reports` | — | — |
| GET | `/api/reports/{report_id}/download` | — | — |

## /api/search

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/search` | q | — |

## /api/sources

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/sources` | — | — |

## /api/states

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/states` | — | — |
| GET | `/api/states/{state_name}` | — | — |

## /api/verification

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| GET | `/api/verification/confirmations` | — | — |
| POST | `/api/verification/confirmations` | JSON body | Register an authoritative confirmation (ground measurement, inspection, operator or incident report). |

## /api/workspace

| Method | Path | Query / body | Purpose |
|---|---|---|---|
| POST | `/api/workspace/archive` | JSON body | Hide (or unhide) investigations from default lists. Reversible; never deletes anything. |
| POST | `/api/workspace/compare` | JSON body | — |
| GET | `/api/workspace/dashboard` | include_archived | — |
| GET | `/api/workspace/investigations` | q, kind, status, state, date_from, date_to, quality, bookmarked, include_archived, origin, sort, limit, offset | — |
| POST | `/api/workspace/investigations/{kind}/{inv_id}/meta` | JSON body | — |
| GET | `/api/workspace/timeline` | lat, lon, radius_km, include_archived | — |

## Added 2026-11-27

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/live/jobs/{job_id}/retry` | Re-run an interrupted / failed / cancelled / timed-out live job from the beginning (new job with `retry_of`). 404 unknown, 409 if running or completed |
| GET | `/api/live/jobs/{job_id}` | Now also serves persisted jobs after an API restart (`persisted: true`; status `interrupted` for jobs that were running) |
| POST | `/api/live/investigations/{id}/snapshots` | Attach the application's rendered view of a finding to the PDF report (see below) |
| GET | `/api/live/investigations/{id}/snapshots` | List attached snapshots (metadata only) |
| DELETE | `/api/live/investigations/{id}/snapshots/{kind}/{ref}` | Remove a snapshot; the next report download regenerates without it |

**Snapshot request body:** `{kind: "3d" | "map", finding_ref: "LF-04", image: "data:image/jpeg;base64,…", view?: {mode, basemap, relief, frame}}`.

**Validation:**
- Only PNG/JPEG is accepted, checked by file signature, up to 4 MB.
- `finding_ref` must be a finding of the investigation.
- The storage path is built only from validated parts.
- Unknown `view` keys are dropped.

**Report behaviour:** 3D snapshots appear in the report under the caption "Illustrative 3D representation — vertical structure and dispersion are not directly measured by Sentinel-5P."

## Phase 1 intelligence (2026-12-05)

Details and rules: [PHASE1_INTELLIGENCE.md](PHASE1_INTELLIGENCE.md).

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/intelligence/findings/{investigation_id}/{ref}/explanation` | Exact TreeSHAP explanation of a stored live finding with the model version that produced it; score reproduction check; validation metrics; limitations |
| GET | `/api/intelligence/findings/{investigation_id}/{ref}/evidence` | Multi-satellite evidence fusion (`fusion-v1`): independent detections, EMIT coverage, same-instrument catalogues, meteorology context, evidence timeline |
| GET | `/api/intelligence/events?classification=&state=&status=&limit=` | Methane events (`events-v1`) with a classification summary; rebuilds the derived tables when source findings changed |
| GET | `/api/intelligence/events/{event_id}` | One event: independent and observed windows, linked findings, earlier events in the same cell |
| POST | `/api/intelligence/events/rebuild` | Force a rebuild of the derived event tables (idempotent) |
