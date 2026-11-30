"""Real provider ingestion.

Raw downloads are stored under backend/data/external/raw/<provider>/ and
processed extracts under backend/data/external/processed/<provider>/. No
synthetic rows are created here: every stored observation comes from a
provider response and is labelled with its dataset, retrieval time and quality.
"""
from __future__ import annotations

import csv
import io
import json
import math
import time
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import requests

from . import config
from .providers import (
    now_ist,
    register_ingestion,
    store_observations,
)

IST = timezone(timedelta(hours=5, minutes=30))
CMR = "https://cmr.earthdata.nasa.gov/search"
INDIA_BBOX = (68.0, 6.0, 98.0, 38.0)
GEO_PATH = Path(__file__).resolve().parents[1] / "data/geo/india_states.geojson"

S5P_BANDS = [
    "CH4_column_volume_mixing_ratio_dry_air_bias_corrected",
    "CH4_column_volume_mixing_ratio_dry_air",
    "CH4_column_volume_mixing_ratio_dry_air_uncertainty",
    "aerosol_optical_depth",
    "aerosol_height",
    "qa_value",
]

NASA_COLLECTIONS = {
    "plume": "EMITL2BCH4PLM",
    "enhancement": "EMITL2BCH4ENH",
}


class ProviderError(RuntimeError):
    pass


def _raw_dir(provider: str) -> Path:
    path = config.RAW_DIR / provider
    path.mkdir(parents=True, exist_ok=True)
    return path


def _processed_dir(provider: str) -> Path:
    path = config.PROCESSED_DIR / provider
    path.mkdir(parents=True, exist_ok=True)
    return path


def _months(start: str, end: str) -> list[str]:
    start_date = datetime.strptime(start[:7], "%Y-%m").date()
    end_date = datetime.strptime(end[:7], "%Y-%m").date()
    months = []
    cursor = start_date
    while cursor <= end_date:
        months.append(cursor.strftime("%Y-%m"))
        cursor = date(cursor.year + (1 if cursor.month == 12 else 0), 1 if cursor.month == 12 else cursor.month + 1, 1)
    return months


def _next_month(period: str) -> str:
    year, month = map(int, period.split("-"))
    return date(year + (1 if month == 12 else 0), 1 if month == 12 else month + 1, 1).isoformat()


# ---------------------------------------------------------------------------
# Sentinel-5P TROPOMI methane through Google Earth Engine
# ---------------------------------------------------------------------------

def _earth_engine():
    import ee

    try:
        ee.Initialize(project=config.GEE_PROJECT)
    except Exception as exc:  # noqa: BLE001
        if config.GEE_CREDENTIALS:
            credentials = ee.ServiceAccountCredentials(None, config.GEE_CREDENTIALS)
            ee.Initialize(credentials, project=config.GEE_PROJECT)
        else:
            raise ProviderError(f"Earth Engine authentication failed: {type(exc).__name__}") from exc
    return ee


def verify_earth_engine() -> dict:
    try:
        ee = _earth_engine()
        probe = ee.Image.constant(1).reduceRegion(ee.Reducer.first(), ee.Geometry.Point([78, 21]), 1000).getInfo()
        collection = ee.ImageCollection(config.S5P_DATASET).filterDate("2024-01-01", "2024-02-01")
        count = int(collection.size().getInfo())
        return {"ok": probe is not None, "project": config.GEE_PROJECT, "s5p_images_2024_01": count}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "project": config.GEE_PROJECT, "error": f"{type(exc).__name__}: {str(exc)[:240]}"}


def _india_region(ee):
    with GEO_PATH.open("r", encoding="utf-8") as fh:
        features = json.load(fh)["features"]
    return ee.FeatureCollection(features).geometry()


def _download(url: str, target: Path, attempts: int = 3) -> bytes:
    last_error: Exception | None = None
    for attempt in range(attempts):
        try:
            response = requests.get(url, timeout=300)
            response.raise_for_status()
            target.write_bytes(response.content)
            return response.content
        except Exception as exc:  # noqa: BLE001
            last_error = exc
            time.sleep(2 ** attempt)
    raise ProviderError(f"Download failed after {attempts} attempts: {type(last_error).__name__}") from last_error


