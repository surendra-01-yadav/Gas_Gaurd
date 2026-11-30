# GasGuard AI: Phase 3, TROPOMI-scale reference detections and benchmarking (2026-11-13)

**What Phase 3 delivers**
- An idempotent, provenance-tracked ingester for the **SRON weekly methane plume maps** and the **CAMS Methane Hotspot Explorer**.
- India coverage analysis.
- A spatial–temporal matching engine with same-overpass native-scale sampling.
- A benchmark of the existing (unchanged) GasGuard models against the references.
- A training-readiness assessment.
- A minimal reference layer on the Cesium globe.

**Not done:**
- No model was trained, registered, activated or deactivated.
- The historical fingerprint is unchanged.

All numbers come from:
- `backend/data/processed/benchmark/*.json`
- the `reference_*` tables

## 1. Source accessibility (tested from this machine)

| Source | Access | Result | Coverage | Fields | Licence / citation |
|---|---|---|---|---|---|
| **SRON weekly plume maps** | Public HTTPS directory `https://ftp.sron.nl/pub/memo/CSVs/` (no registration) | **201 files downloaded** (2023 wk1 → 2026 wk45, plus a 2025 supplemental; 2026 wk42 not published) | Global, 2023-01-01 → 2026-11-06 | per-file index, date, time_UTC, lat, lon, source_rate_t/h, uncertainty_t/h. **No ID, source type or country.** | CC BY 4.0; credit SRON; cite Schuit et al. 2023 (doi:10.5194/acp-23-9071-2023) |
| **CAMS Methane Hotspot Explorer** | Public HTTPS CSV `https://sites.ecmwf.int/data/cams/products/methane_emissions/data/data.csv` (single full archive, ETag/Last-Modified) | **Downloaded** (5,447 rows, Last-Modified 10 Nov 2026) | Global, **2024-07-26** → 2026-11-06. The documentation says "since 1 May 2024"; the file actually starts 26 Jul 2024. | id (orbit-based), date, time_UTC, lat, lon, source_rate_t/h, uncertainty_t/h, source_type (Coal/Oil/Gas/Landfill/Unclassified), source_country | Copernicus/CAMS product, "as is"; the method cites Schuit et al. 2023 |
| **Sentinel-5P L2 CH4 (native swath)** | Copernicus Data Space Ecosystem or NASA GES DISC | **Not downloaded.** Both require a free account (CDSE login / Earthdata login) that this deployment does not hold. Global daily L2 files are large and unnecessary here. | — | — | Copernicus free licence |
| **Sentinel-5P L3 OFFL CH4 (Earth Engine)** | Existing GEE credentials | **Used** for same-overpass sampling: L3 is gridded at 0.01° from the same L2 retrievals | 2018 → present | XCH4 bias-corrected | Copernicus |

**Data gap recorded.** The SRON files for 2023 weeks 33–34 contain only a notice instead of detections: no reliable detections after 6 Aug 2023, because of a VIIRS cloud-product issue. These were logged as 2 rejected rows.

**SRON vs CAMS are not independent.**
- **Global:** 5,446 of the 5,447 CAMS records match an SRON record from the same overpass (≤ 180 s apart, ≤ 15 km).
- **India:** all 333 CAMS events are also in SRON, with **identical rates and identical coordinates** (position spread 0 km).
- **Conclusion:** CAMS republishes the SRON / Schuit et al. detections and adds an ID, source type and country. The two are therefore merged into one event set, so no detection is counted twice: 14,316 records become **8,866 events**.

## 2. Independence levels (stored in `reference_detections.INDEPENDENCE_LEVELS`, served by `/api/reference/summary`)

| Level | Description | In GasGuard |
|---|---|---|
| 1 Ground / aircraft | Independent of any satellite | none available |
| 2 High-resolution satellite | 30–60 m imagers, different sensor | Carbon Mapper (EMIT, Tanager), NASA EMIT |
| 3 **TROPOMI-derived** | External algorithm on the **same Sentinel-5P data as GasGuard's features** | SRON, CAMS |
| 4 GasGuard prediction | Experimental supervised model score | XGBoost v2.0.1 |
| 5 Unverified anomaly | Statistical anomaly | Isolation Forest v1.0.0 |

## 3. Ingestion system (`backend/app/reference_detections.py`)

**Tables** (separate from the training tables `external_observation` and the supervised datasets):
- `reference_source_file`
- `reference_detection`
- `reference_detection_version`
- `reference_rejected_row`
- `reference_ingestion_run`

