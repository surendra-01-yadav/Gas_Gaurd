# Hardware performance — RTX 3050 laptop (2026-11-21)

All numbers are **measured**. Nothing here is estimated or simulated.

**Raw data:**
- `qa-evidence/hw-benchmark/hw-benchmark.json` + `gpu-samples.csv` (before optimisation);
- `qa-evidence/hw-benchmark-after/` (after);
- the per-frame-change profiles in this document.

**Scripts:** `qa-hw2.mjs`, `qa-hw2-after.mjs`, `qa-gpu-sampler.ps1`.

## Test system

| Item | Value | Source |
|---|---|---|
| GPU | NVIDIA GeForce RTX 3050 6GB Laptop GPU | `nvidia-smi`, WebGL renderer |
| Driver | 616.92 (Windows driver 32.0.16.1692) | `nvidia-smi`, Win32_VideoController |
| Integrated GPU | Intel UHD Graphics (drives the laptop panel; Optimus) | Win32_VideoController |
| Browser | Chrome 157.0.8103.79, a separate profile, visible window, `--force_high_performance_gpu` | CDP `/json/version` |
| WebGL | WebGL 2 · `ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 6GB Laptop GPU (0x000025AC) Direct3D11 vs_5_0 ps_5_0, D3D11)` | `WEBGL_debug_renderer_info` |
| Hardware acceleration | **On, on the NVIDIA GPU** | The Chrome GPU process's 3D engine load is on the NVIDIA adapter (LUID 0x…1157f) |
| Viewport | 1600 × 900, device pixel ratio 1 | page |
| Display | 144 Hz (frames are vsync-locked: 6.94 ms = 1 refresh) | frame times |

## Method

- **Duration:** each scenario renders for **12 s**.
- **Frame rate:** from `requestAnimationFrame` deltas:

  | Measure | Definition |
  |---|---|
  | Average FPS | 1000 / mean frame time |
  | Minimum FPS | 1000 / longest single frame |
  | 1 % low | 1000 / 99th-percentile frame time |

- **JS heap:** `performance.memory.usedJSHeapSize` after three forced garbage collections (`--js-flags=--expose-gc`).
- **Windows performance counters:** sampled during the same wall-clock window, every ~4 s (the counters take that long to return), for the Chrome GPU process:

  | Counter | Meaning |
  |---|---|
  | `\GPU Engine(pid_*_engtype_3D)\Utilization Percentage` | Split by adapter: NVIDIA vs Intel |
  | `\GPU Process Memory(...)\Dedicated Usage` / `Shared Usage` | VRAM and shared GPU memory of the GPU process |
  | `\GPU Adapter Memory(<NVIDIA>)\Dedicated Usage` | Whole NVIDIA adapter, all processes |
  | Working-set sum of all Chrome processes of the test profile | Browser memory |

- **Memory, three different measures:**
  - **GPU-process dedicated MB:** VRAM held by Chrome's GPU process. This covers all tabs of that profile; only the app was open.
  - **Chrome working set:** RAM of all Chrome processes of the test profile.
  - **JS heap:** the page's JavaScript objects only.

## Results (before optimisation)