def _s5p_month(ee, region, period: str) -> tuple[bytes, dict]:
    start = f"{period}-01"
    end = _next_month(period)
    collection = ee.ImageCollection(config.S5P_DATASET).filterDate(start, end).filterBounds(region)
    size = int(collection.size().getInfo())
    if size == 0:
        raise ProviderError(f"No Sentinel-5P images for {period}")
    first = collection.first()
    available = set(first.bandNames().getInfo())
    bands = [b for b in S5P_BANDS if b in available]
    if not bands:
        raise ProviderError("The Sentinel-5P collection does not expose the expected CH4 bands.")
    image = collection.select(bands).median()
    sample = image.sample(region=region, scale=27750, geometries=True, tileScale=4)
    try:
        url = sample.getDownloadURL(filetype="CSV")
    except Exception as exc:  # noqa: BLE001
        raise ProviderError(f"Earth Engine export URL failed for {period}: {type(exc).__name__}") from exc
    content = _download(url, _raw_dir("sentinel5p") / f"s5p_ch4_{period}.csv")
    return content, {"images": size, "bands": bands}


def _s5p_frame(content: bytes, period: str) -> tuple[list[dict], dict]:
    import pandas as pd

    frame = pd.read_csv(io.BytesIO(content))
    geo_column = ".geo" if ".geo" in frame.columns else None
    if geo_column is None and not {"longitude", "latitude"}.issubset(frame.columns):
        raise ProviderError("Sentinel-5P export has no point geometry columns.")
    columns = {c.lower(): c for c in frame.columns}
    value_col = columns.get(S5P_BANDS[0].lower()) or columns.get(S5P_BANDS[1].lower())
    raw_col = columns.get(S5P_BANDS[1].lower())
    unc_col = columns.get(S5P_BANDS[2].lower())
    aod_col = columns.get("aerosol_optical_depth")
    height_col = columns.get("aerosol_height")
    qa_col = columns.get("qa_value")

    observations = []
    skipped = 0
    for _, row in frame.iterrows():
        try:
            if geo_column:
                point = json.loads(row[geo_column])
                lon, lat = float(point["coordinates"][0]), float(point["coordinates"][1])
            else:
                lon, lat = float(row[columns["longitude"]]), float(row[columns["latitude"]])
        except (TypeError, ValueError, KeyError, json.JSONDecodeError):
            skipped += 1
            continue
        value = row.get(value_col) if value_col else None
        value = None if value is None or (isinstance(value, float) and math.isnan(value)) else float(value)
        if value is None or not (1000 <= value <= 4000):
            skipped += 1
            continue
        uncertainty = row.get(unc_col) if unc_col else None
        aod = row.get(aod_col) if aod_col else None
        height = row.get(height_col) if height_col else None
        qa = row.get(qa_col) if qa_col else None
        qa_value = None
        try:
            qa_value = float(qa) if qa is not None and not (isinstance(qa, float) and math.isnan(qa)) else None
        except (TypeError, ValueError):
            qa_value = None
        unc_value = None
        try:
            unc_value = float(uncertainty) if uncertainty is not None and not (isinstance(uncertainty, float) and math.isnan(uncertainty)) else None
        except (TypeError, ValueError):
            unc_value = None
        aod_value = None
        try:
            aod_value = float(aod) if aod is not None and not (isinstance(aod, float) and math.isnan(aod)) else None
        except (TypeError, ValueError):
            aod_value = None
        height_value = None
        try:
            height_value = float(height) if height is not None and not (isinstance(height, float) and math.isnan(height)) else None
        except (TypeError, ValueError):
            height_value = None
        limited = (qa_value is not None and qa_value < 0.5) or (unc_value is not None and unc_value > 20) or (aod_value is not None and aod_value > 0.3)
        observations.append({
            "period": period,
            "observation_date": f"{period}-15",
            "lat": round(lat, 5),
            "lon": round(lon, 5),
            "grid_cell": f"{round(lat * 4) / 4:.2f}:{round(lon * 4) / 4:.2f}",
            "value": round(value, 3),
            "unit": "ppb",
            "uncertainty": round(unc_value, 3) if unc_value is not None else None,
            "aerosol_optical_depth": round(aod_value, 4) if aod_value is not None else None,
            "aerosol_height": round(height_value, 2) if height_value is not None else None,
            "quality": (
                f"monthly median composite; uncertainty={unc_value if unc_value is not None else 'n/a'} ppb; "
                f"aerosol_optical_depth={aod_value if aod_value is not None else 'n/a'}; native TROPOMI footprint"
            ),
            "quality_flag": "limited" if limited else "good",
            "spatial_resolution_km": 27.75,
            "external_id": f"s5p:{period}:{round(lat, 5)}:{round(lon, 5)}",
        })
    return observations, {"rows_in_csv": int(len(frame)), "skipped": skipped}


