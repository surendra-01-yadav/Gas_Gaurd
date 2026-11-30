# GasGuard AI — 20-slide presentation: QA report (30 Nov 2026)

## Deliverables

| File | Size | What it is |
|---|---|---|
| `GasGuard_AI_Presentation.pptx` | 41.4 MB | The final deck. 20 slides, 16:9, editable PowerPoint shapes, native animations, three embedded real app recordings, Morph transitions, notes on every slide. |
| `GasGuard_AI_Presentation.pdf` | 2.1 MB | 20-page PDF export (static; videos show their first frame). |
| `GasGuard_AI_Speaker_Notes.docx` | 8.8 MB | One page per slide: thumbnail + explanation, takeaway, script, key points, transition. |
| `GasGuard_AI_Assets/media/` | | Demo media used in the deck (see below) and `stills/` (real screens, report pages). |
| `GasGuard_AI_Assets/build/v3/` | | Every script, the motion spec, logs, audits and test captures. |
| `_previous_31_slides/` | | The earlier 31-slide deck and its PDF / notes / QA report, moved (not deleted). |

## Demo media (all genuine)

| File | Length | Source |
|---|---|---|
| `globe_rotation_app.mp4` | 24.4 s loop | The GasGuard CesiumJS globe, recorded from the running app (local frontend, GPU headless Chrome) with all UI hidden. The loop seam is a 1.5 s crossfade. |
| `demo_clip_live.mp4` | 48.3 s | A real live investigation recorded on 30 Nov 2026: Ahmedabad (OSM boundary), `LIVE-20261130-145707-A4A2`, real Sentinel-5P through Earth Engine. It used 420 images, the newest overpass was 24 Nov 2026, and the result was ANOMALY DETECTED with 6 findings. The ≈100 s of processing and the 3D settling are shown as time-lapse, and that is labelled on screen. |
| `demo_clip_3d.mp4` | 9.8 s | The 3D-evidence part of the same recording. |

**Recording aids:**
- A cursor ring was injected into the page so viewers can see where clicks land.
- Captions were burned into the clips, including "Real screen recording · GasGuard AI · 30 Nov 2026".
- The UI itself was not altered.
- FFmpeg is not installed, so encoding used Windows' built-in `Windows.Media.Editing` (H.264 MP4).

**Side effect:** the recording created one live investigation record and its PDF report in the app's database, as normal use does. The backend scheduler was not started by me; the backend that was already running was reused.

## Data used on slides (sources)

| Slide | Data |
|---|---|
| 7 | Methane layer: the real Sentinel-5P XCH₄ monthly median for Dec 2025, 4,052 cells, read from `external_observation` (`COPERNICUS/S5P/OFFL/L3_CH4`). Colour range 1,923–1,973 ppb (2nd–98th percentile). |
| 15 | Carbon Mapper plume records stored in GasGuard: 828 records in 85 cells. |
| 13 | Finding LF-01: 1,979.8 ppb, +10.1 ppb against its seasonal baseline, model score 0.112 against threshold 0.0546. All from the recorded run. |

**Model metrics (slides 14–15):** from `docs/MODEL_EVALUATION.md` and `KNOWN_LIMITATIONS.md`.
- ROC-AUC 0.627.
- AP 0.047 against a prevalence of 0.030.
- Precision 0.043, recall 0.314.
- Confusion matrix: TP 27, FP 604, FN 59, TN 2,193.
- Location-only ROC-AUC 0.924.
- Region-blocked CV 0.550 ± 0.124.

**Data sources (slide 6):** from `docs/DATA_SOURCES.md` and `DATASET_PROVENANCE.md`.
- 72,405 S5P cell-months.
- Carbon Mapper: 1,207 India plume records.
- EMIT: 16 records.
- PNGRB: 37 pipelines, 309 gas areas.

**Tests (slide 17):** from `docs/TEST_RESULTS.md`. 182/183 backend tests passed (1 external Earth Engine transport error, which passed on re-run). 423/423 browser checks and 18/18 persistence checks.

**External facts:**
- Methane's GWP-20 of ≈80× CO₂: IPCC AR6 (2021).
- TROPOMI: pixel 5.5 × 7 km, swath ≈2,600 km, overpass ≈13:30 local time.

**Labelled as illustrative on the slides:**
- the ground-monitor dots (slide 3);
- the orbit and swath drawings (slides 3 and 7);
- the plume shape in 3D (slide 12).

## Design

