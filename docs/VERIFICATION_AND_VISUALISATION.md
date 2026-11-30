# Verification, visualisation and the live-only workstation

## 1. Anomaly detection is not leak confirmation

| What GasGuard observes | What it can conclude |
|---|---|
| A Sentinel-5P cell above its own seasonal baseline | **Anomaly detected** |
| The anomaly, plus repeat observations and contextual evidence | **Possible emission** |
| The anomaly, plus strong *independent* evidence (persistent, spatially coherent, and an independent observation of a source process) | **High-confidence suspected emission** |
| A reliable independent confirmation (ground measurement, inspection, operator or incident report) | **Confirmed emission** |

A satellite anomaly can never become "confirmed" by itself. The only route is a record in the `emission_confirmation` table. Each record must name a kind, a source and a reference, through `POST /api/verification/confirmations`. **No such record exists today, so no detection in the system is confirmed.**

**Resolution limits:**
- Sentinel-5P pixels are 3.5–7 km; GasGuard analyses 27.75 km cells. An anomaly therefore cannot point to a street, a building or a pipe.
- The source, if there is one, may be anywhere inside the cell, or upwind of it.

## 2. Verification classes (`backend/app/verification.py`, rules `verify-v2`)

| Class | Rule |
|---|---|
| CONFIRMED_EMISSION | an authoritative confirmation record covers the cell and period |
| INSUFFICIENT_DATA | observation quality is poor: fewer than 3 valid passes in the 30-day window, a baseline from fewer than 3 archive years, or a stale observation |
| LIKELY_FALSE_POSITIVE | at least 2 artefact indicators, and no persistence or independent evidence |
| HIGH_CONFIDENCE_SUSPECTED | good quality, persistent across independent acquisitions, spatially supported, and an independent observation of a source process |
| POSSIBLE_EMISSION | at least 2 supporting items, at least one of them not modelled |
| UNVERIFIED_ANOMALY | everything else; also the cap for a reading that is not above its own baseline beyond the retrieval uncertainty |

**What counts as an independent observation of a source process:**
- a coincident Carbon Mapper / NASA EMIT methane plume (within 20 km and 30 days); or
- for CO, HCHO, NO₂ and the aerosol index, FIRMS fires in the footprint.

**Artefact indicators:**
- fewer than 5 valid passes;
- modelled cloud cover of 60% or more at the overpass;
- an isolated cell only marginally above the threshold;
- for methane only:
  - aerosol optical depth above 0.5 (a known XCH₄ retrieval bias);
  - a deviation not beyond twice the retrieval uncertainty, or not positive at all.

### Evidence kinds

Every evidence item says what kind of evidence it is:
- **Direct measurement:** the Sentinel-5P observation itself — quality, persistence, spatial pattern.
- **Independent measurement:** Carbon Mapper or EMIT plumes, from a different instrument.
- **Independent confirmation:** authoritative confirmation records.
- **Contextual (independent sensor):** FIRMS fires. A fire is a possible cause, not a measurement of the gas.
- **Contextual:** WRI power plants and OpenStreetMap infrastructure. Proximity does not show that a facility is emitting.
- **Modelled:** wind and cloud from numerical weather. Wind is never proof.
- **Model-derived:** GasGuard's own z-score or plume score. It defines the anomaly and is **never** counted as support.

**Persistence counts independent acquisitions only.** Re-running the same overpass, or a 30-day window that overlaps the current one by more than half, is listed separately and not counted.

**Spatial support has two guards:**
- It is ignored when more than 25% of the area is flagged: that is a regional pattern, not a localised source.
- It requires the cell to be above its neighbours.

**No percentages.** No calibrated leak or emission probability exists, so none is shown. The classes are qualitative evidence levels.

**Pollutant-specific wording:**
- Only methane uses "emission"/"leak" context.
- The others say "NO₂ emission event", "SO₂ enhancement", and so on.
- The aerosol index is described as "aerosol event (smoke or dust; not PM2.5/PM10)".

**Example from real data:** the 2026-11-13 Gujarat methane run.
- 82 of 265 cells were flagged by the experimental supervised model.
- Four of the six assessed findings have seasonal deviations of −7.3 to +1.3 ppb, which is within the retrieval uncertainty.
- 31% of the area was flagged, so it counts as a regional pattern.
- There was no coincident plume and no confirmation.
- **All six are UNVERIFIED METHANE ANOMALY.**

