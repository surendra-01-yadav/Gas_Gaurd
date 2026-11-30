"""Globe layers backed by genuine external datasets that are rendered on demand (not stored as point observations).

  land_cover        ESA WorldCover v200 (2021), 10 m land-cover classification (Earth Engine `ESA/WorldCover/v200`)
  thermal_infrared  Landsat 8/9 Collection 2 Level-2 surface temperature (ST_B10), clear-sky median of the last 32 days
                    over India, cloud and shadow masked (QA_PIXEL); a measured land-surface temperature, not methane
  wind_fields       10 m wind from the Open-Meteo forecast API (numerical weather prediction model data, current hour),
                    sampled on a regular grid; model data, not station observations

Earth Engine tile URLs contain the server's project id, so tiles are served through the existing token proxy
(`/api/context/thermal/tiles/{token}/…`). Every result records when it was retrieved; failures are reported as
PROVIDER_ERROR and nothing is substituted.
"""
from __future__ import annotations

import math
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone

import requests

from . import context as CTX
from .db import connect, one

INDIA_BBOX = (68.0, 6.0, 98.0, 38.0)
_CACHE: dict[str, tuple[float, dict]] = {}
_LOCK = threading.Lock()
RASTER_TTL_S = 2 * 3600
WIND_TTL_S = 30 * 60

WORLDCOVER_CLASSES = [  # value, label, official ESA WorldCover colour
    (10, "Tree cover", "#006400"), (20, "Shrubland", "#ffbb22"), (30, "Grassland", "#ffff4c"), (40, "Cropland", "#f096ff"),
    (50, "Built-up", "#fa0000"), (60, "Bare / sparse vegetation", "#b4b4b4"), (70, "Snow and ice", "#f0f0f0"),
    (80, "Permanent water bodies", "#0064c8"), (90, "Herbaceous wetland", "#0096a0"), (95, "Mangroves", "#00cf75"),
    (100, "Moss and lichen", "#fae6a0"),
]
LST_RANGE_C = (10.0, 55.0)
LST_PALETTE = ["#313695", "#4575b4", "#74add1", "#abd9e9", "#e0f3f8", "#fee090", "#fdae61", "#f46d43", "#d73027", "#a50026"]

STATUS_SCHEMA = """CREATE TABLE IF NOT EXISTS layer_provider_status (
    code TEXT PRIMARY KEY, last_success TEXT, last_error TEXT, last_error_at TEXT, detail TEXT)"""


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _status(code: str, ok: bool, detail: str) -> None:
    conn = connect()
    conn.execute(STATUS_SCHEMA)
    if ok:
        conn.execute("""INSERT INTO layer_provider_status (code, last_success, detail) VALUES (?,?,?)
                        ON CONFLICT(code) DO UPDATE SET last_success=excluded.last_success, detail=excluded.detail""", (code, _now(), detail))
    else:
        conn.execute("""INSERT INTO layer_provider_status (code, last_error, last_error_at, detail) VALUES (?,?,?,?)
                        ON CONFLICT(code) DO UPDATE SET last_error=excluded.last_error, last_error_at=excluded.last_error_at""",
                     (code, detail[:300], _now(), detail[:300]))
    conn.commit()
    conn.close()


def provider_status(code: str) -> dict:
    conn = connect()
    conn.execute(STATUS_SCHEMA)
    r = one(conn, "SELECT * FROM layer_provider_status WHERE code=?", (code,))
    conn.close()
    return dict(r) if r else {}


def _register_tiles(url_format: str) -> str:
    token = secrets.token_urlsafe(12)
    with CTX._LOCK:
        CTX._TILES[token] = (url_format, time.time() + CTX.TILE_TTL_S)
    return f"/api/context/thermal/tiles/{token}/{{z}}/{{x}}/{{y}}"


def _cached(key: str, ttl: float, fn):
    with _LOCK:
        hit = _CACHE.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
    val = fn()
    with _LOCK:
        _CACHE[key] = (time.time(), val)
    return val