**Behaviour**
- **Original files:** saved unchanged under `backend/data/external/reference/{sron_weekly,cams_hotspot}/`, with URL, SHA-256, size, retrieval time, HTTP Last-Modified and ETag.
- **Validation:** date and time parsed to UTC; latitude/longitude range checked; negative rates rejected; bad rows logged with a reason.
- **Record keys:**
  - CAMS: its own ID (the orbit number is extracted).
  - SRON (no ID in the files): detection time plus position at 0.01°.
- **Idempotent and incremental:**
  - CAMS uses a conditional GET (304, or same hash, means nothing is stored).
  - SRON skips already-parsed versioned filenames.
  - A second full run added **0** records.
- **Source-version tracking:** a changed rate or type for an existing record adds a `reference_detection_version` row; history is never overwritten.
- **Network handling:** retries with exponential backoff and a 60 s timeout; per-file errors are logged and the run continues.
- **Run reports:** each run is stored in `reference_ingestion_run.report_json`.
- **Events:** `assign_events()` groups duplicates (≤ 180 s and ≤ 15 km) into `event_id`, deterministically.
- **API:**
  - `POST /api/reference/ingest` (background job)
  - `GET /api/reference/summary`
  - `GET /api/reference/events`
  - `GET /api/reference/benchmark`
  - `GET /api/layers/tropomi_reference_plumes?source=`

## 4. India coverage (`india_coverage.json`)

**Volume and timing**
- **Global:** 14,316 records → 8,866 events.
- **India:** 1,099 records → **766 events** (433 SRON-only, 333 SRON+CAMS), 2023-01-01 → 2026-11-06.
  - 345 of these fall in the archive period (2024–25).
  - 39 months, 128 ISO weeks and 446 unique dates; at most 78 events in one month.
- **Rates:** 3–159 t/h, median 24, 90th percentile 64.5. All events have a rate.
- **Missing fields:**
  - rate uncertainty: 65;
  - source type: 433 (SRON-only events carry none);
  - state: 22 (offshore or border; CAMS country = India).
- **Publication delay (SRON file version date − detection date):** median 6 days, range 1–25.

**Where the events are**
- **States:** Assam 181, Gujarat 145, Uttar Pradesh 118, Maharashtra 91, Telangana 49, Jharkhand 26, Punjab 26, West Bengal 26, Odisha 21, Delhi 16, Rajasthan 15, and others.
- **Source types (CAMS events only):** Oil 138, Gas 99, Landfill 86, Coal 10.
- **Source regions:** **68 clusters** (events within 25 km of each other). These are approximate regions, **not facilities**.
  - 43 clusters are single events; 22 have ≥ 3 events.
  - Largest clusters:

| Region | Events |
|---|---|
| Upper Assam oil & gas | 180 |
| Ahmedabad | 102 |
| Mumbai | 100 |
| Delhi NCR / Ghaziabad | 77 |
| Hyderabad | 39 |
| Jharia coal (Jharkhand) | 29 |

**Comparison with the 59 Phase-2 positive cells**
- **Overlap with known sites:** 43 of the 59 cells have a reference event within 25 km.
- **New regions:** 34 clusters with 114 events lie more than 50 km from any Phase-2 positive. Examples:
  - Vadodara oil (23 events);
  - Kanpur landfill (22);
  - Punjab landfill (20);
  - Odisha coal (11);
  - Telangana;
  - Agra.
- **Still concentrated:** 64.6% of India events fall in the same four 2° blocks that dominated Phase 2 (Assam, Ahmedabad, Mumbai, Delhi). Only **16 clusters with ≥ 3 events** lie outside those blocks.

## 5. Matching engine (`backend/app/reference_benchmark.py`, `india_event_matches.csv`)

For each India event, the engine keeps:
- the original and estimated coordinates;
- the assigned archive cell (27.75 km);
- distance to the cell centre and to the cell edge, with a flag when the source is < 5.5 km (about one TROPOMI pixel) from an edge;
- whether the archive has a valid retrieval for that month;
- the GasGuard v2.0.1 score and flag, and the Isolation Forest flag;
- neighbouring-cell flags;
- the nearest Carbon Mapper / EMIT plume (distance, Δt, rate);
- a category.

