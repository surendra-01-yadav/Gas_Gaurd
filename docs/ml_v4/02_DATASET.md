# Phase 2 — Improved dataset (methane v4)

**Code:** `backend/app/ml_v4_data.py`.

**Provenance files:** `backend/data/processed/supervised/v4/*.provenance.json`.

**What stays untouched:**
- `plume-ds-fa8c817322e1.csv`: its SHA-256 is recorded and checked by `tests/test_methane_v4.py`;
- its 2025-H2 test split;
- the application database.

## 1. Source availability (checked 2026-12-07)

| Source | Available here? | Used as | Notes |
|---|---|---|---|
| TROPOMI Sentinel-5P L3 CH₄ (GEE `COPERNICUS/S5P/OFFL/L3_CH4`) | Yes, 2024-01 → 2026-10 | Features | The v4 export reproduces the stored values (median difference 0.0003 ppb). It adds the retrieval count and solar zenith angle. |
| Carbon Mapper catalogue | Yes. 2024–25 in `external_observation`; 2026 (377 India plumes up to 2026-10-18) in `ground_truth_observation` | Positives | Every 2026 India plume is from Tanager. |
| NASA EMIT L2B CH4PLM | Yes (CMR metadata): 2024–25 file plus a new 2026 file | Positives | |
| NASA EMIT L2B CH4ENH scene footprints | Yes (CMR): 13,469 granules for 2024–25 (3,017 more than the 2026-11-12 file), 3,165 for 2026 | Negatives and coverage fraction | |
| AVIRIS-NG | **No.** No India acquisitions in 2024–26 are exposed through an integrated catalogue; Carbon Mapper republishes AVIRIS-3 only outside India. | — | |
| GHGSat | **No.** Commercial; no access is configured. | — | |
| Tanager | Through the Carbon Mapper catalogue only | Positives | Raw scenes and coverage footprints are not public. **This is the root of the observation-selection bias.** |
| ERA5-Land daily aggregates (GEE) | Yes, through 2026-10 | Features | The v4 fetch reproduces the v2 cache exactly (maximum difference 0.0); dew point and a 12-month pressure mean were added. |

## 2. Three label categories

| Label | Rule |
|---|---|
| **1 — verified positive** | A catalogued plume point lies inside the 0.25° cell box that month. The plume IDs and sources are stored in each row. |
| **0 — verified negative under adequate observation** | EMIT CH4ENH scenes cover **at least 50% of the cell box** that month, and no plume is catalogued in the cell, in its 8 neighbours that month, or in the same cell the month before or after. |
| **−1 — unknown** | Everything else: no EMIT observation, partial coverage, or a plume next door or in an adjacent month. **Never converted into a negative.** |

**Observing population:** every positive carries a `positive_in_emit_survey` flag. The flag is false for targeted Tanager acquisitions in cells EMIT did not observe that month.

## 3. What changed in the development data (2024-01 → 2025-12, same 16,178 rows)

| | v2 labels | v4 labels |
|---|---:|---:|
| Positives | 245 | 245 (unchanged; none removed or flipped) |
| Negatives | 15,933 | 15,231 |
| Unknown (was negative) | — | **702** (partial EMIT coverage, or a plume nearby or in an adjacent month) |
| Positives outside the EMIT survey | 124 (old coverage file) | 101 (current CMR coverage) |

By split, the v4 negatives and unknowns are:

| Split | Negatives | Unknown |
|---|---:|---:|
| Train | 10,308 | 416 |
| Validation | 2,265 | 147 |
| Test (2025-H2) | 2,658 | 139 |

The test rows themselves are identical to the original file; the test asserts this.

## 4. New external validation set — 2026 (independent)

| | |
|---|---:|
| Period | 2026-01 → 2026-10 |
| S5P cell-months | 31,006 |
| **Labelled** | **6,513** |
| Positives | **134** in 56 cells (Tanager 121, EMIT 8, both 5) |
| Verified negatives | 6,379 |
| Unknown, excluded | 24,493 (21,736 not observed by EMIT; 2,757 partly observed or contaminated) |
| Positives in cells never positive in development | 21 |
| Positives inside the EMIT survey | 54 of 134 |
| Missing values | ≤ 0.74% for every feature |

**Physical scale:**
- The catalogued 2026 plumes have a median emission rate of **777 kg/h**; only 27% exceed 1 t/h.
- At the 28 km monthly scale, the median local enhancement in a positive cell is **2.3 ppb**, against a median retrieval uncertainty of **1.9 ppb**.

This is the core limit on what any model can learn here.

## 5. Duplicate and leakage checks

| Check | Result |
|---|---|
| Duplicate cell-months (development and 2026) | 0 and 0 |
| Overlap in time between development and 2026 | None |
| Feature missingness predictive of the label | **Found and fixed:** `hist12_deviation_ppb` first needed ≥ 6 prior months, so it was missing for all of 2024-H1 (the low-prevalence period). Missingness alone ranked plumes at ROC-AUC 0.62, a time proxy. With ≥ 1 prior month, every feature's missing-indicator AUC is 0.494–0.506. The study now refuses to run if any feature exceeds ±0.05 (`missingness_audit`). |
| Location proxies | None. Surface pressure is still excluded; the pressure *anomaly* removes each point's own mean. |
| Coordinates-only diagnostic | ROC-AUC **0.93** on 2026 and 0.94 on 2025-H2. **The labels still mostly encode where high-resolution imagers were tasked.** |

## 6. Observation-selection bias: remaining limitation

Tanager acquisitions are targeted, and their scene footprints are not published. A Tanager no-plume scene therefore can never become a negative, so every negative comes from the EMIT survey. 80 of the 134 positives in 2026 lie outside it.

The `v4_survey_matched` policy removes these positives from training. It did not improve spatial CV (stage 1 of the study). The bias can only be fixed with Tanager coverage metadata, or a survey instrument with published negatives, at higher volume.