def ingest_sentinel5p(start: str = "2024-01", end: str = "2025-12", pause_seconds: float = 1.5) -> dict:
    started = now_ist()
    raw_dir = _raw_dir("sentinel5p")
    processed_dir = _processed_dir("sentinel5p")
    months = _months(start, end)
    fetched = stored = 0
    failed: list[str] = []
    details = []
    error_message = None
    try:
        ee = _earth_engine()
        region = _india_region(ee)
        for period in months:
            try:
                content, meta = _s5p_month(ee, region, period)
                observations, stats = _s5p_frame(content, period)
                if observations:
                    import pandas as pd

                    processed_path = processed_dir / f"s5p_ch4_{period}.csv"
                    pd.DataFrame(observations).to_csv(processed_path, index=False)
                    stored += store_observations(
                        "earth_engine", "satellite_methane", config.S5P_DATASET, "methane",
                        observations,
                    )
                fetched += stats["rows_in_csv"]
                details.append({"period": period, **meta, **stats, "stored": len(observations)})
                time.sleep(pause_seconds)
            except Exception as exc:  # noqa: BLE001
                failed.append(f"{period}: {type(exc).__name__}: {str(exc)[:160]}")
        status = "completed" if not failed else ("partial" if details else "failed")
        if failed:
            error_message = "; ".join(failed[:4])
        register_ingestion("earth_engine", status, started, now_ist(), config.S5P_DATASET, start, end,
                           fetched, stored, error_message, str(raw_dir))
        return {
            "provider": "earth_engine",
            "status": status,
            "months": len(months),
            "months_ok": len(details),
            "records_fetched": fetched,
            "records_stored": stored,
            "failed": failed,
            "details": details,
            "raw_dir": str(raw_dir),
        }
    except Exception as exc:  # noqa: BLE001
        register_ingestion("earth_engine", "failed", started, now_ist(), config.S5P_DATASET, start, end,
                           0, 0, f"{type(exc).__name__}: {str(exc)[:300]}", str(raw_dir))
        raise ProviderError(f"Sentinel-5P ingestion failed: {type(exc).__name__}: {str(exc)[:300]}") from exc


# ---------------------------------------------------------------------------
# Carbon Mapper plume catalogue
# ---------------------------------------------------------------------------

def verify_carbon_mapper() -> dict:
    try:
        response = requests.get(
            f"{config.CARBON_MAPPER_API_BASE}/catalog/plume-csv",
            params=[("limit", 1), ("plume_gas", "CH4"), ("bbox", 68), ("bbox", 6), ("bbox", 98), ("bbox", 38)],
            timeout=60,
        )
        return {"ok": response.ok, "status_code": response.status_code, "auth": "public read API"}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": f"{type(exc).__name__}: {str(exc)[:200]}"}


