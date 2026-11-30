# Ground-truth and independent-reference integration

Implemented in `backend/app/ground_truth.py`. Every connector follows the same pipeline:
1. retrieve, with 3 attempts and exponential back-off;
2. validate (an ID is present; the location is within India);
3. normalise;
4. de-duplicate on `UNIQUE(source, source_id)`;
5. store in `ground_truth_observation`, with the raw record and retrieval time;
6. write a run record to `ground_truth_run` (window, fetched, inserted, duplicates, rejected, attempts, error);
7. report coverage through `GET /api/ground-truth/status`.

Runs are incremental: each run resumes from the newest stored record, with a 1-day overlap whose duplicates are ignored. A connector without its credential returns **CREDENTIAL_REQUIRED** and stores nothing.

## State on 2026-11-17 (actual runs)

| Source | What it is | Access | Records | Coverage |
|---|---|---|---:|---|
| Carbon Mapper | Independent remote measurement: CH₄ plumes from EMIT, Tanager and AVIRIS, with emission estimates | Public catalogue API | **1,207** | 2024-01-23 → **2026-10-18**, 301 locations |
| NASA EMIT CH4PLM v002 | Independent remote measurement: plume complexes (CMR metadata) | Public CMR | **16** | 2024-01-25 → 2026-10-17 |
| OpenAQ v3 | Surface monitors (NO₂, SO₂, CO, O₃) | `OPENAQ_API_KEY` (configured 2026-11-18) | **2,155** | 2026-11-15 → 2026-11-18, about 540 stations per gas |
| CPCB via data.gov.in | Surface monitors, real-time AQI feed | `DATA_GOV_IN_API_KEY` (configured) | **2,162** | Snapshot 2026-11-18 07:30 UTC, about 540 stations per gas; 1,863 feed rows were other pollutants (PM2.5/PM10/NH₃, skipped as out of scope) |
| ECOSTRESS L2T LSTE v002 | Thermal context, discovery only | Public CMR search; download needs an Earthdata token | 2,000 granule records | 2026-11-07 → 2026-11-14 (newest page) |

The first EMIT run failed with a transient SSL error after 3 attempts; it was recorded as FAILED and the re-run completed.

## How the data is used — and not used

- **Carbon Mapper and EMIT plumes** feed methane verification (`verification-v4`): a plume within 20 km and 30 days of the overpass counts as an *independent measurement*, and can contribute to "high-confidence suspected". They are **never** a confirmation of a pipeline leak.
- **Surface monitors**, once keys are added, measure surface concentration. They are not columns, not emissions and not leak evidence.
- **Confirmation** comes only from authoritative records in `emission_confirmation` (inspection, operator, incident or ground-measurement records with a reference). There are currently **none**.
- **Licences:**
  - Carbon Mapper: per its data policy, with attribution.
  - NASA: open data.
  - CPCB: Government Open Data Licence – India.
  - OpenAQ: per original provider.

## To enable the blocked sources

Add the keys to `backend/.env`, which is never committed:

```
OPENAQ_API_KEY=...          # https://explore.openaq.org/register
DATA_GOV_IN_API_KEY=...     # https://data.gov.in (My Account -> API key)
NASA_EARTHDATA_TOKEN=...    # https://urs.earthdata.nasa.gov (for ECOSTRESS pixels)
MAPILLARY_TOKEN=...         # https://www.mapillary.com/dashboard/developers (street imagery)
```

Then run `POST /api/ground-truth/openaq/run` or `POST /api/ground-truth/cpcb/run`.


## Surface monitors: real behaviour observed on 2026-11-18

**OpenAQ**
- The `/v3/parameters/{id}/latest` endpoint **ignores the country filter**, so the connector pages each NO₂/SO₂/CO/O₃ parameter (all unit variants) and keeps only readings inside India from the last 3 days.
- OpenAQ's CO values labelled "ppb" range from 0 to 4.2, which is implausible for ppb. Upstream unit labels are therefore not trusted.

**CPCB (data.gov.in resource `3b01bcb8…`)**
- This is the **real-time AQI feed**. Per-record units are not documented, so values are labelled "as published".
- The portal intermittently returns HTTP 502 or times out. The connector retries, and a failure is recorded as FAILED.

**How the data is used**
- Station values are only ever compared **like with like**: the same gas, the same unit or source, and the same time window. In verification, a station within 20 km whose mean is at least 1.5× the median of all Indian stations is "elevated".
- **OpenAQ and CPCB are not independent of each other.** OpenAQ republishes CPCB data for India, so they count as one evidence family.
- Station readings are *independent measurements of surface concentration*. They can support "high-confidence suspected", but never confirm a leak or an emission source.

**Network note**
- During one run, `oauth2.googleapis.com` presented a self-signed certificate. Some software on this machine (antivirus, VPN or proxy) intercepts HTTPS intermittently.
- Certificate verification was **not** disabled. The run was retried and succeeded.

## Street-level imagery (Mapillary) — credential status (2026-11-19)

- **Integration:** complete. `GET /api/context/street` (backend proxy; the token is never sent to the browser) feeds the `StreetView` viewer in:
  - the evidence panel;
  - the live map's View controls;
  - the archive 3D view.
- **Status:** **BLOCKED on a credential.** `MAPILLARY_TOKEN` is not set in `backend/.env`, so the API returns `available: false, configured: false`, and the UI says so and suggests the Photoreal / 3D-buildings view. No imagery is substituted.
- **To enable:**
  1. Create a free client token at https://www.mapillary.com/dashboard/developers.
  2. Add `MAPILLARY_TOKEN=...` to `backend/.env`.
  3. Restart the API.

  Coverage in India varies by location; a location without imagery shows "no Mapillary imagery within N km".
- **Licence:** CC BY-SA 4.0, attribution shown with every image. Photographs are context on their capture date and cannot show methane.
