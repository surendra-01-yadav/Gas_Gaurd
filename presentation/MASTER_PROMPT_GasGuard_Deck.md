# MASTER PROMPT — GasGuard AI full-project presentation (same design and animations, new content)

> Copy everything below the line into the AI that will build the deck. Attach:
> - `presentation/_previous_31_slides/GasGuard_AI_Premium_Interactive.pptx` (the template);
> - the screenshots and figures listed in Part F.

---

## PART A — Your role and the goal

You are an expert presentation engineer and a science communicator. Build a **new edition** of the GasGuard AI presentation that explains the **entire project** from start to finish. The audience includes:
- engineering students from any branch;
- faculty who are not AI or remote-sensing experts;
- first-time viewers.

Every slide must be **clearly understandable and explainable in plain English**. Every technical word is explained the first time it appears. Every slide has a strong visual.

**The most important rule: the design, animations and motion stay exactly the same as the template. Only the content changes.**

## PART B — Non-negotiable rules for keeping the design identical

1. **Work on a copy of the template file. Do not rebuild the deck from scratch** and do not regenerate it with a different tool. Unpack the `.pptx`, duplicate and edit slides, and re-zip. Keep the following unchanged:
   - the slide masters, layouts, theme, fonts and colour palette;
   - the slide size;
   - the three background videos (`ppt/media/media1.mp4`, `media2.mp4`, `media3.mp4`) and the slides that use them;
   - the "haze pan" motion-path backgrounds on the act dividers;
   - every transition type (morph, push, fade, media), with its duration and direction;
   - every entrance, emphasis and motion-path animation, and every click-build order;
   - the travelling "ember dot" motion on the process-track slides;
   - the animated bar chart on the key-finding slide;
   - the trigger animations (click a step to bring its screenshot forward) and the numbered hotspots that open and close notes;
   - the interactive contents page, where each act row is a hyperlink;
   - the navigation strip on every slide: `◂ BACK · CONTENTS · NEXT ▸` and the act numerals `I–V`, all live hyperlinks;
   - the hidden drill-down slides, each with a `◂ RETURN` link back to its parent slide.
