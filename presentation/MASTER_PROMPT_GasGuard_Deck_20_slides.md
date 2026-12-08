# MASTER PROMPT — GasGuard AI full-project presentation in 20 slides (same design and animations, new content)

> Copy everything below the line into the AI that will build the deck. Attach:
> - `presentation/_previous_31_slides/GasGuard_AI_Premium_Interactive.pptx` (the template);
> - the screenshots and figures listed in Part F.

---

## PART A — Your role and the goal

You are an expert presentation engineer and a science communicator. Build a **20-slide** edition of the GasGuard AI presentation that explains the **entire project**:
- the problem and the proposed solution;
- the workflow;
- the datasets: where they come from, what they are and how much data there is;
- the training, validation and test data, and the cross-validation;
- the machine-learning models used, and why only those;
- the technology behind the 3D visuals;
- the results, the limits and the next steps;
- everything else the template covers: architecture, a real investigation, failure handling, the PDF report, speed and tests.

The audience includes:
- engineering students from any branch;
- faculty who are not AI or remote-sensing experts;
- first-time viewers.

Every slide must be **clearly understandable and explainable in plain English**, with a strong visual.

**The most important rule: every slide is a copy of a template slide, so its design, animations and motion are exactly the template's. Only the content changes.**

**The deck has exactly 20 visible slides and no hidden slides.**

## PART B — Rules for keeping the design identical

1. **Work on a copy of the template. Never rebuild the deck from scratch and never use another tool to regenerate it.**
   1. Unpack the `.pptx`.
   2. Build the 20 slides by duplicating the template slides listed in Part D, using the skill's `add_slide.py`.
   3. Put them in the Part D order in `<p:sldIdLst>`.
   4. Delete every template slide not used, with `clean.py` after the order is final.
   5. Edit text, images and notes, then re-zip.
2. **Keep, on every slide you use:**
   - the slide masters, layouts, theme, fonts, colour palette and slide size (13.33 × 7.5 in);
   - the background videos (`media1.mp4`, `media2.mp4`, `media3.mp4`) on the slides that carry them;
   - every transition (morph, push, fade, media) with its duration;
   - every entrance, emphasis and motion-path animation, and the click-build order;
   - the travelling "ember dot" on the process tracks;
   - the bar-grow animation on the bar-chart slide;
   - the click triggers on the screenshot-journey slide;
   - the numbered hotspots that open and close notes;
   - the clickable contents page;
   - the navigation strip `◂ BACK · CONTENTS · NEXT ▸ · I–V` on every slide.
3. **Never change shape IDs.** Animations point at them (`spid` in `<p:timing>`).
   - Replace text inside existing runs, keeping `<a:rPr>`.
   - If you delete a shape, delete every `<p:timing>` node that references it.
   - If you need one more item of an existing kind (for example a 4th block), duplicate that item's whole group and its animation node with new IDs, in the same sequence.
4. **Images:** replace the picture file behind an existing picture shape, and keep its size, crop, effects and animation. Crop new screenshots to the same aspect ratio as the picture they replace.
5. **Charts:** edit the native chart's data. Never swap a chart for an image.
6. **Navigation:**
   - Keep the five acts.
   - Point every act numeral and contents row at the first slide of its act: I → 3, II → 5, III → 9, IV → 14, V → 17.
   - Re-point BACK and NEXT to the neighbouring slides.
   - Set the visible page number on each slide to its position (01–20).
   - Remove every link to a slide that no longer exists. The architecture slide had clickable drill-downs: remove those three hyperlinks and their "Click Pipeline A…" hint, together with the hint's timing node.
7. **Slides cloned from a hidden template slide (template 12):**
   - make them visible by removing `show="0"`;
   - delete the `◂ RETURN` link shape and its timing node.
8. **Speaker notes:** write a plain-English script for every slide in the template's format (OPENING / SAY / CLICK / KEY POINT / TRANSITION). About 2–3 minutes per slide, so about 45 minutes in all.
9. **Typography:** keep the template's text sizes. If text does not fit, cut words; never shrink the font.
10. **No new decorations:** no new colours, fonts, icons, stripes or gradients.
11. **Validate:** run `validate.py --original <template>`, render to PDF and images, and inspect all 20 slides (Part G).

