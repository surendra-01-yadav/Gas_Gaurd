# Evidence layers and 3D anomaly visualization (2026-11-20)

## 1. Problems and root causes

| Problem | Root cause (in the code) | Fix |
|---|---|---|
| Thermal / infrared, Wind fields and Land cover showed N/A | Hard-coded placeholder definitions in `backend/app/layers.py` (`renderable: False`, "no genuine dataset is integrated"). No provider integration existed for the globe | `backend/app/raster_layers.py` integrates real datasets (section 2) |
| CAMS showed "Limited" | A hard-coded status override expressed "model estimate, not observation" as an *availability* state | CAMS is AVAILABLE; the model nature is the new `data_kind` field ("model estimate (inversion first-guess field)") |
| Inconsistent layer states | Only available / limited / unavailable existed. Loading, no data in AOI, stale and provider error were never computed | Server states `available`, `partially_available`, `unavailable`, `provider_error`, `stale`; client states LOADING, NO_DATA_IN_AOI, SELECT_AREA |
| Layers looked active without data | Point layers were fetched only after an AOI was chosen, but the toggle still showed them as on | Point layers show "Select an area" until an AOI exists; raster and wind layers load without one |
| Carbon Mapper and EMIT layers out of date | The globe read only the older archive ingest (`external_observation`, newest Carbon Mapper 2025-12-31) and never the incremental ground-truth connectors (`ground_truth_observation`, up to 2026-10-18) | Both stores are merged; each plume is listed once by provider id; every feature carries `record_store`. Carbon Mapper on the globe went from 828 to 1,207 records |
| "Pink cloud" plume | `groundPlume.ts` drew a severity-coloured particle sphere about 700 m across with a pulsing ring, on a 27.75 km measurement cell. Its scale and shape implied a known point source | Replaced by a footprint-anchored scientific scene (section 3) |
| Thermal-inspired view was flat blocks | Each cell was recoloured as a flat rectangle; methane cells have no robust z, so the colour fell back to the raw value | An interpolated anomaly field (deviation from seasonal baseline) in an ironbow palette (section 4) |
| Switching view modes did not rebuild the 3D scene | The plume effect in `LiveEarth.tsx` did not depend on `viewMode` | Dependency added |

## 2. Layer datasets (all real; nothing simulated)

| Layer | Provider / dataset | Data type | Rendering |
|---|---|---|---|
| TROPOMI reference plumes | SRON weekly + CAMS hotspot catalogue (stored) | Reference detection catalogue | Points |
| Sentinel-5P methane | Earth Engine `COPERNICUS/S5P/OFFL/L3_CH4` (stored archive) | Satellite measurement | Points |
| Carbon Mapper | Public catalogue (archive + connector) | Independent measurement | Points + plume bounds |
| NASA EMIT | CH4PLM v002 (archive + connector) | Independent measurement | Points |
| CAMS | ADS GHG inversion (stored) | **Model estimate** | Points |
| PNGRB | Regulator reports (stored) | Infrastructure records | State choropleth |
| **Thermal / infrared** | Landsat 8/9 Collection 2 Level-2 ST_B10: clear-sky median of the last 32 days over India, cloud and shadow masked (Earth Engine, proxied tiles) | Satellite measurement of **land-surface temperature** (not methane) | Raster, 10–55 °C |
| **Wind fields** | Open-Meteo forecast API, 10 m wind, current hour, ≤ 400-point grid over the AOI or India | **Model data** (numerical weather prediction) | Downwind arrows coloured by speed |
| **Land cover** | ESA WorldCover v200 (2021), 10 m | Classification product | Raster with the 11-class legend |

**Panel details:** every row shows a state chip, the data type and a details drawer with:
- provider and dataset;
- data type;
- temporal and geographic coverage;
- resolution;
- last retrieval;
- record count and in-AOI count;
- limitations;
- legend.

**Provider failures:** these are recorded in `layer_provider_status` and shown as PROVIDER ERROR, never filled with data. Example: an intermittent HTTPS interception on this machine caused one Open-Meteo `SSLError`. Requests are now retried with backoff, and TLS verification stays on.

## 3. Scientific 3D anomaly scene (`frontend/src/live/groundPlume.ts`)