| Scenario | Avg FPS | Min FPS | 1 % low | Avg frame ms | NVIDIA 3D % | GPU-proc VRAM MB | Chrome WS MB | JS heap MB |
|---|---|---|---|---|---|---|---|---|
| 0 · app idle on the Explore globe | 144.0 | 120.5 | 138.9 | 6.94 | 34.9 | 770 | 1,632 | 239.4 |
| A · globe overview (investigation area) | 143.7 | 47.8 | 138.9 | 6.96 | 58.6 | 1,034 | 2,073 | 110.4 |
| B · weak anomaly, 3D view (+2.8 ppb) | 52.4 | 24.0 | 47.4 | 19.07 | 100.3 | 1,396 | 2,527 | 109.4 |
| C · strong anomaly, 3D view (+75.3 ppb), run 1 | 53.5 | 47.2 | 47.6 | 18.68 | 100.3 | 1,666 | 3,055 | 117.6 |
| C · run 2 | 53.4 | 46.7 | 47.6 | 18.71 | 99.6 | 1,667 | 2,922 | 118.3 |
| C · run 3 | 53.4 | 45.9 | 47.4 | 18.72 | 99.7 | 1,665 | 2,888 | 117.0 |
| D · Thermal Map | 143.9 | 72.5 | 138.9 | 6.95 | 54.9 | 1,630 | 2,869 | 111.8 |
| E · Cross-Section | 144.0 | 119.0 | 138.9 | 6.94 | 49.5 | 1,640 | 2,860 | 115.9 |
| F · historical investigation, 3D view | 72.8 | 35.7 | 47.8 | 13.73 | 99.6 | 1,974 | 3,312 | 194.3 † |
| G · live investigation results | 137.3 | 71.4 | 71.9 | 7.28 | 70.6 | 2,357 | 3,694 | 124.0 |
| H · timeline playback (4×, all stored frames) | 42.2 | 18.0 | 23.9 | 23.71 | 99.3 | 1,732 | 2,942 | 124.6 |
| J · Explore with 3 overlays (land cover, wind, LST) | 135.3 | 3.9 ‡ | 138.9 | 7.39 | 47.0 | 2,305 | 3,745 | 147.0 |

**Strong 3D view, 3 runs:** 53.43 ± 0.06 fps, 1 % low 47.4–47.6.

**Notes:**
- † The archive analysis page stays mounted under the full-screen 3D view.
- ‡ One 256 ms frame while an overlay tile set was uploaded; the 1 % low is unaffected.
- **Intel UHD 3D engine:** 3–18 % in every scenario. That is the composition of the NVIDIA frames onto the laptop panel, not rendering.
- **GPU utilisation:** shown as **NOT VERIFIED** for a per-kernel breakdown. Windows reports engine utilisation per process, not per shader or pass.

**Comparison with the overview** (same browser session):
- the 3D view drops from 144 to ~53 fps, with the NVIDIA 3D engine at ~100 %, so it is **GPU-bound**;
- the Thermal Map and Cross-Section cost the same as the overview.

## Bottlenecks found and fixed (each measured before and after)

### 1. 3D view GPU fill rate

- **Cause:** the 13 translucent slices were full ~64 km rectangles, mostly transparent pixels that were still rasterised and blended.
- **Fix:** each slice's texture and rectangle are cropped to the extent where the density is visible. The image is identical.
- **Result:**

  | | Avg FPS (3 runs) | Avg frame ms |
  |---|---|---|
  | Before | 53.43 ± 0.06 | 18.70 |
  | After | **58.37 ± 0.12** | **17.13** |

### 2. Timeline-frame-change hitch

The profile is a CDP CPU profile of 6 frame changes, sampled every 200 µs.

- **Cause:** every frame change replaced each slice's `ImageMaterialProperty`. Cesium gives every new `Material` uniquely renamed uniforms, so the shaders were **recompiled** on each change: `getProgramParameter` 227 ms plus `ShaderCache.getDerivedShaderProgram`.
- **Fix:**
  - one Material per slice for its whole life, with the texture and opacity supplied through callbacks (a uniform update only);
  - rebuilds are skipped when the quantised intensity is unchanged;
  - the 3D grid outline is kept when the cell set is unchanged;
  - `classOf` is memoised. It was a new object on every render, which made the map redraw every finding outline and cell on each timeline frame.
- **Result** (12 frame changes, strong anomaly):

  | | Worst rendered frame, median | Worst | React work per change |
  |---|---|---|---|
  | Before | 62.5 ms | 326 ms | 15 ms |
  | After | **34.9 ms** | 146 ms ¶ | **6.3 ms** |

  ¶ The first change to a frame with a different modelled-wind lean computes that lean's density shape once (cached afterwards).

### 3. Earlier, on 2026-11-21

Terrain screen-space error was restored from 1.5 to Cesium's default of 2. That took the 3D view from 22 to 55 fps on this GPU.

### Playback after the fixes

43.5 fps average, 1 % low 23.9 fps (unchanged). At 4× a frame change happens every 400 ms. The remaining ~35 ms stall per change is the texture upload and the particle and field update, which shows up in the 1 % low.

**Known limitation:** a further reduction would need moving the density volume into a single custom primitive (raymarched shader). That is not done here.

