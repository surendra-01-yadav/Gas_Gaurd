# Verification-v6: evidence independence and threshold sensitivity (2026-11-19, measured)

**Reproduce:**

```
cd backend
python -m app.sensitivity            # live findings
python -m app.sensitivity --archive  # archive findings
```

Results: `backend/data/verification_sensitivity.json`.

## 1. What changed from verify-v5 to verify-v6

| Aspect | v5 | v6 | Why |
|---|---|---|---|
| Independent plume evidence | Records within 20 km / 30 days counted. The live Carbon Mapper lookup and stored records were concatenated, so the same plume could be listed twice | Counted per **independent acquisition** (`provenance.py`, rules `xsrc-v1`). The same stored record reached twice counts once. Cross-source duplicates and several plumes in one scene count once | The same EMIT scene is republished by Carbon Mapper (119 of 1,207 Carbon Mapper records are EMIT-derived) |
| Surface monitors | ≥ 1.5× the national median for the same unit label → supporting **and independent** | Validated units, converted to µg/m³, **regional** baseline (≥ 5 stations within 300 km, else national ≥ 10). Elevated (≥ 1.5×) → supporting **context only**, never independent. OpenAQ and CPCB are one family | See section 4 |
| ECOSTRESS | Not used | Neutral context item, only from processed, screened pixels | Section 5 |
| Thresholds | 20 km, 30 days, 1.5× | **Unchanged** | Section 3 |

## 2. Cross-source deduplication (stored data, rules xsrc-v1)

**Records examined:** 1,223 CH₄ plume records: 1,207 Carbon Mapper (1,088 Tanager, 119 EMIT-derived) and 16 NASA EMIT CH4PLM.

**Pair decisions:**

| Decision | Pairs |
|---|---:|
| CONFIRMED_DUPLICATE (same acquisition, ≤ 5 km or inside plume bounds) | 9 (all EMIT ↔ Carbon Mapper EMIT, 0.6–3.4 km, identical scene time) |
| PROBABLE_DUPLICATE (same acquisition, 5–25 km) | 2 (5.5 km, 7.6 km) |
| SAME_ACQUISITION_DISTINCT_PLUME | 2,276 (mostly plumes A/B/C of one Tanager scene) |
| UNCERTAIN (same instrument, adjacent scenes ≤ 120 s, ≤ 25 km) | 143 (counted once, flagged) |
| INDEPENDENT_ACQUISITIONS (≤ 5 km, ≤ 30 days, different overpass or instrument) | 993 |

**Result:** 1,223 records correspond to **476 independent acquisitions**.

**Decisions on records sharing an orbit pass:**
- Same orbit pass but different scenes (11 s and 120 km apart; 47 s and 290 km apart): **not** duplicates.
- A 2×2 ambiguous scene (2024-02-24) is resolved one-to-one by distance.

**Data handling:** original observations are never modified or deleted (tested). Decisions, reasons and confidence are stored in `gt_crosssource_match`, provenance in `gt_observation_provenance`, and groups in `gt_acquisition_group`. A rebuild runs after every plume-connector run and is idempotent.

## 3. Spatial and temporal threshold sensitivity

**Method:**
- The actual `assess_finding` is re-run for every threshold pair.
- Chance association is estimated with two null models:
  - **spatial null:** the finding moved 150 km east;
  - **temporal null:** the same place ±365 days.

### 3a. Live methane findings (120 unique cell × overpass, Oct–Nov 2026)

**Baseline (20 km / 30 days):** 0 matched. Baseline classes: insufficient data 30, likely false positive 3, possible emission 7, unverified anomaly 80.

| km \ days | 7 | 14 | 30 | 45 | 60 |
|---|---|---|---|---|---|
| 5–15 | 0 | 0 | 0 | 0–1 | 0–1 |
| 20 | 0 | 0 | **0** | 2 (null 0.8 %) | 2 |
| 25 | 0 | 0 | 0 | 3 (1 class change) | 3 (1) |
| 30 | 0 | 0 | 1 (4 records → 2 acquisitions) | 4 (1 change) | 5 (2 changes; 13 records → 8 acquisitions) |

The only class changes are UNVERIFIED_ANOMALY → POSSIBLE_EMISSION, and only at ≥ 25 km and ≥ 45 days.

