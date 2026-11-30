# Can supervised models be trained for NO₂, SO₂, CO, HCHO, O₃ or the aerosol index?

Assessment date: 2026-11-13.

**Conclusion: not yet.** For each of the six pollutants, no labelled event dataset exists that is:
- independent of Sentinel-5P;
- time-resolved;
- spatially matched to the 27.75 km cells;
- available for India through a source GasGuard can access.

The statistical robust-seasonal-baseline detector therefore stays the registered method. Each registry entry says "supervised training: NOT JUSTIFIED". Methane is the only exception: Carbon Mapper and NASA EMIT plume detections are independent, timestamped, point-located labels (see `docs/SUPERVISED_ML.md`).

## What a defensible label would need
1. **Independence:** it must not be derived from TROPOMI. Otherwise the model learns to reproduce its own input. This is why the SRON/CAMS methane plumes are used only as a benchmark.
2. **An event, with a time:** a static inventory says where a source is, not when a column should be anomalous.
3. **Real negatives:** a missing observation is not a negative.
4. **Enough positives in India:** enough to hold out data by both region and time.

## Candidate sources and why each fails today

| Candidate | Pollutants | Independent? | Time-resolved event? | Accessible here? | Verdict |
|---|---|---|---|---|---|
| FIRMS active fires (MODIS/VIIRS) | CO, HCHO, aerosol, NO₂ | yes | yes (daily) | yes | **Not used as labels.** A fire is a *cause*, not a measured pollution event, so "fire present" is a different target. Using FIRMS for training would also remove the only independent check used in validation. It stays a validation reference. |
| WRI Global Power Plant Database | NO₂, SO₂ | yes | no (static, c. 2019–2021) | yes | **Not usable:** there are no event times. It is used as a spatial-consistency reference. |
| CPCB / OpenAQ ground monitors | NO₂, SO₂, CO, O₃ | yes | yes (hourly) | **no:** API keys not configured | **Blocked.** They also measure surface concentration, not the column. Labels would need a defined exceedance event plus a column–surface transfer, which is a research project in itself. |
| OMI / TOMS ozone (Aura) | O₃ | yes | yes | yes | **Not usable as labels:** it is a co-measurement, not an event. It is used for measurement agreement. |
| MODIS AOD | aerosol | yes | yes | yes | **Not usable as labels:** it is a different quantity, not an event. It is used for association. |
| Volcanic SO₂ event catalogues (GVP) | SO₂ | yes | yes | yes | **Too few:** India has a single active volcano (Barren Island), with negligible events in 2019–2026. |
| Dust-storm or stubble-burning bulletins (IMD, state boards) | aerosol, CO | yes | partly | no machine-readable catalogue | **Blocked:** there is no structured, georeferenced archive. |

## What would change the verdict
- **CPCB/OpenAQ access** (an API key in `backend/.env`), combined with a pre-registered event definition, for example "station daily mean above the national standard on ≥ 2 consecutive days" for NO₂/SO₂/CO.
  - This would make a supervised "surface-exceedance from column" model testable with spatial and temporal holdouts.
  - It would still not be an emission-source detector.
- **A curated, georeferenced catalogue of industrial incidents or plant outages** with dates. This would allow labelling of NO₂/SO₂ events at point sources.

Until one of these exists, adding a supervised model would mean inventing labels. The project's integrity rules forbid that.
