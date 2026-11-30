# Visualization failure audit — 2026-11-21

**Sources:**
- the user's screenshots from their own Chrome (Delhi investigation `LIVE-20261121-062922-9AE1`, finding LF-01, 28.5429, 76.9036);
- the investigation API;
- the code.

Every root cause below was traced in the code or the data before any change.

**Each defect is classed as one of:**
- **IMPLEMENTATION**: our code is wrong and gets fixed;
- **DATA DEFINITION**: two different quantities were shown as if they were one;
- **CONFIGURATION**: a capability needs a credential that this installation does not have.

## Summary

| # | Screenshot | Defect | Class |
|---|---|---|---|
| 1 | 3D View | A large black/brown box covers the lower half of the map | IMPLEMENTATION |
| 2 | 3D View | No methane volume is drawn although the finding is HIGH | DATA DEFINITION + IMPLEMENTATION |
| 3 | Timeline | "at site 0.0 ppb" next to a HIGH anomaly | DATA DEFINITION |
| 4 | Timeline | "at site" shows a cell up to 48.7 km away | IMPLEMENTATION |
| 5 | Cross-Section | A wide flat slab dominates; the profile is hard to read | IMPLEMENTATION |
| 6 | Thermal Map | Interpolated heat field from very few cells; blur; dark artefacts | IMPLEMENTATION |
| 7 | All modes | The modes break visually under the Photoreal basemap | IMPLEMENTATION |
| 8 | Street-level | "No licensed street-level imagery provider is configured" | CONFIGURATION |
| 9 | All modes | Colour scales differ between frames, modes and investigations | IMPLEMENTATION |

## 1. Subsurface box in the 3D View

- **Affected component:** `frontend/src/live/anomalyScene.ts`, `buildCut()`. It creates a ClippingPolygonCollection, a WallGeometry and a floor PolygonGeometry, 3 km deep. `AnomalyCard.tsx` has a "Conceptual subsurface" toggle.
- **Root cause:**
  - The feature exists at all. It defaults to off, but the toggle is one click away and the state persists while the page is open.
  - Under the **Photoreal** basemap (active in the screenshot) the globe is hidden. The clipping hole then shows only the dark walls and floor: a box with no map around it.
  - The feature has no scientific basis: Sentinel-5P observes nothing below ground.
- **Data involved:** none. It is purely decorative.
- **Correction:** remove the subsurface feature completely: the code path, the toggle and the label.
- **Regression test:** no clipping polygon, wall or floor primitive exists in any mode, and no subsurface control is rendered.

## 2. No methane volume although the finding is HIGH

- **Affected component:** `anomalyScene.ts` `prepField()`. The volume intensity is `c0 = site cell's v / scaleMax`, where `v` is the timeline's *local enhancement*.
- **Data involved:**
  - The Delhi live area holds only **3 cells**.
  - The frame's "regional median" is the median of those same 3 cells.
  - The anomaly cell (1974.16 ppb) *is* the median, so `v = 0.0` and `c0 = 0`, and no volume is drawn.
- **Root cause:** the timeline's local-enhancement reference is the median of whatever cells the investigation stored. For a small live area this reference is meaningless.
- **Correction:** use the pipeline's own quantity, **deviation from the cell's seasonal baseline** (described in §3), for every frame, view and colour.
- **Regression test:** the volume intensity equals the finding's `seasonal_deviation_ppb` for the investigation's own frame, and a HIGH finding with positive deviation draws a volume.

## 3. "at site 0.0 ppb" next to HIGH

- **Affected components:**
  - `backend/app/anomaly_timeline.py`: `enhancement_ppb = value − median(frame cells within 150 km)`;
  - `AnomalyTimeline.tsx`: shows that number as "at site".
- **Data involved:**

  | Quantity | Value | Source |
  |---|---|---|
  | Measured XCH₄ | 1974.16 ppb | the finding |
  | Seasonal baseline | 1971.31 ppb | same calendar month, 2024–2025 archive mean (`live_pipeline.seasonal_baselines`) |
  | Seasonal deviation | **+2.85 ppb** | finding − baseline |
  | Severity HIGH | plume score 0.142 | supervised model `s5p_ch4_plume_xgb` |
  | Timeline "at site" | **0.0 ppb** | local enhancement vs the median of 3 cells |