def ingest_carbon_mapper(start: str = "2024-01-01", end: str = "2025-12-31") -> dict:
    started = now_ist()
    raw_dir = _raw_dir("carbon_mapper")
    processed_dir = _processed_dir("carbon_mapper")
    rows: list[dict] = []
    fetched = 0
    offset = 0
    page_size = 2000
    try:
        while True:
            params = [
                ("limit", page_size),
                ("offset", offset),
                ("plume_gas", "CH4"),
                ("bbox", INDIA_BBOX[0]), ("bbox", INDIA_BBOX[1]),
                ("bbox", INDIA_BBOX[2]), ("bbox", INDIA_BBOX[3]),
                ("datetime", f"{start}T00:00:00Z/{end}T23:59:59Z"),
            ]
            response = requests.get(f"{config.CARBON_MAPPER_API_BASE}/catalog/plume-csv", params=params, timeout=180)
            response.raise_for_status()
            batch = list(csv.DictReader(io.StringIO(response.text)))
            fetched += len(batch)
            rows.extend(batch)
            if len(batch) < page_size:
                break
            offset += page_size
            if offset > 20000:
                break
        import pandas as pd

        raw_path = raw_dir / f"cm_ch4_plumes_{start[:10]}_{end[:10]}.csv"
        pd.DataFrame(rows).to_csv(raw_path, index=False)
        observations = []
        for row in rows:
            try:
                lat = float(row["plume_latitude"])
                lon = float(row["plume_longitude"])
                observed = row["datetime"][:10]
            except (KeyError, TypeError, ValueError):
                continue
            emission = row.get("emission_auto") or None
            uncertainty = row.get("emission_uncertainty_auto") or None
            try:
                emission = float(emission) if emission not in (None, "") else None
            except ValueError:
                emission = None
            try:
                uncertainty = float(uncertainty) if uncertainty not in (None, "") else None
            except ValueError:
                uncertainty = None
            observations.append({
                "period": observed[:7],
                "observation_date": observed,
                "lat": round(lat, 5),
                "lon": round(lon, 5),
                "grid_cell": None,
                "value": emission,
                "unit": "kg/h" if emission is not None else None,
                "uncertainty": uncertainty,
                "aerosol_optical_depth": None,
                "aerosol_height": None,
                "quality": f"Carbon Mapper plume · {row.get('emission_cmf_type') or 'n/a'} · {row.get('platform') or ''} · gsd={row.get('gsd') or 'n/a'} m",
                "quality_flag": "good" if emission is not None else "limited",
                "spatial_resolution_km": round(float(row["gsd"]) * 0.001, 3) if row.get("gsd") else None,
                "state": row.get("region") or None,
                "external_id": row.get("plume_id"),
                "raw": row,
            })
        stored = store_observations("carbon_mapper", "carbon_mapper", "Carbon Mapper plume catalogue", "methane", observations)
        processed_path = processed_dir / f"cm_ch4_plumes_{start[:10]}_{end[:10]}.csv"
        pd.DataFrame(observations).to_csv(processed_path, index=False)
        register_ingestion("carbon_mapper", "completed", started, now_ist(), "Carbon Mapper plume catalogue",
                           start, end, fetched, stored, None, str(raw_path))
        return {
            "provider": "carbon_mapper",
            "status": "completed",
            "records_fetched": fetched,
            "records_stored": stored,
            "plumes_with_emission": sum(1 for o in observations if o["value"] is not None),
            "raw_path": str(raw_path),
        }
    except Exception as exc:  # noqa: BLE001
        register_ingestion("carbon_mapper", "failed", started, now_ist(), "Carbon Mapper plume catalogue",
                           start, end, fetched, 0, f"{type(exc).__name__}: {str(exc)[:300]}", None)
        raise ProviderError(f"Carbon Mapper ingestion failed: {type(exc).__name__}: {str(exc)[:300]}") from exc


# ---------------------------------------------------------------------------
# CAMS greenhouse gas inversion (model context, not observations)
# ---------------------------------------------------------------------------

def _extract_netcdf(path: Path) -> Path:
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as archive:
            members = [m for m in archive.namelist() if m.lower().endswith(".nc")]
            if not members:
                raise ProviderError("CAMS download contained no NetCDF member.")
            target = path.with_suffix(".extracted.nc")
            with archive.open(members[0]) as src, target.open("wb") as dst:
                dst.write(src.read())
            return target
    return path


