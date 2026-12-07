"""Pipeline B provider adapters: fetch the newest genuinely available data.

Every adapter talks to the real external service at request time. Results are
cached with their original retrieval timestamp (never re-stamped), every call
is logged to ``live_provider_request`` and a provider can be blocked through
``GASGUARD_BLOCK_PROVIDERS`` (comma-separated codes) to test outage handling.

Nothing in this module reads or writes the historical training tables except
the CAMS adapter, which reads the stored archive and labels it HISTORICAL.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import os
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

import requests

from . import config
from .db import connect, one, rows

UTC = timezone.utc
IST = timezone(timedelta(hours=5, minutes=30))
USER_AGENT = "GasGuardAI/1.1 (methane research prototype)"
LIVE_MAX_AGE_DAYS = 7          # newest observation at most this old -> LIVE
RECENT_SEARCH_DAYS = 60        # look this far back for the newest S5P overpass
WINDOW_DAYS = 30               # composite window, matching monthly training composites
PRIOR_WINDOWS = 6              # previous windows fetched to build temporal features
S5P_SCALE_M = 27750            # identical to the historical sampling scale
S5P_VALUE_BAND = "CH4_column_volume_mixing_ratio_dry_air_bias_corrected"
S5P_FALLBACK_BAND = "CH4_column_volume_mixing_ratio_dry_air"

_runtime_blocked: set[str] = set()
_ee_lock = threading.Lock()
_ee_module: Any = None


def utc_now() -> datetime:
    return datetime.now(UTC)


def iso(dt: datetime | None) -> str | None:
    return dt.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z") if dt else None


def parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


class ProviderUnavailable(RuntimeError):
    """The provider could not supply data for this request."""


# ---------------------------------------------------------------------------
# Provider catalogue (audited 2026-11-12, see docs/LIVE_INVESTIGATION_ARCHITECTURE.md)
# ---------------------------------------------------------------------------

CATALOG: list[dict] = [
    {
        "code": "s5p_tropomi",
        "name": "Sentinel-5P TROPOMI CH4 (Google Earth Engine)",
        "role": "Primary methane observation",
        "dataset": "COPERNICUS/S5P/OFFL/L3_CH4",
        "api": "Earth Engine Python API, queried per investigation",
        "auth": "Earth Engine OAuth credential (server-side)",
        "coverage": "Global, daily overpass ~13:30 local; gaps under cloud, snow, water and low sun",
        "temporal_resolution": "~1 overpass/day; scored as a 30-day median composite",
        "latency": "~3–5 days (offline OFFL product; no near-real-time CH4 product exists)",
        "spatial_resolution": "native 5.5 × 7 km; scored on the 27.75 km training grid",
        "rate_limits": "Earth Engine concurrent-request quota",
        "licence": "Copernicus Sentinel data, free and open",
        "realtime_class": "delayed_near_real_time",
        "queried_live": True,
        "cache_ttl_s": 6 * 3600,
    },
    {
        "code": "carbon_mapper",
        "name": "Carbon Mapper plume catalogue",
        "role": "Independent high-resolution plume detections",
        "dataset": "Carbon Mapper CH4 plume catalogue (plume-csv)",
        "api": "Public REST API, queried per investigation",
        "auth": "None for public reads",
        "coverage": "Tasked acquisitions only (Tanager / aircraft); not continuous",
        "temporal_resolution": "Irregular, depends on tasking",
        "latency": "Days to weeks after acquisition",
        "spatial_resolution": "~30–60 m",
        "rate_limits": "Not published; requests are cached",
        "licence": "Carbon Mapper data terms (attribution)",
        "realtime_class": "periodic",
        "queried_live": True,
        "cache_ttl_s": 6 * 3600,
    },
    {
        "code": "nasa_emit",
        "name": "NASA EMIT L2B CH4 plume complexes (CMR)",
        "role": "Independent plume detections",
        "dataset": "EMITL2BCH4PLM",
        "api": "NASA CMR search, queried per investigation",
        "auth": "None for search; Earthdata token for granule download",
        "coverage": "ISS orbit, targeted scenes; sparse over India (latest India plume granule found: 2024-10-17)",
        "temporal_resolution": "Irregular",
        "latency": "Weeks to months; not continuous monitoring",
        "spatial_resolution": "60 m",
        "rate_limits": "CMR fair use",
        "licence": "NASA open data",
        "realtime_class": "sparse_delayed",
        "queried_live": True,
        "cache_ttl_s": 24 * 3600,
    },
    {
        "code": "s5p_pollutants",
        "name": "Sentinel-5P TROPOMI NO₂ / SO₂ / CO / HCHO / O₃ / aerosol index (Google Earth Engine)",
        "role": "Newest available observations for the non-methane pollutant pipelines",
        "dataset": "COPERNICUS/S5P/NRTI/L3_* (live) · COPERNICUS/S5P/OFFL/L3_* (historical archive)",
        "api": "Earth Engine Python API",
        "auth": "Earth Engine service credentials (server side only)",
        "coverage": "Global, daily",
        "temporal_resolution": "One overpass per day (~13:30 local time)",
        "latency": "NRTI ~3 hours after sensing; OFFL ~5 days",
        "spatial_resolution": "3.5 × 5.5 km (CO 7 × 5.5 km); analysed on 27.75 km cells",
        "rate_limits": "Earth Engine quota",
        "licence": "Copernicus Sentinel data, free and open",
        "realtime_class": "near_real_time_satellite",
        "queried_live": True,
        "cache_ttl_s": 3600,
    },
    {
        "code": "era5_land",
        "name": "ECMWF ERA5-Land daily aggregates (Google Earth Engine)",
        "role": "Window-mean 10 m wind, 2 m temperature, surface pressure and precipitation: supervised-model features",
        "dataset": "ECMWF/ERA5_LAND/DAILY_AGGR",
        "api": "Earth Engine Python API, sampled at every scored grid cell",
        "auth": "Earth Engine service credentials (server side only)",
        "coverage": "Global land",
        "temporal_resolution": "Daily aggregates of hourly reanalysis",
        "latency": "About 5-7 days behind real time; the newest days of a window can be missing",
        "spatial_resolution": "~11 km",
        "rate_limits": "Earth Engine quota",
        "licence": "Copernicus licence",
        "realtime_class": "delayed_reanalysis",
        "queried_live": True,
        "cache_ttl_s": 21600,
    },
    {
        "code": "open_meteo",
        "name": "Open-Meteo (best-match NWP analysis)",
        "role": "Wind and atmospheric context at the overpass hour",
        "dataset": "Open-Meteo forecast / archive API",
        "api": "Public REST API, queried per finding",
        "auth": "None",
        "coverage": "Global",
        "temporal_resolution": "Hourly",
        "latency": "Analysis hours available within ~1 hour; archive (ERA5) ~5 days",
        "spatial_resolution": "~2–11 km model grid",
        "rate_limits": "10,000 calls/day free tier",
        "licence": "CC BY 4.0 (non-commercial free tier)",
        "realtime_class": "near_real_time_model",
        "queried_live": True,
        "cache_ttl_s": 3600,
    },
    {
        "code": "metar",
        "name": "NOAA AviationWeather METAR",
        "role": "Measured surface wind at the nearest airport",
        "dataset": "aviationweather.gov /api/data/metar",
        "api": "Public REST API, queried per finding",
        "auth": "None",
        "coverage": "Airport stations only",
        "temporal_resolution": "30–60 minutes",
        "latency": "Minutes",
        "spatial_resolution": "Point station",
        "rate_limits": "Public fair use",
        "licence": "US Government public data",
        "realtime_class": "real_time_measurement",
        "queried_live": True,
        "cache_ttl_s": 1800,
    },
    {
        "code": "osm_overpass",
        "name": "OpenStreetMap Overpass API",
        "role": "Nearby pipelines and industrial facilities (context only)",
        "dataset": "OSM man_made=pipeline, industrial, landfill, wastewater, wells",
        "api": "Overpass QL with mirror fallback",
        "auth": "None",
        "coverage": "Crowd-sourced; completeness varies strongly by region",
        "temporal_resolution": "Continuously edited",
        "latency": "Minutes after edits; public servers are often at capacity",
        "spatial_resolution": "Vector geometry",
        "rate_limits": "Shared public servers; 7-day cache",
        "licence": "ODbL",
        "realtime_class": "context",
        "queried_live": True,
        "cache_ttl_s": 7 * 24 * 3600,
    },
    {
        "code": "nominatim",
        "name": "OpenStreetMap Nominatim geocoder",
        "role": "Place-name search and naming of finding locations (location only, no evidence)",
        "dataset": "nominatim.openstreetmap.org /search and /reverse",
        "api": "Public REST API, proxied by the backend",
        "auth": "None (identifying User-Agent)",
        "coverage": "Global place names",
        "temporal_resolution": "n/a",
        "latency": "Seconds",
        "spatial_resolution": "Place centroid / bounding box",
        "rate_limits": "1 request/second policy; 30-day cache",
        "licence": "ODbL",
        "realtime_class": "context",
        "queried_live": True,
        "cache_ttl_s": 30 * 24 * 3600,
    },
    {
        "code": "cams",
        "name": "CAMS greenhouse gas inversion",
        "role": "Model context only",
        "dataset": "cams-global-greenhouse-gas-inversion",
        "api": "ADS queue (minutes–hours) — not queried per investigation",
        "auth": "ADS API key",
        "coverage": "Global model grid",
        "temporal_resolution": "Monthly",
        "latency": "Months; latest stored month is shown as HISTORICAL context",
        "spatial_resolution": "~100 km",
        "rate_limits": "ADS queue",
        "licence": "Copernicus licence",
        "realtime_class": "historical_context",
        "queried_live": False,
        "cache_ttl_s": 0,
    },
]
CATALOG_BY_CODE = {item["code"]: item for item in CATALOG}

SCHEMA = """
CREATE TABLE IF NOT EXISTS live_provider (
    code TEXT PRIMARY KEY,
    metadata_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS live_provider_request (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    investigation_id TEXT,
    provider_code TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    duration_ms INTEGER,
    cache_key TEXT,
    original_retrieval_at TEXT,
    message TEXT
);
CREATE INDEX IF NOT EXISTS idx_live_request_inv ON live_provider_request(investigation_id);
CREATE INDEX IF NOT EXISTS idx_live_request_provider ON live_provider_request(provider_code, requested_at DESC);
CREATE TABLE IF NOT EXISTS live_provider_cache (
    provider_code TEXT NOT NULL,
    cache_key TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    retrieved_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (provider_code, cache_key)
);
"""


def init_live_provider_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    stamp = iso(utc_now())
    for item in CATALOG:
        conn.execute(
            """INSERT INTO live_provider (code, metadata_json, updated_at) VALUES (?,?,?)
               ON CONFLICT(code) DO UPDATE SET metadata_json=excluded.metadata_json, updated_at=excluded.updated_at""",
            (item["code"], json.dumps(item), stamp),
        )
    conn.commit()
    conn.close()


def blocked_providers() -> set[str]:
    env = {c.strip() for c in os.getenv("GASGUARD_BLOCK_PROVIDERS", "").split(",") if c.strip()}
    return env | _runtime_blocked


def set_runtime_block(code: str, blocked: bool) -> None:
    if code not in CATALOG_BY_CODE:
        raise ValueError("Unknown live provider.")
    (_runtime_blocked.add if blocked else _runtime_blocked.discard)(code)


def _log(provider: str, inv_id: str | None, status: str, started: float, requested_at: str,
         cache_key: str | None, retrieval_at: str | None, message: str | None) -> None:
    conn = connect()
    conn.execute(
        """INSERT INTO live_provider_request (investigation_id, provider_code, requested_at, finished_at, status,
             duration_ms, cache_key, original_retrieval_at, message) VALUES (?,?,?,?,?,?,?,?,?)""",
        (inv_id, provider, requested_at, iso(utc_now()), status, int((time.time() - started) * 1000),
         cache_key, retrieval_at, (message or "")[:500] or None),
    )
    conn.commit()
    conn.close()


def cached_call(provider: str, key_parts: Any, fetch: Callable[[], Any], *, force: bool = False,
                inv_id: str | None = None) -> dict:
    """Run ``fetch`` through the cache. Returns {data, retrieved_at, cache_hit}.

    The cached payload keeps its *original* retrieval timestamp so a cache hit
    is never presented as a fresh retrieval.
    """
    meta = CATALOG_BY_CODE[provider]
    key = hashlib.sha256(json.dumps(key_parts, sort_keys=True, default=str).encode()).hexdigest()[:32]
    started = time.time()
    requested_at = iso(utc_now())
    if provider in blocked_providers():
        _log(provider, inv_id, "blocked", started, requested_at, key, None, "Provider blocked by GASGUARD_BLOCK_PROVIDERS")
        raise ProviderUnavailable(f"{meta['name']} is blocked by configuration (outage simulation).")
    ttl = int(meta.get("cache_ttl_s") or 0)
    if not force and ttl > 0:
        conn = connect()
        hit = one(conn, "SELECT payload_json, retrieved_at, expires_at FROM live_provider_cache WHERE provider_code=? AND cache_key=?",
                  (provider, key))
        conn.close()
        if hit and (parse_iso(hit["expires_at"]) or utc_now()) > utc_now():
            _log(provider, inv_id, "cache_hit", started, requested_at, key, hit["retrieved_at"], None)
            return {"data": json.loads(hit["payload_json"]), "retrieved_at": hit["retrieved_at"], "cache_hit": True}
    try:
        data = fetch()
    except ProviderUnavailable as exc:
        _log(provider, inv_id, "error", started, requested_at, key, None, str(exc))
        raise
    except Exception as exc:  # noqa: BLE001
        _log(provider, inv_id, "error", started, requested_at, key, None, f"{type(exc).__name__}: {exc}")
        raise ProviderUnavailable(f"{meta['name']} request failed: {type(exc).__name__}: {str(exc)[:200]}") from exc
    retrieved_at = iso(utc_now())
    if ttl > 0:
        conn = connect()
        conn.execute(
            """INSERT INTO live_provider_cache (provider_code, cache_key, payload_json, retrieved_at, expires_at)
               VALUES (?,?,?,?,?) ON CONFLICT(provider_code, cache_key) DO UPDATE SET
               payload_json=excluded.payload_json, retrieved_at=excluded.retrieved_at, expires_at=excluded.expires_at""",
            (provider, key, json.dumps(data, default=str), retrieved_at, iso(utc_now() + timedelta(seconds=ttl))),
        )
        conn.commit()
        conn.close()
    _log(provider, inv_id, "ok", started, requested_at, key, retrieved_at, None)
    return {"data": data, "retrieved_at": retrieved_at, "cache_hit": False}


def provider_status() -> list[dict]:
    conn = connect()
    last = {r["provider_code"]: r for r in rows(conn, """
        SELECT r.* FROM live_provider_request r
        JOIN (SELECT provider_code, MAX(id) AS id FROM live_provider_request GROUP BY provider_code) m ON m.id = r.id
    """)}
    last_ok = {r["provider_code"]: r["t"] for r in rows(conn, """
        SELECT provider_code, MAX(COALESCE(original_retrieval_at, finished_at)) AS t FROM live_provider_request
        WHERE status IN ('ok','cache_hit') GROUP BY provider_code
    """)}
    conn.close()
    blocked = blocked_providers()
    out = []
    for item in CATALOG:
        public = {k: v for k, v in item.items() if k != "cache_ttl_s"}
        public["cache_ttl_hours"] = round((item.get("cache_ttl_s") or 0) / 3600, 2)
        public["blocked"] = item["code"] in blocked
        recent = last.get(item["code"])
        public["last_request"] = {
            "status": recent["status"], "requested_at": recent["requested_at"],
            "duration_ms": recent["duration_ms"], "message": recent["message"],
        } if recent else None
        public["last_successful_retrieval_at"] = last_ok.get(item["code"])
        out.append(public)
    return out


def _http_get(url: str, *, params: Any = None, timeout: float = 30, headers: dict | None = None) -> requests.Response:
    response = requests.get(url, params=params, timeout=timeout, headers={"User-Agent": USER_AGENT, **(headers or {})})
    response.raise_for_status()
    return response


# ---------------------------------------------------------------------------
# Sentinel-5P TROPOMI through Earth Engine
# ---------------------------------------------------------------------------

def _ee():
    global _ee_module
    with _ee_lock:
        if _ee_module is None:
            from .ingestion import _earth_engine

            _ee_module = _earth_engine()
    return _ee_module


_INDIA_GEOJSON: dict | None = None


def _india_ee_geometry(ee):
    global _INDIA_GEOJSON
    if _INDIA_GEOJSON is None:
        from shapely.geometry import mapping, shape
        from shapely.ops import unary_union
        from shapely.validation import make_valid

        from .investigations import _geo

        parts = [make_valid(shape(f["geometry"])).buffer(0) for f in _geo()]
        merged = unary_union(parts).simplify(0.1, preserve_topology=True).buffer(0)
        _INDIA_GEOJSON = mapping(merged)
    return ee.Geometry(_INDIA_GEOJSON)


def s5p_latest_overpass(geometry_geojson: dict, *, force: bool = False, inv_id: str | None = None) -> dict:
    """Newest TROPOMI CH4 image time over the AOI within the recent search window."""
    def fetch():
        ee = _ee()
        region = ee.Geometry(geometry_geojson)
        end = utc_now() + timedelta(days=1)
        start = end - timedelta(days=RECENT_SEARCH_DAYS)
        col = ee.ImageCollection(config.S5P_DATASET).filterDate(start.strftime("%Y-%m-%d"), end.strftime("%Y-%m-%d")).filterBounds(region)
        info = ee.Dictionary({
            "latest_ms": col.aggregate_max("system:time_start"),
            "count": col.size(),
        }).getInfo()
        latest = info.get("latest_ms")
        return {
            "latest_image_utc": iso(datetime.fromtimestamp(latest / 1000, UTC)) if latest else None,
            "images_in_search_window": int(info.get("count") or 0),
            "search_window_days": RECENT_SEARCH_DAYS,
        }

    # Hour-bucketed key: a new orbit can only appear after a new hour.
    return cached_call("s5p_tropomi", {"op": "latest", "geom": geometry_geojson, "hour": utc_now().strftime("%Y%m%d%H")},
                       fetch, force=force, inv_id=inv_id)


def s5p_window_sample(geometry_geojson: dict, latest_image_utc: str, *, force: bool = False,
                      inv_id: str | None = None) -> dict:
    """30-day median composite ending at the newest overpass, plus prior windows.

    Mirrors the historical extraction: median composite, sampled at 27.75 km
    on the image grid. Per-cell first/last overpass times and overpass counts
    are kept so the observation timestamp is the real acquisition time.
    """
    def fetch():
        ee = _ee()
        region = ee.Geometry(geometry_geojson)
        end_dt = (parse_iso(latest_image_utc) or utc_now()) + timedelta(hours=1)
        col_all = ee.ImageCollection(config.S5P_DATASET)
        first = col_all.filterDate((end_dt - timedelta(days=WINDOW_DAYS)).strftime("%Y-%m-%dT%H:%M:%S"),
                                   end_dt.strftime("%Y-%m-%dT%H:%M:%S")).filterBounds(region)
        bands = first.first().bandNames().getInfo()
        value_band = S5P_VALUE_BAND if S5P_VALUE_BAND in bands else S5P_FALLBACK_BAND
        aux = [b for b in ("CH4_column_volume_mixing_ratio_dry_air_uncertainty", "aerosol_optical_depth", "aerosol_height") if b in bands]

        def window(k: int):
            e = end_dt - timedelta(days=WINDOW_DAYS * k)
            s = e - timedelta(days=WINDOW_DAYS)
            return col_all.filterDate(s.strftime("%Y-%m-%dT%H:%M:%S"), e.strftime("%Y-%m-%dT%H:%M:%S")).filterBounds(region), s, e

        current, w_start, w_end = window(0)

        def add_time(img):
            valid = img.select(value_band).mask()
            return img.addBands(ee.Image.constant(img.date().millis()).toDouble().rename("t").updateMask(valid))

        timed = current.map(add_time)
        image = current.select([value_band] + aux).median().rename(["value"] + aux)
        image = image.addBands(timed.select("t").max().rename("t_last"))
        image = image.addBands(timed.select("t").min().rename("t_first"))
        image = image.addBands(current.select(value_band).count().rename("n_overpass"))
        image = image.addBands(timed.qualityMosaic("t").select(value_band).rename("latest_overpass_value"))
        prior_meta = []
        for k in range(1, PRIOR_WINDOWS + 1):
            col_k, s_k, e_k = window(k)
            image = image.addBands(col_k.select(value_band).median().rename(f"prev{k}"))
            prior_meta.append({"k": k, "start": iso(s_k), "end": iso(e_k)})
        india = _india_ee_geometry(ee)
        # Same definition as training: median of the window composite over India,
        # using every orbit that crosses India (not only those crossing the AOI).
        india_col = col_all.filterDate(w_start.strftime("%Y-%m-%dT%H:%M:%S"), w_end.strftime("%Y-%m-%dT%H:%M:%S")).filterBounds(india)
        india_median = india_col.select(value_band).median().reduceRegion(
            ee.Reducer.median(), india, S5P_SCALE_M, maxPixels=1e9, tileScale=4)
        sample = image.sample(region=region, scale=S5P_SCALE_M, geometries=True, tileScale=4, dropNulls=False)
        info = ee.Dictionary({
            "sample": sample.toList(6000),
            "india_median": india_median,
            "images_in_window": current.size(),
            "image_catalog": current.reduceColumns(ee.Reducer.toList(3), ["system:time_start", "PRODUCT_ID", "L3_PROCESSING_TIME"]).get("list"),
        }).getInfo()
        features = info["sample"] or []
        if not any((f.get("properties") or {}).get("value") is not None for f in features):
            # A small AOI can fall between pixel centres: sample the pixel containing its centroid.
            centroid = region.centroid(1)
            point = image.sample(region=centroid, scale=S5P_SCALE_M, geometries=True, dropNulls=False).getInfo()
            features = point.get("features", [])
        cells = []
        for f in features:
            props = f.get("properties") or {}
            lon, lat = f["geometry"]["coordinates"][:2]
            cells.append({
                "lat": round(float(lat), 5),
                "lon": round(float(lon), 5),
                "value": props.get("value"),
                "uncertainty": props.get("CH4_column_volume_mixing_ratio_dry_air_uncertainty"),
                "aod": props.get("aerosol_optical_depth"),
                "aerosol_height": props.get("aerosol_height"),
                "t_first": iso(datetime.fromtimestamp(props["t_first"] / 1000, UTC)) if props.get("t_first") else None,
                "t_last": iso(datetime.fromtimestamp(props["t_last"] / 1000, UTC)) if props.get("t_last") else None,
                "n_overpass": int(props.get("n_overpass") or 0),
                "latest_overpass_value": props.get("latest_overpass_value"),
                "prev": [props.get(f"prev{k}") for k in range(1, PRIOR_WINDOWS + 1)],
            })
        median_value = (info.get("india_median") or {}).get(value_band)
        return {
            "dataset": config.S5P_DATASET,
            "value_band": value_band,
            "window_start": iso(w_start),
            "window_end": iso(w_end),
            "window_days": WINDOW_DAYS,
            "prior_windows": prior_meta,
            "images_in_window": int(info.get("images_in_window") or 0),
            "india_window_median": median_value,
            "image_catalog": [
                {"time_start": iso(datetime.fromtimestamp(t / 1000, UTC)), "product_id": pid,
                 "l2_processed_utc": _product_processing_time(pid),
                 "ee_ingested_utc": iso(datetime.fromtimestamp(l3 / 1000, UTC)) if l3 else None}
                for t, pid, l3 in (info.get("image_catalog") or []) if t
            ],
            "scale_m": S5P_SCALE_M,
            "cells": cells,
        }

    return cached_call("s5p_tropomi", {"op": "window", "geom": geometry_geojson, "latest": latest_image_utc},
                       fetch, force=force, inv_id=inv_id)


def _product_processing_time(product_id: str | None) -> str | None:
    """S5P product IDs end with the L2 processing timestamp, e.g. ..._20261109T182738."""
    if not product_id:
        return None
    stamp = str(product_id).rsplit("_", 1)[-1]
    try:
        return iso(datetime.strptime(stamp, "%Y%m%dT%H%M%S").replace(tzinfo=UTC))
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# Carbon Mapper
# ---------------------------------------------------------------------------

def carbon_mapper_plumes(bbox: tuple[float, float, float, float], start: datetime, end: datetime, *,
                         force: bool = False, inv_id: str | None = None) -> dict:
    def fetch():
        params = [("limit", 1000), ("plume_gas", "CH4"),
                  ("bbox", round(bbox[0], 4)), ("bbox", round(bbox[1], 4)),
                  ("bbox", round(bbox[2], 4)), ("bbox", round(bbox[3], 4)),
                  ("datetime", f"{start.strftime('%Y-%m-%dT00:00:00Z')}/{end.strftime('%Y-%m-%dT23:59:59Z')}")]
        response = _http_get(f"{config.CARBON_MAPPER_API_BASE}/catalog/plume-csv", params=params, timeout=60)
        plumes = []
        for row in csv.DictReader(io.StringIO(response.text)):
            try:
                lat, lon = float(row["plume_latitude"]), float(row["plume_longitude"])
            except (KeyError, TypeError, ValueError):
                continue

            def num(name: str) -> float | None:
                try:
                    value = float(row.get(name) or "nan")
                except ValueError:
                    return None
                return value if math.isfinite(value) else None

            plumes.append({
                "plume_id": row.get("plume_id"),
                "lat": lat, "lon": lon,
                "observed_at": row.get("datetime"),
                "published_at": row.get("published_at"),
                "emission_kg_h": num("emission_auto"),
                "emission_uncertainty_kg_h": num("emission_uncertainty_auto"),
                "wind_speed_avg": num("wind_speed_avg_auto"),
                "wind_direction_avg": num("wind_direction_avg_auto"),
                "wind_source": row.get("wind_source_auto") or None,
                "sector": row.get("ipcc_sector") or None,
                "platform": row.get("platform") or row.get("instrument") or None,
                "gsd_m": num("gsd"),
                "place": row.get("place") or None,
                "plume_png": row.get("plume_png") or None,
            })
        return {"plumes": plumes, "query": {"bbox": bbox, "start": iso(start), "end": iso(end)}}

    return cached_call("carbon_mapper", {"bbox": [round(b, 3) for b in bbox], "start": start.date().isoformat(),
                                         "end": end.date().isoformat()}, fetch, force=force, inv_id=inv_id)


# ---------------------------------------------------------------------------
# NASA EMIT through CMR
# ---------------------------------------------------------------------------

def emit_granules(bbox: tuple[float, float, float, float], *, force: bool = False, inv_id: str | None = None) -> dict:
    def fetch():
        end = utc_now()
        start = end - timedelta(days=730)
        response = _http_get(
            "https://cmr.earthdata.nasa.gov/search/granules.json",
            params={"short_name": "EMITL2BCH4PLM", "bounding_box": ",".join(f"{b:.4f}" for b in bbox),
                    "temporal": f"{start.strftime('%Y-%m-%dT00:00:00Z')},{end.strftime('%Y-%m-%dT23:59:59Z')}",
                    "sort_key": "-start_date", "page_size": 20},
            timeout=45,
        )
        entries = response.json().get("feed", {}).get("entry", [])
        return {
            "hits": int(response.headers.get("CMR-Hits", len(entries))),
            "granules": [{"title": e.get("title"), "time_start": e.get("time_start"), "boxes": e.get("boxes"),
                          "polygons": e.get("polygons")} for e in entries],
            "search_window": [iso(start), iso(end)],
        }

    return cached_call("nasa_emit", {"bbox": [round(b, 3) for b in bbox], "day": utc_now().date().isoformat()},
                       fetch, force=force, inv_id=inv_id)


# ---------------------------------------------------------------------------
# Meteorology
# ---------------------------------------------------------------------------

def era5_window(points: list[tuple[float, float]], start_utc: str, end_utc: str, *, force: bool = False,
                inv_id: str | None = None) -> dict:
    """ERA5-Land daily aggregates averaged over the observation window at each (lat, lon) cell centre."""
    pts = [(round(float(a), 4), round(float(b), 4)) for a, b in points]

    def fetch():
        from .ml_supervised import ERA5_COLLECTION, era5_sample
        values = era5_sample(pts, start_utc[:10], end_utc[:10])
        return {"collection": ERA5_COLLECTION, "window": [start_utc, end_utc],
                "days": max((v.get("era5_days") or 0) for v in values) if values else 0, "values": values}

    return cached_call("era5_land", {"pts": pts, "start": start_utc[:10], "end": end_utc[:10]}, fetch, force=force, inv_id=inv_id)


def open_meteo_at(lat: float, lon: float, at_utc: str, *, force: bool = False, inv_id: str | None = None) -> dict:
    """Modelled hourly conditions at the overpass hour, plus current conditions."""
    target = parse_iso(at_utc) or utc_now()
    hourly = "wind_speed_10m,wind_direction_10m,wind_gusts_10m,temperature_2m,relative_humidity_2m,surface_pressure,cloud_cover"

    def fetch():
        day = target.date().isoformat()
        age_days = (utc_now() - target).days
        base = "https://api.open-meteo.com/v1/forecast" if age_days <= 90 else "https://archive-api.open-meteo.com/v1/archive"
        response = _http_get(base, params={
            "latitude": round(lat, 4), "longitude": round(lon, 4), "hourly": hourly,
            "start_date": day, "end_date": day, "wind_speed_unit": "ms", "timezone": "UTC",
            **({"current": "wind_speed_10m,wind_direction_10m,temperature_2m"} if base.endswith("forecast") else {}),
        }, timeout=30)
        payload = response.json()
        times = payload.get("hourly", {}).get("time", [])
        if not times:
            raise ProviderUnavailable("Open-Meteo returned no hourly data for the overpass day.")
        hour_key = target.strftime("%Y-%m-%dT%H:00")
        idx = times.index(hour_key) if hour_key in times else min(range(len(times)), key=lambda i: abs(
            (datetime.fromisoformat(times[i]).replace(tzinfo=UTC) - target).total_seconds()))
        at = {name: payload["hourly"].get(name, [None] * len(times))[idx] for name in hourly.split(",")}
        current = payload.get("current")
        return {
            "source": "Open-Meteo best-match NWP " + ("analysis/forecast" if base.endswith("forecast") else "archive (ERA5)"),
            "kind": "modelled",
            "valid_time_utc": times[idx] + "Z",
            "grid_elevation_m": payload.get("elevation"),
            "at_overpass": at,
            "current": current,
        }

    return cached_call("open_meteo", {"lat": round(lat, 3), "lon": round(lon, 3), "hour": target.strftime("%Y%m%d%H"),
                                      "now": utc_now().strftime("%Y%m%d%H")}, fetch, force=force, inv_id=inv_id)


def metar_nearest(lat: float, lon: float, *, force: bool = False, inv_id: str | None = None) -> dict:
    def fetch():
        response = _http_get("https://aviationweather.gov/api/data/metar", params={
            "bbox": f"{lat - 1.2:.3f},{lon - 1.2:.3f},{lat + 1.2:.3f},{lon + 1.2:.3f}", "format": "json", "hours": 3,
        }, timeout=30)
        try:
            reports = response.json() if response.text.strip() else []
        except ValueError:
            reports = []
        best = None
        for item in reports:
            try:
                distance = haversine_km(lat, lon, float(item["lat"]), float(item["lon"]))
            except (KeyError, TypeError, ValueError):
                continue
            if best is None or distance < best[0] or (abs(distance - best[0]) < 1 and (item.get("obsTime") or 0) > (best[1].get("obsTime") or 0)):
                best = (distance, item)
        if not best:
            return {"station": None}
        distance, item = best
        wdir = item.get("wdir")
        wspd_kt = item.get("wspd")
        return {
            "station": item.get("icaoId"),
            "station_name": item.get("name"),
            "distance_km": round(distance, 1),
            "observed_at_utc": item.get("reportTime"),
            "wind_direction_deg": wdir if isinstance(wdir, (int, float)) else None,
            "wind_variable": wdir == "VRB",
            "wind_speed_ms": round(float(wspd_kt) * 0.514444, 2) if isinstance(wspd_kt, (int, float)) else None,
            "temperature_c": item.get("temp"),
            "raw": item.get("rawOb"),
            "kind": "measured",
        }

    return cached_call("metar", {"lat": round(lat, 2), "lon": round(lon, 2), "slot": utc_now().strftime("%Y%m%d%H")},
                       fetch, force=force, inv_id=inv_id)


# ---------------------------------------------------------------------------
# Infrastructure context from OpenStreetMap
# ---------------------------------------------------------------------------

OVERPASS_MIRRORS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]


def osm_infrastructure(bbox: tuple[float, float, float, float], *, force: bool = False, inv_id: str | None = None) -> dict:
    west, south, east, north = bbox
    b = f"({south:.4f},{west:.4f},{north:.4f},{east:.4f})"
    query = f"""[out:json][timeout:20];(
      way["man_made"="pipeline"]{b};
      node["man_made"="petroleum_well"]{b};
      way["man_made"="wastewater_plant"]{b};
      way["landuse"="landfill"]{b};
      way["industrial"~"gas|oil|refinery|petrochemical|chemical|fertiliser|fertilizer"]{b};
      node["industrial"~"gas|oil|refinery"]{b};
      way["power"="plant"]["plant:source"~"gas|biogas|coal"]{b};
      way["man_made"="storage_tank"]["content"~"gas|lng|lpg|oil"]{b};
      way["landuse"="industrial"]["name"]{b};
    );out center tags 80;"""

    def fetch():
        errors = []
        for url in OVERPASS_MIRRORS:
            try:
                response = requests.post(url, data={"data": query}, timeout=14, headers={"User-Agent": USER_AGENT})
                if response.status_code != 200:
                    errors.append(f"{url.split('/')[2]} HTTP {response.status_code}")
                    continue
                elements = response.json().get("elements", [])
                features = []
                for el in elements:
                    tags = el.get("tags") or {}
                    center = el.get("center") or {"lat": el.get("lat"), "lon": el.get("lon")}
                    if center.get("lat") is None:
                        continue
                    kind = (
                        "pipeline" if tags.get("man_made") == "pipeline" else
                        "well" if tags.get("man_made") == "petroleum_well" else
                        "wastewater" if tags.get("man_made") == "wastewater_plant" else
                        "landfill" if tags.get("landuse") == "landfill" else
                        "power_plant" if tags.get("power") == "plant" else
                        "storage_tank" if tags.get("man_made") == "storage_tank" else
                        "industrial"
                    )
                    features.append({
                        "osm_id": f"{el.get('type')}/{el.get('id')}", "kind": kind,
                        "name": tags.get("name") or tags.get("operator"), "substance": tags.get("substance"),
                        "operator": tags.get("operator"), "lat": center["lat"], "lon": center["lon"],
                        "tags": {k: v for k, v in tags.items() if k in {"man_made", "substance", "industrial", "landuse", "power", "plant:source", "content", "location", "usage"}},
                    })
                return {"features": features, "mirror": url.split("/")[2]}
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{url.split('/')[2]} {type(exc).__name__}")
        raise ProviderUnavailable("OpenStreetMap Overpass unavailable: " + "; ".join(errors))

    return cached_call("osm_overpass", {"bbox": [round(v, 3) for v in bbox]}, fetch, force=force, inv_id=inv_id)


def cams_context(lat: float, lon: float) -> dict:
    """Latest stored CAMS model cell (HISTORICAL context; not queried live)."""
    conn = connect()
    row = one(conn, """SELECT period, value, unit, lat, lon FROM external_observation
                       WHERE source_code='cams_context' AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
                       ORDER BY period DESC, ((lat-?)*(lat-?)+(lon-?)*(lon-?)) ASC LIMIT 1""",
              (lat - 1.5, lat + 1.5, lon - 1.5, lon + 1.5, lat, lat, lon, lon))
    conn.close()
    return {"record": row, "classification": "HISTORICAL", "note": (
        "CAMS first-guess inversion field from the stored archive. Model context, not a measurement; "
        "the ADS API is queue-based and the product lags by months, so it is not queried per investigation.")}


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    return 2 * 6371.0088 * math.asin(math.sqrt(a))


def geocode(query: str) -> dict:
    def fetch():
        response = _http_get("https://nominatim.openstreetmap.org/search", params={
            "q": query, "format": "jsonv2", "limit": 6, "addressdetails": 0,
            "polygon_geojson": 1, "polygon_threshold": 0.003,
        }, timeout=20)
        places = []
        for item in response.json():
            try:
                places.append({"name": item.get("display_name"), "lat": float(item["lat"]), "lon": float(item["lon"]),
                               "kind": item.get("type"), "category": item.get("category"),
                               "bbox": [float(v) for v in item.get("boundingbox", [])] or None,
                               # administrative/city boundary polygon when OSM has one
                               "boundary": item["geojson"] if (item.get("geojson") or {}).get("type") in {"Polygon", "MultiPolygon"} else None})
            except (KeyError, TypeError, ValueError):
                continue
        return {"places": places}

    return cached_call("nominatim", {"q": query.strip().lower(), "v": 2}, fetch)


# Address keys from Nominatim, most local first. Only names OpenStreetMap actually returns are used.
_AREA_KEYS = ("neighbourhood", "quarter", "suburb", "hamlet", "village", "town", "city_district", "city", "municipality")
_DISTRICT_KEYS = ("state_district", "county", "district", "region")
_LAST_REVERSE_CALL = [0.0]
_REVERSE_LOCK = threading.Lock()


def reverse_geocode(lat: float, lon: float, *, force: bool = False) -> dict:
    """Name of the place at a coordinate from OpenStreetMap Nominatim /reverse.

    Returns only what OSM returns; a missing level stays None (nothing is guessed). Rounded to ~100 m for caching.
    Raises ProviderUnavailable when Nominatim cannot be reached.
    """
    lat, lon = round(float(lat), 3), round(float(lon), 3)

    def fetch():
        # Nominatim usage policy: at most 1 request per second
        with _REVERSE_LOCK:
            wait = 1.05 - (time.time() - _LAST_REVERSE_CALL[0])
            if wait > 0:
                time.sleep(wait)
            _LAST_REVERSE_CALL[0] = time.time()
        try:
            response = _http_get("https://nominatim.openstreetmap.org/reverse", params={
                "lat": lat, "lon": lon, "format": "jsonv2", "zoom": 14, "addressdetails": 1, "accept-language": "en",
            }, timeout=20)
        except requests.RequestException as exc:
            raise ProviderUnavailable(f"Nominatim reverse geocoding unavailable: {type(exc).__name__}") from exc
        item = response.json() or {}
        if item.get("error"):
            return {"found": False, "lat": lat, "lon": lon, "reason": str(item["error"])}
        addr = item.get("address") or {}
        area = next((addr[k] for k in _AREA_KEYS if addr.get(k)), None)
        district = next((addr[k] for k in _DISTRICT_KEYS if addr.get(k)), None)
        state, country = addr.get("state"), addr.get("country")
        parts: list[str] = []
        for p in (area, district, state, country):
            if p and p not in parts:
                parts.append(p)
        return {
            "found": bool(parts), "lat": lat, "lon": lon, "area": area, "district": district, "state": state, "country": country,
            "name": ", ".join(parts) or None, "display_name": item.get("display_name"),
            "osm_type": item.get("osm_type"), "osm_id": item.get("osm_id"),
            "source": "OpenStreetMap Nominatim (reverse geocoding)", "licence": "ODbL",
        }

    return cached_call("nominatim", {"reverse": [lat, lon], "v": 1}, fetch, force=force)