## PART C — Writing rules (clear, understandable, explainable)

**One message per slide.** The title is that message, written as a full sentence.

**Use the app's own plain words.** The app has a "Help — Words explained" page with the same terms.

| Write | Instead of |
|---|---|
| "methane in the air above a square, in parts per billion (ppb)" | "XCH₄ column-averaged dry-air mole fraction" |
| "usual level for this time of year" | "seasonal baseline" |
| "extra methane" / "difference from usual" | "deviation" / "enhancement" |
| "computer flag" / "computer score (0–1)" | "anomaly" / "model probability" |
| "Not enough data to tell" | "insufficient evidence" |
| "Probably a false alarm" / "Possibly a real release" / "Very likely a real release" | internal class names |
| "satellite square (about 28 km)" | "0.25° grid cell" |
| "sharper satellites (Tanager, NASA EMIT) that photograph single plumes" | "imaging spectrometers" |

**Explain each metric with one everyday sentence and one example:**
- **Accuracy:** share of all answers that were right. Here, answering "no plume" every time already scores 97.9%, so accuracy alone is misleading.
- **Precision:** of 100 flags, how many were real. 3.6% means about 4 real plumes per 100 flags.
- **Recall:** of 100 real plumes, how many were found.
- **ROC-AUC:** how well real plumes are ranked above empty squares. 0.5 is a coin toss, 1 is perfect.

**Always give the comparison that makes a number meaningful:** chance level, the "always say no" baseline, or the earlier version.

**Never claim:**
- a confirmed leak;
- an exact source location;
- an emission rate from Sentinel-5P;
- a "probability of a leak".

The 3D plume is always *drawn for illustration*. The computer score is a ranking, not a probability.

**Present weak results honestly**, as findings about what the data can and cannot support.

## PART D — The 20 slides

Format: **Slide number. Message title** ← *template slide to duplicate (T + position 1–31 in the template)*. Then what goes on it.

### Opening

1. **GasGuard AI — reading methane in India's air, honestly** ← *T1 (video background)*.
   - Subtitle: "Satellite methane screening for India · Sentinel-5P · Google Earth Engine · XGBoost · CesiumJS · FastAPI".
   - Keep the `[Presenter name] · [Department, Institution]` placeholder.
2. **Contents** ← *T2*. Five clickable acts:

   | Act | Title | Starts at |
   |---|---|---|
   | I | The Problem | 03 |
   | II | The Solution and How It Works | 05 |
   | III | Data and Machine Learning | 09 |
   | IV | The Experience and the Technology | 14 |
   | V | Results, Limits and Next Steps | 17 |

### Act I — The Problem

3. **Methane warms the planet fast, and India's gas network is growing** ← *T3 (big "CH₄" + three stats)*.
   - **~10 yr:** methane leaves the air in about a decade, so cutting it cools quickly [3].
   - **309:** city gas distribution areas authorised (PNGRB, Aug 2026).
   - **37:** trunk pipelines in the PNGRB register.

   Small line: "Methane is the 2nd-largest human-made warming gas, and a few very large sources carry a big share [3], [5], [7]." Notes: checking thousands of km on the ground is slow and costly.
4. **Problem statement: one satellite sees everything but blurred; the other sees sharply but rarely** ← *T5 (two columns)*.
   - **Wide eye, Sentinel-5P:** measures methane over all of India almost every day, but blurred. GasGuard analyses it in squares about 28 km wide, averaged over 30 days, and the data arrives days late.
   - **Sharp eye, Tanager / NASA EMIT:** photographs single plumes at 30–60 m, but only where and when it is pointed (1,207 plume photographs for India so far).
   - **Bottom line:** "Today nobody can answer quickly: *is the air over my area unusual right now, and how far can I trust that?*"

### Act II — The Solution and How It Works