def ingest_cams(start: str = "2024-01", end: str = "2025-12") -> dict:
    from .config import cams_credentials

    started = now_ist()
    credentials = cams_credentials()
    if not credentials:
        register_ingestion("cams", "failed", started, now_ist(), config.CAMS_DATASET, start, end,
                           0, 0, "No CDS API key configured.", None)
        raise ProviderError("No CAMS API key is configured.")
    url, key = credentials
    raw_dir = _raw_dir("cams")
    processed_dir = _processed_dir("cams")
    months = _months(start, end)
    fetched = stored = 0
    details = []
    failed: list[str] = []
    try:
        import cdsapi
        import xarray as xr

        client = cdsapi.Client(url=url, key=key, quiet=True, verify=True)
        for period in months:
            year, month = period.split("-")
            target = raw_dir / f"cams_ch4_first_guess_{period}.nc"
            try:
                if not target.exists():
                    client.retrieve(config.CAMS_DATASET, {
                        "variable": "methane",
                        "quantity": "mean_column",
                        "input_observations": "first_guess",
                        "time_aggregation": "instantaneous",
                        "version": "latest",
                        "year": [year],
                        "month": [month],
                        "area": [38, 68, 6, 98],
                        "data_format": "netcdf",
                    }, str(target))
                nc_path = _extract_netcdf(target)
                with xr.open_dataset(nc_path, engine="netcdf4") as dataset:
                    variable = "CH4" if "CH4" in dataset.data_vars else next(iter(dataset.data_vars))
                    values = dataset[variable]
                    units = str(values.attrs.get("units", "")).strip()
                    # CAMS stores column mixing ratios in mol/mol with units
                    # "1e-9". That numeric scale is already ppb-equivalent, so
                    # the raw value must not be multiplied by 1e9.
                    scale = 1.0
                    mean = values.mean(dim="time", skipna=True)
                    frame = mean.to_dataframe(name="value").reset_index()
                observations = []
                for _, row in frame.iterrows():
                    value = row["value"]
                    if value is None or (isinstance(value, float) and math.isnan(value)):
                        continue
                    lat, lon = float(row["latitude"]), float(row["longitude"])
                    observations.append({
                        "period": period,
                        "observation_date": f"{period}-15",
                        "lat": round(lat, 4),
                        "lon": round(lon, 4),
                        "grid_cell": f"{lat:.2f}:{lon:.2f}",
                        "value": round(float(value) * scale, 3),
                        "unit": "ppb",
                        "uncertainty": None,
                        "aerosol_optical_depth": None,
                        "aerosol_height": None,
                        "quality": f"CAMS first-guess model field, not an observation; monthly mean of {values.sizes.get('time', 0)} time steps",
                        "quality_flag": "limited",
                        "spatial_resolution_km": 100.0,
                        "external_id": f"cams:{period}:{lat:.2f}:{lon:.2f}",
                    })
                fetched += len(observations)
                if observations:
                    import pandas as pd

                    stored += store_observations("cams", "cams_context", config.CAMS_DATASET, "methane", observations)
                    pd.DataFrame(observations).to_csv(processed_dir / f"cams_ch4_{period}.csv", index=False)
                details.append({"period": period, "cells": len(observations)})
            except Exception as exc:  # noqa: BLE001
                failed.append(f"{period}: {type(exc).__name__}: {str(exc)[:160]}")
        status = "completed" if not failed else ("partial" if details else "failed")
        register_ingestion("cams", status, started, now_ist(), config.CAMS_DATASET, start, end,
                           fetched, stored, "; ".join(failed[:4]) or None, str(raw_dir))
        return {
            "provider": "cams",
            "status": status,
            "months": len(months),
            "months_ok": len(details),
            "records_stored": stored,
            "failed": failed,
            "raw_dir": str(raw_dir),
            "note": "CAMS first-guess fields are model input, not independent methane observations.",
        }
    except Exception as exc:  # noqa: BLE001
        register_ingestion("cams", "failed", started, now_ist(), config.CAMS_DATASET, start, end,
                           0, 0, f"{type(exc).__name__}: {str(exc)[:300]}", str(raw_dir))
        raise ProviderError(f"CAMS ingestion failed: {type(exc).__name__}: {str(exc)[:300]}") from exc