Shared by the live workstation, the archive 3D view and the Explore globe.

| Element | Type | Source |
|---|---|---|
| Observation footprint (glowing outline) | **Measured** | the finding's 27.75 km Sentinel-5P cell (or the 0.25° archive cell) |
| Concentration cells around it | **Measured** | stored live cells, existing scale |
| Value label above the column | **Measured** | e.g. "XCH₄ 1969.9 ppb · +8.3 ppb vs baseline · measured 30-day median" |
| 22-layer soft volume over the footprint | **Illustrative** | Colour on a blue → cyan → yellow → orange → red scale from the measured anomaly intensity. It tapers with height and is sheared downwind only when a real wind record exists. Labelled "ILLUSTRATIVE vertical structure" |
| Three low-alpha particle systems | **Illustrative** | Subtle motion; drift only with real wind |
| Wind arrow | **Modelled** | Only when the finding has a wind record |
| **3D cutaway** | Terrain + illustrative | Globe clipped to a block around the footprint. The block walls follow the **real World Terrain elevation profile** (sampled) down to a fixed depth, labelled "subsurface not observed". The vertical cross-section is labelled "ILLUSTRATIVE (column total measured; vertical profile not observed)". The sky and fog are hidden while clipped and restored afterwards |

The plume disclaimer appears in the display controls, the PDF and the card.

**Not shown:**
- methane underground;
- plume height or shape as a measurement;
- emission rate;
- any "thermal camera" image.

**Camera:** it flies to the footprint at an oblique angle (−12°, about 48 km), looking downwind when wind exists.

**Disposal:** selecting another anomaly or mode disposes every entity, particle system and clipping plane. `qa-viz` checks that exactly three particle systems remain after switching, and that the clipping is removed on leaving the cutaway.

## 4. Mode A: thermal-inspired anomaly view

**Quantity shown:**
- Methane: each cell's measured XCH₄ minus its own seasonal baseline (ppb).
- Other gases: the robust z the pipeline stores.

**Rendering:**
- The value is interpolated bilinearly between cell centres on the analysis grid and draped on the terrain.
- Palette: ironbow, scaled from the 2nd to the 98th percentile.
- Legend range: the real one, e.g. −3.9 … +15.9 ppb for the Gujarat result.

**Labelling:** the banner says "Thermal-inspired anomaly visualisation — not measured thermal imagery", and the legend never shows °C.

**Measured thermal data, kept separate:** the Thermal / infrared layer (Landsat land-surface temperature), ECOSTRESS pixels in the evidence panel, and the Landsat scene in the surroundings panel.

## 5. Anomaly investigation card

Opens on the map when an anomaly is selected. It shows:
- coordinates and nearest town / district;
- observation time and freshness;
- Sentinel-5P value, seasonal baseline and deviation;
- the model score (0–1 ranking, not a probability), predicted class and model;
- the verification class;
- Carbon Mapper / EMIT agreement;
- CAMS (model) context;
- wind (or "not available");
- supporting evidence.

It has three tabs: **Scientific**, **Thermal-inspired** and **3D cutaway**. Values that don't exist are not shown.

## 6. Dark map workspace

Explore, the live workstation and the archive 3D view use a dark glass scope (`.gg-dark` in `index.css`) with a deep-navy globe background. Data pages keep the light theme.

## 7. 3D anomaly investigation view (2026-11-20, second iteration)

The reference images were the acceptance standard for rendering quality. The scientific reading is:
- **above ground:** atmospheric methane;
- **ground surface:** real terrain and imagery;
- **below ground:** a conceptual cutaway, labelled as such.

Code: `frontend/src/live/anomalyScene.ts`, `components/AnomalyCard.tsx`, `components/AnomalyTimeline.tsx` and `backend/app/anomaly_timeline.py`.

### Why the previous version looked like "a flat orange overlay on a rectangular slab"