5. **Proposed solution: screen the whole area, check every flag, never overstate** ← *T8 (five numbered steps + objectives box)*.

   | Step | What happens |
   |---|---|
   | Select | a state, city, gas area or drawn shape on a 3D globe |
   | Acquire | the newest 30 days of Sentinel-5P methane from Google Earth Engine |
   | Rank | squares by extra methane and a computer score |
   | Verify | against plume photographs, wind, data quality and context |
   | Report | a PDF with sources and limits |

   Objectives box, in plain words:
   - O1 real satellite data only, never old data in its place;
   - O2 learn from real plume photographs and measure the skill honestly;
   - O3 every result with its sources and checks;
   - O4 3D views that separate measured from drawn;
   - O5 every investigation saved and repeatable.
6. **How a live investigation works, stage by stage** ← *T15 (six-stage track with travelling dot)*.

   | Stage | What it does |
   |---|---|
   | Acquire | newest 30-day window of Sentinel-5P |
   | Check coverage | enough clear readings? |
   | Prepare | 30-day middle value, usual level, the 15 inputs |
   | Score | check the inputs first (impossible or missing → "Not enough data to tell"), then XGBoost |
   | Verify | plume photographs within 20 km and 30 days, wind, quality, fires, infrastructure |
   | Result | plain outcomes and the plumes photographed in the area |

   Bottom line:
   - satellite unreachable → "No new satellite data available";
   - too few clear readings → "Not enough data to tell";
   - old data is never substituted.
7. **What you get: plumes photographed in your area first, then four plain outcomes** ← *T12 (four boxes; un-hide it and remove RETURN)*.
   - **Plumes photographed here:** e.g. Gujarat, 8 Dec 2025 – 8 Dec 2026: 86 plumes at 34 sites; largest about 2.9 t/h from a landfill near Sarkhej, Ahmedabad; 19 sites seen more than once.
   - **Possible methane plume, or confirmed by a second satellite:** methane is higher than normal and the computer sees a plume pattern. "Confirmed" only when Tanager or EMIT photographed one there.
   - **More methane than normal, but no clear plume:** spread-out gas or a data problem.
   - **Not enough data to tell:** cloud or missing readings. Never treated as "no gas".
   - Bottom line: "NASA EMIT photographed 99% of Gujarat at least once; Tanager does not publish where it looked, so unphotographed places are *unknown*, not clear."
8. **Architecture and technology: two pipelines that never share data** ← *T9 (hub diagram, drill-down links removed)*.
   - **Top row:** external providers: Sentinel-5P (Earth Engine) · ERA5-Land · Open-Meteo · METAR · Carbon Mapper · NASA EMIT · PNGRB · OpenStreetMap.
   - **Pipeline A (past data):** 2024–25 archive, usual levels, labels, training.
   - **Pipeline B (live):** newest window, 6 stages, XGBoost.
   - **Storage:** SQLite (WAL); **API:** FastAPI; **evidence:** the verification engine.
   - **Bottom:** React + CesiumJS app; ReportLab PDF.
   - Replace the old click hint with the stack line:
     - frontend: React 18 · TypeScript · Vite · Tailwind · CesiumJS 1.147 + Resium;
     - backend: Python · FastAPI · scikit-learn · XGBoost · pandas · Google Earth Engine API.

### Act III — Data and Machine Learning

9. **Where the data comes from, and how much: all real, nothing synthetic** ← *T13 (stat wall, video background)*. Stats:

   | Number | What it is |
   |---|---|
   | 72,405 | Sentinel-5P methane cell-months, 2024–25 |
   | 31,006 | Sentinel-5P cell-months, Jan–Oct 2026 |
   | 1,207 | Carbon Mapper plume photographs, India (Jan 2024 – Oct 2026) |
   | 16,634 | NASA EMIT scene footprints (where EMIT looked) |
   | 0 | synthetic rows used for training |

   Caption line:
   - weather from ERA5-Land, Open-Meteo and METAR;
   - context only (never proof) from NASA FIRMS fires, OpenStreetMap, WRI power plants, CAMS forecast, SRON/CAMS TROPOMI plume lists, OpenAQ/CPCB monitors and PNGRB registers.
