# Live investigation workflow (as implemented)

1. **Select a pollutant.** The Live page offers seven buttons, enabled only when a method is registered.
2. **Select an area.** Search, state, coordinates or a drawn area; districts and cities are available on Explore.
3. **Choose the window.** It is the 30-day window ending at the **newest available overpass**. A custom past date range is **not** offered on the live workstation, by design, so historical data is never shown as live. Past periods are explored on the Explore and Workspace pages.
4. **Retrieve the newest eligible observations.**
   - Non-methane pollutants: Sentinel-5P NRTI.
   - Methane: OFFL, because no near-real-time CH₄ product exists.
   - Every request is logged in `live_provider_request`.
5. **Check freshness.** It is recomputed on every read (`freshness_now`):
   - non-methane (NRTI): LIVE ≤ 1.5 d, RECENT ≤ 3 d, DELAYED ≤ 7 d, STALE after that;
   - methane (OFFL): LIVE ≤ 6 d, RECENT ≤ 9 d, DELAYED ≤ 14 d, STALE after that.
6. **Preprocess** with the same code as the archive: unit conversion, QA masks, 27.75 km cells.
7. **Detect** with the ACTIVE method from the registry, applied without refitting:
   - methane: XGBoost v2.0.1 plus Isolation Forest (supplementary);
   - other pollutants: their registered baseline (v1.1 / CO v1.2).
8. **Gather independent evidence:**
   - FIRMS fires;
   - Carbon Mapper and EMIT plumes (connector data and the live catalogue);
   - Open-Meteo and METAR wind;
   - power plants, OpenStreetMap and nearest towns.
9. **Verify** (`verification-v4`). Each finding gets one of six classes, with every evidence item labelled by kind. Nothing is confirmed without an authoritative record.
10. **Store** the result in `live_investigation`, the per-cell inputs and outputs in `live_observation`, and the evidence in `live_investigation_evidence`.
11. **Report.** The LIVE PDF covers pollutant, units, verification, evidence, freshness, product ID and the disclaimer.

**Statuses (unchanged):**
- ANOMALY DETECTED (`ENHANCEMENT_DETECTED`);
- NO ANOMALY DETECTED;
- INSUFFICIENT EVIDENCE;
- LIVE DATA UNAVAILABLE.

A failed retrieval is never replaced by historical data. Historical investigations live in a separate table.

**Shown with every result:**
- acquisition time (newest overpass);
- L2 processing time (methane) or product ID and processor version (NRTI);
- retrieval time and observation age;
- provider and dataset;
- coverage;
- model name and version, with limitations;
- the evidence provenance table;
- the verification class.

**Scheduling:**
- Watches run every 6 h to 30 days.
- A run that sees the **same overpass** stores nothing ("no new acquisition").
- Lost and failed jobs are recorded in `live_watch` and `job_run`.
- The scheduler thread is off in test mode; `POST /api/live/watches/run-due` runs due watches on demand.

## Job persistence and recovery (2026-11-27)

**Storage:** every live job is written through to the `live_job` table: the request, status, per-stage state and timing, result id and error. The table was added with `CREATE TABLE IF NOT EXISTS`; no existing table was changed.

**If the API stops mid-investigation:**
- the frontend keeps polling for up to 90 s and shows "API not responding" (no result is shown);
- at the next start-up, `recover_interrupted_jobs()` marks every job still `running` as **`interrupted`**, with the stage it reached and "No result was stored";
- `GET /api/live/jobs/{id}` serves the persisted job after the restart;
- the job a browser tab was following is remembered (`sessionStorage`), so a reload re-attaches to it.

**Retry:** `POST /api/live/jobs/{id}/retry` (UI: **Retry from the start**) re-runs the stored request with the newest available data, as a new job linked by `retry_of`.
- Only `interrupted`, `failed`, `cancelled` or `timed_out` jobs can be retried. Otherwise the endpoint returns 409.
- Nothing is re-run automatically, so no background work starts without the user.

**Verified:**
- `backend/tests/test_live_job_persistence.py` (2 tests).
- `qa-persistence.mjs` with a **real** restart of the API process during "Acquiring satellite observations" (18/18 checks):
  1. offline banner;
  2. `interrupted` with the stage reached;
  3. Retry;
  4. a real `NO_ENHANCEMENT_DETECTED` result on the new job.

## Plumes photographed in the area (added 2026-12-08)

Every methane investigation now **opens with the plumes that high-resolution satellites actually photographed inside the searched area** over the previous 12 months. Code: `backend/app/plume_catalogue.py` (`plume-catalogue-v1`). Result field: `detected_plumes`.

**Why this comes first:** Sentinel-5P (28 km cells) cannot reliably pick out single plumes. On independent 2026 data, its classifier reached about 4% precision. Tanager (about 30 m) and NASA EMIT (60 m) photograph plumes directly, so their records are the reliable detections. The Sentinel-5P screening below stays as a pointer to where to look next.

**What the panel contains:**
- **Sites:** each one is described in one plain-English sentence. Plumes within 2 km count as one site.
- **Details per sighting:** date, emission rate, instrument and coordinates.
- **Coverage:** the share of the area NASA EMIT photographed in the period.
- **Coverage gaps, said explicitly:**
  - Tanager coverage is unknown;
  - the stored plume records end on a given date;
  - "no plume listed" is **not** "no leak".

**Sources:**

| What | Source |
|---|---|
| Plumes | Carbon Mapper catalogue (`ground_truth_observation`) |
| Plumes | NASA EMIT CH4PLM records and granule files |
| Coverage | NASA EMIT CH4ENH scene footprints |

**Duplicates:** Carbon Mapper republishes EMIT plumes. An EMIT record within 2 km and 1 day of a Carbon Mapper EMIT record is counted once.

**Older investigations:** investigations stored before this change get the panel when opened, computed from stored records only.

**Limits:**
- These are plumes, not confirmed leaks.
- Only places and times the instruments imaged can appear.
