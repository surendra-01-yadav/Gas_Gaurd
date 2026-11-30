"""Geographic context around a detection: measured thermal imagery, nearby places/plants, street-level imagery.

Every item here is CONTEXT, not evidence of a leak:
  - Landsat 8/9 Collection 2 Level-2 surface temperature (ST_B10, TIRS, 100 m native, 30 m product grid) is a real
    measurement of the ground surface temperature at the Landsat overpass. It is not coincident with Sentinel-5P, and
    gas leaks are not generally visible thermally (flares and fires are).
  - Street-level imagery is only shown from a licensed provider (Mapillary, needs MAPILLARY_TOKEN); otherwise unavailable.
Earth Engine tile URLs contain the server's project id, so tiles are proxied (no credentials or ids reach the browser).
"""
from __future__ import annotations

import os
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone

import requests

_TILES: dict[str, tuple[str, float]] = {}  # token -> (url_format, expires)
_LOCK = threading.Lock()
TILE_TTL_S = 3 * 3600
ST_SCALE, ST_OFFSET = 0.00341802, 149.0  # Landsat C2 L2 surface temperature scaling (Kelvin)
THERMAL_PALETTE = ["000004", "1b0c41", "4a0c6b", "781c6d", "a52c60", "cf4446", "ed6925", "fb9b06", "f7d13d", "fcffa4"]


def _iso(d: datetime) -> str:
    return d.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def landsat_thermal(lat: float, lon: float, days: int = 90, max_cloud: float = 40) -> dict:
    from .live_providers import _ee
    ee = _ee()
    pt = ee.Geometry.Point([lon, lat])
    now = datetime.now(timezone.utc)
    col = (ee.ImageCollection("LANDSAT/LC09/C02/T1_L2").merge(ee.ImageCollection("LANDSAT/LC08/C02/T1_L2"))
           .filterBounds(pt).filterDate((now - timedelta(days=days)).strftime("%Y-%m-%d"), (now + timedelta(days=1)).strftime("%Y-%m-%d"))
           .filter(ee.Filter.lt("CLOUD_COVER", max_cloud)).sort("system:time_start", False))
    n = col.size().getInfo()
    if not n:
        return {"available": False, "reason": f"no Landsat 8/9 scene with < {max_cloud:g}% cloud covering this point in the last {days} days"}
    img = ee.Image(col.first())
    meta = ee.Dictionary({"id": img.get("system:index"), "t": img.get("system:time_start"), "cloud": img.get("CLOUD_COVER"),
                          "sat": img.get("SPACECRAFT_ID")}).getInfo()
    qa = img.select("QA_PIXEL")
    clear = qa.bitwiseAnd(1 << 3).eq(0).And(qa.bitwiseAnd(1 << 4).eq(0))  # drop cloud and cloud shadow pixels
    st = img.select("ST_B10").multiply(ST_SCALE).add(ST_OFFSET).subtract(273.15).updateMask(clear).rename("st_c")
    box = pt.buffer(14000).bounds()  # the 27.75 km analysis cell
    stats = st.reduceRegion(ee.Reducer.percentile([2, 50, 98]).combine(ee.Reducer.count(), sharedInputs=True), box, 100, maxPixels=1e8).getInfo()
    lo, hi = stats.get("st_c_p2"), stats.get("st_c_p98")
    if lo is None or hi is None:
        return {"available": False, "reason": "the newest clear Landsat scene has no cloud-free pixels in this cell"}
    mid = st.getMapId({"min": lo, "max": hi, "palette": THERMAL_PALETTE})
    token = secrets.token_urlsafe(12)
    with _LOCK:
        _TILES[token] = (mid["tile_fetcher"].url_format, time.time() + TILE_TTL_S)
        for k in [k for k, (_, exp) in _TILES.items() if exp < time.time()]:
            _TILES.pop(k, None)
    acq = datetime.fromtimestamp(meta["t"] / 1000, timezone.utc)
    return {"available": True, "kind": "measured land surface temperature", "satellite": meta.get("sat"), "scene_id": meta["id"],
            "acquired_utc": _iso(acq), "age_days": round((now - acq).total_seconds() / 86400, 1), "scene_cloud_cover_pct": meta.get("cloud"),
            "product": "Landsat Collection 2 Level-2 ST_B10 (TIRS), 100 m native resampled to 30 m; cloud and shadow masked (QA_PIXEL)",
            "unit": "°C", "cell_stats_c": {"p2": round(lo, 1), "median": round(stats.get("st_c_p50"), 1), "p98": round(hi, 1), "clear_pixels": stats.get("st_c_count")},
            "tile_url": f"/api/context/thermal/tiles/{token}/{{z}}/{{x}}/{{y}}", "palette": ["#" + c for c in THERMAL_PALETTE],
            "licence": "USGS Landsat, public domain", "retrieved_at": _iso(now),
            "caveat": "Measured ground-surface temperature at the Landsat overpass (about 10:30 local time), not at the Sentinel-5P overpass. "
                      "Gas leaks are generally not visible thermally; hot spots are usually built-up areas, bare soil, industry, flares or fires."}