def land_cover() -> dict:
    def build():
        from .live_providers import _ee
        ee = _ee()
        img = ee.ImageCollection("ESA/WorldCover/v200").first().select("Map")
        values = [v for v, _, _ in WORLDCOVER_CLASSES]
        idx = img.remap(values, list(range(len(values))))
        mid = idx.getMapId({"min": 0, "max": len(values) - 1, "palette": [c.lstrip("#") for _, _, c in WORLDCOVER_CLASSES]})
        return {"type": "raster", "tile_url": _register_tiles(mid["tile_fetcher"].url_format), "retrieved_at": _now(),
                "legend": {"kind": "categorical", "classes": [{"value": v, "label": l, "color": c} for v, l, c in WORLDCOVER_CLASSES]},
                "metadata": {"product": "ESA WorldCover v200 (2021), 10 m", "provider": "ESA / Earth Engine ESA/WorldCover/v200",
                             "classification": "land-cover classification product (not an observation of gas)", "valid_for": "2021",
                             "licence": "CC BY 4.0, © ESA WorldCover project 2021"}}
    try:
        res = _cached("land_cover", RASTER_TTL_S, build)
        _status("land_cover", True, "tiles issued")
        return res
    except Exception as exc:  # noqa: BLE001
        _status("land_cover", False, f"{type(exc).__name__}: {str(exc)[:200]}")
        return {"type": "raster", "status": "PROVIDER_ERROR", "error": f"Earth Engine request failed ({type(exc).__name__})"}


def thermal(days: int = 32) -> dict:
    def build():
        from .live_providers import _ee
        ee = _ee()
        now = datetime.now(timezone.utc)
        region = ee.Geometry.Rectangle(list(INDIA_BBOX))
        col = (ee.ImageCollection("LANDSAT/LC09/C02/T1_L2").merge(ee.ImageCollection("LANDSAT/LC08/C02/T1_L2"))
               .filterBounds(region).filterDate((now - timedelta(days=days)).strftime("%Y-%m-%d"), (now + timedelta(days=1)).strftime("%Y-%m-%d")))

        def to_c(img):
            qa = img.select("QA_PIXEL")
            clear = qa.bitwiseAnd(1 << 3).eq(0).And(qa.bitwiseAnd(1 << 4).eq(0))
            return img.select("ST_B10").multiply(CTX.ST_SCALE).add(CTX.ST_OFFSET).subtract(273.15).updateMask(clear).rename("st_c")

        n = col.size().getInfo()
        if not n:
            raise ValueError(f"no Landsat 8/9 scenes over India in the last {days} days")
        med = col.map(to_c).median()
        mid = med.getMapId({"min": LST_RANGE_C[0], "max": LST_RANGE_C[1], "palette": [c.lstrip("#") for c in LST_PALETTE]})
        return {"type": "raster", "tile_url": _register_tiles(mid["tile_fetcher"].url_format), "retrieved_at": _iso(now),
                "legend": {"kind": "continuous", "min": LST_RANGE_C[0], "max": LST_RANGE_C[1], "unit": "°C", "colors": LST_PALETTE},
                "metadata": {"product": "Landsat 8/9 Collection 2 Level-2 ST_B10 (TIRS, 100 m native)", "provider": "USGS / Earth Engine",
                             "classification": "satellite measurement of land-surface temperature (not air temperature, not methane)",
                             "composite": f"clear-sky median of {n} scenes acquired {(now - timedelta(days=days)).date()} – {now.date()}",
                             "scenes": n, "masking": "cloud and cloud-shadow pixels removed (QA_PIXEL bits 3, 4)", "licence": "USGS Landsat, public domain",
                             "caveat": "Gaps are clouds or no overpass. Hot surfaces are mostly bare soil, built-up land, industry, flares or fires; "
                                       "methane is not visible thermally."}}
    try:
        res = _cached(f"thermal:{days}", RASTER_TTL_S, build)
        _status("thermal_infrared", True, res["metadata"]["composite"])
        return res
    except Exception as exc:  # noqa: BLE001
        _status("thermal_infrared", False, f"{type(exc).__name__}: {str(exc)[:200]}")
        return {"type": "raster", "status": "PROVIDER_ERROR", "error": f"Earth Engine request failed ({type(exc).__name__}: {str(exc)[:120]})"}