10. **How data becomes something the computer can learn from** ← *T14 (formula + three rows)*.
    - **Formula:** extra methane = this month's middle value − the same square's average for the same month in 2024–25.
    - **Row "WHAT":** three kinds of label:
      - *confirmed plume*: a Carbon Mapper or EMIT plume in the square that month;
      - *confirmed clear*: EMIT photographed at least 50% of the square, with no plume there, next door, or a month before or after;
      - *unknown*: everything else.
    - **Row "WHY":** "an unobserved place is never counted as clear".
    - **Row "SCALE":**
      - 16,178 labelled cell-months: 245 plumes in 59 squares and 15,933 clear;
      - 702 doubtful "clear" moved to unknown;
      - 55,832 unobserved left out;
      - colour scale ±34 ppb.
11. **The 15 inputs and how the data was split into train, tune and test** ← *T16 (inputs panel + time-split blocks)*.
    - **Inputs panel:**
      - *methane*: middle value, difference from the all-India median, extra vs neighbours, neighbours' spread, neighbour count, change vs previous 3 months (×2);
      - *data quality*: measuring error, haze (AOD), quality flag;
      - *weather (ERA5-Land)*: wind u, v and speed, temperature, rain.
      - **Never shown to the model:** latitude, longitude, month, surface pressure (gives away location), aerosol height (almost constant).
    - **Split blocks, forward in time.** Duplicate the test block for the fourth block:

      | Block | Months | Cell-months | Plumes |
      |---|---|---:|---:|
      | Train | Jan 2024 – Mar 2025 | 10,835 | 111 |
      | Validate | Apr – Jun 2025 | 2,460 | 48 |
      | Test | Jul – Dec 2025 | 2,883 | 86 |
      | New independent test | Jan – Oct 2026 | 6,513 | 134 (21 at never-seen places) |

    - **Output line:** "Score calibrated so it reflects how rare plumes are; flag threshold 0.0546. Shown as a computer score, never as a leak probability."
12. **Cross-validation: testing only on places and times the model never saw** ← *T8 (five numbered steps + box)*.

    | Step | Plain meaning |
    |---|---|
    | 1 Forward in time | train on the past, test on the future |
    | 2 Spatial blocks | India cut into 2° squares (about 220 km); 5 folds × 3 seeds = 15 tests, each on unseen regions |
    | 3 Leave one region out | West, North, Central, South, East, each held out in turn |
    | 4 Independent 2026 test | opened once, after every choice was frozen |
    | 5 Uncertainty | 1,000 resamples give 95% ranges |

    Box: "Why: a model that memorises *places* looks brilliant on a random split and is useless at a new site. These checks stop that."
13. **Which models, and why only these: tree models, not deep learning** ← *T5 (two columns)*.
    - **Left, WHAT WE COMPARED** (score = average precision on unseen regions; chance = 0.0125):

      | Model | Score |
      |---|---:|
      | XGBoost (tuned) | 0.053 |
      | HistGradientBoosting | 0.044 |
      | Logistic Regression | 0.025 |
      | Random Forest | 0.025 |
      | LightGBM | 0.021 |
      | Extra Trees | 0.019 |
      | CatBoost | 0.018 |
      | Isolation Forest (no labels) | about chance |

      Also tried: class weights, undersampling, hard-negative mining, focal loss, a 16-trial search, early stopping.
    - **Right, WHY THESE:**
      - small table-shaped data (16,000 rows, only 245 plumes);
      - tree models handle missing readings;
      - they explain every score (TreeSHAP);
      - they train in seconds on a laptop CPU.
      - Deep learning needs far more examples and works on images; we have numbers. A GPU would be slower at this size.
    - **Bottom taglines:**
      - "Active model: XGBoost v2.0.1, with Isolation Forest as backup."
      - "A new model replaces it only if it wins on unseen 2026 data. None did."

### Act IV — The Experience and the Technology

14. **How the 3D view is built: measured, modelled and drawn kept apart** ← *T20 (screenshot with five numbered hotspots)*. Screenshot: the "Observed cell" view (plume column, cyan wind arrow, labels). Hotspots:
    1. **Globe (measured imagery):** CesiumJS globe, Cesium World Terrain, Esri imagery, OpenStreetMap 3D buildings, Google Photorealistic 3D Tiles where available.
    2. **Coloured squares (measured):** extra methane per satellite square on the inferno scale.
    3. **Plume (drawn for illustration):**
       - 22 see-through layers and 3 drifting particle systems;
       - tilted downwind only with a real wind record;
       - Sentinel-5P does not measure height or shape.
    4. **Wind arrow (weather model):** wind at the hour the satellite passed.
    5. **Slice view and heat map (illustration aids):** cross-section along a line; smoothed heat map (σ 14 km); terrain block labelled "not local geology".
