# Scientific validation of the non-methane pollutant pipelines

Generated 2026-11-13 from stored results:
- `backend/data/validation/*.json`
- `qa-logs/finish.log`
- `qa-logs/instability*.json`
- `qa-logs/processor_versions.json`

Methane is validated separately by the Phase 3 reference benchmark (`docs/PHASE3_REFERENCE_DATA.md`). Those references are TROPOMI-derived and **not independent**.

## 1. What is being validated

There are no labelled pollution-event datasets for India for these six products, so nothing here is an accuracy, precision or recall figure. Two separate questions are tested:

- **Measurement checks:** does the retrieved field agree with an independent instrument or inventory? This checks the data and units, not the detector.
- **Detector checks:** do the cell-months the detector flags coincide with an independent signal more often than unflagged cell-months in the same month?
  - The statistic is a Mantel-Haenszel odds ratio stratified by month.
  - The 95% CI comes from a grid-cell cluster bootstrap (400 resamples).
  - Fewer than 30 flags, or a CI that includes 1, is **inconclusive**.

The status shown in the app combines the two. A pollutant is never called "validated". At best its detector is "consistent with independent evidence".

**Holdout:** the active method's own test period, 2025-01 → 2026-10, about 100,000 cell-months per pollutant. Only cells with ≥ 3 baseline years are included.

**Matching:**
- Each 27.75 km analysis cell is matched with the same calendar month of each reference:
  - FIRMS: fire-pixel-days summed over the 0.25° cell at 1 km.
  - OMI and MODIS: mean over the cell box, from their native 1° grids.
- GPPD coal capacity is summed over the cell and its 8 neighbours (about 40 km).

## 2. References and independence

| Reference | Product | Independence |
|---|---|---|
| OMI total ozone | `TOMS/MERGED_V4` (Aura OMI), daily to monthly mean | independent instrument, same quantity |
| MODIS AOD | `MODIS/061/MOD08_M3` (Terra), monthly | independent instrument, **different** quantity (all aerosol vs the absorbing index) |
| Active fires | `FIRMS` (MODIS Terra/Aqua thermal), confidence ≥ 50 | independent sensor; a *cause* of some anomalies, not a measurement of the gas |
| Power plants | `WRI/GPPD/power_plants` v1.3: 246 Indian coal plants, 188,116 MW | independent **static** inventory (c. 2019–2021); cannot date events |

**Not available:**
- CPCB / OpenAQ ground monitors: API keys are not configured, and they measure surface concentration, not the column.
- Independent NO₂, SO₂, HCHO and CO column products: none in the configured Earth Engine catalogue.

## 3. Results (active methods)

| Pollutant | Method | Check | Kind | n | Result | Verdict |
|---|---|---|---|---|---|---|
| NO₂ | v1.1.0 | FIRMS fires | detector | 101,569 cell-months, 407 flagged | OR 2.78 [2.20, 3.58] | consistent |
| NO₂ | v1.1.0 | Column near ≥ 1,000 MW coal vs none | measurement | 4,651 cells | median ratio 1.48, Mann-Whitney p 3e-149, ρ 0.44 | consistent |
| NO₂ | v1.1.0 | Flags near ≥ 1,000 MW coal | detector | 407 flagged | OR 1.58 [1.13, 2.18] | consistent |
| SO₂ | v1.1.0 | FIRMS fires | detector | 98,517, 25 flagged | OR 1.65 [0.62, 5.31] | inconclusive (too few flags) |
| SO₂ | v1.1.0 | Column near coal vs none | measurement | 4,641 cells | median ratio 2.47, p 7e-107 | consistent |
| SO₂ | v1.1.0 | Flags near coal | detector | 25 flagged | OR 1.33 [0.26, 2.98] | inconclusive (too few flags) |
| CO | v1.2.0 | FIRMS fires | detector | 102,322, 34 flagged | OR 1.10 [0.45, 2.24] | inconclusive |
| CO | v1.1.0 (superseded) | FIRMS fires | detector | 102,322, 23 flagged | OR 0.71 [0.11, 1.78] | inconclusive |
| HCHO | v1.1.0 | FIRMS fires | detector | 98,530, 147 flagged | OR 1.39 [0.86, 2.09] | inconclusive |
| O₃ | v1.1.0 | OMI total column | measurement | 101,712 cell-months | r 0.956, ρ 0.948, bias +4.96 DU (+1.8%) | consistent |
| O₃ | v1.1.0 | FIRMS fires | detector | 72 flagged | OR 1.45 [0.25, 3.38] | inconclusive |
| Aerosol index | v1.1.0 | MODIS AOD top decile | detector | 92,556, 179 flagged | OR 5.10 [3.56, 7.85] | consistent |
| Aerosol index | v1.1.0 | MODIS AOD monthly correlation | measurement | 92,556 | r 0.008 | inconclusive (different quantities) |
| Aerosol index | v1.1.0 | FIRMS fires | detector | 237 flagged | OR 1.14 [0.52, 1.94] | inconclusive |