# ---------------------------------------------------------------------------
# NASA Earthdata metadata and granule access
# ---------------------------------------------------------------------------

def _protected_emit_link() -> str | None:
    response = requests.get(
        f"{CMR}/granules.json",
        params={
            "short_name": "EMITL2BCH4ENH",
            "page_size": 1,
            "temporal": "2024-01-01T00:00:00Z,2025-12-31T23:59:59Z",
        },
        timeout=60,
    )
    response.raise_for_status()
    for entry in response.json()["feed"].get("entry", []):
        for link in entry.get("links", []):
            href = link.get("href") or ""
            if href.startswith("https://data.lpdaac.earthdatacloud.nasa.gov/lp-prod-protected/") and href.endswith(".tif"):
                return href
    return None


def verify_nasa_token() -> dict:
    """Check the token against an EDL-protected granule.

    The URS /api/users/tokens endpoint only accepts session or basic auth and
    returns 401 for every bearer token, so it cannot validate a token.
    """
    token = config.nasa_token()
    if not token:
        return {"ok": False, "reason": "No NASA Earthdata token configured."}
    try:
        target = _protected_emit_link()
        if not target:
            return {"ok": False, "reason": "CMR returned no protected EMIT granule to test."}
        response = requests.get(
            target,
            headers={"Authorization": f"Bearer {token}", "Range": "bytes=0-1"},
            timeout=90,
        )
        if response.status_code in (200, 206):
            return {"ok": True, "auth": "earthdata bearer token", "check": "protected EMIT granule"}
        if response.status_code in (401, 403):
            return {"ok": False, "status_code": response.status_code, "reason": "NASA rejected the stored token."}
        return {"ok": False, "status_code": response.status_code, "reason": "Unexpected response from NASA data endpoint."}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "reason": f"{type(exc).__name__}: {str(exc)[:200]}"}


def _cmr_collection(short_name: str) -> dict:
    response = requests.get(f"{CMR}/collections.json", params={"short_name": short_name, "page_size": 20}, timeout=90)
    response.raise_for_status()
    entries = response.json()["feed"].get("entry", [])
    if not entries:
        raise ProviderError(f"NASA CMR returned no collection for {short_name}.")
    return sorted(entries, key=lambda e: str(e.get("version_id", "")))[-1]


def ingest_nasa_metadata(start: str = "2024-01-01", end: str = "2025-12-31") -> dict:
    started = now_ist()
    raw_dir = _raw_dir("nasa_earthdata")
    token_state = verify_nasa_token()
    collections: dict[str, Any] = {}
    try:
        for key, short_name in NASA_COLLECTIONS.items():
            entry = _cmr_collection(short_name)
            concept_id = entry["id"]
            response = requests.get(
                f"{CMR}/granules.json",
                params={
                    "collection_concept_id": concept_id,
                    "bounding_box": "68,6,98,38",
                    "temporal": f"{start}T00:00:00Z,{end}T23:59:59Z",
                    "page_size": 1,
                },
                timeout=180,
            )
            response.raise_for_status()
            count = int(response.headers.get("CMR-Hits", 0))
            sample = response.json()["feed"].get("entry", [])
            collections[key] = {
                "short_name": short_name,
                "concept_id": concept_id,
                "title": entry.get("title"),
                "version": entry.get("version_id"),
                "india_granules": count,
                "sample_granule": sample[0].get("title") if sample else None,
            }
        metadata = {
            "retrieved_at": now_ist(),
            "period": [start, end],
            "bbox": INDIA_BBOX,
            "token": token_state,
            "collections": collections,
            "download_status": "blocked" if not token_state.get("ok") else "token accepted; plume metadata downloaded; enhancement rasters not downloaded",
        }
        raw_path = raw_dir / f"emit_metadata_{start[:10]}_{end[:10]}.json"
        raw_path.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
        status = "partial" if not token_state.get("ok") else "completed"
        message = None if token_state.get("ok") else "NASA token rejected; metadata only, no EMIT granules retrieved."
        register_ingestion("nasa_earthdata", status, started, now_ist(), "EMIT L2B CH4 products",
                           start, end, sum(c["india_granules"] for c in collections.values()), 0, message, str(raw_path))
        return {"provider": "nasa_earthdata", "status": status, "token": token_state, **collections,
                "raw_path": str(raw_path), "note": "Collection metadata indexed here; plume observations are stored by the plume ingestion step."}
    except Exception as exc:  # noqa: BLE001
        register_ingestion("nasa_earthdata", "failed", started, now_ist(), "EMIT L2B CH4 products",
                           start, end, 0, 0, f"{type(exc).__name__}: {str(exc)[:300]}", None)
        raise ProviderError(f"NASA metadata retrieval failed: {type(exc).__name__}: {str(exc)[:300]}") from exc