| Cause in the code | Replaced by |
|---|---|
| The cutaway clipped the globe with **4 axis-aligned planes** around the 27.75 km cell and drew 4 flat walls | `ClippingPolygonCollection` with a **150-vertex organic outline**. The landscape stays continuous and the notch is cut in front of the site. Walls follow the sampled World Terrain height all the way round and carry a strata texture. 3D Tiles (OSM buildings) are clipped with the same outline |
| The plume was 22 translucent extruded slices of the footprint polygon (a stack of plates) + 3 particle systems | **1,800 soft, fractal-edged sprites**, re-sorted back-to-front as the camera moves, with top-lit shading and per-puff variation |
| One colour per slice from the *finding's* intensity, not from the measured field | Every sprite's position and colour come from the **measured cells of the selected frame** (Gaussian-smoothed, σ 14 km) |
| No playback, no section, the thermal view reused the overview map | Three independent rendering modes plus a timeline of stored frames |

### The three modes

| Tab | What is rendered | Camera |
|---|---|---|
| **3D View** | Continuous landscape; organic cutaway; volumetric plume; faint measured field on the ground; red pin with ID and severity; glowing vertical beam; pulsing ground ring; labels separating measured and illustrative | Oblique (−24°), framing the site and the measured maximum, looking across the wind |
| **Cross-Section** | A straight vertical cut through the anomaly at a chosen azimuth (W–E, S–N, SW–NE, NW–SE, or along the wind) and offset (±20 km). It shows the real terrain profile on the cut face and a concentration "section screen" above it (horizontal: measured; vertical: illustrative). Plume sprites appear only behind the plane. The panel adds an SVG chart of terrain elevation, smoothed enhancement and measured cells within ±14 km of the line | Side-on, perpendicular to the section |
| **Thermal Map** | Top-down smoothed field; blue → red scale; white contours at nice steps; cream **half-peak extent** contour with its area in km²; the measured value of every cell labelled at its centre. No cut, no sprites | −64°, about 150 km |

### Measured vs illustrative

| Element | Status |
|---|---|
| Anomaly position (pin) | **Measured**: the analysed cell centre |
| Cell values and local enhancement, including peak measured CH₄ | **Measured**: stored Sentinel-5P XCH₄ |
| Horizontal distribution of the plume, section and map | **Measured** cells, Gaussian-smoothed between centres (smoothing labelled) |
| Terrain elevation and imagery | **Measured**: Cesium World Terrain, Esri World Imagery |
| Timeline frames | **Measured**: stored monthly composites and live 30-day windows only |
| Downwind lean | **Modelled**: only when the finding has a wind record |
| Plume height and vertical shape | **Illustrative**: assumed 2 km mixing layer, drawn ×4 vertically; rises from the measured maximum and spreads to the measured extent |
| Geology on the cut faces; cut depth | **Illustrative / conceptual**: "not observed · depth not to scale" |
| Colours | A blue → red colour scale for ppb, **not a temperature** |

### Timeline (`GET /api/live/anomaly-timeline?lat&lon`)

- **Frames:** each one is the set of stored cells within 60 km of the anomaly for one month (monthly archive) or one 30-day window (live store).
- **Live windows:** repeated runs of the same window are merged by grid cell, never counted twice.
- **Local enhancement:** the cell value minus the median of all cells of that frame within 150 km.
- **Gaps:** months without stored cells are absent. Nothing is interpolated in time.
- **Colour scale:** fixed across the timeline at the 75th percentile of the frame peaks, so one sparse frame cannot wash out the others.

For the Gujarat anomaly this gives 25 frames: 20 monthly composites (2024-01 to 2025-12, missing the monsoon months with no retrievals) and 5 live windows.

### Panels

- **Right (intelligence panel):**
  - header "Methane Anomaly – 3D Thermal View";
  - the 3 tabs and a mode-specific block (scale, section chart and controls, or map statistics);
  - severity, peak measured CH₄, coordinates, data source, observation date and model;
  - the measurement, model and evidence rows;
  - plume display settings.
- **Bottom-left:** collapsible investigation details: anomaly ID, investigation, date range, data source, ML model and verification.
- **Bottom:** playback with play/pause, step, slider (tick colour by frame type), date picker and 0.5–4× speed.
- **Opening and closing:**
  - Selecting an anomaly collapses the workstation sidebar.
  - The first ✕ returns to the overview with the anomaly still selected.
  - A second ✕ deselects it.