## 3. Visualisation modes (Live page, bottom-left of the globe)

- **Scientific:**
  - Each Sentinel-5P cell is drawn as its actual 27.75 km footprint, filled by the observed value, with no glow and no large dots.
  - Flagged footprints are outlined in their verification-class colour; the selected one has a white outline and a coloured halo.
  - A small marker and label sit at the cell centre, which is not a source location.
- **Thermal-inspired:**
  - The same footprints in an infrared-style (inferno) palette, coloured by anomaly magnitude (robust z).
  - It is labelled on the globe: *"Thermal-inspired anomaly visualisation — not measured thermal imagery."*
  - No temperatures are shown.
- **Geographic context:** the OpenStreetMap street basemap with outline-only footprints, so roads, settlements and land use are visible.
- **Measured thermal (Landsat):** in the finding's context panel, "Find the newest Landsat surface-temperature scene" queries Landsat 8/9 Collection 2 Level-2 `ST_B10`.
  - Resolution: TIRS 100 m native, 30 m product; cloud and shadow are masked with `QA_PIXEL`.
  - It returns the scene ID, acquisition time and the cell's temperature distribution in °C, and can draw the measured layer on the globe.
  - Tiles are proxied by the backend, so the Earth Engine project ID never reaches the browser.
  - It is labelled *measured*, and *not at the Sentinel-5P overpass time*. Gas leaks are generally not thermally visible; flares and fires are.
  - ECOSTRESS is not in the configured Earth Engine catalogue.
- **Plume:**
  - The methane particle plume is **illustrative** and **off by default**.
  - With it off, no affected-area ellipse, pulsing ring or origin marker is drawn.
  - The wind arrow is modelled (Open-Meteo / ERA5-based) and labelled with its source and time.
  - Non-methane pollutants never get a plume.
- **Street-level imagery:**
  - Uses Mapillary only when `MAPILLARY_TOKEN` is set in `backend/.env`. Images are shown with their capture date, as context.
  - Without a token, a clear "Not available" state is shown.
  - Google Street View is not used: its licence requires a paid key.
  - No street images are ever generated.

## 4. Live-only workstation and freshness

- **The Live page lists no past investigations.** Earlier records stay in the database and are reviewed in the Workspace archive.
  - Opening an old one by link shows *"Opened from the archive — not a current detection"*. This applies to anything created more than 6 h ago, or whose observation is now stale.
- **Plain-language summary:** a "What we found" paragraph is built only from the stored result — gas, area, newest overpass and its age, cells flagged and assessed, verification result, disclaimer.
- **Freshness** is recomputed every time a result is read (`freshness_now`):

| Product | LIVE | RECENT | DELAYED | STALE |
|---|---|---|---|---|
| CH₄ (OFFL only; no near-real-time methane product) | ≤ 6 d | ≤ 9 d | ≤ 14 d | > 14 d |
| NO₂, SO₂, CO, HCHO, O₃, aerosol index (NRTI, about 3 h latency, daily overpass) | ≤ 1.5 d | ≤ 3 d | ≤ 7 d | > 7 d |

- **`GET /api/live/current`:** only investigations from the last 24 h whose observation is not stale. The Overview uses it.
- **Scheduler:** each watch passes its last acquisition time. When the newest overpass is the same one, **nothing new is stored**; the watch records "no new acquisition". Historical data is used only as the baseline.

## 5. Reports

The LIVE PDF includes:
- the required disclaimer, at the top and the end;
- the product identifier and processor version;
- freshness at report time;
- the overall verification;
- for each finding, its classification, meaning and reason, the supporting, contradicting and missing evidence, an evidence table by kind and effect, and the geographic uncertainty;
- units and wording specific to the pollutant.

## 6. What the system cannot establish

- **No leak, source, violation or health hazard is established** without an authoritative confirmation record.
- **Not surface air quality:** satellite columns are not surface concentrations, and the aerosol index is not PM2.5/PM10.
- **The source location inside a 27.75 km cell is unknown.**
- **Missing pieces:**
  - **Ground monitors (CPCB/OpenAQ):** they need API keys.
  - **Street imagery:** needs a Mapillary token.
  - **Gas infrastructure context:** OpenStreetMap infrastructure queries are often unavailable (Overpass outages).
