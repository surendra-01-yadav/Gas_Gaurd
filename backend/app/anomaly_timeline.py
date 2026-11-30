"""Measured temporal frames around an anomaly, for the 3D anomaly view's playback timeline.

Every frame is a set of stored Sentinel-5P XCH4 cells (0.25 deg grid, ~27.75 km) around a location:

  monthly   external_observation, source_code 'satellite_methane' (COPERNICUS/S5P/OFFL/L3_CH4 monthly median
            composites, the stored archive); demo rows excluded; duplicate (cell, month) rows averaged
  live      live_observation 30-day median windows (one frame per distinct window end; cells of every investigation of
            that window merged by grid cell, the most recently retrieved row winning)

Per cell
  value_ppb                measured XCH4
  seasonal_baseline_ppb    the pipeline's seasonal baseline (same grid cell, same calendar month, mean of the 2024–2025
                           archive: `live_pipeline.seasonal_baselines`); live cells keep the baseline stored with the
                           investigation, so the value equals the finding's
  seasonal_deviation_ppb   value − seasonal baseline: THE quantity shown and coloured by every anomaly view (the same
                           quantity as the finding's "Deviation"); null when the cell has no archive baseline
  enhancement_ppb          value − median of the frame's cells within context_km (kept for reference only: for small
                           live areas this median comes from very few cells and is not a meaningful background)

at_location is the observed footprint's own cell (within 5 km of the requested point) or null — never a neighbouring cell
and never a 0 standing in for a missing value. Nothing is interpolated in time; months without stored cells are absent.
"""
from __future__ import annotations

import json
import math
import statistics
from collections import defaultdict

from .db import connect
from .visual_calibration import VALID_RANGE, seasonal_baseline_table

MONTHLY_SOURCE = "satellite_methane"
CH4_LIVE_DATASET = "COPERNICUS/S5P/OFFL/L3_CH4"
SITE_KM = 5.0
_BASE_MEMO: dict[str, dict] = {}


def _box(lat: float, lon: float, km: float) -> tuple[float, float, float, float]:
    dlat = km / 111.32
    dlon = km / (111.32 * max(0.2, math.cos(math.radians(lat))))
    return lat - dlat, lat + dlat, lon - dlon, lon + dlon


def _dist_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    x = math.radians(lon2 - lon1) * math.cos(math.radians((lat1 + lat2) / 2))
    y = math.radians(lat2 - lat1)
    return 6371.0 * math.hypot(x, y)


def _valid(v) -> bool:
    return v is not None and math.isfinite(v) and VALID_RANGE[0] <= v <= VALID_RANGE[1]


def _baselines(conn) -> dict:
    fp = json.dumps(list(conn.execute(
        "SELECT COUNT(*), MAX(period), MAX(retrieval_at) FROM external_observation WHERE source_code='satellite_methane' AND COALESCE(is_demo,0)=0").fetchone()))
    if fp not in _BASE_MEMO:
        _BASE_MEMO.clear()
        _BASE_MEMO[fp] = seasonal_baseline_table(conn)
    return _BASE_MEMO[fp]


def _frame(kind: str, key: str, date: str, label: str, product: str, rows: list[dict],
           lat: float, lon: float, radius_km: float, extra: dict | None = None) -> dict | None:
    vals = [r["value"] for r in rows]
    if len(vals) < 3:
        return None
    ref = statistics.median(vals)
    cells = []
    for r in rows:
        if _dist_km(lat, lon, r["lat"], r["lon"]) > radius_km:
            continue
        b = r.get("baseline")
        cells.append({
            "lat": r["lat"], "lon": r["lon"], "grid_cell": r["grid_cell"], "value_ppb": round(r["value"], 3),
            "seasonal_baseline_ppb": round(b, 3) if b is not None else None,
            "seasonal_deviation_ppb": round(r["value"] - b, 3) if b is not None else None,
            "enhancement_ppb": round(r["value"] - ref, 3),
        })
    if not cells:
        return None
    own = min(cells, key=lambda c: _dist_km(lat, lon, c["lat"], c["lon"]))
    own_d = _dist_km(lat, lon, own["lat"], own["lon"])
    at = None
    if own_d <= SITE_KM:
        at = {"value_ppb": own["value_ppb"], "seasonal_baseline_ppb": own["seasonal_baseline_ppb"],
              "seasonal_deviation_ppb": own["seasonal_deviation_ppb"], "enhancement_ppb": own["enhancement_ppb"],
              "distance_km": round(own_d, 2)}
    devs = [c["seasonal_deviation_ppb"] for c in cells if c["seasonal_deviation_ppb"] is not None]
    return {"kind": kind, "key": key, "date": date, "label": label, "product": product,
            "reference_median_ppb": round(ref, 3), "reference_cells": len(vals), "cells": cells, "at_location": at,
            "peak_deviation_ppb": max(devs) if devs else None,
            "peak_enhancement_ppb": max(c["enhancement_ppb"] for c in cells), **(extra or {})}