### Engineering notes

- **Disposal:** switching modes or anomalies disposes all of the following, restores the imagery, and is checked by `qa-anomaly3d` / `qa-viz`:
  - the sprite collection;
  - the clipping polygons, including those on 3D Tiles;
  - walls, floor, curtain, contours and entities;
  - the light.
- **Timeline frames:** these update the field in place (`setField`), without a remount or camera jump.
- **Render-loop crash fixed:** an animated ellipse computed its two axes at different instants, so the minor axis could exceed the major one. That `DeveloperError` stopped Cesium's render loop. Both axes now read one per-frame value.
- **Texture memory:** sprites share one texture by URL, instead of 1,800 atlas entries.
- **WebGL 2:** polygon clipping needs it. Without it the panel says so and no cut is drawn.

## 8. Third iteration: scientific atmospheric volume (2026-11-20)

**Goal:** make the atmospheric methane visualization the centrepiece. The underground cutaway becomes optional, and the map dominates the screen.

This section supersedes the 3D View, cutaway and thermal-map descriptions in section 7. The timeline, panels and measured/illustrative split stay as described there.

### Visual audit: root causes in the code

| Problem | Root cause | Fix |
|---|---|---|
| Plume looked like a yellow/orange smoke cloud | 1,800 large (2–9 km) sprites on the `thermal3d` ramp, which ends in orange/red | 13 stacked **density slices** (slice-based volume rendering) plus 640 small, faint particles, on a cool perceptual ramp (`plume3d`: deep blue → teal → lavender → magenta, no yellow/orange) |
| Plume disconnected from the marker | The volume rose from the *measured maximum* of the smoothed field, about 20 km east of the pin for Gujarat | The volume is **centred on the observed footprint** and sized to it. Only the modelled downwind lean moves it with height. QA: base centroid inside the footprint, 1.55 km from its centre |
| Subsurface took half the screen | The 21 × 46 km notch, 6 km deep with strata, was always on | **Off by default**. When switched on ("Conceptual subsurface"), a smaller cut with a neutral hatched texture sits under the footprint, labelled "not observed". No strata |
| Terrain looked like a low-resolution texture | Globe lighting off (no hill shading); camera about 66 km away; screen-space error 2 | Lit terrain under a fixed low sun (vertex normals); camera 44 km, −21°; screen-space error 1.5 while the view is open. All restored on close |
| Particles punched dark holes into the volume | Cesium writes depth for `BlendOption.TRANSLUCENT` billboards (`useTranslucentDepthMask`) | `OPAQUE_AND_TRANSLUCENT`: the translucent pass does not write depth |
| Overlapping labels | 6–8 long floating labels | At most 4: pin, footprint tag, illustrative tag and (optionally) subsurface. Thermal value labels only for cells at ≥ 50 % of the peak and the anomaly's own cell |
| Crowded right panel | All rows always expanded; layer toggles and plume controls floated as separate boxes | 324 px panel: key facts grid, mode controls, collapsible Display / Measurement / Evidence sections. Layer toggles and street level live in the panel. Investigation details collapse to one line |
| Thermal map communicated little | Min→max stretch coloured "below median" blue, so normal regions looked as loud as anomalies | **Inferno** anomaly-intensity map: ≤ regional median is transparent, the anomaly fades in smoothly. Contours at 25/50/75 % of the peak. Smoothed or **native 0.25° cells**. Opacity slider. Satellite or overlay-only basemap |
| Cross-section invented structure | Strata walls and an illustrative vertical "curtain" | A chart standing on the **measured terrain profile**: measured column enhancement along the line (ppb axis, regional-median zero line, measured cells as dots, footprint span). No vertical profile and no geology unless the optional subsurface is on |

### Scale and honesty

- **Footprint:** 27.75 km, the real cell, with the measured neighbouring 0.25° grid faintly outlined. The resolution of the observation is visible.
- **Vertical:** an assumed 2 km mixing layer drawn ×2 (4 km top), labelled in the scene. The dome narrows with height and leans downwind only for the frame that the modelled wind belongs to.
- **Colour vs opacity:**
  - Colour is the measured local enhancement of the footprint cell for the selected frame.
  - Opacity carries the illustrative shape, so weak anomalies remain visible but blue.