**Status per pollutant:**

| Pollutant | Status |
|---|---|
| NO₂ | detector consistent with independent evidence; measurement consistent |
| SO₂ | detector **not validated** (inconclusive); measurement consistent |
| CO | detector **not validated** (inconclusive) |
| HCHO | detector **not validated** (inconclusive) |
| O₃ | detector **not validated** (inconclusive); measurement consistent |
| Aerosol index | detector consistent with independent evidence |

**Interpretation:**
- **NO₂:** the strongest result. Flags are about 2.8× more likely to coincide with fires and about 1.6× more likely near large coal plants. Both are plausible drivers of short-lived NO₂ enhancements.
- **Aerosol index:** flags are about 5× more likely in MODIS high-AOD cell-months.
- **Neither result attributes a source.** They show that flags are not random with respect to independent evidence.
- **O₃:** the retrieval agrees closely with OMI. Total-column ozone is dominated by the stratosphere, so local anomalies are not expected to reflect surface sources.

## 4. SO₂ and CO alert-rate instability

**Observation:**
- SO₂ v1.1.0 was calibrated on 2024 (z\* = 3.5), but its 2025–26 test flagged only 0.025%.
- CO v1.1.0 likewise: z\* = 3.54, test 0.022%.
- At z = 3, both flagged about 1% of cells in 2024.

**Method:** each year was scored against a baseline built from all *other* years (leave-one-year-out, z = 3, ≥ 3 years). Each year also got its India median, median z, overpasses per cell-month and cloud fraction. Earth Engine image metadata gave the processor and algorithm versions.