def tile(token: str, z: int, x: int, y: int) -> tuple[bytes, str] | None:
    with _LOCK:
        entry = _TILES.get(token)
    if not entry or entry[1] < time.time():
        return None
    r = requests.get(entry[0].format(z=z, x=x, y=y), timeout=30)
    if r.status_code != 200:
        return None
    return r.content, r.headers.get("content-type", "image/png")


def location(lat: float, lon: float) -> dict:
    from .verification import nearest_towns, plants_near
    from .reference_detections import india_state
    return {"lat": lat, "lon": lon, "state": india_state(lat, lon), "nearest_towns": nearest_towns(lat, lon, 5),
            "power_plants_40km": plants_near(lat, lon, 40),
            "sources": {"towns": "GeoNames cities1000 (>= 1,000 people), CC BY 4.0", "plants": "WRI Global Power Plant Database v1.3 (coal, gas, oil; static)",
                        "state": "app state boundaries (point in polygon)"}}


_STREET_CACHE: dict[tuple, tuple[float, dict]] = {}
_STREET_TTL_S = 1800


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    import math
    r = 6371.0088
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def _bearing_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    import math
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def street_imagery(lat: float, lon: float, radius_km: float = 1.0, limit: int = 12) -> dict:
    """Licensed street-level photographs near a point (Mapillary Graph API, server-side token only).

    The access token never leaves the server: the response carries Mapillary's signed thumbnail URLs and the public
    image page, plus geodesic distance/bearing from the queried point. Nothing is synthesised when coverage is absent.
    """
    radius_km = max(0.2, min(3.0, float(radius_km)))
    limit = max(1, min(20, int(limit)))
    token = os.environ.get("MAPILLARY_TOKEN")
    base = {"provider": "Mapillary", "query": {"lat": lat, "lon": lon, "radius_km": radius_km},
            "attribution": "Street-level imagery © Mapillary contributors, CC BY-SA 4.0",
            "caveat": "Street photographs are geographic context taken on their capture date; they are not live and cannot show methane."}
    if not token:
        return {**base, "available": False, "configured": False,
                "reason": "No licensed street-level imagery provider is configured (set MAPILLARY_TOKEN in backend/.env to enable Mapillary). "
                          "Google Street View is not used: its licence does not allow this use without a paid key."}
    key = (round(lat, 4), round(lon, 4), radius_km, limit)
    hit = _STREET_CACHE.get(key)
    if hit and time.time() - hit[0] < _STREET_TTL_S:
        return hit[1]
    try:
        # bbox half-size in degrees for the requested radius (longitude scaled by latitude)
        import math
        dlat = radius_km / 111.32
        dlon = radius_km / (111.32 * max(0.2, math.cos(math.radians(lat))))
        r = requests.get("https://graph.mapillary.com/images", timeout=20, params={
            "access_token": token, "fields": "id,captured_at,thumb_1024_url,thumb_256_url,computed_geometry,compass_angle,is_pano",
            "limit": max(limit * 3, 30), "bbox": f"{lon - dlon},{lat - dlat},{lon + dlon},{lat + dlat}"})
        r.raise_for_status()
        out = []
        for im in r.json().get("data", []):
            g = (im.get("computed_geometry") or {}).get("coordinates") or [None, None]
            if g[0] is None or g[1] is None or not im.get("thumb_1024_url"):
                continue
            dist = _haversine_km(lat, lon, g[1], g[0])
            if dist > radius_km:
                continue
            out.append({"id": str(im["id"]),
                        "captured_at": datetime.fromtimestamp(im["captured_at"] / 1000, timezone.utc).date().isoformat() if im.get("captured_at") else None,
                        "thumb_url": im.get("thumb_1024_url"), "thumb_small_url": im.get("thumb_256_url") or im.get("thumb_1024_url"),
                        "lon": g[0], "lat": g[1], "compass_angle": im.get("compass_angle"), "is_pano": bool(im.get("is_pano")),
                        "distance_km": round(dist, 3), "bearing_from_point_deg": round(_bearing_deg(lat, lon, g[1], g[0]), 1),
                        "page_url": f"https://www.mapillary.com/app/?pKey={im['id']}"})
        out.sort(key=lambda x: x["distance_km"])
        out = out[:limit]
        res = {**base, "available": bool(out), "configured": True, "images": out,
               "reason": None if out else f"no Mapillary imagery within {radius_km:g} km",
               "retrieved_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        _STREET_CACHE[key] = (time.time(), res)
        return res
    except Exception as exc:  # noqa: BLE001
        return {**base, "available": False, "configured": True, "reason": f"provider error: {type(exc).__name__}"}