2. **To add a slide, duplicate the existing template slide whose structure matches** (with the skill's `add_slide.py`), then edit its text and images. A duplicated slide inherits its animations, transition, navigation strip and background. Never draw a new slide from nothing.
3. **Never change shape IDs when replacing text.** Animations point at shape IDs (`spid` in `<p:timing>`).
   - Replace text inside the existing runs, keeping `<a:rPr>` formatting.
   - If you delete a shape, also delete every `<p:timing>` node that references it.
   - If you need more items than a slide has (for example six stats where the slide has four), duplicate the whole item group *and* its animation node with a new ID, matching the existing sequence.
4. **Images:** replace the picture file behind an existing picture shape and keep that shape's size, crop, effects and animation. For a new screenshot, crop it to the same aspect ratio as the one it replaces.
5. **Keep the five-act structure**, so the contents page and the `I–V` strip keep working. Rename the acts as in Part D.
   - Update the contents page's act titles and their slide numbers.
   - Update every hyperlink target (contents rows, act numerals, RETURN links) to the new slide order.
   - Update the visible page number on every slide.
6. **Speaker notes:** rewrite them for every slide in plain English. Follow the template's note format (OPENING / SAY / CLICK / KEY POINT / TRANSITION) and write them as a script the presenter can read aloud.
7. **Typography:** keep the template's text sizes. If new text does not fit, shorten it; never shrink below the template sizes.
8. **No new decorations:** no new colours, fonts, stock icons or clip-art, stripes or gradients.
9. **Validate the file** with the skill's `validate.py --original <template>`. Then render it to PDF and images and inspect every slide for:
   - overflowing text;
   - broken links;
   - leftover old numbers or placeholder text;
   - animations that point at missing shapes.

## PART C — Writing rules (clear, understandable, explainable)

**One message per slide.** The slide title is that message, written as a sentence, for example "Most plumes are photographed only where a satellite was pointed".

**Use the app's own plain words** (GasGuard has a "Help — Words explained" page with the same terms):

| Write | Instead of |
|---|---|
| "methane in the air above a square, in parts per billion (ppb)" | "XCH₄ column-averaged dry-air mole fraction" |
| "usual level for this time of year" | "seasonal baseline" |
| "extra methane" / "difference from usual" | "deviation" / "enhancement" |
| "computer flag" / "computer score (0–1)" | "anomaly" / "model probability" |
| "Not enough data to tell" | "insufficient evidence" |
| "Probably a false alarm", "Possibly a real release", "Very likely a real release" | the internal class names |
| "satellite square (about 28 km)" | "0.25° grid cell / 27.75 km cell" |
| "sharper satellites (Tanager, NASA EMIT) that photograph single plumes" | "high-resolution imaging spectrometers" |

**Explain every metric in one everyday sentence and one example**, for instance:
- *Precision*: of all the places we flagged, how many really had a plume (4% means about 4 real plumes in every 100 flags).
- *Recall*: of all the real plumes, how many we found.

**Always show the comparison that gives a number its meaning:** chance level, the "always say no" baseline, or the earlier version.

**Never claim any of the following:**
- a confirmed leak;
- an exact source location;
- an emission rate from Sentinel-5P;
- a "probability of a leak".

The 3D plume is always labelled *drawn for illustration*. The computer score is a ranking, not a probability.

**Be honest about weak results.** Present them as findings: "here is what the data can and cannot support, and why".

## PART D — Deck structure (five acts, about 45 slides, about 60 minutes)

Each line gives: **new slide** ← *template slide to duplicate* (number = position in the template, 1–31).

### Opening
1. **Title**: "GasGuard AI — reading methane in India's air, honestly" ← *T1 (video background)*. Subtitle: "Satellite methane screening for India · Sentinel-5P · Google Earth Engine · XGBoost · CesiumJS · FastAPI". Keep the `[Presenter name] · [Department, Institution]` placeholder.
2. **Contents** ← *T2*. The five acts:

   | Act | Title |
   |---|---|
   | I | The Problem |
   | II | The Solution and How It Works |
   | III | Data and Machine Learning |
   | IV | The Experience and the Technology |
   | V | Results, Limits and Next Steps |

### Act I — The Problem
3. **What methane is and why it matters** ← *T3*. Use the big "CH₄", with three stats:
   - lifetime of about 10 years, so cuts act fast;
   - 2nd-largest human-made warming gas;
   - a few very large sources carry a big share.

   Keep the citations [3], [5], [7].
4. **India is building a national gas grid** ← *T4*: 309 city gas distribution areas (PNGRB progress report, Aug 2026) and 37 trunk pipelines (PNGRB pipeline register). Point: checking thousands of km on the ground is slow and costly.
5. **Problem statement: two satellite "eyes", neither enough** ← *T5*. Two columns:
   - *Wide eye* (Sentinel-5P): sees all of India almost daily, but blurred (about 28 km squares in our analysis) and days late.
   - *Sharp eye* (Tanager / NASA EMIT): photographs single plumes at 30–60 m, but only where and when it is pointed.

   Bottom line, as a plain sentence: "Nobody can answer quickly: *is the air over my area unusual right now, and how far can I trust that?*"
6. **The problem in one sentence** ← *T6 (three animated lines)*:
   - "Methane is invisible."
   - "Wide satellites are blurry; sharp satellites are rare."
   - "Wrong alarms waste field teams; missed ones waste gas."

### Act II — The Solution and How It Works
7. **Act II divider** ← *T7*. Subtitle: "select → measure → compare → check → report".
8. **Proposed solution: the central idea** ← *T6*:
   - "Screen the whole area with the wide eye."
   - "Check every flag against independent evidence."
   - "Never claim more than the data shows."
9. **What GasGuard does, in five steps** ← *T8*:

   | Step | What happens |
   |---|---|
   | Select | a state, city, gas area or drawn shape on a 3D globe |
   | Acquire | the newest 30 days of Sentinel-5P methane from Google Earth Engine |
   | Rank | squares by extra methane and a computer score |
   | Verify | against plume photographs, wind, data quality and context |
   | Report | a PDF with sources and limits |

   Objectives O1–O5 as in the template, reworded in plain English.
10. **How a live investigation works (workflow)** ← *T15 (six-stage track with travelling dot)*. Each stage in one plain line:

    | Stage | What it does |
    |---|---|
    | Acquire | newest 30-day window of Sentinel-5P |
    | Check coverage | enough clear readings? |
    | Prepare | 30-day middle value, usual level, inputs |
    | Score | check the inputs first, then the computer model |
    | Verify | plume photographs within 20 km and 30 days, wind, quality, fires, infrastructure |
    | Result | four plain outcomes, plus the plumes photographed in the area |

    Failure rules:
    - satellite unreachable → "No new satellite data available";
    - too few clear readings → "Not enough data to tell";
    - old data is never substituted.
11. **Every result, in four plain outcomes** ← *T12 layout (4 evidence families), duplicated as a visible slide*. The new screening outcomes:
    - **Methane plume confirmed by a second satellite**
    - **Possible methane plume**
    - **More methane than normal, but no clear plume**
    - **Not enough data to tell** (never treated as "no gas")
12. **New: plumes photographed in your area come first** ← *T18 (full screenshot with slow drift)*. Screenshot of the "Methane plumes photographed in this area" panel. Real example: "86 methane plumes at 34 sites in Gujarat between 8 Dec 2025 and 8 Dec 2026; largest about 2.9 tonnes per hour, from a landfill near Sarkhej, Ahmedabad; 19 sites seen more than once". Coverage honesty: "NASA EMIT photographed 99% of Gujarat at least once; Tanager does not publish where it looked."
13. **Architecture: two pipelines that never share data** ← *T9 (hub with clickable drill-downs)*:
    - Pipeline A builds the past-data archive and trains the model.
    - Pipeline B runs live investigations.
    - Both use SQLite in WAL mode behind FastAPI.
    - React + CesiumJS show the results; ReportLab writes the PDF.
14. *(hidden)* **Drill-down A: past-data pipeline** ← *T10*: 72,405 Sentinel-5P cell-months (Jan 2024 – Dec 2025); usual level per square; 16,178 labelled cell-months; time split.
15. *(hidden)* **Drill-down B: live pipeline** ← *T11*: the six stages and four outcomes; jobs saved at every stage.
16. *(hidden)* **Drill-down C: evidence checks** ← *T12*: independent plumes; wind; data quality; context (fires, OpenStreetMap infrastructure, PNGRB registers, power plants). Missing evidence is reported as missing.

### Act III — Data and Machine Learning
17. **Act III divider** ← *T7*. Subtitle: "where the data comes from → how much → how it was split → which models, and why".
18. **Where the data comes from** ← *T13 (stat wall, video background)*. Stats:

    | Number | What it is |
    |---|---|
    | 72,405 | Sentinel-5P methane cell-months, 2024–25 |
    | 31,006 | Sentinel-5P cell-months, Jan–Oct 2026 |
    | 1,207 | Carbon Mapper plume photographs, India (Jan 2024 – 18 Oct 2026) |
    | 16,634 | NASA EMIT scene footprints (13,469 for 2024–25 and 3,165 for 2026) |
    | 0 | synthetic or demo rows used for training |

19. **Every data source, what it gives and how it is used** ← *T12 layout (4 families)*, duplicated twice if needed. The full list is in the Part E fact sheet.
    - **Satellite methane:** Sentinel-5P TROPOMI OFFL L3 CH₄ through Google Earth Engine.
    - **Plume photographs:** Carbon Mapper (Tanager, EMIT) and NASA EMIT plume records.
    - **Where EMIT looked:** EMIT CH4ENH scene footprints from NASA CMR.
    - **Weather:** ERA5-Land, Open-Meteo, METAR.
    - **Context only:**
      - CAMS forecast;
      - SRON weekly and CAMS hotspot TROPOMI plume lists (same satellite, so not independent);
      - NASA FIRMS fires;
      - OpenStreetMap;
      - WRI power plants;
      - OpenAQ and CPCB monitors;
      - ECOSTRESS;
      - PNGRB city-gas and pipeline registers.
20. **How one data point is made: the "usual level" comparison** ← *T14 (formula + What/Why/Scale)*. Formula: extra methane = this month's middle value − the same square's average for the same month in 2024–25. Scale: ±34 ppb (the 99th percentile), inferno colours.
21. **How a label is made (what the computer learns from)** ← *T14 duplicated*. Three label types:
    - *Confirmed plume*: a Carbon Mapper or EMIT plume inside the square that month.
    - *Confirmed clear*: EMIT photographed at least 50% of the square, with no plume there, next door, or a month before or after.
    - *Unknown*: everything else. **Never counted as clear.**

    Numbers:
    - 245 confirmed plumes in 59 squares;
    - 15,933 clear in the original labels;
    - 702 doubtful "clear" labels moved to unknown in v4;
    - 55,832 unobserved cell-months left out.
22. **How much data was used to train, tune and test** ← *T16 (split blocks part)*. Forward in time:

    | Set | Months | Cell-months | Plumes |
    |---|---|---:|---:|
    | Train | Jan 2024 – Mar 2025 | 10,835 | 111 |
    | Validate | Apr – Jun 2025 | 2,460 | 48 |
    | Test | Jul – Dec 2025 | 2,883 | 86 |
    | **New independent test** | Jan – Oct 2026 | 6,513 | 134 (in 56 squares, 21 at places never seen in training) |

    Visual: a timeline bar, coloured by set.
23. **Cross-validation: testing on places and times the model never saw** ← *T8 layout (numbered steps)*. Four checks, each with its plain meaning:
    1. *Forward in time*: train on the past, test on the future.
    2. *Spatial block cross-validation*: India cut into 2° squares (about 220 km); 5 folds × 3 random seeds = 15 tests, each on regions the model never saw.
    3. *Leave one region out*: West, North, Central, South and East, each held out in turn.
    4. *Independent 2026 test*: read once, after every choice was frozen.
24. **The 15 inputs the model uses, and what it is never allowed to see** ← *T16 (features part)*.
    - Methane: middle value, difference from the all-India median, extra methane vs the neighbouring squares, neighbours' spread, neighbour count, change vs the previous 3 months (twice).
    - Data quality: measuring error, haze (AOD), quality flag.
    - Weather (ERA5-Land): wind u, v and speed, temperature, rain.
    - **Excluded on purpose:** latitude, longitude, month, surface pressure (it gives away the location) and aerosol height (almost constant).
25. **Machine-learning models we tried** ← *T25 (animated horizontal bar chart)*. Bars = average precision under spatial cross-validation, confirmation seeds:

    | Model | Average precision |
    |---|---:|
    | XGBoost (tuned, focal loss) | 0.053 |
    | HistGradientBoosting | 0.044 |
    | Logistic Regression | 0.025 |
    | Random Forest | 0.025 |
    | v2.0.1 configuration | 0.022 |
    | Extra Trees | 0.019 |
    | Chance | 0.0125 |

    LightGBM and CatBoost scored 0.021 and 0.018 with fixed settings. Isolation Forest (no labels) ranks plumes at about chance (ROC-AUC 0.44–0.50). Also tried: class weights, undersampling, hard-negative mining, focal loss, a 16-trial hyper-parameter search and early stopping.
26. **Why these models, and why not deep learning** ← *T5 (two columns)*.
    - *Left, why tree models:*
      - small table-shaped data (about 16,000 rows, only 245 plumes);
      - they handle missing readings natively;
      - they explain every score (TreeSHAP shows "what drove the score");
      - they train in seconds on a laptop CPU;
      - XGBoost is a proven standard (Chen and Guestrin 2016).
    - *Right, why not deep learning or a GPU:*
      - 245 positives are far too few;
      - the inputs are numbers, not images;
      - a GPU would be slower than CPU at this size.
    - *Bottom line:* the active model is still **XGBoost v2.0.1**. No other model proved better on the independent 2026 test, so it was not replaced.
27. **Checks that protect the model from cheating** ← *T6 (three animated lines)*:
    - "Location is hidden from the model."
    - "Inputs are checked before every prediction: impossible or missing values give 'Not enough data to tell'."
    - "A new model is promoted only if it wins on data it has never seen."

### Act IV — The Experience and the Technology
28. **Act IV divider** ← *T7*. Subtitle: "globe → investigation → 3D view → evidence → report".
29. **The technology stack** ← *T18 (screenshot + caption line)*. Background: the app's globe screenshot.
    - **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Framer Motion, Recharts, Leaflet, lucide icons.
    - **3D:** CesiumJS 1.147 with Resium (React bindings) and three.js.
    - **Backend:** FastAPI (Python), SQLite in WAL mode, Google Earth Engine API, scikit-learn, XGBoost, pandas, NumPy, SciPy, Shapely, joblib, ReportLab (PDF).
30. **How the 3D view is built** ← *T20 (numbered hotspots on a screenshot)*. Hotspots:
    1. **Globe and terrain** (measured imagery): CesiumJS globe with Cesium World Terrain, Esri World Imagery, OpenStreetMap 3D buildings and Google Photorealistic 3D Tiles where available.
    2. **Coloured squares** (measured): each satellite square coloured by extra methane on the inferno scale.
    3. **Plume** (*drawn for illustration*):
       - 22 stacked see-through layers over the square;
       - 3 drifting particle systems, tilted downwind only when a real wind record exists;
       - Sentinel-5P does not measure plume height or shape.
    4. **Wind arrow** (weather model): Open-Meteo / ERA5 wind at the hour the satellite passed.
    5. **Slice view, heat map and terrain block** (illustration aids): a cross-section along a line; a smoothed heat map (Gaussian, σ 14 km); block faces labelled "not local geology".
31. **A real investigation, start to report** ← *T19 (5 screenshots with click triggers)*. Use fresh screenshots of a real run (Gujarat or Ahmedabad):
    1. Select the area.
    2. Live stage progress.
    3. Result with the "plumes photographed" panel.
    4. 3D view of the finding.
    5. Snapshot added to the PDF.
32. **Plain English everywhere** ← *T18 duplicated*. Screenshots of the finding card ("Methane vs normal: Higher · Extra methane +7.5 ppb · Temperature 27.6 °C · Humidity 36%") and the **Help — Words explained** page. Message: "The app explains itself; no jargon is needed."
33. **When things break, nothing is invented** ← *T21 (3-step screenshot sequence)*. API stopped mid-run → shown as interrupted → retry gives a real result (18/18 restart checks).
34. **The report you can hand over** ← *T22 (report pages)*. PDF contents:
    - status and data age;
    - map;
    - each finding with measurement vs computer result;
    - evidence with sources;
    - 3D snapshot labelled as illustration;
    - limits.
35. **Speed: a profiler, not a guess** ← *T26 (before/after)*. Use both measured results with their dates:
    - **Earlier:** RTX 3050, slowest 1% of frames 14.4 → 47.6 fps; empty frames 16 → 144 fps.
    - **8 Dec 2026:** switching 4× MSAA to FXAA raised the 3D map from 21 to 38 fps with a plume, and to 54 fps over the whole area, on the laptop's integrated GPU.
    - **8 Dec 2026:** the feature calculations became 8–26× faster with identical results.

### Act V — Results, Limits and Next Steps
36. **Act V divider** ← *T7*. Subtitle: "the numbers in plain English → what they mean → what would fix the limits".
37. **The scores, explained in plain English** ← *T27 (4 stat tiles)*. Tiles:
    - **Accuracy:** share of yes and no answers that were right. Misleading here, because answering "no" every time already scores 97.9%.
    - **Precision:** of 100 flags, how many were real.
    - **Recall:** of 100 real plumes, how many were found.
    - **ROC-AUC:** 0.5 = coin toss, 1 = perfect.
38. **Results on the 2025 test set** ← *T24 (3 stats + figure + confusion matrix line)*:
    - ROC-AUC **0.627**; average precision **0.047** (vs 0.030 chance); **27 of 86** plumes found.
    - Accuracy 77.0%, precision 4.3%, recall 31.4%, F1 0.075, balanced accuracy 0.549, MCC 0.04.
    - Confusion matrix: TN 2,193 · FP 604 · FN 59 · TP 27.
    - Figure: `docs/ml_v4/figures/pr_roc_holdout_2025h2_v2_labels.png`.
39. **Results on the new independent 2026 test set** ← *T24 duplicated*:
    - ROC-AUC **0.613** [0.55–0.67]; average precision **0.043** (vs 0.021 chance); **58 of 134** plumes found (recall 43.3%).
    - Precision 3.6%, F1 0.067, accuracy 75.1%, balanced accuracy 0.596, MCC 0.063.
    - Confusion matrix: TN 4,836 · FP 1,543 · FN 76 · TP 58.
    - Figures: `pr_roc_external_2026.png`, `confusion_external_2026.png`.
40. **The key finding: the labels remember where satellites looked** ← *T25 (animated bars)*. ROC-AUC bars:

    | Model | ROC-AUC |
    |---|---:|
    | Location only (diagnostic) | 0.927 |
    | Best new model on 2026 | 0.623 |
    | Active XGBoost on 2026 | 0.613 |
    | Extra methane alone | 0.619 |
    | Spatial cross-validation (unseen regions) | 0.550 |
    | Isolation Forest | 0.50 |
    | Chance | 0.5 |

    Message: a model that learned location would look brilliant and be useless; ours does not use location, so its honest skill is limited.
41. **What we improved, and what it changed** ← *T29 (limit → fix rows)*. Rows:
    - Cleaner labels (702 doubtful "clear" removed) → small gain, within noise.
    - 7 new physics inputs → no reliable gain.
    - 7 models and 5 training strategies → none beat the active model on 2026 (difference −0.018 to +0.016).
    - Calibration → scores now honest about how rare plumes are (error 0.035 → 0.009).
    - Requiring measured extra methane → 71% fewer false alarms (1,543 → 454), but recall falls from 43% to 12%.
    - Input checks → no prediction from missing or impossible data.
42. **Why 90% accuracy with high precision is not possible with this data** ← *T6 (three animated lines)*:
    - "A typical plume is about 0.8 tonnes per hour; Sentinel-5P sees it as about 2 ppb in a 28 km square — the same size as its measuring error."
    - "Missed plumes had about 6 clear readings that month (cloud), found ones 19."
    - "Most labels come from where sharp satellites were pointed."

    Then state that the honest path is the sharp-satellite plume photographs (slide 12) plus screening.
43. **Verified, not assumed** ← *T27 (4 tiles)*:
    - **249/249** backend tests (8 Dec 2026);
    - **423/423** browser checks across 15 suites (27 Nov 2026);
    - **18/18** real restart-recovery checks;
    - **a 16-step** end-to-end journey on real data.
44. **Limits, and what would fix them** ← *T29*. Rows:
    - 28 km squares cannot locate a source → single-pass, finer data (Schuit et al. 2023).
    - Labels encode tasking → Tanager / GHGSat scene-coverage records give true "clear" examples.
    - No emission rates → wind-based estimates on confirmed plumes.
    - Data arrives days late → near-real-time products.
    - No open pipeline maps for India → an authoritative source, never invented.
45. **Three things to remember** ← *T30*:
    1. It works end to end: real satellite data to a verified PDF, surviving failures.
    2. It is honest: plume photographs first, a computer score as a hint, and "not enough data" instead of guessing.
    3. It keeps three things apart: measured, modelled (weather, computer score) and illustrated (the 3D plume).

    Closing line: "GasGuard does not find leaks. It shows, honestly, where the air looks unusual and where plumes were photographed, so someone can go and check."
46. **Questions / references** ← *T31*. Keep [1]–[14] and add:
    - NASA EMIT L2B CH4PLM / CH4ENH (NASA LP DAAC);
    - the Carbon Mapper data portal;
    - ERA5-Land (Muñoz-Sabater et al. 2021);
    - the Earth Engine catalogue `COPERNICUS/S5P/OFFL/L3_CH4`.

Keep slides 14–16 hidden (drill-downs). If time is short, also hide slides 19, 32, 33 and 35; they stay reachable through the navigation.

## PART E — Fact sheet (the only numbers you may use)

**Problem context**
- Methane is the 2nd-largest anthropogenic warming agent and stays about 10 years in the air (Jacob et al. 2022).
- A few very large sources carry a large share (Lauvaux et al. 2022; Duren et al. 2019).
- India: 309 authorised city gas distribution areas (PNGRB, Aug 2026) and 37 trunk pipelines in the PNGRB register.

**Main satellite: Sentinel-5P TROPOMI**
- Product: OFFL L3 CH₄, bias-corrected, through Google Earth Engine (`COPERNICUS/S5P/OFFL/L3_CH4`).
- Native pixels are about 5.5 × 7 km; GasGuard samples 0.25° squares (27.75 km).
- Archive: monthly median, 72,405 cell-months, Jan 2024 – Dec 2025.
- Live investigations: newest 30-day median window.
- Valid range: 1,500–2,500 ppb.
- 2026 external set: 31,006 cell-months (Jan–Oct 2026).

**Plume photographs (labels)**
- Carbon Mapper: 1,207 India plumes, 23 Jan 2024 – 18 Oct 2026.
  - By instrument: Tanager 1,088, EMIT 119.
  - By sector: solid waste 646, oil and gas 508, coal mining 16, other 29, energy 1, wastewater 1.
  - 2026 alone: 377 plumes, all Tanager.
- NASA EMIT CH4PLM plume records: 16 in the database, plus granule files (14 for 2024–25, 26 for 2026).

**Where EMIT looked (for "clear" labels)**
- NASA EMIT CH4ENH scene footprints from NASA CMR: 13,469 granules for 2024–25 (the v2 labels used a 10,452-granule snapshot) and 3,165 for 2026.

**Weather**
- ERA5-Land daily aggregates (Earth Engine): u/v wind, 2 m temperature, precipitation, dew point, surface pressure.
- Open-Meteo hourly wind, temperature, humidity and cloud at the overpass hour.
- METAR station wind.

**Context only (never proof)**
- CAMS methane forecast (23,040 rows; a model, not a measurement).
- SRON weekly and CAMS-hotspot TROPOMI plume lists (same satellite, so not independent).
- NASA FIRMS active fires.
- OpenStreetMap Overpass infrastructure.
- WRI Global Power Plant Database.
- OpenAQ / CPCB surface monitors (other gases).
- ECOSTRESS.
- PNGRB city-gas (CGD) and pipeline (NGPL) registers.

**Gases in the app**
- CH₄, NO₂, SO₂, CO, HCHO, O₃ and the aerosol index.
- Only methane has a supervised model. The others use a "usual level" statistical detector (robust seasonal z-score), because no labels exist for them.

**Labels**
- Positive: a plume point inside the square that month.
- Negative (v2): an EMIT scene covered the square centre, with no plume.
- Negative (v4): at least 50% EMIT area coverage, and no plume next door or in the month before or after.
- Unknown: excluded, never negative.

**Labelled dataset**
- 16,178 cell-months: 245 positives in 59 squares, 15,933 negatives.
- 55,832 unlabelled cell-months excluded.
- 4 regions hold 64% of the positives (Assam, Ahmedabad, Mumbai, Delhi).

**Split (forward in time)**

| Set | Months | Cell-months | Positives |
|---|---|---:|---:|
| Train | 2024-01 → 2025-03 | 10,835 | 111 |
| Validation | 2025-04 → 06 | 2,460 | 48 |
| Test | 2025-07 → 12 | 2,883 | 86 |
| External | 2026-01 → 10 | 6,513 | 134 |

The external set has 134 positives in 56 cells, 21 of them in cells never positive in development; it also has 6,379 verified negatives and 24,493 unknowns excluded.

**Validation methods**
- Spatial block cross-validation: 2° blocks, 5 folds × 3 seeds.
- Leave one region out: 5 macro-regions.
- Forward in time: train 2024, test 2025-H1.
- Independent 2026 test, read once after freezing.
- Paired cell bootstrap: 1,000 resamples for the 95% intervals.

**Active model: XGBoost v2.0.1**
- 15 features; Platt-calibrated; threshold 0.0546 (maximum F1 on validation).
- Positives up-weighted (about 1:97).
- TreeSHAP explanations for every finding.
- Isolation Forest v1.0.0 kept as an unsupervised backup with 10 features.

**Results, 2025-H2 test**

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

**Results, 2026 test**

| Metric | Active v2.0.1 | v4 candidate |
|---|---:|---:|
| Accuracy | 0.751 | — |
| Precision | 0.036 | — |
| Recall | 0.433 | — |
| F1 | 0.067 | — |
| ROC-AUC | 0.613 [0.552–0.672] | 0.623 |
| PR-AUC | 0.043 | 0.044 |
| Balanced accuracy | 0.596 | — |
| MCC | 0.063 | — |

- Active-model confusion matrix: TN 4,836 · FP 1,543 · FN 76 · TP 58.
- Paired PR-AUC difference (v4 − v2.0.1): [−0.018, +0.016].

**Other diagnostics**
- Spatial CV of the v2.0.1 configuration: ROC-AUC 0.550 ± 0.124; average precision 0.019 ± 0.007.
- Location-only diagnostic: ROC-AUC 0.924 (2025) and 0.927 (2026).
- Always-negative accuracy: 97.9% (2026) and 97.0% (2025).
- Best precision at any threshold on 2026: about 6%.

**Improvements in v4 (8 Dec 2026)**
- Calibration error on 2026: 0.035 → 0.009.
- Requiring measured extra methane: false positives 1,543 → 454, recall 43% → 12%.
- Operating modes: high-confidence (threshold 0.062) and high-sensitivity (threshold 0.015, recall 88.8%, precision 2.3%).
- Model promotion gate with 8 checks: failed. v2.0.1 stays active; v4.0.0 is registered as experimental.

**Physics of the limit**
- Median 2026 plume: 777 kg/h; only 27% exceed 1 t/h.
- Median extra methane at a plume square: 2.3 ppb, against a measuring error of 1.9 ppb.
- Missed plumes had a median of 6.5 clear readings that month; found plumes had 19.

**Plume panel example (Gujarat, 8 Dec 2025 – 8 Dec 2026)**
- 86 plumes at 34 sites; 19 sites seen more than once.
- Largest about 2.9 t/h, from a landfill 3.2 km from Sarkhej, Ahmedabad (15 Mar 2026).
- EMIT photographed 99% of the state.

**Engineering**
- 249/249 backend tests (8 Dec 2026).
- 423/423 browser checks, 15 suites (27 Nov 2026).
- 18/18 restart checks.
- Feature calculations 8–26× faster with identical output.
- 3D map 21 → 38 fps (plume) and 54 fps (whole area) after switching MSAA to FXAA on the integrated GPU.
- Earlier RTX 3050 profiling: 14.4 → 47.6 fps (slowest 1%) and 16 → 144 fps (empty frames).

## PART F — Visuals to use

**Existing template images:** reuse the template's screenshots where the content is unchanged (architecture video, Odisha swath, report pages, restart sequence).

**New screenshots to capture from the running app**, cropped to the replaced image's aspect ratio:
1. The Gujarat investigation with the "Methane plumes photographed in this area" panel open.
2. The finding card showing Methane vs normal, Extra methane, Temperature and Humidity.
3. The map legend in plain English.
4. "Observed cell" view with the plume column, cyan wind arrow and labels.
5. The Help — Words explained page.
6. The investigation result with the four screening outcomes.

**Figures from `docs/ml_v4/figures/`:**
- `pr_roc_external_2026.png`
- `pr_roc_holdout_2025h2_v2_labels.png`
- `confusion_external_2026.png`
- `calibration_external_2026.png`
- `model_comparison_cv.png`
- `feature_ablation_cv.png`
- `feature_importance_external_2026.png`
- `threshold_sweep_active_v2_0_1.png`

Place each figure in an existing picture placeholder so that its animation is inherited.

**Charts:** where the template has a native chart (the key-finding bars), edit the chart's data. Do not replace it with an image, so the bar-grow animation keeps working.

**Diagram motif:** keep the template's numbered teal circles and its process tracks. Add no new icon styles.

## PART G — Final checks before delivering

1. Every number on the slides matches Part E exactly, and no old number remains. In particular:
   - the old label "rules verify-v6" becomes "evidence rules verify-v7";
   - the old test counts, 182/183, are replaced by 249/249.
   - Slides cloned from the hidden template slides 10–12 but meant to be visible (slides 11 and 19) are un-hidden: remove `show="0"` from the slide's root element.
2. **Navigation:**
   - every `BACK`, `CONTENTS`, `NEXT` and `I–V` link works;
   - every contents row jumps to the right act;
   - every hidden drill-down opens from slide 13 and returns with `◂ RETURN`.
3. **Motion:**
   - every animation plays in slideshow mode in the original order;
   - the videos autoplay and loop where they did before;
   - the morph between slides 3 and 4 still works (keep the "CH4" object name identical on both).
4. **Text:** no text overflows, no placeholder text is left except the presenter-name line, and every slide has speaker notes.
5. **Output:**
   - save as `presentation/GasGuard_AI_Full_Project.pptx`;
   - export a PDF preview;
   - write a short change log listing, slide by slide, which template slide each one was cloned from.
