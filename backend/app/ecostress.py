"""ECOSTRESS L2T LSTE v002 land-surface temperature at a point, with explicit, separately recorded processing stages.

    1 GRANULE_DISCOVERED     a granule covering the point was found in NASA CMR (metadata only)
    2 GRANULE_DOWNLOADED     the LST, QC and cloud GeoTIFFs were downloaded (NASA Earthdata token, server-side only)
    3 GRANULE_VALIDATED      the files open as rasters with a CRS, the expected size, data type and nodata
    4 PIXELS_PROCESSED       pixels around the point were read, with cloud mask and QC applied
    5 VALID_OBSERVATION      at least one pixel passed quality screening: a thermal measurement exists

A discovered granule is not a download; a download is not a processed pixel; processed metadata is not a measurement.
Only stage 5 is reported as thermal evidence, with its unit (K / °C), time, coordinates, quality and product.
Failures are recorded as AUTH_FAILED, DOWNLOAD_FAILED, INVALID_FILE, NO_VALID_PIXELS or DISCOVERY_FAILED; a later run
resumes from the files already on disk. Land-surface temperature is not a methane measurement.
"""
from __future__ import annotations

import json
import math
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

from .db import connect, one, rows

CMR = "https://cmr.earthdata.nasa.gov/search/granules.json"
CACHE = Path(__file__).resolve().parents[1] / "data" / "cache" / "ecostress"
LAYERS = ("LST", "QC", "cloud")
WINDOW_PX = 3  # 3x3 pixels around the point (~210 m at 70 m resolution)
LST_VALID_K = (180.0, 360.0)
UA = {"User-Agent": "GasGuardAI-research/1.0"}

