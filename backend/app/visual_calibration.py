"""Visualization colour calibration for Sentinel-5P XCH4 seasonal deviation (one scale for every view and investigation).

Quantity
  seasonal deviation (ppb) = cell XCH4 − the cell's seasonal baseline, where the seasonal baseline is the pipeline's own
  rule (`live_pipeline.seasonal_baselines`): mean of the same grid cell's same-calendar-month values in the 2024–2025
  stored archive. It is the quantity behind the finding's "Deviation" and the anomaly analysis, so the colours never
  contradict the investigation panel.

Population (validated, deduplicated, one product)
  * archive: external_observation, source 'satellite_methane' (COPERNICUS/S5P/OFFL/L3_CH4, ppb), is_demo = 0,
    finite values inside the physical range 1500–2300 ppb; duplicate (grid cell, month) rows are averaged so each
    cell-month counts once;
  * live: live_observation of the same product with a stored seasonal baseline, one value per (grid cell, window end).

Scale
  symmetric diverging scale [−S, +S] with S = the 99th percentile of |seasonal deviation| over the union of both
  populations (rounded up to 1 ppb). Values beyond ±S are clipped to the end colours and the legend says so; the actual
  value is always shown in text. This is a *display* range, unrelated to the ML model's classification threshold.

Cache
  stored in `visual_calibration` keyed by method version + a data fingerprint (row counts and latest periods/windows);
  recomputed only when the fingerprint changes.
"""
from __future__ import annotations

import json
import math
import time
from collections import defaultdict
from datetime import datetime, timezone

from .db import connect

METHOD_VERSION = "s5p-ch4-seasonal-deviation-p99abs/v1"
PRODUCT = "COPERNICUS/S5P/OFFL/L3_CH4"
VALID_RANGE = (1500.0, 2300.0)
SCHEMA = """CREATE TABLE IF NOT EXISTS visual_calibration (
    method TEXT NOT NULL, fingerprint TEXT NOT NULL, computed_at TEXT NOT NULL, payload TEXT NOT NULL,
    PRIMARY KEY (method, fingerprint))"""
_MEMO: dict[str, dict] = {}


def _valid(v) -> bool:
    return v is not None and isinstance(v, (int, float)) and math.isfinite(v) and VALID_RANGE[0] <= v <= VALID_RANGE[1]


def _fingerprint(conn) -> str:
    a = conn.execute("SELECT COUNT(*), MAX(period), MAX(retrieval_at) FROM external_observation WHERE source_code='satellite_methane' AND COALESCE(is_demo,0)=0").fetchone()
    b = conn.execute("SELECT COUNT(*), MAX(window_end), MAX(retrieval_at) FROM live_observation WHERE dataset=?", (PRODUCT,)).fetchone()
    return json.dumps([list(a), list(b)])


def seasonal_baseline_table(conn) -> dict[tuple[str, int], float]:
    """(grid cell, calendar month) -> mean of that cell's deduplicated same-month archive values (pipeline rule)."""
    cell_month: dict[tuple[str, str], list[float]] = defaultdict(list)
    for r in conn.execute("SELECT grid_cell, period, value FROM external_observation WHERE source_code='satellite_methane' AND COALESCE(is_demo,0)=0"):
        if _valid(r["value"]):
            cell_month[(r["grid_cell"], r["period"])].append(float(r["value"]))
    by: dict[tuple[str, int], list[float]] = defaultdict(list)
    for (g, p), vals in cell_month.items():
        by[(g, int(p[5:7]))].append(sum(vals) / len(vals))  # duplicates averaged: one value per cell-month
    return {k: sum(v) / len(v) for k, v in by.items()}


def _q(sorted_vals: list[float], p: float) -> float:
    return sorted_vals[min(len(sorted_vals) - 1, max(0, int(round(p * (len(sorted_vals) - 1)))))]