15. **A real investigation, from globe to PDF report** ← *T19 (five screenshots with click triggers)*. Fresh screenshots of a Gujarat or Ahmedabad run:
    1. Select the area.
    2. Live stage progress.
    3. Result with the "plumes photographed" panel.
    4. 3D view of the finding, with the plain-English card (Methane vs normal, Extra methane, Temperature, Humidity).
    5. The PDF report page (status, map, findings, evidence with sources, 3D snapshot labelled as illustration, limits).
16. **Built to be trusted: it fails safely, it is tested, and it is fast** ← *T27 (four stat tiles)*.

    | Tile | Big number | Label |
    |---|---|---|
    | 1 | 18 / 18 | restart checks: the server stopped mid-run → "interrupted", retry gives a real result, nothing invented |
    | 2 | 249 / 249 | backend tests (8 Dec 2026), plus 423/423 browser checks (27 Nov 2026) |
    | 3 | 21 → 38 fps | 3D map with a plume after switching MSAA to FXAA (54 fps whole area) |
    | 4 | 8–26× | faster feature calculations, identical results |

### Act V — Results, Limits and Next Steps

17. **Results: better than chance, and honest about how much** ← *T24 (three stats + figure + confusion line)*.
    - **Stats (independent 2026 test, 6,513 cell-months):**
      - **0.613** ROC-AUC (0.5 = coin toss; 95% range 0.55–0.67);
      - **0.043** average precision (chance 0.021);
      - **58 of 134** plumes found (recall 43.3%).
    - **Figure:** `pr_roc_external_2026.png`.
    - **Line 1:** "Accuracy 75.1% · precision 3.6% · F1 0.067 · balanced accuracy 0.596 · MCC 0.063 · TN 4,836, FP 1,543, FN 76, TP 58."
    - **Line 2:** "2025 test: ROC-AUC 0.627, 27 of 86 found, accuracy 77.0%, precision 4.3%, recall 31.4%, F1 0.075. Saying 'no plume' everywhere would score 97.9% accuracy, which is why accuracy alone is not the measure."
18. **The key finding: the labels remember where satellites looked** ← *T25 (animated horizontal bars, native chart)*. ROC-AUC bars:

    | Bar | ROC-AUC |
    |---|---:|
    | Location only (diagnostic) | 0.927 |
    | Extra methane alone | 0.619 |
    | XGBoost, 2026 test | 0.613 |
    | XGBoost, unseen regions | 0.550 |
    | Isolation Forest | 0.50 |

    Chance marker at 0.5. Notes:
    - a model allowed to learn location would look brilliant and be useless;
    - ours is not allowed, so its honest skill is limited;
    - the best tuned new model (0.623) was not significantly better, so it was not promoted.
19. **Why 90% is not possible yet, what we improved, and what would fix the rest** ← *T29 (five LIMIT → NEXT STEP rows)*.

    | Limit | Next step |
    |---|---|
    | A typical plume (about 0.8 t/h) adds only about 2 ppb to a 28 km square, the same as the measuring error | sharper, single-pass satellite data |
    | Labels show where sharp satellites were pointed (location alone scores 0.93) | Tanager / GHGSat coverage records for true "clear" examples |
    | Many false alarms (3.6% precision) | **done:** requiring measured extra methane cuts false alarms 71% (1,543 → 454); plume photographs shown first |
    | Clouds hide plumes (missed ones had about 6 clear readings, found ones 19) | more passes and near-real-time products |
    | No emission rates and no open pipeline maps for India | wind-based estimates on photographed plumes; authoritative pipeline data, never invented |