**SO₂: a retrieval change, not the atmosphere.**
- Leave-one-year-out flag rate: 0.8–1.9% in 2020–2024, but 0.04–0.09% in 2025–2026.
- **The India-wide median halves** (0.11 → 0.05 DU) and the **p90–p10 spread halves** (0.59 → 0.30 DU) between 2024 and 2025.
- Overpasses per cell-month (22–24) and cloud fraction (about 0.12) are unchanged, so this is not a coverage or quality effect.
- Earth Engine metadata shows the OFFL processor moving from **02.06.01 (2024) to 02.07.00 / 02.07.01 (2025)**, and the algorithm from UPAS-SO2-DOAS-5.0.0 to **DOAS_LUT-5.2.0 (2026)**.
- A nationwide halving of SO₂ in one year is not physically plausible for India's coal-dominated emissions. The step coincides with the processor change.
- **Conclusion:** the archive mixes processor generations (Earth Engine's OFFL collection is not homogeneously reprocessed). The post-2025 data are quieter, so a baseline that is mostly pre-2025 **under-flags** today.
- A background-relative correction removes the offset (the median z goes from −0.30 to about 0) but **not the scale change**: 2025 is still at 0.13% versus 0.5–0.9%. A new SO₂ version was therefore **not** registered.
- **Remedy needed:** a homogeneous reprocessed SO₂ record, or at least 3 years under the new processor.

**CO: a genuine nationwide high year (2024), plus background sensitivity.**
- Leave-one-year-out flag rate varies about 200× between years: 0.005% in 2022, 1.0% in 2024.
- In 2024 the median z is +0.38 and 80% of cells are above their baseline. The India median of 37.9 mmol/m² is the highest year, while 2025 (35.9) matches 2022–23.
- The CO processor also changed in 2025 (2.6.0 → 2.8.0, algorithm 1.5 → 1.6), but 2025 values are not unusual, so 2024 itself is the outlier.
- CO is long-lived (weeks to months), so the whole country moves together: a high-background year raises every cell's z.
- **Remedy (registered as CO v1.2.0, `anomaly_basis = background_relative`):** each value is first expressed relative to the India-wide median of its month. In the leave-one-year-out test the median z is then about 0 in every year.
  - Calibration: z\* = 3.0 (the floor), with a calibration-year rate of 0.061%. Test: 0.033% (34 of 102,322).
  - Calibration and test rates now agree in order of magnitude.
  - v1.1.0 is kept, inactive.
- The live pipeline applies the same transform and reports the baseline expected under that day's India-wide median.

**NO₂ (control):** leave-one-year-out rates of 0.02–0.13%, with no step at the processor change. v1.1.0 is kept.

## 5. Limitations still open

- **Alert budgets, not accuracy:** thresholds are alert budgets. No precision or recall can be stated without labelled events (`docs/POLLUTANT_LABEL_ASSESSMENT.md`).
- **Mixed processor versions:** the archive mixes processor versions. SO₂ is the clearest case; the others changed processors too, without a visible step.
- **Static inventory:** GPPD cannot date plant activity, so coal-proximity enrichment is plausibility only.
- **FIRMS is not a validation for every pollutant:** it explains NO₂, HCHO, CO and aerosol anomalies only in fire seasons and regions. A non-significant FIRMS result does not mean the detector is wrong.
- **No ground monitors:** they are unavailable, and column versus surface would need a transfer model.

## 6. Seven-pollutant validation status (2026-11-17)

| Pollutant | Measurement check | Detector check | Status |
|---|---|---|---|
| CH₄ | SRON/CAMS benchmark only (TROPOMI-derived, **not independent**) | Supervised model on the independent 2025-H2 test: ROC-AUC 0.627 [0.572, 0.678]; Carbon Mapper/EMIT plumes used in verification | Model weak / experimental |
| NO₂ | Coal-plant contrast ratio 1.48 (p 3e-149) | FIRMS odds ratio 2.78 [2.20, 3.58]; coal odds ratio 1.58 [1.13, 2.18] | Detector supported by independent evidence |
| SO₂ | Coal-plant contrast ratio 2.47 (p 7e-107) | Inconclusive (25 flags) | Detector not validated; processor discontinuity |
| CO (v1.2) | — (no independent column available) | Inconclusive (34 flags) | Detector not validated |
| HCHO | — | Inconclusive (147 flags; odds ratio 1.39 [0.86, 2.09]) | Detector not validated |
| O₃ | OMI r 0.956, bias +1.8% | Inconclusive (72 flags) | Measurement consistent; detector not validated |
| Aerosol index | MODIS AOD monthly r 0.008 (different quantity) | MODIS high-AOD odds ratio 5.10 [3.56, 7.85] | Detector supported by independent evidence |

**Monitoring (`backend/app/monitoring.py`, report `backend/data/monitoring/drift_*.json`).** These are reports only, and drift is not degradation.

- **Methane live inputs vs development data** (Oct–Nov, seasonally matched, de-duplicated): XCH₄ +11 ppb (PSI 0.60), consistent with global growth. The wind components also shift (PSI 0.7–1.5).
- **Same months of earlier years:**
  - SO₂, O₃ and the aerosol index show major shifts;
  - CO shows a moderate shift;
  - NO₂ and HCHO are stable.
- **New NO₂ processor:** the newest NO₂ NRTI live data comes from **processor 03.00.00**, a new major version. Recalibrate the NO₂ baseline when OFFL data from it accumulates.


## 7. Satellite column vs independent surface monitors (2026-11-18)

**Method**
- The Sentinel-5P NRTI column, averaged over the same days, is compared with the mean of each station, using a 10 km neighbourhood around the station.
- The statistic is a Spearman rank correlation across Indian stations.
- The declared bar is **ρ > 0.3 and p < 0.01**.

| Gas | Source | Station pairs | ρ | p | Verdict |
|---|---|---:|---:|---:|---|
| NO₂ | OpenAQ | 532 | **0.207** | 1.5e-6 | weak but statistically significant positive association (below the 0.3 bar) |
| NO₂ | CPCB | 422 | **0.160** | 0.001 | weak but significant (same family as OpenAQ: not independent of it) |
| SO₂ | OpenAQ | 465 | 0.058 | 0.21 | no significant association |
| CO | OpenAQ | 531 | −0.015 | 0.74 | no significant association |
| CO | CPCB | 447 | −0.115 | 0.015 | no significant association |
| O₃ | OpenAQ | 492 | −0.017 | 0.70 | no significant association (expected: the column is mostly stratospheric) |
| SO₂, O₃ | CPCB | — | — | — | not possible: the newest NRTI data predates the CPCB snapshot |

**Interpretation**
- NO₂ columns and surface NO₂ rank stations in the same direction, weakly. That is plausible: columns integrate the boundary layer and are averaged over 10 km, while stations sample one street-level point.
- SO₂ and CO show no surface association over two days. Possible reasons are noise near the detection limit, a long-lived background, and the unit labels upstream.
- None of these checks change the detector statuses in §6, because they are measurement checks.