def _compute(conn) -> dict:
    t0 = time.time()
    base = seasonal_baseline_table(conn)
    cell_month: dict[tuple[str, str], list[float]] = defaultdict(list)
    rejected = 0
    for r in conn.execute("SELECT grid_cell, period, value FROM external_observation WHERE source_code='satellite_methane' AND COALESCE(is_demo,0)=0"):
        if _valid(r["value"]):
            cell_month[(r["grid_cell"], r["period"])].append(float(r["value"]))
        else:
            rejected += 1
    duplicates = sum(1 for v in cell_month.values() if len(v) > 1)
    archive = [sum(v) / len(v) - base[(g, int(p[5:7]))] for (g, p), v in cell_month.items() if (g, int(p[5:7])) in base]
    live_seen: dict[tuple[str, str], float] = {}
    for r in conn.execute("SELECT grid_cell, window_end, value, seasonal_baseline FROM live_observation WHERE dataset=? AND value IS NOT NULL AND seasonal_baseline IS NOT NULL", (PRODUCT,)):
        if _valid(r["value"]) and _valid(r["seasonal_baseline"]):
            live_seen[(r["grid_cell"], r["window_end"])] = float(r["value"]) - float(r["seasonal_baseline"])
    live = list(live_seen.values())
    both = sorted(abs(x) for x in archive + live)
    if not both:
        raise ValueError("no validated observations to calibrate on")
    s = float(math.ceil(_q(both, 0.99)))

    def stats(vals: list[float]) -> dict:
        v = sorted(vals)
        if not v:
            return {"n": 0}
        return {"n": len(v), **{f"p{int(p * 100)}": round(_q(v, p), 2) for p in (0.01, 0.05, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99)},
                "min": round(v[0], 2), "max": round(v[-1], 2), "skew": round(_skew(v), 2),
                "clipped_pct": round(100 * sum(abs(x) > s for x in v) / len(v), 2)}

    return {
        "method": METHOD_VERSION,
        "quantity": "seasonal deviation (ppb): cell XCH4 minus the same cell's same-calendar-month mean of the 2024–2025 archive",
        "product": PRODUCT, "unit": "ppb",
        "scale": {"kind": "diverging", "min": -s, "max": s, "zero": "seasonal baseline", "clip": f"|deviation| > {s:g} ppb drawn in the end colour"},
        "definition": "S = 99th percentile of |seasonal deviation| over the validated, deduplicated archive + live population, rounded up to 1 ppb",
        "population": {"archive_cell_months": len(archive), "live_cell_windows": len(live), "rejected_invalid": rejected,
                       "duplicate_cell_months_merged": duplicates, "valid_range_ppb": list(VALID_RANGE)},
        "archive": stats(archive), "live": stats(live), "combined_abs": stats(both),
        "limitations": [
            "Archive months (2024–2025) are part of their own baseline (pipeline rule), so archive deviations are about half "
            "the year-over-year difference and centred on 0; live windows are compared with the earlier archive and also "
            "contain the secular methane growth since then, so they skew positive.",
            "A display range, not an anomaly threshold: the ML model's classification threshold is separate and unchanged.",
        ],
        "computed_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "compute_seconds": round(time.time() - t0, 2),
    }


def _skew(v: list[float]) -> float:
    n = len(v)
    if n < 3:
        return 0.0
    m = sum(v) / n
    sd = math.sqrt(sum((x - m) ** 2 for x in v) / n)
    return 0.0 if sd == 0 else sum((x - m) ** 3 for x in v) / n / sd ** 3


def calibration(force: bool = False) -> dict:
    conn = connect()
    try:
        conn.execute(SCHEMA)
        fp = _fingerprint(conn)
        key = METHOD_VERSION + fp
        if not force and key in _MEMO:
            return _MEMO[key]
        row = None if force else conn.execute("SELECT payload FROM visual_calibration WHERE method=? AND fingerprint=?", (METHOD_VERSION, fp)).fetchone()
        if row:
            out = {**json.loads(row["payload"]), "cached": True}
        else:
            out = {**_compute(conn), "fingerprint": fp}
            conn.execute("INSERT OR REPLACE INTO visual_calibration (method, fingerprint, computed_at, payload) VALUES (?,?,?,?)",
                         (METHOD_VERSION, fp, out["computed_at"], json.dumps(out)))
            conn.commit()
            out = {**out, "cached": False}
        _MEMO[key] = out
        return out
    finally:
        conn.close()