20. **Three things to remember — thank you** ← *T30 (three numbered statements, video background)*.
    1. **It works end to end:** real satellite data to a checked PDF, surviving failures.
    2. **It is honest:** plume photographs first, the computer score as a hint, and "not enough data" instead of guessing.
    3. **It keeps three things apart:** measured, modelled (weather, computer score) and drawn (the 3D plume).

    - Closing line on the slide: "GasGuard does not find leaks. It shows honestly where the air looks unusual and where plumes were photographed, so someone can go and check. Questions?"
    - References in the speaker notes and one small line: "References: Veefkind 2012 · Lorente 2021 · Jacob 2022 · Lauvaux 2022 · Schuit 2023 · Duren 2019 · Thorpe 2023 · Chen & Guestrin 2016 · Roberts 2017 · NASA EMIT · Carbon Mapper · ERA5-Land · PNGRB — full list in paper/references.txt".

**Template slides not used:** 4, 6, 7, 10, 11, 12 (original), 17, 18, 21, 22, 23, 26, 28 and 31. Their content has moved into the slides above. Delete them after the new order is final.

## PART E — Fact sheet (the only numbers you may use)

**Problem context**
- Methane is the 2nd-largest anthropogenic warming agent and lasts about 10 years in the air (Jacob 2022).
- A few very large sources carry a big share (Lauvaux 2022; Duren 2019).
- India: 309 authorised city gas distribution areas (PNGRB, Aug 2026) and 37 trunk pipelines.

**Sentinel-5P TROPOMI**
- Product: OFFL L3 CH₄, bias-corrected, via Google Earth Engine (`COPERNICUS/S5P/OFFL/L3_CH4`).
- Pixels about 5.5 × 7 km, sampled into 0.25° squares (27.75 km).
- Archive: monthly median, 72,405 cell-months, Jan 2024 – Dec 2025.
- Live investigations: newest 30-day window. Valid range: 1,500–2,500 ppb.
- 2026 set: 31,006 cell-months.

**Plume photographs**
- Carbon Mapper: 1,207 India plumes, 23 Jan 2024 – 18 Oct 2026.
  - By instrument: Tanager 1,088, EMIT 119.
  - By sector: waste 646, oil and gas 508, coal 16, other or not stated 37.
  - 2026: 377 plumes, all Tanager.
- NASA EMIT CH4PLM plume records also used.

**Where EMIT looked**
- EMIT CH4ENH footprints: 13,469 for 2024–25 and 3,165 for 2026, 16,634 in total.

**Weather**
- ERA5-Land: wind, temperature, rain, dew point, pressure.
- Open-Meteo at the overpass hour: wind, temperature, humidity, cloud.
- METAR station wind.

**Context only**
- CAMS forecast (a model).
- SRON weekly and CAMS-hotspot TROPOMI lists (same satellite, so not independent).
- NASA FIRMS fires, OpenStreetMap, WRI power plants, OpenAQ/CPCB, ECOSTRESS, PNGRB registers.

**Gases**
- CH₄, NO₂, SO₂, CO, HCHO, O₃ and the aerosol index.
- Only methane has a learned model; the others use a "usual level" statistical detector.

**Labels and dataset**
- 16,178 labelled cell-months: 245 plumes (59 squares) and 15,933 clear.
- 55,832 unobserved left out.
- In v4, 702 doubtful "clear" became unknown.
- 64% of plumes are in 4 regions (Assam, Ahmedabad, Mumbai, Delhi).

**Split**

| Set | Cell-months | Plumes |
|---|---:|---:|
| Train | 10,835 | 111 |
| Validate | 2,460 | 48 |
| Test | 2,883 | 86 |
| 2026 | 6,513 | 134 |

The 2026 plumes are in 56 squares, 21 of them never seen in training. The 2026 set also has 6,379 clear and 24,493 unknown left out.

**Validation**
- Spatial blocks: 2°, 5 folds × 3 seeds.
- Leave one region out: 5 regions.
- Forward in time: train 2024 → test 2025-H1.
- 2026 test opened once after freezing.
- 1,000-resample bootstrap for 95% ranges.

**Active model: XGBoost v2.0.1**
- 15 inputs; calibrated; threshold 0.0546; plumes up-weighted about 1:97.
- TreeSHAP explanations.
- Isolation Forest v1.0.0 (10 inputs) as backup.

**2025 test results**