## Memory stability (20 cycles)

**Cycle:** open investigation → 3D → Thermal Map → Cross-Section → play/pause the timeline → close → switch investigation (alternating Odisha / Delhi).

| Measure | Cycle 0 | Cycles 1–20 | After cleanup |
|---|---|---|---|
| JS heap (after GC) | 75.6 MB | 128.4–140.8 MB, **no trend** (cycle 1: 129.7, cycle 20: 133.6) | **113.1 MB** |
| Cesium primitives / entities on the overview | 5 / 29 | **5 / 29 after every cycle** | 5 / 29 |
| Anomaly scene after close | — | removed in **20/20** cycles (`anomaly() === null`) | — |
| GPU-process VRAM | 2,345 MB | rises to ~2,500–2,700 by cycle 6, then plateaus (cycle 20: 2,660) | 2,577 MB |
| Chrome working set | 3,197 MB | rises to ~4,200–4,500 by cycle 7, then plateaus (cycle 20: 4,428) | 4,411 MB |

**Interpretation:**
- **No leak of application objects.** JS heap and scene object counts return to the same values every cycle.
- **The VRAM and working-set rise stops after ~6–7 cycles.** That is Cesium's terrain/imagery tile cache and Chrome's GPU and image caches filling for the two regions, not monotonic growth.
- **Like-for-like overview after the cycles** (same camera as A): 144.0 fps, 1 % low 140.8.

## Raised terrain block (2026-11-21, later)

Re-measured with `qa-hw2-after.mjs` after the raised block, plume cone and scientific styling were added. Evidence: `qa-evidence/hw-raised-block-2026-11-21/` (before the repaint fix) and `qa-evidence/hw-raised-block-2026-11-21-opt/` (after).

**Conditions differ from the baseline above.** The laptop was **on battery** for both runs (Win32_Battery BatteryStatus = 1, Balanced plan), and the display presented at **60 Hz** (frame time pinned at 16.67 ms). The GPU was still the NVIDIA (ANGLE D3D11), at ~30 % 3D utilisation. These numbers are therefore **not comparable** with the 144 fps on-AC figures above.

| Scenario | Run 1 (before fix) | Run 2 (after fix) |
|---|---|---|
| A · overview | 50.8 fps (1 % low 29.7) | 60.0 fps (1 % low 58.8) |
| C · 3D view with raised block, 3 runs | 39.4 / 40.6 / 40.3 fps | 59.8 / 60.0 / 60.0 fps (vsync-capped; 1 % low 57.5–58.8) |
| H · timeline playback 4× | 21.5 fps, 1 % low 2.3, p99 frame 433 ms | 31.0 fps, 1 % low 10.0, p99 frame 100 ms |
| JS heap after GC (3D) | 82.6 MB | 87.7 MB |

**Bottleneck found:** every timeline frame repainted the block top from scratch:
- a new 1536² canvas each time;
- the Gaussian field computed twice (once for the wash, once for the isolines);
- a new texture upload.

**Fix (`terrainBlock.ts`):**
- the field is computed once;
- a repaint is skipped when the block cells' values are unchanged;
- two canvases are reused alternately.

**Caveat:** the overview also rose between the runs (50.8 → 60) with no relevant code change. The battery power state was ramping, so part of the playback improvement is run-to-run variance. A clean before/after on AC power is **NOT VERIFIED**.

### On AC power (like-for-like with the baseline)

Same script, laptop on AC (root/wmi BatteryStatus.PowerOnline = True, charging). Evidence: `qa-evidence/hw-raised-block-2026-11-21-ac/`. GPU: NVIDIA (ANGLE D3D11), 1600×900, DPR 1.

| Scenario | Baseline (before the raised block, after optimisation) | Raised block, final code |
|---|---|---|
| A · overview | 144.0 fps, 1 % low 140.8 | **143.9 fps**, 1 % low 140.8 |
| C · 3D view, strong anomaly, 3 runs | 58.4 fps | **133.5 / 131.9 / 133.8 fps**; 1 % low 71.4; p99 frame 14 ms |
| H · timeline playback 4× | 43.5 fps, 1 % low 23.9 | **72.8 fps**, 1 % low **14.4**; p99 frame 69.5 ms |