STAGES = ["GRANULE_DISCOVERED", "GRANULE_DOWNLOADED", "GRANULE_VALIDATED", "PIXELS_PROCESSED", "VALID_OBSERVATION"]
FAILURES = ["DISCOVERY_FAILED", "AUTH_FAILED", "DOWNLOAD_FAILED", "INVALID_FILE", "NO_VALID_PIXELS", "CREDENTIAL_REQUIRED", "NO_GRANULE"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS ecostress_processing (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    granule_id TEXT,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    acquired_at TEXT,
    day_night TEXT,
    stage TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT,
    stages_json TEXT NOT NULL,
    result_json TEXT,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_eco_point ON ecostress_processing(lat, lon, updated_at);
"""


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def init_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    conn.commit()
    conn.close()


def _record(rec: dict) -> dict:
    conn = connect()
    cur = conn.execute("""INSERT INTO ecostress_processing (granule_id, lat, lon, acquired_at, day_night, stage, status, detail, stages_json, result_json, updated_at)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                       (rec.get("granule_id"), rec["lat"], rec["lon"], rec.get("acquired_at"), rec.get("day_night"), rec["stage"], rec["status"],
                        rec.get("detail"), json.dumps(rec["stages"]), json.dumps(rec.get("result")) if rec.get("result") else None, _now()))
    conn.commit()
    rec["id"] = cur.lastrowid
    conn.close()
    return rec


def discover(lat: float, lon: float, days: int = 30, day_only: bool = True) -> list[dict]:
    params = {"short_name": "ECO_L2T_LSTE", "version": "002", "point": f"{lon},{lat}", "sort_key": "-start_date", "page_size": 10,
              "temporal": f"{(datetime.now(timezone.utc) - timedelta(days=days)).strftime('%Y-%m-%dT%H:%M:%SZ')},"}
    if day_only:
        params["day_night_flag"] = "day"
    r = requests.get(CMR, params=params, headers=UA, timeout=60)
    r.raise_for_status()
    out = []
    for e in r.json().get("feed", {}).get("entry", []):
        links = {}
        for l in e.get("links", []):
            h = l.get("href", "")
            if h.startswith("https://") and h.endswith(".tif"):
                for k in LAYERS:
                    if h.endswith(f"_{k}.tif"):
                        links[k] = h
        out.append({"granule_id": e["title"], "acquired_at": e["time_start"], "day_night": e.get("day_night_flag"), "links": links})
    return out


def _download(url: str, dest: Path, token: str) -> dict:
    if dest.exists() and dest.stat().st_size > 1024:
        return {"status": "cached", "bytes": dest.stat().st_size}
    dest.parent.mkdir(parents=True, exist_ok=True)
    with requests.Session() as s:
        s.headers.update({**UA, "Authorization": f"Bearer {token}"})  # requests drops the header on cross-host redirects
        r = s.get(url, timeout=180, stream=True, allow_redirects=True)
        if r.status_code in (401, 403):
            raise PermissionError(f"Earthdata rejected the token (HTTP {r.status_code})")
        r.raise_for_status()
        tmp = dest.with_suffix(".part")
        n = 0
        with open(tmp, "wb") as fh:
            for chunk in r.iter_content(1 << 20):
                fh.write(chunk)
                n += len(chunk)
        if n < 1024:
            tmp.unlink(missing_ok=True)
            raise ValueError(f"download too small ({n} bytes)")
        tmp.replace(dest)
        return {"status": "downloaded", "bytes": n}


def validate_files(files: dict[str, Path]) -> dict:
    import rasterio
    info = {}
    shape = None
    for k, p in files.items():
        with rasterio.open(p) as ds:
            if ds.crs is None:
                raise ValueError(f"{k}: no CRS")
            if ds.count < 1 or ds.width < 10 or ds.height < 10:
                raise ValueError(f"{k}: unexpected raster size {ds.width}x{ds.height}")
            if shape and (ds.width, ds.height) != shape:
                raise ValueError(f"{k}: size differs from LST")
            shape = shape or (ds.width, ds.height)
            info[k] = {"crs": str(ds.crs), "width": ds.width, "height": ds.height, "dtype": ds.dtypes[0], "nodata": ds.nodata,
                       "scale": (ds.scales or [1])[0], "offset": (ds.offsets or [0])[0]}
    return info


def read_pixels(files: dict[str, Path], lat: float, lon: float, n: int = WINDOW_PX) -> dict:
    """Cloud- and QC-screened LST pixels in an n x n window around the point."""
    import numpy as np
    import rasterio
    from pyproj import Transformer
    with rasterio.open(files["LST"]) as ds:
        x, y = Transformer.from_crs("EPSG:4326", ds.crs, always_xy=True).transform(lon, lat)
        row, col = ds.index(x, y)
        if not (0 <= row < ds.height and 0 <= col < ds.width):
            return {"in_tile": False}
        h = n // 2
        win = rasterio.windows.Window(max(0, col - h), max(0, row - h), n, n)
        lst = ds.read(1, window=win).astype("float64")
        scale, offset, nod = (ds.scales or [1])[0], (ds.offsets or [0])[0], ds.nodata
        res = abs(ds.transform.a)
    if nod is not None:
        lst[lst == nod] = np.nan
    lst = lst * scale + offset
    with rasterio.open(files["QC"]) as q:
        qc = q.read(1, window=win).astype("int64")
    with rasterio.open(files["cloud"]) as c:
        cloud = c.read(1, window=win).astype("int64")
    mandatory = qc & 0b11  # 00 best quality, 01 nominal, 10 cloud detected, 11 not produced (ECOSTRESS L2 QC bits 0-1)
    valid = np.isfinite(lst) & (lst >= LST_VALID_K[0]) & (lst <= LST_VALID_K[1]) & (mandatory <= 1) & (cloud == 0)
    vals = lst[valid]
    return {"in_tile": True, "pixels": int(lst.size), "valid_pixels": int(valid.sum()), "cloud_pixels": int((cloud != 0).sum()),
            "qc_rejected": int((mandatory > 1).sum()), "pixel_size_m": round(res, 1),
            "lst_k_mean": round(float(vals.mean()), 2) if vals.size else None,
            "lst_k_min": round(float(vals.min()), 2) if vals.size else None, "lst_k_max": round(float(vals.max()), 2) if vals.size else None}


def _process_granule(g: dict, lat: float, lon: float, token: str, stages: list[dict], done) -> dict:
    meta = {"granule_id": g["granule_id"], "acquired_at": g["acquired_at"], "day_night": g["day_night"]}
    if not all(k in g["links"] for k in LAYERS):
        return done("DOWNLOAD_FAILED", "failed", "granule metadata lacks LST/QC/cloud links", **meta)
    files = {k: CACHE / g["granule_id"] / g["links"][k].rsplit("/", 1)[-1] for k in LAYERS}
    try:
        dl = {k: _download(g["links"][k], files[k], token) for k in LAYERS}
    except PermissionError as exc:
        return done("AUTH_FAILED", "failed", str(exc), **meta)
    except Exception as exc:  # noqa: BLE001
        return done("DOWNLOAD_FAILED", "failed", f"{type(exc).__name__}: {str(exc)[:160]}", **meta)
    stages.append({"stage": "GRANULE_DOWNLOADED", "status": "ok", "granule_id": g["granule_id"],
                   "detail": ", ".join(f"{k} {v['bytes'] // 1024} KB ({v['status']})" for k, v in dl.items()), "at": _now()})
    try:
        info = validate_files(files)
    except Exception as exc:  # noqa: BLE001
        for p in files.values():
            p.unlink(missing_ok=True)  # corrupt file: removed so the next run downloads it again
        return done("INVALID_FILE", "failed", f"{type(exc).__name__}: {str(exc)[:160]}", **meta)
    stages.append({"stage": "GRANULE_VALIDATED", "status": "ok", "granule_id": g["granule_id"],
                   "detail": f"{info['LST']['width']}x{info['LST']['height']} px, {info['LST']['crs']}, {info['LST']['dtype']}", "at": _now()})
    try:
        px = read_pixels(files, lat, lon)
    except Exception as exc:  # noqa: BLE001
        return done("INVALID_FILE", "failed", f"pixel read failed: {type(exc).__name__}", **meta)
    if not px.get("in_tile"):
        return done("NO_VALID_PIXELS", "unavailable", "the point lies outside this tile's raster", **meta)
    stages.append({"stage": "PIXELS_PROCESSED", "status": "ok", "granule_id": g["granule_id"],
                   "detail": f"{px['pixels']} px read; {px['valid_pixels']} valid, {px['cloud_pixels']} cloud, {px['qc_rejected']} QC-rejected", "at": _now()})
    if not px["valid_pixels"]:
        return done("NO_VALID_PIXELS", "unavailable", "all pixels at the point are cloud-covered or failed quality screening", result=px, **meta)
    result = {**px, "lst_c_mean": round(px["lst_k_mean"] - 273.15, 2), "unit": "K (°C also given)", "product": "ECOSTRESS L2T LSTE v002 (NASA LP DAAC)",
              "quantity": "land-surface temperature (not air temperature, not methane)", "acquired_at": g["acquired_at"], "granule_id": g["granule_id"],
              "point": {"lat": lat, "lon": lon}, "screening": "cloud mask = 0, QC mandatory bits 00/01, 180–360 K"}
    return done("VALID_OBSERVATION", "ok", f"{px['valid_pixels']} valid pixel(s), mean {result['lst_c_mean']} °C", result=result, **meta)


def process_point(lat: float, lon: float, days: int = 30, max_granules: int = 4) -> dict:
    """Run (or resume) the stages for the newest daytime granules covering the point until one yields a valid observation.

    Every attempted granule is stored with the stage it reached; the returned record is the first valid observation, or
    the last attempt when none is valid.
    """
    init_schema()
    token = os.environ.get("NASA_EARTHDATA_TOKEN")
    try:
        gs = discover(lat, lon, days=days)
    except Exception as exc:  # noqa: BLE001
        return _record({"lat": lat, "lon": lon, "stages": [], "stage": "DISCOVERY_FAILED", "status": "failed", "detail": f"CMR search failed: {type(exc).__name__}"})
    if not gs:
        return _record({"lat": lat, "lon": lon, "stages": [], "stage": "NO_GRANULE", "status": "unavailable",
                        "detail": f"no daytime ECOSTRESS L2T LSTE granule covers this point in the last {days} days"})
    last = None
    for g in gs[:max_granules]:
        stages: list[dict] = [{"stage": "GRANULE_DISCOVERED", "status": "ok", "granule_id": g["granule_id"],
                               "detail": f"{len(gs)} daytime granule(s) in {days} days; trying {g['granule_id']}", "at": _now()}]

        def done(stage, status, detail=None, _stages=stages, **kw):
            _stages.append({"stage": stage, "status": status, "detail": detail, "at": _now()})
            return _record({"lat": lat, "lon": lon, "stages": _stages, **kw, "stage": stage, "status": status, "detail": detail})

        if not token:
            return done("CREDENTIAL_REQUIRED", "blocked", "set NASA_EARTHDATA_TOKEN in backend/.env to download granules",
                        granule_id=g["granule_id"], acquired_at=g["acquired_at"], day_night=g["day_night"])
        last = _process_granule(g, lat, lon, token, stages, done)
        if last["stage"] in ("VALID_OBSERVATION", "AUTH_FAILED"):
            return last
    return last


def latest(lat: float, lon: float, tol_deg: float = 0.01) -> dict | None:
    init_schema()
    conn = connect()
    r = one(conn, """SELECT * FROM ecostress_processing WHERE ABS(lat-?)<=? AND ABS(lon-?)<=? ORDER BY id DESC LIMIT 1""", (lat, tol_deg, lon, tol_deg))
    conn.close()
    if not r:
        return None
    return {**{k: r[k] for k in ("id", "granule_id", "lat", "lon", "acquired_at", "day_night", "stage", "status", "detail", "updated_at")},
            "stages": json.loads(r["stages_json"]), "result": json.loads(r["result_json"]) if r["result_json"] else None,
            "thermal_evidence": r["stage"] == "VALID_OBSERVATION"}


def stage_counts() -> dict:
    init_schema()
    conn = connect()
    c = {r["stage"]: r["n"] for r in rows(conn, "SELECT stage, COUNT(*) n FROM ecostress_processing GROUP BY stage")}
    disc = one(conn, "SELECT COUNT(*) n FROM ground_truth_observation WHERE source='ecostress'")["n"]
    conn.close()
    return {"granules_discovered_catalogue": disc, "processing_runs_by_final_stage": c}