**Same-overpass native-scale sampling** (Earth Engine S5P L3, the detection overpass ±100 min) records for each event:
- mean XCH4 at radii of 3.5, 7, 14 and 28 km;
- background median and standard deviation in a 50–150 km annulus;
- valid-pixel fraction (cloud or retrieval availability);
- ERA5-Land 10 m wind at the detection hour, and a 7 km disk 10 km downwind.

Results: 760 of 766 events had a same-overpass image; median valid fraction 0.92.

| Averaging radius | Median enhancement over background | Fraction with z ≥ 2 |
|---|---|---|
| 3.5 km | 26.1 ppb | 0.58 |
| 7 km | 22.7 ppb | 0.46 |
| 14 km | 18.2 ppb | 0.27 |
| 28 km | 13.0 ppb | 0.10 |
| **GasGuard 30-day, 27.75 km composite (local enhancement)** | **3.3 ppb** (n = 326) | — |

Downwind 7 km disk: median 24.5 ppb.

**This is the central scale finding.** The event signal sits at the native pixel scale on a single overpass. Averaging to 27.75 km and over 30 days dilutes it about 7×, below the composite's noise. The fixed monthly 27.75 km grid is not a suitable aggregation scale for event-level references; a ~7 km same-overpass unit is.

## 6. Benchmark of the existing GasGuard system (`benchmark.json`)

Active models were loaded read-only; scores were computed for all 72,010 India archive cell-months. v2.0.1 flags 14,221 of them (19.7%).

**Event categories** (345 India events in 2024–25):

| Category | Events |
|---|---|
| Matched (event inside a flagged cell-month) | 215 |
| Uncertain match (neighbouring cell flagged) | 53 (33 of them near a cell edge) |
| Unmatched reference (valid retrieval, not flagged) | 60 |
| Insufficient coverage (outside the archive grid) | 17 |
| Outside the archive period (2023, 2026) | 421 |

**Agreement:** ROC-AUC of the score for "cell-month contains a reference event", over all covered cell-months.

| Population | Event cell-months | GasGuard XGB v2.0.1 | Isolation Forest | Raw XCH4 | Local enhancement |
|---|---|---|---|---|---|
| 2024-01..2025-03 (v2 training period) | 173 | 0.809 | 0.515 | 0.623 | 0.631 |
| 2025-04..06 | 13 | 0.613 | 0.482 | 0.699 | 0.619 |
| **2025-07..12 (Phase-2 test period)** | 38 | **0.734** | 0.502 | 0.464 | 0.621 |
| **Regions > 50 km from any Phase-2 positive**, all periods | 46 | **0.758** | 0.458 | 0.555 | 0.647 |
| Same, test period only | 2 | (not interpretable) | | | |

**Flag rates**
- In event cells: 62.5%; elsewhere: 19.6%.
- Within the 105 cells that ever had an event: 62.5% of event months were flagged, versus 35.8% of non-event months.

**GasGuard-only flags.** 13,480 of the 14,221 flagged cell-months have no reference event in or next to the cell. These are **unverified model flags**, not false positives: SRON/CAMS report only clear-sky plumes above roughly 5–10 t/h.

**Matching by reference rate**

| Rate | Events matched |
|---|---|
| < 10 t/h | 16/24 |
| 10–20 t/h | 70/107 |
| 20–40 t/h | 80/129 |
| > 40 t/h | 49/68 |

**Independent-sensor comparison**
- 186 events have a Carbon Mapper or EMIT plume within 25 km and 30 days; 557 have one within 25 km at any time.
- Median distance: 7.8 km.
- Co-located rates differ by an order of magnitude. For example, Ahmedabad in Jan 2024: 46 t/h (TROPOMI) against 3.5 t/h (EMIT). The two sensors see different spatial and temporal integrations of different sources, so the rates are not directly comparable.

**Live investigations (2026).** 440 live cell-windows were scored. 1 reference event (Ahmedabad, 2026-11-06) fell inside one of them, and GasGuard flagged it (model plume score 0.167). This is opportunistic, not coverage-complete.

**Interpretation**
- GasGuard's experimental model agrees with SRON/CAMS far better than the Isolation Forest does (which is at chance), including away from its training sites.
- **Shared input:** the agreement comes from algorithms reading the same Sentinel-5P data, so it is **not independent validation**.
- **The flags are broad:** about 20% of all cell-months are flagged, so a single flag is weak evidence.
- **Timing:** SRON publishes within about 6 days of a detection. GasGuard's monthly archive cannot resolve single events; its live pipeline works on 30-day windows.