### Performance

The 3D view now renders at the overview's frame rate, not a slower one. The 18 → 13 slice reduction and alternate-frame particle updates were made after measuring.

| Configuration (headless software WebGL, 1600 × 900) | Frame rate |
|---|---|
| Overview | 1.85–1.92 fps |
| 3D view, first version | 1.59 fps |
| 3D view, after optimisation | 1.76–1.79 fps |

On a hardware GPU these are far higher. The ratio is what QA checks: 3D view ≥ 80 % of the overview.

**Disposal:** every slice, particle, contour, curtain, clipping polygon, the light, the lighting flags and the imagery adjustments are removed or restored on close. QA checks that `globe.enableLighting` returns to false.

**Screenshots:**
- before: `qa-shots/anomaly3d-before/`;
- after: `qa-shots/anomaly3d/01–07`.

## 9. Fourth iteration: failure audit and redesign (2026-11-21)

The root-cause audit is in `docs/VISUALIZATION_FAILURE_AUDIT.md`. This section supersedes the subsurface, smoothed-heat-map and colour-scale parts of §7 and §8.

### What changed

| View | Now |
|---|---|
| **3D View** | Observed footprint on lit satellite terrain; measured 0.25° grid as faint outlines (no coloured slabs); the illustrative volume centred on the footprint, coloured by the footprint cell's **seasonal deviation**. No volume when the cell is at or below its baseline, or has no observation in the frame (stated in the panel) |
| **Cross-Section** | A transect line drawn **on the map** through the anomaly (azimuth W–E / S–N / SW–NE / NW–SE / along the wind; ±20 km offset), with km ticks and the crossed cells outlined. A chart over the map: one bar per crossed measured cell spanning its footprint, its value printed, a dashed seasonal-baseline zero line, gaps hatched "no observation", the anomaly marked. No interpolation, no wall, no geology |
| **Thermal Map** | Default: the **measured 0.25° cells**, each coloured and labelled with its seasonal deviation. "Interpolated" is an explicit, labelled option. Opacity slider; satellite at full clarity, or "overlay only". Banner: "not measured thermal imagery" |
| **Subsurface** | **Removed** (code, toggle and label) |
| **Basemap** | The anomaly views use the satellite globe. Photoreal is disabled there (it hides the terrain that ground evidence is drawn on) and restored when the view closes |
| **Ground-level context** | Without a street-imagery licence: "Fly to the site in Photoreal 3D" or "Satellite close-up". The illustrative plume is switched off for the look |
| **Panel** | "Deviation at site" and "XCH₄ at site" of the selected frame; the investigation's Severity with a note that colours are the measured deviation |
| **Timeline** | "site deviation ±x ppb" or "no observation at the site" (never 0 and never a neighbouring cell) |

### Quantity (one, everywhere)

**seasonal deviation** = cell XCH₄ − the cell's seasonal baseline. The seasonal baseline is the mean of the same 0.25° cell's same-calendar-month values in the 2024–2025 stored archive, which is the pipeline's rule (`live_pipeline.seasonal_baselines`).

It is the finding's own "Deviation". QA asserts that the timeline value for the investigation's own window equals it to within 0.01 ppb.

