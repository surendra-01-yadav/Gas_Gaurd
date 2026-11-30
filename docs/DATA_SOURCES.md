# Data sources

| Source | Used for | Access | Licence | Independence from Sentinel-5P |
|---|---|---|---|---|
| Sentinel-5P TROPOMI OFFL L3: CH₄, NO₂, SO₂, CO, HCHO, O₃, AER_AI (Earth Engine) | Historical archive and baselines | Earth Engine service credentials (server only) | Copernicus, free and open | — (primary data) |
| Sentinel-5P TROPOMI NRTI L3 (Earth Engine) | Live investigations, non-methane; about 3 h latency | Earth Engine | Copernicus | — |
| Sentinel-5P OFFL CH₄ (Earth Engine) | Live methane; there is no near-real-time CH₄ product, so latency is 2–6 days | Earth Engine | Copernicus | — |
| Carbon Mapper plume catalogue | Methane labels (2024–25); verification ground truth (to 2026-10) | Public API | Carbon Mapper data policy | Independent instruments |
| NASA EMIT CH4ENH / CH4PLM v002 (CMR) | Negative coverage and plume labels; verification | Public CMR | NASA open data | Independent instrument |
| SRON weekly plumes and CAMS hotspots | Methane reference benchmark (Phase 3) | Public downloads | Per provider | **Not independent** (TROPOMI-derived) |
| OMI/TOMS total ozone v4 (Earth Engine) | O₃ measurement validation | Earth Engine | NASA | Independent instrument |
| MODIS MOD08_M3 AOD (Earth Engine) | Aerosol-index association | Earth Engine | NASA | Independent instrument, different quantity |
| FIRMS MODIS active fires (Earth Engine) | Validation enrichment; verification context | Earth Engine | NASA | Independent sensor (context) |
| WRI Global Power Plant Database v1.3 | NO₂/SO₂ spatial consistency; context | Earth Engine | CC BY 4.0 | Independent static inventory |
| ERA5-Land (Earth Engine) | Methane model wind and weather features | Earth Engine | Copernicus | Modelled |
| Open-Meteo | Wind and cloud at the overpass hour (live) | Public API | CC BY 4.0 | Modelled |
| METAR (aviationweather.gov) | Station wind | Public API | Public domain | Measured, at a point |
| Landsat 8/9 C2 L2 surface temperature (Earth Engine) | Measured thermal context | Earth Engine | Public domain | Independent instrument (context only) |
| ECOSTRESS L2T LSTE (CMR) | Thermal context: discovery only | Public CMR; download needs an Earthdata token | NASA | Independent instrument |
| OpenStreetMap (Overpass) | Infrastructure context, often unavailable | Public API | ODbL | Context |
| GeoNames cities1000 + admin2 | 7,241 towns and districts | Public dump | CC BY 4.0 | — |
| PNGRB / CGD records | Gas-infrastructure context | Stored | Public records | Context |
| OpenAQ v3, CPCB (data.gov.in) | Surface monitors | **Keys required (not configured)** | Per provider / GODL-India | Independent; surface ≠ column |
| Mapillary | Street imagery | **Token required (not configured)** | CC BY-SA 4.0 | Context |

**Rule:** different products derived from the same TROPOMI observations are never counted as independent validation.

## Freshness checkpoint (verified 2026-11-27 from the database, not from earlier documents)

| Source | Newest observation | Last retrieved | Notes |
|---|---|---|---|
| Sentinel-5P TROPOMI CH₄ (OFFL L3), live | 2026-11-23 08:02:55 UTC | 2026-11-27 05:32 UTC | Newest overpass actually ingested by a live investigation (310 investigations) |
| Sentinel-5P archive (Pipeline A) | 2025-12-15 (monthly) | 2026-11-10 | 72,405 cell-months, 2024-01 → 2025-12; never replaced by live data |
| Carbon Mapper (India) | 2026-10-18 06:04 UTC | 2026-11-17 | 1,207 plume records |
| NASA EMIT plumes (India) | 2024-10-17 | 2026-11-17 | 16 records; no newer India plume in the catalogue |
| ECOSTRESS (discovery) | 2026-11-14 | 2026-11-17 | Granule metadata, 2,000 |
| OpenAQ / CPCB surface monitors | 2026-11-18 07:30 UTC | 2026-11-18 | Snapshots; shown with their real age, never as live |
| CAMS inversion (context) | 2025-12 (monthly) | 2026-11-10 | |
| PNGRB NGPL register / CGD progress | 2026-08 report | — | Tabular; source document and page per row |

**Earlier checkpoints:**
- Sentinel-5P: 2026-11-08 (this checkpoint: 2026-11-23).
- Carbon Mapper: 2026-10-13 (this checkpoint: 2026-10-18).
- EMIT: 2024-10-17 (unchanged).

**Database:** `external_observation` 96,278 rows (0 rows flagged demo). Integrity check `ok`, with a backup in `qa-backups/db-2026-11-27/`.