## 7. Data quality and training readiness (`training_readiness.json`)

| Criterion | Result |
|---|---|
| ≥ 30 independent source regions | yes: 68 clusters, but 43 are singletons and 22 have ≥ 3 events |
| ≥ 10 regions outside Phase-2 sites | yes: 34 clusters (16 with ≥ 3 events outside the four dominant blocks) |
| ≥ 12 detection months | yes: 39 |
| Labels independent of the feature sensor | **no**: TROPOMI-derived |
| Explicit negative evidence | **no**: no coverage maps or non-detection reports |
| Native-scale same-overpass signal present | yes: 46% of events at z ≥ 2 within 7 km |

**Decision: a new supervised training experiment is not justified as an independent plume detector.** Training on SRON/CAMS labels with Sentinel-5P features is circular: it would learn to emulate the Schuit et al. pipeline. Non-detections are not negatives.

The data would support a clearly-labelled **"TROPOMI plume-detection emulation"** experiment. The proposed protocol (not executed) is in `training_readiness.json`:

| Element | Proposal |
|---|---|
| Unit | Same-overpass, ~7 km cells |
| Negatives | Clear-sky observed cells with no event within 50 km ±1 day, labelled "no reference detection under observable conditions" |
| Uncertain (excluded) | Cloudy cells and Aug 2023 |
| Features | No location or calendar features |
| Validation | Region-blocked CV over source clusters; Phase-2 test set left untouched |
| Independent check | Carbon Mapper / EMIT plumes ≥ 3 t/h as an independent-sensor sanity check |
| Reporting | Every metric labelled "agreement with SRON/CAMS" |

## 8. Globe integration

The Explore page has a new layer, **"TROPOMI reference plumes (SRON / CAMS)"**. It uses the existing layer system and does not change plume rendering.

- **Points:** white-ringed and visually distinct from GasGuard severity colours.
- **Filters:**
  - source: SRON+CAMS de-duplicated / SRON only / CAMS only;
  - period: follow the layer month / last 30 days / a single year from 2023 to 2026.
- **Clicking a point** flies the camera to the estimated origin (about 50 km view) and opens a card showing:
  - observation date (UTC) and a RECENT / HISTORICAL badge;
  - organisation(s);
  - rate ± uncertainty and source type;
  - the estimated-location caveat;
  - the GasGuard benchmark category and the provenance file(s);
  - a "TROPOMI-derived, not independent validation, not a confirmed leak" note.

## 9. What changed and what did not

**Added**
- Backend: `reference_detections.py`, `reference_benchmark.py`, the `reference_*` tables, 4 `/api/reference/*` endpoints, the layer definition, and a `source` parameter on `/api/layers/{code}`.
- Frontend: the Explore layer, filter, card and fly-to (`ExplorePage.tsx`, `CesiumGlobe.tsx`).
- Tests: `tests/test_reference.py` (8 tests) and 4 reference checks in `qa-explore.mjs`.
- Outputs: the benchmark files and the stored raw source files.

**Unchanged**
- Active models (XGBoost v2.0.1 primary, experimental; Isolation Forest v1.0.0 supplementary).
- All model files and the Phase-2 test results.
- `external_observation` and the historical fingerprint.
- Live pipeline, PDF reports and plume rendering.
- The ERA5 feature cache was **extended** (to score all archive cell-months); existing rows are unchanged.

## 10. Remaining scientific limitations

1. **Circularity:** SRON/CAMS and GasGuard share the Sentinel-5P input, so they can only be benchmarked against each other, not used to validate one another.
2. **Concentration:** the reference events are concentrated in the same four regions as Phase 2 (65%), and most new regions are single events.
3. **No negatives:** no non-detection or coverage product is published, so absence of a detection is never a negative.
4. **Location uncertainty:** source locations carry several km of uncertainty, and transient plumes may drift from their source. 210 of the 345 archive-period events lie within one pixel of a cell edge.
5. **Rates not comparable across sensors:** TROPOMI (IME/mass-balance) and high-resolution rates are not directly comparable.
6. **Algorithm changes:** CAMS v1.2 (Jun 2026) and v1.2.1 (Sep 2026) changed the detection pipeline without reprocessing, so detection-count trends across those dates are not homogeneous.
7. **No native L2 swath data:** the account requirement means the native-scale analysis uses Earth Engine L3 (0.01° gridded L2).