The earlier "local enhancement" (value − median of the frame's stored cells) remains in the API for reference only. For a 3-cell live area its reference was one of the three cells, which produced the "0.0 ppb next to HIGH" contradiction.

## 10. Colour-scale calibration (implemented)

**Code:** `backend/app/visual_calibration.py`.
- **Endpoint:** `GET /api/live/visual-calibration`.
- **Method version:** `s5p-ch4-seasonal-deviation-p99abs/v1`.

### Data inspected

- **Product and unit:** one product, `COPERNICUS/S5P/OFFL/L3_CH4`, unit **ppb**, 0.25° grid (~27.75 km).
- **Archive population:** 72,405 monthly-median cell rows (2024-01 … 2025-12).
  - 2 rows rejected: non-finite values, or outside the physical range 1500–2300 ppb.
  - 393 duplicate (cell, month) rows averaged, so each cell-month counts once, giving **72,010 cell-months**.
- **Live population:** 5,153 distinct (cell, 30-day window) values with a stored seasonal baseline.
- **Baseline sample sizes:** most cells have 2 same-month archive values (2024 and 2025). 4,901 have only 1.

### Distribution of seasonal deviation (ppb)

| Population | n | p1 | p5 | p25 | p50 | p75 | p90 | p95 | p99 | max | skew |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Archive | 72,010 | −23.1 | −11.4 | −3.7 | 0.0 | 3.7 | 8.1 | 11.4 | 23.1 | 113.1 | 0.0 |
| Live | 5,153 | −35.1 | −19.9 | −5.2 | 1.6 | 9.5 | 23.8 | 31.6 | 57.7 | 116.3 | 0.9 |
| \|deviation\|, both | 77,163 | 0.0 | 0.0 | 1.6 | 3.9 | 7.4 | 12.2 | 17.5 | **33.3** | 116.3 | 3.6 |

**Why the archive is symmetric about 0:** archive months are part of their own 2-value baseline. Their deviation is therefore half the year-over-year difference.

**Why the live data skew positive:** live windows are compared with the earlier archive, so they also contain the secular methane growth since then. This is a known limitation of the pipeline's baseline, not of the display.

### Choice of the clip point

| Candidate S | Clipped: archive | Clipped: live | Assessment |
|---|---|---|---|
| p95 \|dev\| ≈ 18 ppb | ~2 % | ~13 % | Too much live data saturated |
| **p99 \|dev\| = 34 ppb** (ceil of 33.3) | **0.62 %** | **5.16 %** | **Chosen** |
| max = 116 ppb | 0 % | 0 % | Typical anomalies (3–20 ppb) would use < 20 % of the scale |

**Overall clipping:** 0.92 % of all values.

### Transfer and colours

- **Transfer:** a fixed **signed square root** on ±S, `t = sign(v)·√(min(|v|, S)/S)`. It spends more colour resolution on the common 0–15 ppb range while keeping the order and the zero.
- **Legend ticks:** real ppb values (0, ±2.1, ±8.5, ±19, ±34).
- **Ends:** "≤ −34" and "≥ +34", stated as clipped.
- **Colours:** a diverging pair. Above the baseline the colours go faint plum → magenta → orange → amber; below it, cool blues. The 3D volume uses the positive half on its own cool → magenta ramp.

### Properties

The same value gets the same colour:
- in every view;
- for every timeline frame;
- for every live and historical investigation.

No frame-specific or investigation-specific normalisation remains:
- the old Thermal Map stretched to each frame's peak;
- the old 3D scale was each location's p75 of peaks.

### Cache

- **Stored in:** table `visual_calibration`, keyed by method version and data fingerprint (row counts, latest periods and windows, latest retrievals).
- **Recomputation:** happens only when the fingerprint changes; 1.2 s per recompute, cached calls take ~0.2 s.
- **Payload:** the population, all statistics, `computed_at` and `compute_seconds`.

### Not a detection threshold

The clip point is a **display range**. It is unrelated to the supervised model's classification threshold, which is unchanged.

## 11. Raised terrain block and scientific styling (2026-11-21)

**Code:** `frontend/src/live/terrainBlock.ts` (new) and `anomalyScene.ts`.

The user requested a raised geological cutaway, modelled on two reference images. A later request asked for a "scientific, not cartoonish" look.

### What is rendered (3D View and Cross-Section)

**The block:** the 3 × 3 measured 0.25° cells around the anomaly (≈ 80 × 83 km), lifted above the surrounding terrain:
- **Top surface:** one custom GPU mesh (64 × 64 vertices on Balanced) with **real World Terrain heights**. The relief is exaggerated ×3 by default (user-adjustable from ×1 to ×10) and lit by per-vertex normals.
- **Top texture:** the **real Esri World Imagery** of that square (export endpoint, CORS-enabled). Over it:
  - a light wash of the measured seasonal deviation on the shared calibrated scale;
  - thin **isolines** at fixed points of that scale (+S/16, +S/4, +9S/16, i.e. ≈ +2.1, +8.5, +19 ppb);
  - faint outlines of the measured cells.
- **Four faces:** WallGeometry primitives that follow the terrain profile, with a procedural **illustrative strata** texture (topsoil, sedimentary deposits, sandy/porous layer, siltstone/shale, rock formation, bedrock). Labelled "Strata ILLUSTRATIVE · not local geology · not to scale", with the key in the panel.
- **Shadow:** a soft ground shadow.

**Dimension lines:** measured distances (km) along the block's **top rim**, sampled at the real rim height, with end ticks dropping down the face (3D View only). They run on the two edges that face the **live** camera. The choice is cached per heading quadrant, so the dimensions, the strata note and the footprint label move to the near side when the user orbits. A first version drew flat lines at ground level along fixed south/east edges. Those sank into hills or floated in mid-air, and the far-edge label showed through the block (labels are not depth-tested). The 2026-11-21 screenshots caught it.

**Footprint label:** centred under the footprint's camera-facing edge, so it never covers the site marker.

**Plume:** rises from the footprint on the block top:
- 12 translucent density slices plus 1,100 camera-facing elements (Balanced);
- a cone narrow at the base and widening and thinning with height;
- the **inferno** transfer function on the measured deviation;
- a downwind lean only for the frame the modelled wind belongs to.

**Plume labelling:** "Methane plume · ILLUSTRATIVE vertical structure (2 km layer, ×14)".

**Marker:** a ringed point exactly at the anomaly coordinates, with ID and severity.

### Not drawn (scientific boundary)

- Methane inside the rock, or "subsurface migration". The QA asserts that every plume slice lies above the block top.
- Depth ticks in metres.
- A plume height in metres.
- Surface concentration, temperature or boundary-layer height values. These would be fabricated.

### Scientific styling pass

| Before | After | Why |
|---|---|---|
| Jet-like rainbow (blue → cyan → **green** → yellow → red) | **Inferno**, perceptually uniform, everywhere (plume, block top, thermal map, transect, legend) | Rainbow maps create false boundaries and read as decorative |
| Block top painted solid red/yellow | Light wash + isolines over full-clarity imagery | The terrain must stay readable; isolines are the cartographic standard |
| Large saturated puffs | Finer, more transparent elements forming a haze | Avoids a "smoke" look |
| Six strata labels with dots floating in the scene | Strata key in the panel; one note on the face | Clutter |
| Floating "km" text | Dimension lines with end ticks | Engineering convention |
| Block lifted ≈ 13 km (cake-like slab) | ≈ 6 km (7.5 % of the width), relief ×3 | Reads as a physical section |
| Pin billboard | Ringed point + label | The pin image drifted off its anchor at oblique camera angles (verified by projecting its 3D position); point primitives render at the anchor |

### Controls (panel → Display)

- Volume, Wind, Buildings, **Geological layers**, **Surface heatmap**, **Animate** (pause or resume).
- **Relief** ×1–×10 (debounced; rebuilds the block).
- **Quality:**

  | Preset | Block grid | Top texture | Slices | Plume elements |
  |---|---|---|---|---|
  | High | 96² | 2048 px | 16 | 1,600 |
  | Balanced | 64² | 1536 px | 12 | 1,100 |
  | Performance | 40² | 1024 px | 8 | 600 |

- Plume opacity and density.

## 12. Not implemented

- **Mode B: experimental building / indoor thermal visualization.** It was marked "Later" in your priority table. No indoor thermal data source exists in the project. Building it needs:
  - a supported input format (radiometric thermal images with a calibration, or temperature point clouds);
  - room geometry (for example IFC or GeoJSON floor plans);
  - an explicitly labelled synthetic demonstration mode.

  None of this is built yet, and satellite methane data can never feed it.
- **Vertical concentration profiles.** These are not available from Sentinel-5P (column measurement), so all vertical structure is illustrative.
- **Wind for past timeline frames.** Wind exists only for the finding's own window (the overpass hour), so only that frame leans downwind. Earlier frames are drawn without a lean. Historical wind would need a reanalysis fetch per frame (for example ERA5), which is not integrated.
- **Source location inside the 27.75 km cell.** It is unknown. The pin marks the cell centre, and the plume rises from the measured enhancement maximum of the smoothed field, not from a located emitter.