def _iso(d: datetime) -> str:
    return d.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def wind(bbox: tuple[float, float, float, float] | None = None, max_points: int = 400) -> dict:
    """Current-hour 10 m wind on a regular grid inside bbox (default: India), from Open-Meteo (model data)."""
    w, s, e, n = bbox or INDIA_BBOX
    w, s, e, n = max(w, INDIA_BBOX[0]), max(s, INDIA_BBOX[1]), min(e, INDIA_BBOX[2]), min(n, INDIA_BBOX[3])
    span = max(e - w, n - s)
    step = max(0.1, round(span / math.sqrt(max_points), 2))
    lats = [round(s + step / 2 + i * step, 3) for i in range(int((n - s) / step))] or [round((s + n) / 2, 3)]
    lons = [round(w + step / 2 + j * step, 3) for j in range(int((e - w) / step))] or [round((w + e) / 2, 3)]
    pts = [(la, lo) for la in lats for lo in lons][:max_points]
    key = f"wind:{w:.2f},{s:.2f},{e:.2f},{n:.2f}:{len(pts)}"

    def build():
        feats = []
        valid = None
        for i in range(0, len(pts), 100):
            chunk = pts[i:i + 100]
            params = {"latitude": ",".join(str(p[0]) for p in chunk), "longitude": ",".join(str(p[1]) for p in chunk),
                      "current": "wind_speed_10m,wind_direction_10m", "wind_speed_unit": "ms", "timezone": "UTC"}
            last_exc: Exception | None = None
            for attempt in range(3):  # transient TLS/network failures are retried; certificate verification stays on
                try:
                    r = requests.get("https://api.open-meteo.com/v1/forecast", timeout=40, headers={"User-Agent": "GasGuardAI-research/1.0"}, params=params)
                    r.raise_for_status()
                    break
                except requests.RequestException as exc:
                    last_exc = exc
                    time.sleep(1.5 * (attempt + 1))
            else:
                raise last_exc or RuntimeError("Open-Meteo request failed")
            data = r.json()
            data = data if isinstance(data, list) else [data]
            for (la, lo), d in zip(chunk, data):
                cur = d.get("current") or {}
                sp, di = cur.get("wind_speed_10m"), cur.get("wind_direction_10m")
                if sp is None or di is None:
                    continue
                valid = cur.get("time") or valid
                feats.append({"type": "Feature", "geometry": {"type": "Point", "coordinates": [lo, la]},
                              "properties": {"speed_ms": sp, "direction_from_deg": di, "valid_time_utc": (cur.get("time") or "") + "Z"}})
        if not feats:
            raise ValueError("Open-Meteo returned no wind values")
        return {"type": "FeatureCollection", "features": feats,
                "metadata": {"matched": len(feats), "returned": len(feats), "truncated": False, "grid_step_deg": step,
                             "valid_time_utc": (valid or "") + "Z", "retrieved_at": _now(),
                             "provider": "Open-Meteo forecast API (best-match NWP model, e.g. ECMWF IFS / GFS)",
                             "classification": "model data (numerical weather prediction), not station observations",
                             "unit": "m/s; direction the wind blows from (°)"}}
    try:
        res = _cached(key, WIND_TTL_S, build)
        _status("wind_fields", True, f"{res['metadata']['matched']} grid points")
        return res
    except Exception as exc:  # noqa: BLE001
        _status("wind_fields", False, f"{type(exc).__name__}: {str(exc)[:200]}")
        return {"type": "FeatureCollection", "features": [], "status": "PROVIDER_ERROR",
                "metadata": {"matched": 0, "returned": 0, "truncated": False, "error": f"Open-Meteo request failed ({type(exc).__name__})"}}