def anomaly_timeline(lat: float, lon: float, radius_km: float = 60.0, context_km: float = 150.0) -> dict:
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError("lat/lon out of range")
    radius_km = max(10.0, min(150.0, radius_km))
    context_km = max(radius_km, min(300.0, context_km))
    s, n, w, e = _box(lat, lon, context_km)
    conn = connect()
    frames: list[dict] = []
    try:
        base = _baselines(conn)
        monthly: dict[str, dict[str, list]] = defaultdict(dict)
        dates: dict[str, str] = {}
        for r in conn.execute(
            """SELECT period, observation_date, grid_cell, lat, lon, value FROM external_observation
               WHERE source_code=? AND COALESCE(is_demo,0)=0 AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?""",
            (MONTHLY_SOURCE, s, n, w, e),
        ):
            if not _valid(r["value"]) or _dist_km(lat, lon, r["lat"], r["lon"]) > context_km:
                continue
            slot = monthly[r["period"]].setdefault(r["grid_cell"], [r["lat"], r["lon"], []])
            slot[2].append(float(r["value"]))  # duplicate cell-month rows are averaged below
            dates[r["period"]] = r["observation_date"]
        for period in sorted(monthly):
            month = int(period[5:7])
            rows = [{"grid_cell": g, "lat": la, "lon": lo, "value": sum(v) / len(v), "baseline": base.get((g, month))}
                    for g, (la, lo, v) in monthly[period].items()]
            f = _frame("monthly", f"m:{period}", dates[period], f"{period} · monthly median composite",
                       "Sentinel-5P TROPOMI OFFL L3 CH4 monthly median (stored archive)", rows, lat, lon, radius_km)
            if f:
                frames.append(f)

        windows: dict[str, dict] = {}
        for r in conn.execute(
            """SELECT investigation_id, grid_cell, lat, lon, value, seasonal_baseline, window_start, window_end, retrieval_at
               FROM live_observation WHERE dataset=? AND value IS NOT NULL AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
               ORDER BY retrieval_at""",
            (CH4_LIVE_DATASET, s, n, w, e),
        ):
            if not _valid(r["value"]) or _dist_km(lat, lon, r["lat"], r["lon"]) > context_km:
                continue
            win = windows.setdefault(r["window_end"], {"start": r["window_start"], "cells": {}, "invs": set()})
            month = int(str(r["window_end"])[5:7])
            b = r["seasonal_baseline"] if _valid(r["seasonal_baseline"]) else base.get((r["grid_cell"], month))
            win["cells"][r["grid_cell"]] = {"grid_cell": r["grid_cell"], "lat": r["lat"], "lon": r["lon"], "value": float(r["value"]), "baseline": b}
            win["invs"].add(r["investigation_id"])
            win["latest"] = r["investigation_id"]
        for end in sorted(windows):
            win = windows[end]
            f = _frame("live", f"l:{end}", end, f"30-day median to {end[:10]}",
                       "Sentinel-5P TROPOMI OFFL L3 CH4 30-day median (live investigation)", list(win["cells"].values()), lat, lon,
                       radius_km, {"investigation_id": win["latest"], "investigations": len(win["invs"]), "window_start": win["start"], "window_end": end})
            if f:
                frames.append(f)
    finally:
        conn.close()
    frames.sort(key=lambda f: f["date"])
    return {
        "lat": lat, "lon": lon, "radius_km": radius_km, "context_km": context_km, "frames": frames,
        "quantity": "seasonal deviation = cell XCH4 minus the same cell's same-calendar-month mean of the 2024–2025 archive (ppb); "
                    "the pipeline's own baseline, i.e. the finding's 'Deviation'",
        "note": "Measured frames only. Months with no stored cells near the location are absent; nothing is interpolated in time. "
                "at_location is the footprint's own cell or null.",
    }
