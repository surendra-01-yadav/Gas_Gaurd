# Implementation progress — scientific validation phase (started 2026-11-19)

Resume from this file rather than repeating completed work.

## Phase status

| Phase | Status | Notes |
|---|---|---|
| 0 Discovery | done | See the findings below |
| 1 Cross-source independence | in progress | |
| 2 Verification sensitivity | pending | |
| 3 Surface-monitor validation | pending | |
| 4 ECOSTRESS stages | pending | |
| 5 Evidence integration (UI, PDF) | pending | |
| 6 Safeguard audit | pending | |
| 7 3D plume disclaimer | pending | |
| 8 Tests / regression | pending | |
| 9 Docs | pending | |

## Discovery findings (Phase 0)

### Stored ground-truth records (`ground_truth_observation`)

| Source | Records |
|---|---:|
| carbon_mapper | 1,207 (1,088 Tanager + 119 EMIT-derived, `instrument='emi'`, provider NASA-JPL EMIT) |
| nasa_emit_plm | 16 |
| openaq | 2,155 |
| cpcb | 2,162 |
| ecostress | 2,000 (CMR granule metadata only) |

### EMIT appears in two sources
- **Same acquisition:** each EMIT CH4PLM record has a Carbon Mapper EMIT-derived plume with the **identical scene timestamp** (EMIT title `…_YYYYMMDDTHHMMSS_…` ↔ Carbon Mapper `emiYYYYMMDDtHHMMSS…`), typically 1–2 km apart.
- **Not duplicates:** some pairs share an orbit pass but come from different scenes 100–300 km apart.
- **One acquisition, several plumes:** some scenes contain several plumes (A/B/C).

### Verification v5 (`verification.assess_finding`)
- **Plume matching:**
  - Plumes are matched at ≤ 20 km and ≤ 30 days.
  - Connector records and the finding's live `nearby_plumes` (also Carbon Mapper) are concatenated, so the displayed count can include the same plume twice.
  - Classification uses a boolean, so the count did not change the class.
- **Surface monitors:**
  - Elevated means ≥ 1.5× the median of all Indian stations for the same gas and unit.
  - An elevated reading sets `independent=True`.
  - The CPCB unit is undocumented; the OpenAQ CO "ppb" values are implausible (0–4).
- **ECOSTRESS** is discovery only. Landsat surface temperature (Earth Engine) is the thermal context shown.

## Modified files
(updated per phase)

## Test results
(updated per phase)

## Blockers
- `MAPILLARY_TOKEN` is not configured (street imagery; not part of this phase).

## Next action
Implement `backend/app/provenance.py`: provenance derivation, cross-source match decisions and acquisition groups.