**Geospatial-intelligence identity.**
- Backgrounds: white and light grey pages, with deep-navy slides for the satellite, globe and demonstration material.
- Accents: cyan and teal.
- Meaning colours: orange, green and red are used only to carry meaning — the app's own status colours on slide 11, and measured / modelled / illustrative on slide 12.
- Fonts (all installed with Windows): Segoe UI family, Bahnschrift SemiBold for numbers, Consolas for data labels.

**India map:** drawn from `backend/data/geo/india_states.geojson` as editable freeform shapes.

**Structure:** the slides follow the requested 20-slide structure exactly.

## Checks performed

| Check | How | Result |
|---|---|---|
| 1. Render every slide | PowerPoint `Export`, 1600 px | Done; all 20 inspected. Overlaps found in the first render (captions over the footer on slides 3, 7, 13–15 and 19) were fixed and re-rendered. |
| 2–3. Inspect slides and sequence | Static renders plus contact sheets | No overlaps or clipped text in the final render. |
| 4. **Animations in Slide Show mode** | `showtest.ps1`: real full-screen PowerPoint slideshow, DPI-aware screen capture at timed points on every slide (75 captures in `build/v3/showtest_final/`) | **Pass on all 20 slides.** Entrance builds, wipes, zooms, motion paths and pulses play. Click groups work on slides 2, 3, 11, 14 and 18. Morph was captured mid-transition on 9→10, 11→12 and 14→15. |
| 5. Video playback | Same slideshow test | Globe loops play on slides 1 and 20. The demo clip plays on entry on slide 10, with the step rail lighting in sync (captures at 6, 15, 25, 32 and 42 s). The 3D clip plays under the title and legend on slide 12. |
| 6. Hyperlinks / interactive elements | Deck audit | This deck has **no hyperlinks or action buttons**. Interaction is click-to-reveal builds only, tested in check 4. |
| 7. Speaker notes | `audit_v3.ps1` | All 20 slides have notes (496–1,136 characters). |
| 8. Metrics and claims | Cross-checked against the docs, DB and run JSON listed above | All numbers traced; none invented. |
| 9. Readability and consistency | `audit_v3.ps1` and visual review | 0 problems: no text overflow, no off-slide text, all 6 fonts installed, 0 hidden slides. |
| 10. PDF preview | `SaveAs` format 32 from a copy | 20 pages, 960 × 540 pt. |

**Animation audit** (`audit_final_v3.json`):
- 693 effects. 9 are click-triggered; every other effect is "with previous" with its own delay. There are **0 "after previous"** effects, so nothing waits on a looping video.
- 4 media objects, all muted and set to play on entry; the two globe copies loop.
- Transitions: Fade 3849, Fade through black 1793, Morph 3954 (present in the XML of slides 10, 12 and 15).

## Defects found during QA and fixed

1. **Video settings destroying animations.** Setting a video's play options through PowerPoint's legacy `AnimationSettings` API rebuilt the slide timeline. It turned "with previous" into "after previous" and dropped the pulse, colour and exit effects on slides 1 and 10. Fix: configure each video before adding animations, then set its timing through the timeline API. Effect counts now match the spec on every slide.
2. **3D video covering slide 12's title and legend.** The video was layered on top. Fix: it now sits directly above the background image.
3. **Slide 1 India marker misplaced.** It sat on Bangladesh, and the title touched the globe. Fix: the marker was re-measured on the poster frame, and the title and subtitle were resized.
4. **Cropped test captures.** The first slideshow captures were cropped by 125 % display scaling. Fix: the capture is now DPI-aware, and the final captures are full 1920 × 1080.

## Remaining issues / limits

- Fill in `[Presenter name]` and `[Department, Institution]` on slide 1.
- The deck is 41 MB, mostly video; the globe clip is embedded twice, on slides 1 and 20.
- Fonts are not embedded. They are standard on Windows; on macOS PowerPoint, Segoe UI and Bahnschrift would be substituted.
- Not tested on a projector or another PC. Timed animations assume the presenter waits for each build; clicking early skips to the end of the build.
- The India marker on slide 1 is aligned to the video's first frame. The globe rotates slowly, so the marker fades out at 8.5 s.
- **On "animations not working":** in this session the earlier deck's slide 1 animations were confirmed playing in a real slideshow on this machine, and the new deck passes the same test. If they still don't play for you, check you are opening `GasGuard_AI_Presentation.pptx` in PowerPoint (not the PDF), with Editing enabled (not Protected View), starting with F5.