| Metric | Value |
|---|---:|
| Accuracy | 0.770 |
| Precision | 0.043 |
| Recall | 0.314 |
| F1 | 0.075 |
| ROC-AUC | 0.627 |
| PR-AUC | 0.047 |
| Specificity | 0.784 |
| Balanced accuracy | 0.549 |
| MCC | 0.040 |

Confusion matrix: TN 2,193 · FP 604 · FN 59 · TP 27.

**2026 test results**

| Metric | Value |
|---|---:|
| Accuracy | 0.751 |
| Precision | 0.036 |
| Recall | 0.433 |
| F1 | 0.067 |
| ROC-AUC | 0.613 (0.552–0.672) |
| PR-AUC | 0.043 |
| Balanced accuracy | 0.596 |
| MCC | 0.063 |

- Confusion matrix: TN 4,836 · FP 1,543 · FN 76 · TP 58.
- Best new model: ROC-AUC 0.623, PR-AUC 0.044. Difference vs active −0.018 to +0.016, so not promoted.

**Diagnostics**
- Spatial CV ROC-AUC 0.550 ± 0.124.
- Location only: 0.924 (2025) and 0.927 (2026).
- "Always no" accuracy: 97.9% (2026) and 97.0% (2025).
- Best precision at any threshold: about 6%.

**Improvements**
- Calibration error 0.035 → 0.009.
- Measured-extra-methane rule: false alarms 1,543 → 454, recall 43% → 12%.
- High-sensitivity mode: recall 88.8% at 2.3% precision.

**Physics of the limit**
- Median plume 777 kg/h; only 27% exceed 1 t/h.
- Median extra methane at a plume square 2.3 ppb, against a measuring error of 1.9 ppb.
- Missed plumes had about 6 clear readings that month; found plumes had 19.

**Gujarat example**
- 86 plumes at 34 sites; 19 sites seen more than once.
- Largest about 2.9 t/h, near Sarkhej (15 Mar 2026).
- EMIT covered 99% of the state.

**Engineering**

| Item | Result |
|---|---|
| Backend tests | 249/249 |
| Browser checks | 423/423 |
| Restart checks | 18/18 |
| Feature speed | 8–26× faster |
| 3D map | 21 → 38 fps with a plume (54 whole area) |
| Earlier RTX 3050 profiling | 14.4 → 47.6 fps (slowest 1%); 16 → 144 fps (empty frames) |

## PART F — Visuals

**Capture these from the running app** (1440 × 900 or larger, cropped to the aspect ratio of the picture they replace):
1. Gujarat investigation with the "Methane plumes photographed in this area" panel (slides 7 and 15).
2. The "Observed cell" 3D view with plume column, cyan wind arrow and labels (slide 14).
3. The finding card with Methane vs normal, Extra methane, Temperature and Humidity (slide 15).
4. Live stage progress, area selection and a PDF report page (slide 15).

**Figures from `docs/ml_v4/figures/`:**
- `pr_roc_external_2026.png` (slide 17).
- Optional, notes only: `confusion_external_2026.png`, `model_comparison_cv.png`, `feature_importance_external_2026.png`, `threshold_sweep_active_v2_0_1.png`.

**Reuse template images** where the content still matches:
- the report page;
- the background videos;
- the globe screenshot.

Keep the numbered teal circles and process tracks as the only diagram motif.

## PART G — Final checks

1. **Exactly 20 visible slides, no hidden slides.** Every number matches Part E, and no old figure remains. In particular, replace:
   - "182 / 183" with "249 / 249";
   - "rules verify-v6" with "evidence rules verify-v7".
2. **Navigation:**
   - every BACK, NEXT, CONTENTS and I–V link works;
   - the contents rows jump to slides 3, 5, 9, 14 and 17;
   - no link points to a deleted slide.
3. **Motion:**
   - every cloned slide keeps its animations in the original order;
   - the videos play;
   - no `<p:timing>` node references a missing shape.
4. **Text:**
   - no overflow;
   - no leftover template text, except the presenter-name line on slide 1;
   - every slide has speaker notes.
5. **Output:**
   - `presentation/GasGuard_AI_20_Slides.pptx`;
   - a PDF preview;
   - a change log: new slide → template slide it was cloned from.