- **Root cause:** two different reference values (the cell's seasonal baseline vs the median of the stored frame cells) were displayed under the same words without explanation.
- **Correction:**
  - Every frame of the timeline gets `seasonal_baseline_ppb` and `seasonal_deviation_ppb` per cell, computed with the **same rule as the pipeline** (same grid cell, same calendar month, mean of the 2024–2025 archive).
  - The timeline, all three views and the colour scale use the seasonal deviation.
  - Local enhancement stays in the API for reference only.
  - The ML severity is not changed.
- **Regression test:** the timeline's at-site deviation for the investigation's own frame equals the finding's `seasonal_deviation_ppb` (±0.01).

## 4. "at site" value from a different cell

- **Affected component:** `anomaly_timeline._frame()` picks the nearest cell within the 60 km radius as "at location".
- **Data involved:** the Delhi frame `l:2026-11-08` reported a cell **48.7 km** away as the site value.
- **Correction:**
  - "At site" means the observed footprint's own cell (distance < 5 km).
  - Otherwise the value is `null`, shown as "no observation at the site", never 0 and never a neighbour.
- **Regression test:** `at_location` is null whenever no cell lies within 5 km.

## 5. Cross-Section slab

- **Affected component:** `anomalyScene.ts` `drawCurtain()`: a 72 km × 9 km translucent wall viewed nearly side-on, plus a Gaussian-smoothed continuous curve.
- **Root causes:**
  - A wide in-scene wall seen at a low angle becomes a flat horizontal band that dominates the view.
  - The continuous curve interpolates between 27.75 km cells, implying a resolution the data do not have.
- **Correction:**
  - The transect is drawn **on the map**: a line through the anomaly at a chosen azimuth and offset, with km ticks and the crossed cells outlined.
  - The profile is an HTML scientific chart over the map: x = distance (km), y = seasonal deviation (ppb), with the zero line labelled "seasonal baseline".
  - Each crossed measured cell is drawn as a **step segment over its footprint span**, with its value. Gaps stay empty.
  - No interpolation and no in-scene wall.
- **Regression test:**
  - the chart's segments equal the cells crossed by the line, with their values;
  - no wall primitive exists;
  - the transect line lies on the map.

## 6. Thermal Map

- **Affected component:** `anomalyScene.ts` `drawField()`, thermal branch. The default is a Gaussian-smoothed raster (σ 14 km) over ±60 km, with colour stretched to the frame's own positive peak.
- **Root causes:**
  - A smooth heat field built from 3–17 coarse cells is manufactured detail.
  - Per-frame stretching makes weak frames look as hot as strong ones.
  - The imagery dimming plus the translucent raster make the satellite image look blurred.
  - Under Photoreal, classified ground layers do not render (artefacts).
- **Correction:**
  - The default display is the **native measured 0.25° cells** coloured by seasonal deviation on the calibrated scale (§9). Cells without data are not drawn.
  - The smoothed field stays available as an explicit "Interpolated" option, labelled so.
  - Imagery stays at full clarity.
  - Contours only in the interpolated option.
  - Each cell's value is readable.
- **Regression test:**
  - in the default mode the drawn cells equal the frame's measured cells;
  - colour is a function of the value only;
  - no raster exists.

## 7. Photoreal basemap breaks the anomaly modes

- **Affected component:** `LiveEarth.tsx` mode effect. Photoreal hides the globe (`globe.show = false`).
- **Root cause:**
  - Ground-classified layers need the globe: the footprint fill, cells and transect.
  - Globe clipping and walls rendered without the globe looked like a black box.
- **Correction:** opening an anomaly view switches the basemap to Satellite. Photoreal is disabled in the anomaly views, with the reason in a tooltip. The user's previous basemap is restored afterwards.
- **Regression test:** in anomaly views `globe.show` is true and no Photoreal tileset is present.

## 8. Street-level context

- **Affected components:** `backend/app/context.py` street endpoint and `frontend/src/components/StreetView.tsx`.
- **Audit:**
  - The integration requests Mapillary through the backend. The token is read server-side from `MAPILLARY_TOKEN` and never sent to the browser.
  - `MAPILLARY_TOKEN` is **not set** in `backend/.env`.
  - Google Street View is not used, because its terms do not allow this use without a paid key.
- **Class:** **CONFIGURATION**, not a code defect. No credential is invented.
- **Correction:** the unavailable state offers working alternatives that use data the installation has:
  - "View the site in Photoreal 3D", which flies to a low oblique view of the coordinates;
  - "Satellite close-up", which flies to about 1.5 km at the site on Esri imagery.

  The panel is renamed "Ground-level context" when no street imagery is available.
- **To enable the real feature:** add `MAPILLARY_TOKEN=<token>` to `backend/.env` and restart the backend.
- **Regression test:** the unavailable state shows both actions, and each moves the camera to the site.

## 9. Colour scales not comparable

- **Root causes:**
  - 3D used the 75th percentile of *this location's* frame peaks.
  - The Thermal Map used *this frame's* peak.
  - Neither was standardised across investigations.
- **Correction:**
  - The backend computes one calibration from the stored archive: the distribution of seasonal deviation over all valid cells.
  - It is cached and versioned, and recomputed when the archive changes.
  - All modes and investigations use it.
  - The method and statistics are in `docs/VISUALIZATION.md` §10.
- **Regression test:**
  - the scale is identical across modes, frames and two different investigations;
  - the same value maps to the same colour.

## Status of each correction

Status for each item is recorded in `docs/TEST_RESULTS.md` after implementation and browser verification.
