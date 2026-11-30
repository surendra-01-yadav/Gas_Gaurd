"""Multi-pollutant atmospheric pipelines (Sentinel-5P TROPOMI L3 via Earth Engine).

Each pollutant is an independent scientific target with its own product, band, quality rule, units, physical range,
baseline, anomaly method, model-registry entries and limitations. Nothing is shared across pollutants except generic
code (resolution of the AOI, neighbourhood statistics, storage).

* Pipeline A (historical): monthly median composites 2024-01..2025-12 from the OFFL product, sampled on the same
  27.75 km grid as the methane archive, validated (coordinates, numeric, physical range) with rejection reasons kept.
  Raw Earth Engine exports are preserved under data/external/pollutants/<code>/.
* Baselines: per grid cell and calendar month (median + MAD) and the India-wide monthly median (background).
* Model: for pollutants without an independent labelled dataset, supervised training is NOT justified; the registered
  method is a transparent robust seasonal-baseline anomaly detector, evaluated on a 2025 holdout against 2024-only
  baselines. Methane keeps its own supervised pipeline (ml_supervised) and is not modelled here.
* Pipeline B (live): NRTI product (near-real-time, hours of latency), 30-day median window ending at the newest
  overpass, the SAME features and baseline lookup as the historical pipeline. Historical data are only a baseline,
  never a substitute for missing live data.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np

from .db import connect, one, rows

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data/external/pollutants"
MODEL_DIR = ROOT / "data/models"
SCALE_M = 27750
WINDOW_DAYS = 30
PRIOR_WINDOWS = 3
PREPROCESSING_VERSION = "pp-pollutant-v1"
FEATURE_VERSION = "feat-pollutant-v2"  # v2: per-cell robust spread (v1 used same-month MAD, which is 0 with one year)
HIST_PERIOD = ("2019-01", "2026-10")  # all six OFFL L3 products start in 2018; 2026-10 = last complete month
DU = 1 / 4.4615e-4  # mol/m^2 -> Dobson units

POLLUTANTS: dict[str, dict] = {
    "CH4": {
        "name": "Methane", "formula": "CH₄", "pipeline": "methane",
        "offl": "COPERNICUS/S5P/OFFL/L3_CH4", "nrti": None, "band": "CH4_column_volume_mixing_ratio_dry_air_bias_corrected",
        "unit": "ppb", "factor": 1.0, "raw_unit": "ppb", "valid_raw": (1500.0, 2500.0), "quality": None,
        "resolution": "5.5 × 7 km pixels; 27.75 km analysis cells", "latency": "OFFL only, typically 2–6 days",
        "measures": "Column-averaged dry-air mole fraction XCH4",
        "visual": "enhancement cells + illustrative ground plume for flagged cells", "ramp": "methane",
        "notes": "Supervised plume classifier (experimental) + Isolation Forest; see the methane pipeline.",
    },
    "NO2": {
        "name": "Nitrogen dioxide", "formula": "NO₂", "pipeline": "baseline",
        "offl": "COPERNICUS/S5P/OFFL/L3_NO2", "nrti": "COPERNICUS/S5P/NRTI/L3_NO2", "band": "tropospheric_NO2_column_number_density",
        "unit": "µmol/m²", "factor": 1e6, "raw_unit": "mol/m²", "valid_raw": (-2e-4, 2e-3), "quality": ("cloud_fraction", 0.3),
        "resolution": "3.5 × 5.5 km pixels; 27.75 km analysis cells", "latency": "NRTI ~3 h; OFFL ~5 days",
        "measures": "Tropospheric NO₂ vertical column (combustion: traffic, power plants, industry, fires)",
        "visual": "spatial concentration heatmap; no plume rendering", "ramp": "no2",
        "notes": "Short lifetime (hours), so enhancements sit near sources; strong weekday and seasonal cycles.",
    },
    "SO2": {
        "name": "Sulfur dioxide", "formula": "SO₂", "pipeline": "baseline",
        "offl": "COPERNICUS/S5P/OFFL/L3_SO2", "nrti": "COPERNICUS/S5P/NRTI/L3_SO2", "band": "SO2_column_number_density",
        "unit": "DU", "factor": DU, "raw_unit": "mol/m²", "valid_raw": (-5e-3, 5e-2), "quality": ("cloud_fraction", 0.3),
        "resolution": "3.5 × 5.5 km pixels; 27.75 km analysis cells", "latency": "NRTI ~3 h; OFFL ~5 days",
        "measures": "SO₂ total vertical column (planetary-boundary-layer assumption; coal power, smelters, volcanoes)",
        "visual": "concentration cells; plume-like rendering not used (column noise is high)", "ramp": "so2",
        "notes": "Anthropogenic SO₂ columns are close to the detection limit; single-pixel values are very noisy and can be negative.",
    },
    "CO": {
        "name": "Carbon monoxide", "formula": "CO", "pipeline": "baseline",
        "offl": "COPERNICUS/S5P/OFFL/L3_CO", "nrti": "COPERNICUS/S5P/NRTI/L3_CO", "band": "CO_column_number_density",
        "unit": "mmol/m²", "factor": 1e3, "raw_unit": "mol/m²", "valid_raw": (0.0, 0.2), "quality": None,
        "resolution": "7 × 5.5 km pixels; 27.75 km analysis cells", "latency": "NRTI ~3 h; OFFL ~5 days",
        "measures": "CO total vertical column (biomass burning, combustion; long-range transport)",
        "visual": "atmospheric distribution heatmap", "ramp": "co",
        "notes": "Long lifetime (weeks to months): CO patterns are dominated by transport, not by local sources.",
    },
    "HCHO": {
        "name": "Formaldehyde", "formula": "HCHO", "pipeline": "baseline",
        "offl": "COPERNICUS/S5P/OFFL/L3_HCHO", "nrti": "COPERNICUS/S5P/NRTI/L3_HCHO", "band": "tropospheric_HCHO_column_number_density",
        "unit": "µmol/m²", "factor": 1e6, "raw_unit": "mol/m²", "valid_raw": (-5e-4, 2e-3), "quality": ("cloud_fraction", 0.3),
        "resolution": "3.5 × 5.5 km pixels; 27.75 km analysis cells", "latency": "NRTI ~3 h; OFFL ~5 days",
        "measures": "Tropospheric HCHO column (VOC oxidation: vegetation, fires, industry)",
        "visual": "concentration heatmap", "ramp": "hcho",
        "notes": "Dominated by biogenic and fire VOC emissions; noisy single retrievals.",
    },
    "O3": {
        "name": "Ozone (total column)", "formula": "O₃", "pipeline": "baseline",
        "offl": "COPERNICUS/S5P/OFFL/L3_O3", "nrti": "COPERNICUS/S5P/NRTI/L3_O3", "band": "O3_column_number_density",
        "unit": "DU", "factor": DU, "raw_unit": "mol/m²", "valid_raw": (0.05, 0.3), "quality": ("cloud_fraction", 0.5),
        "resolution": "3.5 × 5.5 km pixels; 27.75 km analysis cells", "latency": "NRTI ~3 h; OFFL ~5 days",
        "measures": "Total ozone column, mostly stratospheric",
        "visual": "total-column distribution (not a surface air-quality field)", "ramp": "o3",
        "notes": "About 90% of the column is stratospheric: anomalies reflect meteorology, not ground-level pollution.",
    },
    "AER_AI": {
        "name": "Absorbing aerosol index", "formula": "UV-AI", "pipeline": "baseline",
        "offl": "COPERNICUS/S5P/OFFL/L3_AER_AI", "nrti": "COPERNICUS/S5P/NRTI/L3_AER_AI", "band": "absorbing_aerosol_index",
        "unit": "index", "factor": 1.0, "raw_unit": "unitless", "valid_raw": (-10.0, 20.0), "quality": None,
        "resolution": "3.5 × 5.5 km pixels; 27.75 km analysis cells", "latency": "NRTI ~3 h; OFFL ~5 days",
        "measures": "UV absorbing aerosol index (354/388 nm): smoke and desert dust; positive = absorbing aerosol",
        "visual": "aerosol indicator field", "ramp": "aer",
        "notes": "Indicator, not a mass concentration; sensitive to aerosol height; clouds give near-zero or negative values.",
    },
}
SUPERVISED_LABELS = {
    "CH4": "Carbon Mapper / NASA EMIT verified plume detections with EMIT scene coverage as negative evidence (see ml_labels).",
}
for _c in POLLUTANTS:
    POLLUTANTS[_c]["supervised_labels"] = SUPERVISED_LABELS.get(_c)

SCHEMA = """
CREATE TABLE IF NOT EXISTS pollutant_observation (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pollutant TEXT NOT NULL,
    period TEXT NOT NULL,
    grid_cell TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    value_raw REAL NOT NULL,
    value REAL NOT NULL,
    unit TEXT NOT NULL,
    n_valid INTEGER,
    quality_mean REAL,
    product TEXT NOT NULL,
    raw_file TEXT NOT NULL,
    ingested_at TEXT NOT NULL,
    UNIQUE(pollutant, period, grid_cell)
);
CREATE INDEX IF NOT EXISTS idx_pollobs_p ON pollutant_observation(pollutant, period);
CREATE TABLE IF NOT EXISTS pollutant_rejected (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pollutant TEXT NOT NULL,
    period TEXT NOT NULL,
    row_number INTEGER NOT NULL,
    reason TEXT NOT NULL,
    raw TEXT NOT NULL,
    UNIQUE(pollutant, period, row_number)
);
CREATE TABLE IF NOT EXISTS pollutant_ingest_month (
    pollutant TEXT NOT NULL,
    period TEXT NOT NULL,
    status TEXT NOT NULL,
    images INTEGER,
    exported_rows INTEGER,
    valid_rows INTEGER,
    rejected_rows INTEGER,
    duplicate_rows INTEGER,
    raw_file TEXT,
    raw_sha256 TEXT,
    message TEXT,
    finished_at TEXT NOT NULL,
    PRIMARY KEY (pollutant, period)
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def init_pollutant_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    have = {r[1] for r in conn.execute("PRAGMA table_info(live_investigation)")}
    if have and "pollutant" not in have:
        conn.execute("ALTER TABLE live_investigation ADD COLUMN pollutant TEXT")  # additive; NULL = methane (pre-existing rows)
    conn.commit()
    conn.close()


def _cfg(code: str) -> dict:
    c = POLLUTANTS.get((code or "").upper())
    if not c:
        raise ValueError(f"Unknown pollutant {code}. Supported: {', '.join(POLLUTANTS)}.")
    return c


def _months(a: str, b: str) -> list[str]:
    y, m = map(int, a.split("-"))
    out = []
    while f"{y:04d}-{m:02d}" <= b:
        out.append(f"{y:04d}-{m:02d}")
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return out


def _next_month(p: str) -> str:
    y, m = map(int, p.split("-"))
    return f"{y + (m == 12):04d}-{1 if m == 12 else m + 1:02d}-01"


def grid_key(lat: float, lon: float) -> str:
    return f"{round(lat * 4) / 4:.2f}:{round(lon * 4) / 4:.2f}"


# ---------------------------------------------------------------------------
# Pipeline A: historical ingestion + validation
# ---------------------------------------------------------------------------

def _masked(ee, col, cfg):
    band = cfg["band"]
    if cfg["quality"]:
        qb, qmax = cfg["quality"]

        def f(img):
            return img.select(band).updateMask(img.select(qb).lte(qmax)).addBands(img.select(qb))
        return col.map(f)
    return col.select([band])


def _export_month(ee, region, cfg: dict, code: str, period: str) -> tuple[bytes, int, Path]:
    import requests
    col = ee.ImageCollection(cfg["offl"]).filterDate(f"{period}-01", _next_month(period)).filterBounds(region)
    n = int(col.size().getInfo())
    if n == 0:
        raise RuntimeError(f"No {cfg['offl']} images for {period}")
    masked = _masked(ee, col, cfg)
    band = cfg["band"]
    img = masked.select(band).median().rename("value").addBands(masked.select(band).count().rename("n_valid"))
    if cfg["quality"]:
        img = img.addBands(col.select(cfg["quality"][0]).mean().rename("quality_mean"))
    sample = img.sample(region=region, scale=SCALE_M, geometries=True, tileScale=4)
    url = sample.getDownloadURL(filetype="CSV")
    last = None
    for attempt in range(3):
        try:
            r = requests.get(url, timeout=300)
            r.raise_for_status()
            folder = RAW_DIR / code
            folder.mkdir(parents=True, exist_ok=True)
            path = folder / f"{code.lower()}_{period}.csv"
            path.write_bytes(r.content)
            return r.content, n, path
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(2 ** attempt)
    raise RuntimeError(f"Export download failed: {last}")


def _parse_month(content: bytes, cfg: dict) -> tuple[list[dict], list[dict], int]:
    lo, hi = cfg["valid_raw"]
    good, bad, seen, dup = [], [], set(), 0
    for n, row in enumerate(csv.DictReader(io.StringIO(content.decode("utf-8", errors="replace"))), start=1):
        reason = None
        try:
            geo = json.loads(row.get(".geo") or "{}")
            lon, lat = geo["coordinates"][:2]
            lat, lon = float(lat), float(lon)
        except (KeyError, ValueError, TypeError, json.JSONDecodeError):
            lat = lon = None
            reason = "missing or unparseable geometry"
        try:
            v = float(row.get("value")) if row.get("value") not in (None, "") else None
        except ValueError:
            v = None
        if reason is None and (lat is None or not (-90 <= lat <= 90 and -180 <= lon <= 180)):
            reason = "invalid coordinates"
        if reason is None and (v is None or not math.isfinite(v)):
            reason = "missing or non-numeric value"
        if reason is None and not (lo <= v <= hi):
            reason = f"outside physical range [{lo}, {hi}] {cfg['raw_unit']}"
        if reason:
            bad.append({"row_number": n, "reason": reason, "raw": json.dumps(row)[:600]})
            continue
        key = grid_key(lat, lon)
        if key in seen:
            dup += 1
            continue
        seen.add(key)
        nv = row.get("n_valid")
        qm = row.get("quality_mean")
        good.append({"grid_cell": key, "lat": lat, "lon": lon, "value_raw": v, "value": v * cfg["factor"],
                     "n_valid": int(float(nv)) if nv not in (None, "") else None,
                     "quality_mean": float(qm) if qm not in (None, "") else None})
    return good, bad, dup


def ingest(code: str, start: str = HIST_PERIOD[0], end: str = HIST_PERIOD[1], force: bool = False) -> dict:
    """Idempotent monthly ingestion for one pollutant (months already stored are skipped unless force)."""
    cfg = _cfg(code)
    code = code.upper()
    if cfg["pipeline"] == "methane":
        raise ValueError("Methane uses the existing archive (external_observation); it is not re-ingested here.")
    init_pollutant_schema()
    from .live_providers import _ee, _india_ee_geometry
    ee = _ee()
    region = _india_ee_geometry(ee)
    report = {"pollutant": code, "months": [], "errors": []}
    conn = connect()
    done = {r["period"] for r in rows(conn, "SELECT period FROM pollutant_ingest_month WHERE pollutant=? AND status='ok'", (code,))}
    conn.close()
    for period in _months(start, end):
        if period in done and not force:
            report["months"].append({"period": period, "status": "skipped (already ingested)"})
            continue
        try:
            content, n_img, path = _export_month(ee, region, cfg, code, period)
            good, bad, dup = _parse_month(content, cfg)
            conn = connect()
            conn.execute("DELETE FROM pollutant_observation WHERE pollutant=? AND period=?", (code, period)) if force else None
            conn.executemany(
                """INSERT OR IGNORE INTO pollutant_observation (pollutant,period,grid_cell,lat,lon,value_raw,value,unit,n_valid,quality_mean,
                   product,raw_file,ingested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                [(code, period, g["grid_cell"], g["lat"], g["lon"], g["value_raw"], g["value"], cfg["unit"], g["n_valid"], g["quality_mean"],
                  cfg["offl"], str(path.relative_to(ROOT)), _now()) for g in good])
            conn.executemany("INSERT OR IGNORE INTO pollutant_rejected (pollutant,period,row_number,reason,raw) VALUES (?,?,?,?,?)",
                             [(code, period, b["row_number"], b["reason"], b["raw"]) for b in bad])
            conn.execute("""INSERT OR REPLACE INTO pollutant_ingest_month (pollutant,period,status,images,exported_rows,valid_rows,rejected_rows,
                            duplicate_rows,raw_file,raw_sha256,message,finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                         (code, period, "ok", n_img, len(good) + len(bad) + dup, len(good), len(bad), dup, str(path.relative_to(ROOT)),
                          hashlib.sha256(content).hexdigest(), None, _now()))
            conn.commit()
            conn.close()
            report["months"].append({"period": period, "status": "ok", "valid": len(good), "rejected": len(bad), "images": n_img})
        except Exception as exc:  # noqa: BLE001 - record per-month failure and continue
            conn = connect()
            conn.execute("""INSERT OR REPLACE INTO pollutant_ingest_month (pollutant,period,status,message,finished_at) VALUES (?,?,?,?,?)""",
                         (code, period, "failed", f"{type(exc).__name__}: {str(exc)[:300]}", _now()))
            conn.commit()
            conn.close()
            report["errors"].append(f"{period}: {type(exc).__name__}: {str(exc)[:200]}")
    return report


# ---------------------------------------------------------------------------
# Preprocessing report, baselines, features (shared by Pipeline A and B)
# ---------------------------------------------------------------------------

def _frame(code: str):
    import pandas as pd
    conn = connect()
    df = pd.DataFrame(rows(conn, "SELECT period, grid_cell, lat, lon, value, n_valid, quality_mean FROM pollutant_observation WHERE pollutant=?", (code,)))
    conn.close()
    return df


def report(code: str) -> dict:
    cfg = _cfg(code)
    code = code.upper()
    init_pollutant_schema()
    if cfg["pipeline"] == "methane":
        conn = connect()
        r = one(conn, """SELECT COUNT(*) n, COUNT(DISTINCT grid_cell) cells, MIN(period) a, MAX(period) b, COUNT(DISTINCT period) months
                         FROM external_observation WHERE source_code='satellite_methane' AND is_demo=0""")
        conn.close()
        return {"pollutant": code, "source_table": "external_observation (methane archive)", "valid_rows": r["n"], "cells": r["cells"],
                "periods": [r["a"], r["b"]], "months": r["months"], "preprocessing_version": "methane pipeline (ml_satellite / ml_supervised)"}
    conn = connect()
    months = rows(conn, "SELECT * FROM pollutant_ingest_month WHERE pollutant=? ORDER BY period", (code,))
    reasons = rows(conn, "SELECT reason, COUNT(*) n FROM pollutant_rejected WHERE pollutant=? GROUP BY reason ORDER BY n DESC", (code,))
    stats = one(conn, """SELECT COUNT(*) n, COUNT(DISTINCT grid_cell) cells, MIN(value) mn, MAX(value) mx, AVG(value) mean,
                                AVG(n_valid) nv, MIN(lat) s, MAX(lat) nn, MIN(lon) w, MAX(lon) e FROM pollutant_observation WHERE pollutant=?""", (code,))
    conn.close()
    ok = [m for m in months if m["status"] == "ok"]
    expected = _months(*HIST_PERIOD)
    df = _frame(code)
    pct = {}
    if len(df):
        pct = {f"p{q}": round(float(np.percentile(df["value"], q)), 4) for q in (1, 5, 50, 95, 99)}
    digest = hashlib.sha256("|".join(f"{m['period']}:{m['raw_sha256']}" for m in ok).encode()).hexdigest()[:12] if ok else None
    return {
        "pollutant": code, "name": cfg["name"], "product": cfg["offl"], "band": cfg["band"], "unit": cfg["unit"],
        "raw_unit": cfg["raw_unit"], "unit_conversion": f"value = raw × {cfg['factor']:g}",
        "quality_rule": (f"{cfg['quality'][0]} ≤ {cfg['quality'][1]} (pixel mask before the monthly median)" if cfg["quality"] else
                         "no cloud band in the L3 product; Earth Engine L3 already applies the product qa_value filter"),
        "physical_range_raw": cfg["valid_raw"], "aggregation": "monthly median of all valid overpasses, sampled at 27.75 km",
        "preprocessing_version": PREPROCESSING_VERSION, "feature_version": FEATURE_VERSION,
        "dataset_version": f"{code.lower()}-hist-{digest}" if digest else None,
        "months_expected": len(expected), "months_ingested": len(ok), "months_failed": [m["period"] for m in months if m["status"] == "failed"],
        "months_missing": [p for p in expected if p not in {m["period"] for m in ok}],
        "exported_rows": sum(m["exported_rows"] or 0 for m in ok), "valid_rows": stats["n"] if stats else 0,
        "rejected_rows": sum(m["rejected_rows"] or 0 for m in ok), "duplicate_rows": sum(m["duplicate_rows"] or 0 for m in ok),
        "rejection_reasons": reasons, "grid_cells": stats["cells"] if stats else 0,
        "geographic_extent": [stats["w"], stats["s"], stats["e"], stats["nn"]] if stats and stats["n"] else None,
        "value_distribution": {"min": stats["mn"], "max": stats["mx"], "mean": stats["mean"], **pct} if stats and stats["n"] else None,
        "mean_valid_overpasses_per_cell_month": round(stats["nv"], 1) if stats and stats["nv"] else None,
        "per_month": [{k: m[k] for k in ("period", "status", "images", "valid_rows", "rejected_rows", "duplicate_rows")} for m in months],
        "raw_files": f"data/external/pollutants/{code}/",
    }


def neighbour_stats(df, value_col: str = "value", period_col: str = "period"):
    from scipy.spatial import cKDTree
    df = df.copy()
    df["nbr_mean"] = np.nan
    df["neighbour_count"] = 0
    for _, idx in df.groupby(period_col).groups.items():
        sub = df.loc[idx]
        pts = sub[["lat", "lon"]].to_numpy(float)
        vals = sub[value_col].to_numpy(float)
        tree = cKDTree(pts)
        means, counts = [], []
        for i, nb in enumerate(tree.query_ball_point(pts, 0.40)):
            nb = [j for j in nb if j != i and np.isfinite(vals[j])]
            counts.append(len(nb))
            means.append(float(np.mean(vals[nb])) if nb else np.nan)
        df.loc[idx, "nbr_mean"] = means
        df.loc[idx, "neighbour_count"] = counts
    df["local_enhancement"] = df[value_col] - df["nbr_mean"]
    return df


def baselines(code: str, until_period: str | None = None, since_period: str | None = None, df=None):
    """Per grid cell and calendar month: median, MAD and count over the archive (optionally a [since, until] window)."""
    import pandas as pd
    df = _frame(code) if df is None else df.copy()
    if df.empty:
        return pd.DataFrame(columns=["grid_cell", "month", "base_median", "base_mad", "base_n"])
    if until_period:
        df = df[df["period"] <= until_period]
    if since_period:
        df = df[df["period"] >= since_period]
    df["month"] = df["period"].str[5:7].astype(int)
    g = df.groupby(["grid_cell", "month"])["value"]
    out = g.median().rename("base_median").to_frame()
    out["base_mad"] = g.apply(lambda s: float(np.median(np.abs(s - s.median()))))
    out["base_n"] = g.size()
    out = out.reset_index()
    # Per-cell robust spread: MAD of the cell's residuals against the India-wide median of the same month, pooled over
    # every archive month. The same-month MAD alone is 0 when a cell has one value per calendar month (one year of data).
    resid = df["value"] - df.groupby("period")["value"].transform("median")
    df = df.assign(resid=resid)
    spread = df.groupby("grid_cell")["resid"].agg(lambda r: 1.4826 * float(np.median(np.abs(r - r.median()))) if len(r) >= 6 else np.nan)
    out = out.merge(spread.rename("cell_spread").reset_index(), on="grid_cell", how="left")
    return out


def score(frame, base, cfg: dict, india_median: float | None = None, z_thr: float = 3.0, min_n: int = 1):
    """Features + robust seasonal anomaly for a frame with columns grid_cell, lat, lon, value, period, month.

    z_thr: the pollutant's calibrated flag threshold (>= 3). min_n: minimum number of archive years for the same
    cell and calendar month; cells below it are scored but never flagged (baseline_confidence = 'insufficient').
    """
    import pandas as pd
    f = neighbour_stats(frame)
    med = f.groupby("period")["value"].transform("median") if india_median is None else india_median
    f["spatial_deviation"] = f["value"] - med
    f = f.merge(base, on=["grid_cell", "month"], how="left")
    # robust spread: MAD of the cell's same-month history, floored by a pollutant-wide noise floor so 1-2 sample cells
    # are not given infinite z-scores
    # Spread = the cell's own robust residual spread, never below half the pollutant-wide median spread, inflated by
    # sqrt(1 + 1/n) because the baseline median itself is estimated from only n same-month values.
    cs = base["cell_spread"] if "cell_spread" in base else pd.Series(dtype=float)
    floor = 0.5 * float(np.nanmedian(cs)) if cs.notna().any() else np.nan
    # no variability estimate at all (fewer than 6 archive months everywhere) -> spread NaN -> z NaN -> never flagged
    fill = floor if np.isfinite(floor) else np.nan
    n = f["base_n"].clip(lower=1).fillna(1)
    spread = np.fmax(f["cell_spread"].fillna(fill), fill) if np.isfinite(fill) else f["cell_spread"].fillna(np.nan)
    if "base_mad" in f and len(f):
        # with >= 3 years the same-month MAD is meaningful; never let it shrink the spread below the cell's general variability
        spread = np.where(n >= 3, np.maximum(spread, 1.4826 * f["base_mad"].fillna(0)), spread)
    spread = spread * np.sqrt(1 + 1 / n) + 1e-12
    f["seasonal_deviation"] = f["value"] - f["base_median"]
    f["seasonal_z"] = f["seasonal_deviation"] / spread
    f["baseline_confidence"] = np.select([f["base_n"].fillna(0) >= 4, f["base_n"].fillna(0) >= 3, f["base_n"].fillna(0) >= 1],
                                         ["high", "medium", "low"], "none")
    if min_n > 1:
        f.loc[f["base_n"].fillna(0) < min_n, "baseline_confidence"] = "insufficient"
    f["flagged"] = (f["seasonal_z"] >= z_thr) & (f["local_enhancement"].fillna(0) > 0) & f["base_median"].notna() & (f["base_n"].fillna(0) >= min_n)
    f["severity"] = np.select([f["seasonal_z"] >= z_thr + 3, f["seasonal_z"] >= z_thr + 1.5, f["seasonal_z"] >= z_thr], ["critical", "high", "moderate"], "low")
    f.loc[~f["flagged"], "severity"] = "low"
    return f


TARGET_ALERT_RATE = 0.005  # alert budget used to calibrate each pollutant's z threshold on the calibration year
MIN_BASELINE_YEARS = 3     # a cell-month needs >= 3 archive years before it can be flagged
Z_FLOOR, Z_CEIL = 3.0, 10.0


def _calibrate_threshold(cal_scored) -> tuple[float, dict]:
    """Smallest z (>= 3) whose flag rate on the calibration year does not exceed the alert budget."""
    eligible = cal_scored["base_median"].notna() & (cal_scored["local_enhancement"].fillna(0) > 0) & \
        (cal_scored["base_n"].fillna(0) >= MIN_BASELINE_YEARS)
    zz = np.where(eligible, cal_scored["seasonal_z"].to_numpy(float), -np.inf)
    zz = zz[np.isfinite(cal_scored["seasonal_z"].to_numpy(float)) | ~eligible.to_numpy()]
    q = float(np.quantile(zz, 1 - TARGET_ALERT_RATE)) if len(zz) else Z_FLOOR
    z_thr = round(float(min(Z_CEIL, max(Z_FLOOR, q if np.isfinite(q) else Z_FLOOR))), 2)
    rates = {f"z>={t}": round(float(np.mean(zz >= t)), 5) for t in (2.5, 3.0, 4.0, 5.0)}
    return z_thr, {"calibration_quantile_z": round(q, 3) if np.isfinite(q) else None, "eligible_fraction": round(float(eligible.mean()), 4),
                   "flag_rate_at_fixed_z": rates}


def evaluate_and_register(code: str, background_relative: bool = False) -> dict:
    """Register the robust seasonal-baseline method for a pollutant (statistical detector, not supervised ML).

    Multi-year design (when >= 3 archive years precede the calibration year):
      baseline years  2019-01 .. 2023-12   (per cell and calendar month: median, MAD, n)
      calibration     2024                 -> z threshold = smallest z >= 3 giving <= 0.5 % alerts (alert budget, not accuracy)
      test            2025-01 .. newest    scored with a 2019-2024 baseline and the calibrated threshold
    The operational baseline uses every archive month. Earlier registry versions are kept (only deactivated).

    background_relative=True (v1.2): every value is first expressed relative to the India-wide median of its month, so
    nationwide shifts (a high-background year for a long-lived gas, or a uniform retrieval offset after a processor
    change) cancel and only local deviations from the cell's own background-relative history are scored.
    """
    cfg = _cfg(code)
    code = code.upper()
    if cfg["pipeline"] == "methane":
        raise ValueError("Methane models are managed by ml_supervised / ml_satellite.")
    df = _frame(code)
    if df.empty:
        raise RuntimeError(f"No {code} archive rows; run ingestion first.")
    df["month"] = df["period"].str[5:7].astype(int)
    if background_relative:
        df["value_abs"] = df["value"]
        df["value"] = df["value"] - df.groupby("period")["value"].transform("median")
    first, last = df["period"].min(), df["period"].max()
    years_before_cal = len({p[:4] for p in df["period"] if p < "2024-01"})
    multi_year = years_before_cal >= MIN_BASELINE_YEARS
    if multi_year:
        base_cal = baselines(code, until_period="2023-12", df=df)
        cal = df[(df["period"] >= "2024-01") & (df["period"] <= "2024-12")]
        cal_scored = score(cal, base_cal, cfg, z_thr=np.inf, min_n=MIN_BASELINE_YEARS)
        z_thr, cal_info = _calibrate_threshold(cal_scored)
        base_test = baselines(code, until_period="2024-12", df=df)
        test = df[df["period"] >= "2025-01"]
        min_n = MIN_BASELINE_YEARS
        design = (f"Baselines {first}..2023-12; z threshold calibrated on 2024 to an alert budget of {TARGET_ALERT_RATE:.1%} (never below 3); "
                  f"tested on 2025-01..{last} with a {first}..2024-12 baseline. Without labels only alert rates, stability and "
                  "independent-reference consistency (see validation) can be reported.")
        train_span, cal_span = (first, "2023-12"), ("2024-01", "2024-12")
    else:  # single-year archive: keep the earlier design, clearly labelled low confidence
        base_test = baselines(code, until_period="2024-12", df=df)
        test = df[df["period"] >= "2025-01"]
        z_thr, cal_info, min_n = 3.0, {"note": "fewer than 3 archive years: fixed z = 3, low-confidence baselines"}, 1
        design = "Single-year archive: baselines from 2024, scored on 2025 with z = 3 (low confidence)."
        train_span, cal_span = ("2024-01", "2024-12"), None
    scored = score(test, base_test, cfg, z_thr=z_thr, min_n=min_n)
    monthly = scored.groupby("period").agg(cells=("value", "size"), flagged=("flagged", "sum"), median=("value", "median")).reset_index()
    conf = scored["baseline_confidence"].value_counts().to_dict()
    conn = connect()
    existing = [r["version"] for r in rows(conn, "SELECT version FROM model_registry WHERE name=?", (f"s5p_{code.lower()}_baseline",))]
    conn.close()
    minor = ("2" if background_relative else "1") if multi_year else "0"
    same = [int(v.split(".")[-1]) for v in existing if v.startswith(f"v1.{minor}.")]
    version = f"v1.{minor}.{max(same) + 1 if same else 0}"
    name = f"s5p_{code.lower()}_baseline"
    full = baselines(code, df=df)
    rep = report(code)
    meta = {
        "name": name, "version": version, "pollutant": code, "algorithm": "RobustSeasonalBaseline",
        "kind": "statistical anomaly detector (not supervised ML)", "created_at": _now(),
        "dataset_version": rep["dataset_version"], "preprocessing_version": PREPROCESSING_VERSION, "feature_version": FEATURE_VERSION,
        "archive_period": [first, last], "years_before_calibration": years_before_cal,
        "features": ["value", "spatial_deviation (vs India monthly median)", "local_enhancement (vs neighbouring cells)",
                     "seasonal_deviation / seasonal_z (vs same cell, same calendar month, robust spread)"],
        "anomaly_basis": "background_relative" if background_relative else "absolute",
        "z_threshold": z_thr, "min_baseline_years": min_n, "target_alert_rate": TARGET_ALERT_RATE if multi_year else None,
        "rule": (("values relative to the India-wide median of the same month; " if background_relative else "") + f"flagged = seasonal_z >= {z_thr} AND local_enhancement > 0 AND >= {min_n} archive year(s) for this cell-month; "
                 f"severity moderate / high / critical at z >= {z_thr} / {z_thr + 1.5} / {z_thr + 3}"),
        "supervised_training": "NOT JUSTIFIED: no independent labelled dataset of verified events exists for this pollutant over India.",
        "calibration": cal_info,
        "evaluation": {
            "design": design, "holdout_cells_scored": int(len(scored)), "holdout_flagged": int(scored["flagged"].sum()),
            "holdout_flag_rate": round(float(scored["flagged"].mean()), 5) if len(scored) else None,
            "holdout_with_baseline": int(scored["base_median"].notna().sum()), "baseline_confidence": {k: int(v) for k, v in conf.items()},
            "monthly": monthly.round(4).to_dict("records"),
        },
        "baseline_cells": int(full["grid_cell"].nunique()) if len(full) else 0,
        "limitations": cfg["notes"] + " A seasonal anomaly is a deviation from this cell's own history, not evidence of a specific emission source."
                       " The threshold is an alert budget, not a validated detection limit.",
    }
    path = MODEL_DIR / f"{name}_{version}.json"
    if path.exists():
        raise FileExistsError(path.name)
    full.to_csv(MODEL_DIR / f"{name}_{version}.baseline.csv", index=False)
    keep = ["grid_cell", "period", "lat", "lon", "value", "base_median", "base_n", "seasonal_z", "local_enhancement", "flagged", "severity"]
    if background_relative:
        keep.append("value_abs")
    scored[keep].to_csv(MODEL_DIR / f"{name}_{version}.holdout.csv", index=False)  # input for app.validation
    path.write_text(json.dumps(meta, indent=2, default=str), encoding="utf-8")
    conn = connect()
    conn.execute("UPDATE model_registry SET active=0 WHERE pipeline=?", (f"pollutant_{code}",))
    conn.execute(
        """INSERT INTO model_registry (name,version,pipeline,algorithm,training_dataset,training_start,training_end,test_start,test_end,
           n_train,n_test,feature_json,params_json,metrics_json,score_distribution_json,limitations,artifact_path,created_at,active)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)""",
        (name, version, f"pollutant_{code}", "RobustSeasonalBaseline", rep["dataset_version"] or "", train_span[0], train_span[1], "2025-01", last,
         int((df["period"] < "2025-01").sum()), int(len(test)), json.dumps(meta["features"]),
         json.dumps({"rule": meta["rule"], "z_threshold": z_thr, "min_baseline_years": min_n, "calibration_period": cal_span,
                     "anomaly_basis": meta["anomaly_basis"]}),
         json.dumps(meta["evaluation"], default=str), "{}", meta["limitations"], str(path), meta["created_at"]))
    conn.commit()
    conn.close()
    return meta


def _active_baseline(code: str) -> tuple[dict, Any] | None:
    import pandas as pd
    conn = connect()
    reg = one(conn, "SELECT * FROM model_registry WHERE pipeline=? AND active=1 ORDER BY id DESC LIMIT 1", (f"pollutant_{code}",))
    conn.close()
    if not reg:
        return None
    csvp = Path(str(reg["artifact_path"]).replace(".json", ".baseline.csv"))
    if not csvp.exists():
        return None
    return reg, pd.read_csv(csvp)


# ---------------------------------------------------------------------------
# Status / registry view
# ---------------------------------------------------------------------------

def status() -> list[dict]:
    init_pollutant_schema()
    out = []
    conn = connect()
    for code, cfg in POLLUTANTS.items():
        if cfg["pipeline"] == "methane":
            r = one(conn, "SELECT COUNT(*) n FROM external_observation WHERE source_code='satellite_methane' AND is_demo=0")
            sup = one(conn, "SELECT name, version FROM model_registry WHERE pipeline='satellite_methane_supervised' AND active=1")
            hist_rows, model = r["n"], (f"{sup['name']} {sup['version']} (supervised, experimental)" if sup else None)
            readiness = "OPERATIONAL (experimental model)" if sup and hist_rows else "DATA ONLY"
            live = True
        else:
            r = one(conn, "SELECT COUNT(*) n, COUNT(DISTINCT period) m FROM pollutant_observation WHERE pollutant=?", (code,))
            reg = one(conn, "SELECT name, version FROM model_registry WHERE pipeline=? AND active=1", (f"pollutant_{code}",))
            hist_rows = r["n"]
            model = f"{reg['name']} {reg['version']} (statistical baseline)" if reg else None
            if not hist_rows:
                readiness = "NOT INGESTED"
            elif not reg:
                readiness = "DATA AVAILABLE · NO MODEL"
            else:
                readiness = "OPERATIONAL (statistical baseline; no supervised model)"
            live = bool(reg)
        if cfg["pipeline"] == "methane":
            per = one(conn, "SELECT MIN(period) a, MAX(period) b FROM external_observation WHERE source_code='satellite_methane' AND is_demo=0")
            params, method = {}, "supervised XGBoost plume classifier (experimental) + Isolation Forest (supplementary)"
        else:
            per = one(conn, "SELECT MIN(period) a, MAX(period) b FROM pollutant_observation WHERE pollutant=?", (code,))
            regp = one(conn, "SELECT params_json FROM model_registry WHERE pipeline=? AND active=1", (f"pollutant_{code}",))
            params = json.loads(regp["params_json"] or "{}") if regp else {}
            method = (f"robust seasonal baseline; flag at z >= {params.get('z_threshold', 3.0)} with >= {params.get('min_baseline_years', 1)} archive year(s)"
                      if regp else "none registered")
        live_obs = one(conn, "SELECT MAX(observation_time) t, COUNT(*) n FROM live_investigation WHERE COALESCE(pollutant,'CH4')=? AND observation_time IS NOT NULL", (code,))
        val = None
        try:
            val = one(conn, "SELECT status, model_version, created_at FROM pollutant_validation WHERE pollutant=? ORDER BY id DESC LIMIT 1", (code,))
        except Exception:  # noqa: BLE001 - table created on first validation run
            val = None
        out.append({"code": code, "name": cfg["name"], "formula": cfg["formula"], "product_historical": cfg["offl"],
                    "provider": "Copernicus Sentinel-5P TROPOMI via Google Earth Engine", "historical_period": [per["a"], per["b"]] if per else None,
                    "temporal_resolution": "one overpass per day; analysed as monthly medians (archive) and 30-day medians (live)",
                    "latest_live_observation": live_obs["t"] if live_obs else None, "live_investigations_with_data": live_obs["n"] if live_obs else 0,
                    "detection_method": method, "z_threshold": params.get("z_threshold"), "min_baseline_years": params.get("min_baseline_years"),
                    "validation_status": (f"{val['status']} ({val['model_version']}, {val['created_at'][:10]})" if val else
                                          ("Phase 3 reference benchmark (TROPOMI-derived, not independent)" if cfg["pipeline"] == "methane" else "not yet validated")),
                    "product_live": cfg["nrti"] or cfg["offl"], "unit": cfg["unit"], "resolution": cfg["resolution"],
                    "latency": cfg["latency"], "measures": cfg["measures"], "visual": cfg["visual"], "notes": cfg["notes"],
                    "historical_rows": hist_rows, "model": model, "supervised_labels": cfg["supervised_labels"],
                    "supervised_training": "justified (labels exist)" if cfg["supervised_labels"] else "not justified: no independent labelled dataset",
                    "readiness": readiness, "live_investigation_available": live})
    conn.close()
    return out


# ---------------------------------------------------------------------------
# Pipeline B: live investigation for a non-methane pollutant
# ---------------------------------------------------------------------------

def _live_window(code: str, cfg: dict, geometry: dict, force: bool, inv_id: str) -> dict:
    from . import live_providers as lp

    def fetch():
        ee = lp._ee()
        region = ee.Geometry(geometry)
        product = cfg["nrti"] or cfg["offl"]
        now = datetime.now(timezone.utc)
        col_all = ee.ImageCollection(product)
        recent = col_all.filterDate((now - timedelta(days=14)).strftime("%Y-%m-%dT%H:%M:%S"), now.strftime("%Y-%m-%dT%H:%M:%S")).filterBounds(region)
        n_recent = int(recent.size().getInfo())
        if n_recent == 0:
            return {"product": product, "latest": None, "images_14d": 0, "cells": []}
        latest_ms = recent.aggregate_max("system:time_start").getInfo()
        latest_img = recent.sort("system:time_start", False).first()
        latest_id = ee.String(latest_img.get("system:index")).getInfo()
        latest_proc = latest_img.get("PROCESSOR_VERSION").getInfo()
        end = datetime.fromtimestamp(latest_ms / 1000, timezone.utc) + timedelta(hours=1)
        band = cfg["band"]

        def window(k):
            e = end - timedelta(days=WINDOW_DAYS * k)
            s = e - timedelta(days=WINDOW_DAYS)
            return _masked(ee, col_all.filterDate(s.strftime("%Y-%m-%dT%H:%M:%S"), e.strftime("%Y-%m-%dT%H:%M:%S")).filterBounds(region), cfg), s, e
        cur, ws, we = window(0)
        img = cur.select(band).median().rename("value").addBands(cur.select(band).count().rename("n_valid"))
        timed = cur.map(lambda i: i.select(band).multiply(0).add(ee.Image.constant(i.date().millis()).toDouble()).rename("t").updateMask(i.select(band).mask()))
        img = img.addBands(timed.select("t").max().rename("t_last"))
        for k in range(1, PRIOR_WINDOWS + 1):
            ck, _, _ = window(k)
            img = img.addBands(ck.select(band).median().rename(f"prev{k}"))
        india = lp._india_ee_geometry(ee)
        india_med = cur.select(band).median().reduceRegion(ee.Reducer.median(), india, SCALE_M, maxPixels=1e9, tileScale=4)
        info = ee.Dictionary({"sample": img.sample(region=region, scale=SCALE_M, geometries=True, tileScale=4, dropNulls=False).toList(6000),
                              "india": india_med, "n": cur.size()}).getInfo()
        cells = []
        for feat in info["sample"] or []:
            p = feat.get("properties") or {}
            lon, lat = feat["geometry"]["coordinates"][:2]
            cells.append({"lat": round(lat, 5), "lon": round(lon, 5), "value_raw": p.get("value"), "n_valid": p.get("n_valid"),
                          "t_last": datetime.fromtimestamp(p["t_last"] / 1000, timezone.utc).isoformat().replace("+00:00", "Z") if p.get("t_last") else None,
                          "prev_raw": [p.get(f"prev{k}") for k in range(1, PRIOR_WINDOWS + 1)]})
        return {"product": product, "latest_image_id": latest_id, "latest_processor_version": latest_proc,
                "latest": datetime.fromtimestamp(latest_ms / 1000, timezone.utc).isoformat().replace("+00:00", "Z"),
                "images_14d": n_recent, "images_in_window": info.get("n"), "window_start": ws.isoformat().replace("+00:00", "Z"),
                "window_end": we.isoformat().replace("+00:00", "Z"), "india_median_raw": (info.get("india") or {}).get(band), "cells": cells}
    return lp.cached_call("s5p_pollutants", {"code": code, "geom": geometry, "hour": datetime.now(timezone.utc).strftime("%Y%m%d%H")},
                          fetch, force=force, inv_id=inv_id)


def run_investigation(payload: dict, progress=None, cancelled=None) -> dict:
    """Live investigation for NO2 / SO2 / CO / HCHO / O3 / AER_AI. Result shape mirrors the methane live result."""
    import pandas as pd

    from . import live_providers as lp
    from .live_pipeline import (STAGES, InvestigationCancelled, _footprint, _freshness, _new_id, _round, _store, resolve_location)
    code = str(payload.get("pollutant") or "").upper()
    cfg = _cfg(code)
    t0 = time.time()

    def notify(stage, state, detail=""):
        if progress:
            progress(stage, state, detail)
        if cancelled and cancelled():
            raise InvestigationCancelled("Investigation cancelled by the user.")
    force = bool(payload.get("refresh"))
    location = resolve_location(payload.get("location") or payload)
    inv_id = _new_id()
    steps: list[dict] = []

    def step(name, st, detail, s, stage=None):
        steps.append({"step": name, "status": st, "detail": detail, "duration_ms": int((time.time() - s) * 1000)})
        if stage is not None:
            notify(stage, "done" if st == "ok" else st, detail)
    result: dict[str, Any] = {
        "id": inv_id, "created_at": _now(), "parent_id": payload.get("parent_id"), "pipeline": "B_LIVE", "pollutant": code,
        "_dedupe_previous_observation_time": payload.get("dedupe_previous_observation_time"),
        "gas": f"{cfg['name']} ({cfg['formula']})", "unit": cfg["unit"],
        "location": {k: v for k, v in location.items() if k != "geometry"}, "provider": f"Sentinel-5P TROPOMI {cfg['formula']} (Google Earth Engine)",
        "provider_code": "s5p_pollutants", "dataset": cfg["nrti"] or cfg["offl"], "force_refresh": force, "findings": [], "cells": [],
        "evidence": {}, "missing": [], "steps": steps, "retrieval_at": None, "cache_hit": False, "observation_time": None, "freshness": "UNAVAILABLE",
    }
    s = time.time()
    notify(0, "running", f"Querying {result['dataset']}")
    reg = _active_baseline(code)
    if reg is None:
        step("APPLY REGISTERED METHOD", "failed", f"No registered {code} method; ingest the archive and register the baseline first.", s)
        result.update({"status": "INSUFFICIENT_EVIDENCE", "headline": "INSUFFICIENT EVIDENCE",
                       "insufficient_reason": f"{cfg['name']}: no historical baseline is registered yet, so newest observations cannot be assessed.",
                       "summary": {}, "explanation": {"headline": "INSUFFICIENT EVIDENCE", "what_it_means": f"No {code} baseline is registered.",
                                                      "why": "Live data need the historical baseline built with the same preprocessing.",
                                                      "scientific_limitation": cfg["notes"]}})
        return _store(result, location, [], t0)
    registry, base = reg
    try:
        win = _live_window(code, cfg, location["geojson"], force, inv_id)
    except lp.ProviderUnavailable as exc:
        step("FETCH LATEST AVAILABLE DATA", "failed", str(exc), s, 0)
        result.update({"status": "LIVE_DATA_UNAVAILABLE", "headline": "LIVE DATA UNAVAILABLE", "unavailable_reason": str(exc), "summary": {},
                       "explanation": {"headline": "LIVE DATA UNAVAILABLE", "what_it_means": str(exc),
                                       "why": "No live observation was retrieved; historical data were NOT substituted.",
                                       "scientific_limitation": "Unavailable data is not a negative detection."}})
        result["missing"].append("No live observation could be retrieved; historical data were NOT substituted.")
        return _store(result, location, [], t0)
    data = win["data"]
    result.update({"product_id": data.get("latest_image_id"), "processor_version": data.get("latest_processor_version"),
                   "retrieval_at": win["retrieved_at"], "cache_hit": win["cache_hit"], "observation_window_start": data.get("window_start"),
                   "observation_window_end": data.get("window_end"), "images_in_window": data.get("images_in_window"), "product": data.get("product"),
                   "spatial_resolution": cfg["resolution"]})
    if not data.get("latest"):
        step("FETCH LATEST AVAILABLE DATA", "no_data", "No image intersects the area in the last 14 days.", s, 0)
        result.update({"status": "INSUFFICIENT_EVIDENCE", "headline": "INSUFFICIENT COVERAGE",
                       "insufficient_reason": f"No {data.get('product')} image intersects this area in the last 14 days.", "summary": {},
                       "explanation": {"headline": "INSUFFICIENT COVERAGE", "what_it_means": "No recent overpass covers this area.",
                                       "why": "Without a valid recent observation nothing can be assessed.",
                                       "scientific_limitation": "Missing satellite coverage is not evidence that the pollutant is absent."}})
        return _store(result, location, [], t0)
    cells = data["cells"]
    valid = [c for c in cells if c.get("value_raw") is not None and cfg["valid_raw"][0] <= c["value_raw"] <= cfg["valid_raw"][1]]
    step("FETCH LATEST AVAILABLE DATA", "ok", f"{data.get('images_in_window')} images in window; {len(valid)}/{len(cells)} cells valid · {data.get('product')}", s, 0)
    s = time.time()
    latest = max((datetime.fromisoformat(c["t_last"].replace("Z", "+00:00")) for c in valid if c.get("t_last")), default=None)
    freshness, age = _freshness(latest)
    result.update({"freshness": freshness, "observation_time": latest.isoformat().replace("+00:00", "Z") if latest else None,
                   "acquisition_time": latest.isoformat().replace("+00:00", "Z") if latest else None,
                   "latency_note": f"{cfg['latency']}; this window uses {data.get('product')}",
                   "coverage": {"cells_sampled": len(cells), "cells_with_valid_retrieval": len(valid),
                                "coverage_fraction": round(len(valid) / len(cells), 3) if cells else 0.0, "latest_overpass_utc": result["observation_time"],
                                "observation_age_days": age, "live_threshold_days": lp.LIVE_MAX_AGE_DAYS}})
    if not valid:
        step("VALIDATE DATA FRESHNESS", "no_data", "Every cell is masked (cloud / quality / range).", s, 1)
        result.update({"status": "INSUFFICIENT_EVIDENCE", "headline": "INSUFFICIENT COVERAGE", "summary": {},
                       "insufficient_reason": "Images exist but every cell failed the quality filter in the 30-day window.",
                       "explanation": {"headline": "INSUFFICIENT COVERAGE", "what_it_means": "No valid retrieval in the area.",
                                       "why": "Clouds or quality filtering removed all pixels.", "scientific_limitation": cfg["notes"]}})
        return _store(result, location, [], t0)
    if result["coverage"]["coverage_fraction"] < 0.5:
        result["missing"].append(f"Only {result['coverage']['coverage_fraction']:.0%} of cells have a valid retrieval.")
    step("VALIDATE DATA FRESHNESS", "ok", f"{freshness} · newest overpass {result['observation_time']} ({age:.1f} days)", s, 1)
    s = time.time()
    month = (datetime.fromisoformat(data["window_end"].replace("Z", "+00:00")) - timedelta(days=15)).month
    fr = pd.DataFrame([{"period": "W0", "month": month, "grid_cell": grid_key(c["lat"], c["lon"]), "lat": c["lat"], "lon": c["lon"],
                        "value": c["value_raw"] * cfg["factor"], "n_valid": c.get("n_valid"), "t_last": c.get("t_last"),
                        "prev_mean": np.nanmean([p * cfg["factor"] for p in c["prev_raw"] if p is not None]) if any(p is not None for p in c["prev_raw"]) else np.nan}
                       for c in valid])
    india_med = data.get("india_median_raw")
    step("PREPROCESS OBSERVATIONS", "ok", f"{len(fr)} cells featurised with {FEATURE_VERSION} (same code as the archive)", s, 2)
    s = time.time()
    params = json.loads(registry.get("params_json") or "{}")
    z_thr, min_n = float(params.get("z_threshold", 3.0)), int(params.get("min_baseline_years", 1))
    if params.get("anomaly_basis") == "background_relative":
        if india_med is None:
            step("APPLY REGISTERED METHOD", "no_data", "India-wide background of the live window unavailable", s, 3)
            result.update({"status": "INSUFFICIENT_EVIDENCE", "headline": "INSUFFICIENT EVIDENCE", "summary": {"cells_scored": int(len(fr)), "cells_flagged": 0, "unit": cfg["unit"],
                           "model_kind": "baseline", "pollutant": code},
                           "insufficient_reason": f"{registry['name']} {registry['version']} compares each cell with the India-wide background of the same window, which could not be retrieved.",
                           "explanation": {"headline": "INSUFFICIENT EVIDENCE", "what_it_means": "The background needed by this method is missing.",
                                           "why": "Without it a nationwide shift could not be separated from a local anomaly.", "scientific_limitation": cfg["notes"]}})
            return _store(result, location, [], t0)
        bg = india_med * cfg["factor"]
        rel = fr.copy()
        rel["value"] = rel["value"] - bg
        sc = score(rel, base, cfg, india_median=0.0, z_thr=z_thr, min_n=min_n)
        sc["value"] = sc["value"] + bg          # report absolute columns ...
        sc["base_median"] = sc["base_median"] + bg  # ... and the baseline expected under today's India-wide background
        result["missing"].append(f"Background-relative method: the baseline shown is this cell's usual offset from the India-wide median "
                                 f"plus today's India median ({bg:.4g} {cfg['unit']}).")
    else:
        sc = score(fr, base, cfg, india_median=india_med * cfg["factor"] if india_med is not None else None, z_thr=z_thr, min_n=min_n)
    if india_med is None:
        result["missing"].append("India-wide window median unavailable; spatial deviation uses the AOI median.")
    sc = sc.sort_values("seasonal_z", ascending=False, na_position="last")
    assessable = sc["base_median"].notna() & (sc["base_n"].fillna(0) >= min_n) & sc["seasonal_z"].notna()
    if not assessable.any():
        step("APPLY REGISTERED METHOD", "no_data", f"none of {len(sc)} cell(s) has a usable {code} baseline (>= {min_n} archive year(s))", s, 3)
        result.update({"status": "INSUFFICIENT_EVIDENCE", "headline": "INSUFFICIENT EVIDENCE", "summary": {"cells_scored": int(len(sc)), "cells_flagged": 0,
                       "cells_with_baseline": 0, "unit": cfg["unit"], "model_kind": "baseline", "pollutant": code},
                       "insufficient_reason": (f"Newest observations exist, but none of the {len(sc)} cell(s) has a historical {code} baseline with at least "
                                               f"{min_n} archive year(s) (the archive covers India only). Nothing could be assessed; this is not a negative result."),
                       "explanation": {"headline": "INSUFFICIENT EVIDENCE", "what_it_means": "The area lies outside the historical archive or its cells lack enough archive years.",
                                       "why": "A seasonal anomaly can only be judged against the same cell's own history.", "scientific_limitation": cfg["notes"]}})
        result["cells"] = [{"lat": r["lat"], "lon": r["lon"], "grid_cell": r["grid_cell"], "value": _round(r["value"], 4), "unit": cfg["unit"], "value_ppb": _round(r["value"], 4),
                            "seasonal_baseline": None, "seasonal_z": None, "flagged": False, "footprint": _footprint(r["lat"], r["lon"])} for _, r in sc.iterrows()]
        return _store(result, location, [], t0)
    if (~assessable).any():
        result["missing"].append(f"{int((~assessable).sum())} of {len(sc)} cell(s) have no usable baseline (outside the India archive or fewer than "
                                 f"{min_n} archive years) and were not assessed.")
    step("APPLY REGISTERED METHOD", "ok", f"{registry['name']} {registry['version']} (robust seasonal baseline) applied to {len(sc)} cells; "
         f"{int(sc['flagged'].sum())} flagged", s, 3)
    result["model"] = {"id": registry["id"], "name": registry["name"], "version": registry["version"], "algorithm": "RobustSeasonalBaseline",
                       "kind": "baseline", "role": "statistical anomaly detector (no supervised model: no independent labels)",
                       "training_period": [registry["training_start"], registry["training_end"]], "applied_without_refit": True,
                       "labels": "No labelled dataset; scores are robust z-scores against this cell's own seasonal history."}
    cells_out = []
    for _, r in sc.iterrows():
        cells_out.append({"lat": r["lat"], "lon": r["lon"], "grid_cell": r["grid_cell"], "value": _round(r["value"], 4), "unit": cfg["unit"],
                          "value_ppb": _round(r["value"], 4), "seasonal_baseline": _round(r["base_median"], 4), "seasonal_z": _round(r["seasonal_z"], 3),
                          "flagged": bool(r["flagged"]), "n_overpass": int(r["n_valid"]) if pd.notna(r["n_valid"]) else None,
                          "latest_overpass_utc": r["t_last"], "footprint": _footprint(r["lat"], r["lon"]),
                          "_inputs": {"value": _round(r["value"], 6), "spatial_deviation": _round(r["spatial_deviation"], 6),
                                      "local_enhancement": _round(r["local_enhancement"], 6), "seasonal_z": _round(r["seasonal_z"], 4)}})
    result["cells"] = cells_out
    step(f"DETECT {code} ENHANCEMENT", "ok", f"{int(sc['flagged'].sum())} cell(s) ≥ {z_thr} robust z (calibrated threshold) above their seasonal baseline", s, 3)
    s = time.time()
    findings = []
    for i, (_, r) in enumerate(sc[sc["flagged"]].head(6).iterrows(), start=1):
        wind = {"available": False}
        try:
            w = lp.open_meteo_at(r["lat"], r["lon"], r["t_last"] or result["observation_time"], force=force, inv_id=inv_id)
            at = w["data"]["at_overpass"]
            if at.get("wind_speed_10m") is not None:
                wind = {"available": True, "kind": "modelled", "source": w["data"]["source"], "valid_time_utc": w["data"]["valid_time_utc"],
                        "speed_ms": at["wind_speed_10m"], "direction_from_deg": at["wind_direction_10m"], "temperature_c": at.get("temperature_2m"),
                        "relative_humidity_pct": at.get("relative_humidity_2m"), "cloud_cover_pct": at.get("cloud_cover"), "retrieved_at": w["retrieved_at"]}
        except lp.ProviderUnavailable as exc:
            result["missing"].append(f"PF-{i:02d}: wind unavailable ({exc}).")
        v, b, z = _round(r["value"], 3), _round(r["base_median"], 3), _round(r["seasonal_z"], 2)
        findings.append({
            "ref": f"PF-{i:02d}", "grid_cell": r["grid_cell"], "lat": r["lat"], "lon": r["lon"], "footprint": _footprint(r["lat"], r["lon"]),
            "pollutant": code, "severity": r["severity"], "evidence_quality": "Moderate" if (r["n_valid"] or 0) >= 5 else "Limited",
            "baseline_years": int(r["base_n"]) if pd.notna(r["base_n"]) else None, "baseline_confidence": r.get("baseline_confidence"),
            "evidence_notes": [f"{int(r['n_valid'] or 0)} valid overpasses in the window", f"baseline from {int(r['base_n'] or 0)} archive month(s)"],
            "observation": {"classification": freshness, "provider": result["provider"], "dataset": data.get("product"),
                            "window_start": data["window_start"], "window_end": data["window_end"], "latest_overpass_utc": r["t_last"],
                            "first_overpass_utc": None, "processing_utc": None, "product_id": data.get("latest_image_id"), "n_overpass": int(r["n_valid"] or 0),
                            "retrieval_at": win["retrieved_at"], "cache_hit": win["cache_hit"]},
            "measured": {"value": v, "unit": cfg["unit"], "xch4_30d_median_ppb": None, "xch4_latest_overpass_ppb": None,
                         "uncertainty_ppb": None, "aerosol_optical_depth": None, "aerosol_height_m": None},
            "baselines": {"seasonal_ppb": b, "seasonal_value": b, "seasonal_kind": f"same cell, same calendar month ({int(r['base_n'] or 0)} archive years; {r['baseline_confidence']} confidence)",
                          "seasonal_periods": [], "seasonal_deviation_ppb": _round(r["seasonal_deviation"], 3),
                          "recent_prior_windows_mean_ppb": _round(r["prev_mean"], 3), "india_window_median_ppb": None,
                          "spatial_deviation_ppb": _round(r["spatial_deviation"], 3), "temporal_z": None},
            "model": {"kind": "baseline", "name": registry["name"], "version": registry["version"], "score": z, "percentile": None,
                      "band": f"seasonal z {z}", "inputs": {"seasonal_z": z, "local_enhancement": _round(r["local_enhancement"], 4)}},
            "source": {"kind": "inferred_region", "lat": r["lat"], "lon": r["lon"], "label": "Cell centre (no source attribution)",
                       "basis": "Atmospheric column over a 27.75 km cell; the satellite cannot attribute a source."},
            "nearby_plumes": [], "wind": wind, "metar": None, "infrastructure": {"queried": False}, "cams": {"record": None, "classification": "HISTORICAL", "note": ""},
            "visual": {"plume": "NONE", "intensity": 0.6, "drift": "no plume rendered for this pollutant",
                       "note": f"{cfg['formula']} is shown as concentration cells; no plume is simulated."},
        })
        f = findings[-1]
        f["explanation"] = {
            "what_was_observed": f"Sentinel-5P measured {v} {cfg['unit']} of {cfg['name']} ({cfg['measures']}) — 30-day median of {int(r['n_valid'] or 0)} valid passes, newest {str(r['t_last'])[:16]} UTC.",
            "why_flagged": f"That is {_round(r['seasonal_deviation'], 3)} {cfg['unit']} above this cell's median for the same month ({b} {cfg['unit']}), "
                           f"a robust z of {z}, and higher than the neighbouring cells. This is a statistical deviation, not a measured emission.",
            "where_observed": f"27.75 km cell centred at {r['lat']:.4f}°N, {r['lon']:.4f}°E in {location['label']}.",
            "possible_source": "Not attributable from a column measurement at this resolution.",
            "environmental_conditions": (f"Modelled wind {wind['speed_ms']} m/s from {wind['direction_from_deg']}° at the overpass hour." if wind["available"]
                                         else "No wind available for the overpass hour."),
            "evidence_quality": f"{f['evidence_quality']}: " + "; ".join(f["evidence_notes"]) + ".",
            "limitations": cfg["notes"] + " Near-real-time NRTI retrievals can differ slightly from the OFFL product used for the baseline.",
            "technical": {"model": f"{registry['name']} {registry['version']} · seasonal z {z}", "product": data.get("product")},
            "what_it_means": "", "environmental_context": "", "scientific_limitation": cfg["notes"],
        }
    result["findings"] = findings
    step("CORRELATE AVAILABLE EVIDENCE", "ok", f"wind for {sum(1 for f in findings if f['wind']['available'])}/{len(findings)} findings", s, 4)
    s = time.time()
    status = "ENHANCEMENT_DETECTED" if findings else "NO_ENHANCEMENT_DETECTED"
    top = sc.iloc[0]
    result.update({
        "status": status,
        "headline": (f"{cfg['formula']} above its seasonal baseline in {len(findings)} cell(s)." if findings else
                     f"No {cfg['formula']} cell above its seasonal baseline in the newest observations. This is not a clearance."),
        "summary": {"methane_ppb": None, "value": _round(top["value"], 4), "unit": cfg["unit"], "baseline_ppb": None, "baseline_value": _round(top["base_median"], 4),
                    "deviation_ppb": None, "seasonal_z": _round(top["seasonal_z"], 3), "model_score": _round(top["seasonal_z"], 3), "model_percentile": None,
                    "evidence_quality": findings[0]["evidence_quality"] if findings else "Limited", "cells_scored": int(len(sc)),
                    "cells_flagged": int(sc["flagged"].sum()), "cells_with_baseline": int(assessable.sum()), "summary_cell": top["grid_cell"], "model_kind": "baseline", "pollutant": code},
    })
    result["explanation"] = {"headline": result["headline"],
                             "what_it_means": f"{len(sc)} cells of {cfg['name']} were assessed against their own seasonal history.",
                             "why": f"Flag = robust z ≥ {z_thr} (calibrated for {code}) above the same cell and calendar month in the archive, above neighbouring cells, with ≥ {min_n} archive year(s).",
                             "scientific_limitation": cfg["notes"]}
    step("GENERATE INVESTIGATION", "ok", f"{status} · {inv_id}", s, 5)
    return _store(result, location, [], t0)