**Caveat:** the stored plume catalogue ends on 2026-10-18, while these findings are from November 2026. Catalogue latency, not the thresholds, dominates this set.

### 3b. Archive methane findings (88 unique cell × month, 2024–2025, overlapping the catalogue)

| Window | Match rate | Records → acquisitions | Spatial null | Temporal null |
|---|---|---|---|---|
| 10 km / 30 d | 1.1 % | 2 → 1 | 0.0 % | 1.1 % |
| **20 km / 30 d (current)** | **1.1 %** | **3 → 1** | **1.1 %** | **3.4 %** |
| 20 km / 60 d | 2.3 % | 4 → 2 | 1.1 % | 4.5 % |
| 25 km / 45 d | 3.4 % | 9 → 4 | 2.3 % | 5.7 % |
| 30 km / 60 d | 3.4 % | 9 → 4 | 5.7 % | 6.8 % |

### 3c. Decision
**Keep 20 km / 30 days.**
1. **Widening adds chance matches.** Widening raises the null (chance) match rates faster than the real match rate: at 30 km / 60 d both null rates exceed the observed rate, which means a high false-association risk.
2. **The current window is not diagnostic either.** Even at 20 km / 30 d the observed rate (1.1 %) equals the spatial null and is below the temporal null. A coincident plume is therefore weak, non-diagnostic support: it shows a persistent emitter nearby rather than confirming this overpass. This is why a plume never confirms, and why v6 requires good quality, persistence and spatial support as well.
3. **Narrowing to 10 km is not justified.** It gives the same single match with a lower null, but there is too little data (one match) to justify it, and plume-origin vs 27.75 km cell-centre offsets of 10–15 km are physically plausible.
4. **Deduplication is necessary at every window.** At the current window the one archive match is 3 records but one acquisition.

## 4. Surface monitors (OpenAQ, CPCB), stored readings 2026-11-15 → 2026-11-18

| Check | Result |
|---|---|
| Pollutant compatibility | Only NO₂, SO₂, CO and O₃. CH₄, HCHO and aerosol index → INCOMPATIBLE_MEASUREMENT (no conversion to methane, ever) |
| OpenAQ CO labelled "ppb" | 555 readings, median 0.61, max 4.18. Implausible for ambient CO (typically hundreds of ppb) → **INVALID_OR_UNKNOWN_UNIT** |
| CPCB (all gases) | Feed units undocumented (values look like sub-index numbers, e.g. CO median 38) → **INVALID_OR_UNKNOWN_UNIT** |
| OpenAQ NO₂ / SO₂ (ppb), O₃ / NO₂ (µg/m³; stored with a mangled µ/³, recovered) | Plausible → validated and converted at 25 °C, 1 atm: NO₂ 1 ppb = 1.8816 µg/m³; SO₂ 2.6203; O₃ 1.9631; CO 1 ppm = 1,145.6 µg/m³ |
| OpenAQ and CPCB co-located stations | One family. Merging at ≤ 0.5 km is implemented and tested; with CPCB units rejected, no merge occurred in the stored window |
| **1.5× threshold base rate** | **26–30 %** of all validated stations exceed 1.5× their regional baseline (NO₂ 25.9 %, SO₂ 27.0 %, O₃ 27.3 %); against the national median 28–30 %. A non-specific indicator |
| Seasonal baseline | Not available: stored station history covers days, not seasons |
| Averaging | Station readings from the last 3 days of the window vs a 30-day satellite column median: temporally compatible only approximately |

**Decision:**
- The 1.5× ratio is kept as a descriptive threshold.
- An elevated station is **context**: it never makes a finding "independently corroborated".
- The other validation classifications are reported as missing or insufficient evidence, not as negative evidence.

## 5. ECOSTRESS

See `docs/GROUND_TRUTH_INTEGRATION.md`, the ECOSTRESS section.

The stages are recorded separately: discovered → downloaded → validated → pixels processed → valid observation. Only the last is reported as a thermal measurement, and never as methane evidence.

## 6. Contradictory and missing evidence

- Contradicting items (artefact indicators) are kept in the evidence list with `effect: contradicts`; they are never dropped.
- Missing items (no coincident plume, no station, granule not processed, unit invalid) have `effect: missing`. The class is INSUFFICIENT_DATA when observation quality fails; otherwise the absence is stated as "not evidence of absence".
