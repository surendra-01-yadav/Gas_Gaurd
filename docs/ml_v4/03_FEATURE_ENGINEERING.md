# Phase 3 — Feature engineering (methane v4)

**Code:** `backend/app/ml_v4_data.py` (`add_v4_features`) and `backend/app/ml_supervised.py` (the v2 features, unchanged).

**Ablation results:** stage 2 of `docs/ml_v4/RESULTS_GENERATED.md` and `figures/feature_ablation_cv.png`.

**Rules for every feature:**
- **Physical reason required.** No feature exists only because it lifted a score.
- **No location or time identity.** No coordinates, cell or block ID, month, year or elevation proxy.
- **Causal.** Each feature uses only data available at the end of the cell-month it describes.

## 1. Existing features (v2.0.1)

| Feature | Physical meaning | Kept in v4? |
|---|---|---|
| `xch4_ppb` | Monthly median TROPOMI XCH₄ (bias-corrected) | Yes |
| `uncertainty_ppb` | Retrieval uncertainty | Yes |
| `aod` | Aerosol optical depth (SWIR interference) | Yes |
| `quality_limited` | Uncertainty above 20 ppb or AOD above 0.3 | **Dropped** — it is 0 in every labelled row (audit A8) |
| `spatial_deviation_ppb` | XCH₄ minus the India-wide median for the same month | Yes |
| `local_enhancement_ppb` | XCH₄ minus the mean of the 8 neighbouring cells | Yes |
| `neighbour_std_ppb`, `neighbour_count` | Local heterogeneity and data density | Yes |
| `temporal_z`, `temporal_delta_ppb` | Anomaly against the previous 3 *available* windows | Yes (see A9 for caveats) |
| `wind_speed_ms`, `wind_u_ms`, `wind_v_ms` | ERA5-Land 10 m wind, monthly mean of daily means | Yes |
| `temperature_2m_k`, `precipitation_m` | ERA5-Land | Yes |
| `surface_pressure_pa` | ERA5-Land | **Still excluded.** It is about 95% elevation, so it is a location proxy. See `pressure_anomaly_pa` below. |
| `aerosol_height_m` | — | **Still excluded.** It is a near-constant a-priori value. |

## 2. New candidate features

| Feature | Definition | Why it might help | Live today? |
|---|---|---|---|
| `n_valid_retrievals` | Count of valid L3 CH₄ pixels in the month at the cell. The L3 product keeps only cloud-screened, quality-filtered retrievals, so this is the observation-density and **cloud-fraction proxy** that is actually available. | Composites built from few retrievals are noisy, and spurious enhancements are more likely. | No |
| `solar_zenith_deg` | Median solar zenith angle of the retrievals | SWIR retrieval quality degrades at high sun angles. | No |
| `relative_humidity_pct` | ERA5-Land 2 m RH, from temperature and dew point (Magnus formula) | Humidity controls wetland and landfill emissions, and water vapour interferes in the SWIR. | No |
| `pressure_anomaly_pa` | ERA5-Land surface pressure minus the same point's mean over the previous 12 months | A synoptic signal. Stagnant high-pressure conditions trap emissions near the source. Removing the point's own mean removes elevation, so this is **not** a location proxy. | No |
| `hist12_deviation_ppb` | XCH₄ minus the cell's mean over the previous 12 monthly composites (at least 6 required; NaN otherwise) | A **historical-baseline deviation** that is less noisy than the 3-window temporal z. It is causal: only earlier months are used. | No |
| `wind_dir_sin`, `wind_dir_cos` | Direction of the monthly-mean wind vector | Plume transport direction relative to the neighbourhood statistics. | Yes |

**Not available:**
- **Cloud fraction as a separate band.** The GEE L3 CH₄ collection has no cloud band; `n_valid_retrievals` is the honest substitute.
- **Humidity profile and boundary-layer height.** ERA5-Land has no boundary-layer height, and the ERA5 single-level daily collection was not added to the pipeline.

## 3. Temporal alignment and leakage

| Feature | Uses data from | Future leakage? |
|---|---|---|
| S5P features | The same calendar month | No — the composite is complete at the end of the month |
| `local_enhancement`, `spatial_deviation` | The same month, other cells | No |
| `temporal_*`, `hist12_deviation_ppb` | Strictly earlier months of the same cell | No |
| `pressure_anomaly_pa` | The same month and the previous 12 months | No |
| ERA5-Land monthly means | The same month (about 5 days latency) | No |

The external 2026 set is built with exactly the same code. The S5P history for 2024-10 → 2025-12 comes from the database, so the temporal features of 2026-01 use the real preceding months.

**Consistency check:** the v4 Earth Engine export reproduces the stored v2 XCH₄ values for 2025-12 with a median difference of 0.0003 ppb (99th percentile 0.0005 ppb) — the same product, grid and composite rule (`ml_v4_data.s5p_consistency_check`).

## 4. Ablation design

The base model is XGBoost in its fixed default configuration, trained on the stage-1 label policy and scored on the common yardstick. Validation is spatially blocked CV (2° blocks, 5 folds, seeds 42 and 7).

**Feature sets tested:**
- `v2_active_15`: the active model's features;
- `v2_clean_14`: the active features without `quality_limited`;
- `all_v4_21`: every feature;
- `methane_only`: concentration, anomalies and neighbourhood;
- `all_minus_<group>`, for each of the 5 groups:

  | Group | Features |
  |---|---|
  | Concentration | `xch4_ppb` |
  | Anomalies | spatial deviation, temporal z/delta, 12-month deviation |
  | Neighbourhood | local enhancement, neighbour std/count |
  | Meteorology | wind, temperature, precipitation, humidity, pressure anomaly |
  | Observation quality | uncertainty, AOD, retrieval count, solar zenith |

- `v2_clean_plus_<f>`: each new feature added on its own.

**Selection rule:**
1. A new feature is **helpful** only if adding it alone raises spatial-CV AP by more than 0.002.
2. The final set is the best of `v2_clean_14`, `v2_clean_14 + helpful`, `all_v4_21` and `methane_only`.
3. Ties within 0.002 go to the set with fewer features.

**Live-pipeline constraint:** a model whose features the live pipeline cannot compute cannot pass the promotion gate (`features_computable_live`). The new S5P and ERA5 features would need additions to `live_providers` before they could serve live investigations.