def _india_context() -> tuple[Any, list[tuple[str | None, Any]]]:
    from shapely.geometry import shape
    from shapely.ops import unary_union
    from shapely.validation import make_valid

    features = json.loads(GEO_PATH.read_text(encoding="utf-8"))["features"]
    states = [(f["properties"].get("state"), make_valid(shape(f["geometry"]))) for f in features]
    return unary_union([geometry for _, geometry in states]), states


def _number(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _nasa_plume_observations(start: str, end: str, raw_dir: Path) -> tuple[list[dict], dict]:
    token = config.nasa_token()
    if not token:
        raise ProviderError("No NASA Earthdata token configured.")
    response = requests.get(
        f"{CMR}/granules.json",
        params={
            "short_name": NASA_COLLECTIONS["plume"],
            "page_size": 100,
            "bounding_box": "68,6,98,38",
            "temporal": f"{start}T00:00:00Z,{end}T23:59:59Z",
        },
        timeout=180,
    )
    response.raise_for_status()
    entries = response.json()["feed"].get("entry", [])
    import shapely

    india, states = _india_context()
    observations: list[dict] = []
    metadata_files: list[str] = []
    features_total = 0
    skipped_outside = 0
    for entry in entries:
        meta_url = next(
            (link.get("href") for link in entry.get("links", [])
             if "lp-prod-protected" in (link.get("href") or "")
             and "META" in (link.get("href") or "")
             and (link.get("href") or "").endswith(".json")),
            None,
        )
        if not meta_url:
            continue
        meta_path = raw_dir / meta_url.rsplit("/", 1)[-1]
        if not meta_path.exists():
            download = requests.get(meta_url, headers={"Authorization": f"Bearer {token}"}, timeout=120)
            download.raise_for_status()
            meta_path.write_bytes(download.content)
        metadata_files.append(str(meta_path))
        payload = json.loads(meta_path.read_text(encoding="utf-8"))
        for feature in payload.get("features", []):
            features_total += 1
            props = feature.get("properties") or {}
            lat = _number(props.get("Latitude of max concentration"))
            lon = _number(props.get("Longitude of max concentration"))
            if lat is None or lon is None:
                continue
            if not bool(shapely.contains_xy(india, lon, lat)):
                skipped_outside += 1
                continue
            observed_at = str(props.get("UTC Time Observed") or "")
            observed_date = observed_at[:10]
            if len(observed_date) != 10:
                continue
            concentration = _number(props.get("Max Plume Concentration (ppm m)"))
            rate = _number(props.get("Emissions Rate Estimate (kg/hr)"))
            rate_unc = _number(props.get("Emissions Rate Estimate Uncertainty (kg/hr)"))
            wind = _number(props.get("Wind Speed (m/s)"))
            quality = ["EMIT L2B V002 plume complex", "60 m"]
            if concentration is not None:
                quality.append(f"max {concentration:g} ppm m")
            if rate is not None:
                quality.append(f"emission estimate {rate:g} kg/h" + (f" ± {rate_unc:g}" if rate_unc is not None else ""))
            else:
                quality.append("emission-rate estimate not supplied")
            if wind is not None:
                quality.append(f"wind {wind:g} m/s")
            plume_id = str(props.get("Plume ID") or f"{entry.get('title')}:{lat:.5f}:{lon:.5f}")
            observations.append({
                "period": observed_date[:7],
                "observation_date": observed_date,
                "lat": lat,
                "lon": lon,
                "value": concentration,
                "unit": "ppm m" if concentration is not None else None,
                "quality": " · ".join(quality),
                "quality_flag": "good",
                "spatial_resolution_km": 0.06,
                "state": next((name for name, geometry in states if name and shapely.contains_xy(geometry, lon, lat)), None),
                "external_id": f"{entry.get('title')}:{plume_id}",
                "raw": {
                    "granule": entry.get("title"),
                    "properties": props,
                    "geometry": feature.get("geometry"),
                    "metadata_file": meta_path.name,
                },
            })
    return observations, {
        "granules": len(entries),
        "metadata_files": metadata_files,
        "features_total": features_total,
        "skipped_outside_india": skipped_outside,
    }


def ingest_nasa_plumes(start: str = "2024-01-01", end: str = "2025-12-31") -> dict:
    started = now_ist()
    raw_dir = _raw_dir("nasa_earthdata")
    token_state = verify_nasa_token()
    if not token_state.get("ok"):
        register_ingestion("nasa_earthdata", "partial", started, now_ist(), "EMIT L2B CH4 plume complexes",
                           start, end, 0, 0, "NASA token rejected; no EMIT plume records retrieved.", None)
        return {"provider": "nasa_earthdata", "status": "blocked", "token": token_state,
                "observations": 0, "note": "No EMIT plume records were written."}
    try:
        observations, meta = _nasa_plume_observations(start, end, raw_dir)
        written = store_observations("nasa_earthdata", "nasa_emit", NASA_COLLECTIONS["plume"],
                                     "methane", observations)
        processed_dir = config.PROCESSED_DIR / "nasa_earthdata"
        processed_dir.mkdir(parents=True, exist_ok=True)
        processed_path = processed_dir / f"emit_plumes_{start[:10]}_{end[:10]}.json"
        processed_path.write_text(json.dumps(observations, indent=2), encoding="utf-8")
        register_ingestion("nasa_earthdata", "completed", started, now_ist(), "EMIT L2B CH4 plume complexes",
                           start, end, len(observations), written, None, str(processed_path))
        return {
            "provider": "nasa_earthdata",
            "status": "completed",
            "token": token_state,
            "plume_granules": meta["granules"],
            "metadata_files": len(meta["metadata_files"]),
            "plumes_total": meta["features_total"],
            "plumes_inside_india": len(observations),
            "skipped_outside_india": meta["skipped_outside_india"],
            "observations_written": written,
            "processed_path": str(processed_path),
            "note": "Targeted EMIT plume complexes stored as separate evidence. They are not Sentinel-5P training data or labels.",
        }
    except Exception as exc:  # noqa: BLE001
        register_ingestion("nasa_earthdata", "failed", started, now_ist(), "EMIT L2B CH4 plume complexes",
                           start, end, 0, 0, f"{type(exc).__name__}: {str(exc)[:300]}", None)
        raise ProviderError(f"NASA plume retrieval failed: {type(exc).__name__}: {str(exc)[:300]}") from exc


def ingest_nasa_emit(start: str = "2024-01-01", end: str = "2025-12-31") -> dict:
    metadata = ingest_nasa_metadata(start, end)
    plumes = ingest_nasa_plumes(start, end)
    return {"provider": "nasa_earthdata", "metadata": metadata, "plumes": plumes}


def verify_provider(code: str) -> dict:
    if code == "earth_engine":
        return verify_earth_engine()
    if code == "carbon_mapper":
        return verify_carbon_mapper()
    if code == "nasa_earthdata":
        return verify_nasa_token()
    if code == "cams":
        from .config import cams_credentials

        return {"ok": cams_credentials() is not None, "auth": "CDS API key configured" if cams_credentials() else "missing"}
    if code == "methanesat":
        return {"ok": False, "status": "pending", "reason": "Data access application not approved."}
    if code == "pngrb":
        from .db import connect, scalar

        conn = connect()
        n = scalar(conn, "SELECT COUNT(*) FROM ga") or 0
        conn.close()
        return {"ok": n > 0, "ga_records": n}
    return {"ok": False, "reason": "Unknown provider."}