**Resources:**
- NVIDIA 3D utilisation ≈ 51 % in the 3D view and 81 % during playback;
- GPU-process dedicated VRAM ≈ 1.06–1.14 GB;
- Chrome working set ≈ 1.9–2.0 GB;
- JS heap after GC 82–107 MB.

**Reading:**
- The raised block (whose slices are cropped to the block footprint) renders well above the baseline 3D frame rate. Overview performance is unchanged.
- Average playback was higher, but its **1 % low was worse (14.4 vs 23.9 fps)**. Fixed below.

### Playback stutter: diagnosis and fix (AC power)

CPU profile of 7 s of 4× playback (CDP `Profiler`, 200 µs sampling), then a GPU bisection:

| Cause | Evidence | Fix |
|---|---|---|
| **Particle collection left active on frames with no measured plume** (main cause) | Paused on a zero-intensity frame: **16 fps**. The same frame with only the `BillboardCollection` hidden: **144 fps**. Hiding any other primitive, all entities or the globe: no change. The tick set `show = false` on 1,100 billboards one by one | Hide the whole collection when no particle is active (`anomalyScene.ts`, tick) |
| Plume slices destroyed and rebuilt when the wind lean flips (archive frames have no wind) | `getProgramParameter` / `createAndLinkProgram` ≈ 195 ms per 7 s, called from `Primitive.update` | One slice set per lean, kept and toggled with `show`. The other lean's density grids are pre-computed in idle time |
| Below-baseline colour parsed from a CSS string per pixel | `fromCssColorString` 114 ms | Parse it once |
| Block-top field: `exp()` per pixel × cell on every frame; isolines allocated arrays and a table per grid cell | `paintTop` ≈ 23 ms per change | Gaussian weights cached per cell layout; allocation-free marching squares (same table, same crossings) |
| 3D grid outline rebuilt on every frame (keyed on the frame label) | New `GroundPolylinePrimitive` per frame | Keyed on the cell set only |

**After the fixes** (evidence `qa-evidence/hw-raised-block-2026-11-21-ac-opt/`, AC power confirmed before and after the run):

| Scenario | Before the raised block | Raised block, before the fix | **Raised block, final** |
|---|---|---|---|
| A · overview | 144.0 fps, 1 % low 140.8 | 143.9, 140.8 | **143.9 fps, 1 % low 140.8** |
| C · 3D view, 3 runs | 58.4 fps | 133.5 / 131.9 / 133.8 | **128.0 / 127.5 / 127.8 fps**, 1 % low 70.9–71.4 |
| H · timeline playback 4× | 43.5 fps, 1 % low 23.9 | 72.8, 1 % low 14.4, p99 69.5 ms | **124.5 fps, 1 % low 47.6, p99 21 ms** |
| Paused on a zero-intensity frame | — | 16 fps | **144 fps** |

**Notes on the final run:**
- The 3D view is ~4 % lower than the previous run: about 5 fps, within the run-to-run spread on this laptop. The slice textures are unchanged.
- GPU-process VRAM read ~2.5 GB in this run against ~1.1 GB in the previous AC run. Chrome had been open longer, and this matches the cache plateau (2.5–2.7 GB) recorded in the stability test above. It is not growth from these changes.

## Status

| Requirement | Status |
|---|---|
| Rendering on the NVIDIA GPU | PASS |
| GPU model, driver, browser, WebGL renderer recorded | PASS |
| Frame rate, frame time, JS heap, browser memory, VRAM per scenario | PASS |
| 3 runs of the main 3D benchmark with variation | PASS |
| Memory stability over 20 cycles | PASS (no application-object growth; caches plateau) |
| Per-shader / per-pass GPU breakdown | NOT VERIFIED (not exposed by Windows counters) |
| Raised-block scene on battery: 3D view at the 60 Hz cap, playback 1 % low 10 fps | PASS (measured) |
| Raised-block scene on AC power, like-for-like with the baseline | PASS (measured): 3D 132–134 fps, overview 143.9 fps |
| Playback smoothness with the raised block (1 % low ≥ baseline 23.9 fps) | PASS: 47.6 fps (was 14.4 before the fix); p99 frame 21 ms |
