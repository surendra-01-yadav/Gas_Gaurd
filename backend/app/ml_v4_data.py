"""Methane ML v4 - data layer: label quality, an untouched 2026 external set, and extra physical features.

Nothing here writes to the application database or changes an existing dataset file. Everything is cached under
data/processed/supervised/v4/ (derived tables) and data/external/raw/sentinel5p_v4/ + data/external/labels/ (raw
provider downloads kept for provenance). The original snapshot plume-ds-fa8c817322e1.csv and its test split are only
read.

Label categories (label_v4)
  1  VERIFIED POSITIVE   a catalogued plume (Carbon Mapper EMIT/Tanager or NASA EMIT CH4PLM) lies inside the
                         27.75 km cell box during the month
  0  VERIFIED NEGATIVE   NASA EMIT CH4ENH scenes covered >= ADEQUATE_COVERAGE of the cell box that month, no plume
                         was catalogued in the cell, in any of the 8 neighbouring cells that month, or in the same
                         cell the month before / after
  -1 UNKNOWN             everything else (no or partial EMIT coverage, or a plume next door / adjacent month).
                         Missing observation is never converted to a negative.
"""
from __future__ import annotations

import hashlib
import io
import json
import math
import time
from pathlib import Path
from typing import Any

import numpy as np
import requests

from .db import connect, rows

ROOT = Path(__file__).resolve().parents[1]
V4_DIR = ROOT / "data/processed/supervised/v4"
RAW_S5P = ROOT / "data/external/raw/sentinel5p_v4"
LABEL_DIR = ROOT / "data/external/labels"
BASE_DATASET = ROOT / "data/processed/supervised/plume-ds-fa8c817322e1.csv"
EXTERNAL_PERIOD = ("2026-01", "2026-10")  # Carbon Mapper catalogue in the database ends 2026-10-18
ADEQUATE_COVERAGE = 0.5
# >= 6 prior months made the feature missing for all of 2024-H1 (low prevalence), so its missingness alone ranked
# plumes at ROC-AUC 0.62 - a time proxy. With >= 1 only 2024-01 is missing (audit, 2026-12-08).
HIST12_MIN_PRIOR = 1
CELL_HALF = 0.125
NEIGHBOUR_DEG = 0.40
INDIA_BBOX = (68.0, 6.0, 98.0, 37.0)
CH4_BC = "CH4_column_volume_mixing_ratio_dry_air_bias_corrected"
ERA5_V4_BANDS = {"u_component_of_wind_10m": "wind_u_ms", "v_component_of_wind_10m": "wind_v_ms", "temperature_2m": "temperature_2m_k",
                 "surface_pressure": "surface_pressure_pa", "total_precipitation_sum": "precipitation_m",
                 "dewpoint_temperature_2m": "dewpoint_2m_k"}

# New features, each with its physical reason and whether the live pipeline can compute it today.
NEW_FEATURES = {
    "n_valid_retrievals": ("Number of valid TROPOMI CH4 retrievals in the month at the cell (cloud / albedo screening proxy: "
                           "the L3 product only keeps cloud-free, quality-filtered retrievals).", False),
    "solar_zenith_deg": ("Median solar zenith angle of the retrievals (observation geometry; high angles degrade SWIR retrievals).", False),
    "relative_humidity_pct": ("ERA5-Land 2 m relative humidity from temperature and dew point (Magnus), month mean.", False),
    "pressure_anomaly_pa": ("ERA5-Land surface pressure minus the same point's mean over the previous 12 months "
                            "(synoptic anomaly with the elevation / location signal removed).", False),
    "hist12_deviation_ppb": ("XCH4 minus the cell's mean over the available composites of the previous 12 months "
                             "(>= 1 required); historical-baseline deviation, causal.", False),
    "wind_dir_sin": ("sin of the window-mean wind direction (from u, v).", True),
    "wind_dir_cos": ("cos of the window-mean wind direction (from u, v).", True),
}


def _now() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def months(a: str, b: str) -> list[str]:
    import pandas as pd
    return [str(p) for p in pd.period_range(a, b, freq="M")]


def _grid_cell(lat: float, lon: float) -> str:
    return f"{round(lat * 4) / 4:.2f}:{round(lon * 4) / 4:.2f}"


# --------------------------------------------------------------------------- Sentinel-5P (extra bands, 2026 values)
def fetch_s5p_month(period: str, force: bool = False) -> Path:
    """Monthly median composite of the S5P L3 CH4 product + retrieval count + solar zenith, sampled on the same
    27.75 km grid as the original ingestion (same region, same scale). Raw CSV kept for provenance."""
    from .ingestion import _download, _earth_engine, _india_region, _next_month
    from .config import S5P_DATASET

    RAW_S5P.mkdir(parents=True, exist_ok=True)
    path = RAW_S5P / f"s5p_ch4_v4_{period}.csv"
    if path.exists() and not force:
        return path
    ee = _earth_engine()
    region = _india_region(ee)
    col = ee.ImageCollection(S5P_DATASET).filterDate(f"{period}-01", _next_month(period)).filterBounds(region)
    if int(col.size().getInfo()) == 0:
        raise RuntimeError(f"No Sentinel-5P images for {period}")
    med = col.select([CH4_BC, "CH4_column_volume_mixing_ratio_dry_air_uncertainty", "aerosol_optical_depth", "aerosol_height",
                      "solar_zenith_angle"]).median()
    cnt = col.select(CH4_BC).count().rename("n_valid_retrievals")
    img = med.addBands(cnt)
    url = img.sample(region=region, scale=27750, geometries=True, tileScale=4).getDownloadURL(filetype="CSV")
    _download(url, path)
    return path


def s5p_frame(period: str) -> Any:
    import pandas as pd
    raw = pd.read_csv(fetch_s5p_month(period))
    coords = raw[".geo"].map(lambda g: json.loads(g)["coordinates"])
    out = pd.DataFrame({
        "period": period, "lon": coords.map(lambda c: round(float(c[0]), 5)), "lat": coords.map(lambda c: round(float(c[1]), 5)),
        "value": raw.get(CH4_BC), "uncertainty": raw.get("CH4_column_volume_mixing_ratio_dry_air_uncertainty"),
        "aod": raw.get("aerosol_optical_depth"), "aerosol_height": raw.get("aerosol_height"),
        "solar_zenith_deg": raw.get("solar_zenith_angle"), "n_valid_retrievals": raw.get("n_valid_retrievals"),
    })
    out = out[out["value"].between(1000, 4000)].copy()
    out["grid_cell"] = [_grid_cell(a, b) for a, b in zip(out["lat"], out["lon"])]
    # same quality rule as ingestion._s5p_frame (no qa_value band in the L3 product)
    out["quality_flag"] = np.where((out["uncertainty"] > 20) | (out["aod"] > 0.3), "limited", "good")
    out["date"] = pd.Timestamp(f"{period}-15")
    out["observation_date"] = f"{period}-15"
    return out.drop_duplicates(["grid_cell", "period"])


def s5p_extra_table(periods: list[str]) -> Any:
    """grid_cell, period -> n_valid_retrievals, solar_zenith_deg for every month requested (cached)."""
    import pandas as pd
    V4_DIR.mkdir(parents=True, exist_ok=True)
    path = V4_DIR / "s5p_extra_bands.csv"
    have = pd.read_csv(path) if path.exists() else pd.DataFrame(columns=["grid_cell", "period", "n_valid_retrievals", "solar_zenith_deg", "xch4_v4"])
    todo = [p for p in periods if p not in set(have["period"].astype(str))]
    for p in todo:
        f = s5p_frame(p)
        have = pd.concat([have, f[["grid_cell", "period", "n_valid_retrievals", "solar_zenith_deg"]].assign(xch4_v4=f["value"].to_numpy())],
                         ignore_index=True)
        have.to_csv(path, index=False)
        time.sleep(1.0)
    have["period"] = have["period"].astype(str)
    return have


# --------------------------------------------------------------------------- ERA5-Land (+ humidity, pressure anomaly)
def _era5_month(points: list[tuple[float, float]], period: str) -> list[dict]:
    import pandas as pd

    from .live_providers import _ee
    ee = _ee()
    start = pd.Timestamp(f"{period}-01")
    end = start + pd.offsets.MonthBegin(1)
    col = ee.ImageCollection("ECMWF/ERA5_LAND/DAILY_AGGR")
    cur = col.filterDate(start.strftime("%Y-%m-%d"), end.strftime("%Y-%m-%d")).select(list(ERA5_V4_BANDS))
    n = int(cur.size().getInfo())
    if not n:
        return [{"era5_days": 0} for _ in points]
    prev = col.filterDate((start - pd.DateOffset(months=12)).strftime("%Y-%m-%d"), start.strftime("%Y-%m-%d")).select("surface_pressure").mean()
    img = cur.mean().rename(list(ERA5_V4_BANDS.values())).addBands(prev.rename("sp_prev12_pa"))
    fc = ee.FeatureCollection([ee.Feature(ee.Geometry.Point([lo, la]), {"i": i}) for i, (la, lo) in enumerate(points)])
    feats = img.reduceRegions(collection=fc, reducer=ee.Reducer.first(), scale=11132, tileScale=4).getInfo()["features"]
    res = [{"era5_days": n} for _ in points]
    for f in feats:
        p = f["properties"]
        res[int(p["i"])].update({k: p.get(k) for k in list(ERA5_V4_BANDS.values()) + ["sp_prev12_pa"]})
    return res


def era5_table(cells: Any) -> Any:
    """ERA5-Land month means for (grid_cell, period, lat, lon) rows; cached; same point/scale rule as the v2 cache."""
    import pandas as pd
    V4_DIR.mkdir(parents=True, exist_ok=True)
    path = V4_DIR / "era5_land_v4_cell_month.csv"
    have = pd.read_csv(path) if path.exists() else pd.DataFrame(columns=["grid_cell", "period"])
    have["period"] = have["period"].astype(str)
    done = set(zip(have["grid_cell"], have["period"]))
    todo = cells[[(g, p) not in done for g, p in zip(cells["grid_cell"], cells["period"])]].drop_duplicates(["grid_cell", "period"])
    for period, sub in todo.groupby("period"):
        pts = list(zip(sub["lat"].astype(float), sub["lon"].astype(float)))
        new = []
        for k in range(0, len(pts), 2000):
            for g, v in zip(sub["grid_cell"].iloc[k:k + 2000], _era5_month(pts[k:k + 2000], str(period))):
                new.append({"grid_cell": g, "period": str(period), **v})
        have = pd.concat([have, pd.DataFrame(new)], ignore_index=True)
        have.to_csv(path, index=False)
    return have


def relative_humidity(t_k, td_k):
    t, td = np.asarray(t_k, float) - 273.15, np.asarray(td_k, float) - 273.15
    a, b = 17.625, 243.04
    return 100.0 * np.exp(a * td / (b + td) - a * t / (b + t))


# --------------------------------------------------------------------------- labels
def _cmr_all(short_name: str, start: str, end: str) -> list[dict]:
    out, headers = [], {}
    while True:
        r = requests.get("https://cmr.earthdata.nasa.gov/search/granules.json",
                         params={"short_name": short_name, "bounding_box": ",".join(map(str, INDIA_BBOX)), "temporal": f"{start},{end}",
                                 "page_size": 2000, "sort_key": "start_date"}, headers=headers, timeout=120)
        r.raise_for_status()
        entries = r.json().get("feed", {}).get("entry", [])
        out += [{"title": e.get("title"), "time_start": e.get("time_start"), "polygons": e.get("polygons"),
                 "cloud_cover": e.get("cloud_cover")} for e in entries]
        after = r.headers.get("CMR-Search-After")
        if not entries or not after:
            break
        headers = {"CMR-Search-After": after}
    return out


def emit_granules(short_name: str, year_tag: str, start: str, end: str, force: bool = False) -> dict:
    """NASA EMIT granule footprints from CMR (public metadata); raw JSON kept under data/external/labels/."""
    path = LABEL_DIR / f"{short_name.lower()}_india_{year_tag}.json"
    if path.exists() and not force:
        return json.loads(path.read_text(encoding="utf-8"))
    data = {"collection": short_name, "provider": "NASA LP DAAC via CMR", "query_bbox": INDIA_BBOX, "query_period": [start, end],
            "retrieved_at": _now(), "granules": _cmr_all(short_name, start, end)}
    LABEL_DIR.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding="utf-8")
    return data


def coverage_fraction(cells: Any, granule_sets: list[dict]) -> np.ndarray:
    """Fraction of each 0.25 deg cell box covered by the union of EMIT CH4ENH scene footprints of the same month."""
    from shapely.geometry import box
    from shapely.ops import unary_union
    from shapely.strtree import STRtree

    from .ml_labels import _polygon
    polys, mon = [], []
    for gs in granule_sets:
        for g in gs["granules"]:
            for ring in g.get("polygons") or []:
                polys.append(_polygon(ring[0]))
                mon.append(g["time_start"][:7])
    tree, mon = STRtree(polys), np.array(mon)
    frac = np.zeros(len(cells))
    for i, (la, lo, p) in enumerate(zip(cells["lat"].to_numpy(float), cells["lon"].to_numpy(float), cells["period"].astype(str))):
        b = box(lo - CELL_HALF, la - CELL_HALF, lo + CELL_HALF, la + CELL_HALF)
        hit = [polys[j] for j in tree.query(b) if mon[j] == p]
        if hit:
            frac[i] = min(1.0, unary_union(hit).intersection(b).area / b.area)
    return frac


def plume_events_all(include_2026: bool = True) -> list[dict]:
    """Every catalogued plume over India with provenance: Carbon Mapper (2024-25 external_observation, 2026
    ground_truth_observation) and NASA EMIT CH4PLM (CMR granules)."""
    from .ml_labels import _polygon, plume_events
    ev = plume_events()  # 2024-2025, exactly what the v2 labels used
    if include_2026:
        conn = connect()
        for r in rows(conn, "SELECT source_id, observed_at, lat, lon, raw_json FROM ground_truth_observation WHERE source='carbon_mapper' "
                            "AND observed_at >= '2026-01-01' AND lat BETWEEN 6 AND 37 AND lon BETWEEN 68 AND 98"):
            raw = json.loads(r["raw_json"] or "{}")
            em = raw.get("emission_auto")
            try:
                em = float(em) if em is not None and math.isfinite(float(em)) else None
            except (TypeError, ValueError):
                em = None
            ev.append({"source": "carbon_mapper", "id": r["source_id"], "date": r["observed_at"][:10], "lat": float(r["lat"]), "lon": float(r["lon"]),
                       "instrument": raw.get("instrument"), "sector": raw.get("ipcc_sector"), "emission_kg_h": em})
        conn.close()
        plm = emit_granules("EMITL2BCH4PLM", "2026", "2026-01-01T00:00:00Z", "2026-10-31T23:59:59Z")
        for g in plm["granules"]:
            if g.get("polygons"):
                c = _polygon(g["polygons"][0][0]).centroid
                ev.append({"source": "nasa_emit_plm", "id": g["title"], "date": g["time_start"][:10], "lat": c.y, "lon": c.x,
                           "instrument": "emi", "sector": None, "emission_kg_h": None})
    return ev


def label_cells(cells: Any, events: list[dict], coverage: np.ndarray) -> Any:
    """Three-category labels with provenance for (grid_cell, period, lat, lon) rows."""
    import pandas as pd
    ev = pd.DataFrame(events)
    ev["period"] = ev["date"].str[:7]
    by = {k: g for k, g in ev.groupby("period")}
    out = cells[["grid_cell", "period", "lat", "lon"]].copy().reset_index(drop=True)
    per = pd.PeriodIndex(out["period"], freq="M")
    n = len(out)
    pos, near, adj = np.zeros(n, bool), np.zeros(n, bool), np.zeros(n, bool)
    src, ids, maxem = [""] * n, [""] * n, np.full(n, np.nan)
    la, lo = out["lat"].to_numpy(float), out["lon"].to_numpy(float)
    for i in range(n):
        cur = by.get(out["period"].iat[i])
        if cur is not None:
            dla, dlo = np.abs(cur["lat"].to_numpy() - la[i]), np.abs(cur["lon"].to_numpy() - lo[i])
            inside = (dla <= CELL_HALF) & (dlo <= CELL_HALF)
            if inside.any():
                pos[i] = True
                hit = cur[inside]
                src[i] = ",".join(sorted({f"{s}:{m}" for s, m in zip(hit["source"], hit["instrument"])}))
                ids[i] = ";".join(map(str, hit["id"].head(20)))
                v = hit["emission_kg_h"].to_numpy(dtype=float)
                if np.isfinite(v).any():
                    maxem[i] = np.nanmax(v)
            near[i] = bool(((dla <= NEIGHBOUR_DEG) & (dlo <= NEIGHBOUR_DEG) & ~inside).any())
        for k in (-1, 1):
            a = by.get(str(per[i] + k))
            if a is not None and ((np.abs(a["lat"].to_numpy() - la[i]) <= CELL_HALF) & (np.abs(a["lon"].to_numpy() - lo[i]) <= CELL_HALF)).any():
                adj[i] = True
    out["emit_coverage_fraction"] = np.round(coverage, 4)
    out["plume_in_cell"] = pos
    out["plume_nearby_same_month"] = near
    out["plume_same_cell_adjacent_month"] = adj
    out["max_emission_kg_h"] = maxem
    out["label_v4"] = np.where(pos, 1, np.where((coverage >= ADEQUATE_COVERAGE) & ~near & ~adj, 0, -1))
    out["label_v4_source"] = np.where(pos, src, np.where(out["label_v4"] == 0, "emit_ch4enh_adequate_no_plume",
                                                          np.where(coverage > 0, "unknown:partial_or_contaminated_emit_coverage", "unknown:no_emit_observation")))
    out["plume_ids"] = ids
    # observing population of a positive: was the cell inside the systematic EMIT survey that month?
    out["positive_in_emit_survey"] = pos & (coverage > 0)
    return out


# --------------------------------------------------------------------------- feature assembly
def add_v4_features(frame: Any, extra: Any, era5: Any, history: Any) -> Any:
    """Attach NEW_FEATURES to rows keyed by grid_cell/period. `history` = all S5P cell-months (grid_cell, period, xch4_ppb)."""
    import pandas as pd
    f = frame.merge(extra[["grid_cell", "period", "n_valid_retrievals", "solar_zenith_deg"]], on=["grid_cell", "period"], how="left")
    e = era5[["grid_cell", "period", "dewpoint_2m_k", "surface_pressure_pa", "sp_prev12_pa", "temperature_2m_k"]].rename(
        columns={"surface_pressure_pa": "_sp", "temperature_2m_k": "_t2m"})
    f = f.merge(e, on=["grid_cell", "period"], how="left")
    t = f["temperature_2m_k"] if "temperature_2m_k" in f and f["temperature_2m_k"].notna().any() else f["_t2m"]
    f["relative_humidity_pct"] = relative_humidity(t, f["dewpoint_2m_k"])
    f["pressure_anomaly_pa"] = f["_sp"].astype(float) - f["sp_prev12_pa"].astype(float)
    h = history[["grid_cell", "period", "xch4_ppb"]].drop_duplicates(["grid_cell", "period"]).copy()
    h["pidx"] = pd.PeriodIndex(h["period"], freq="M").astype("int64")
    h = h.sort_values(["grid_cell", "pidx"])
    vals = {}
    for g, sub in h.groupby("grid_cell", sort=False):
        p, x = sub["pidx"].to_numpy(), sub["xch4_ppb"].to_numpy(float)
        for k in range(len(p)):
            m = (p >= p[k] - 12) & (p < p[k])
            vals[(g, sub["period"].iat[k])] = float(x[m].mean()) if m.sum() >= HIST12_MIN_PRIOR else np.nan
    base = np.array([vals.get((g, p), np.nan) for g, p in zip(f["grid_cell"], f["period"])])
    f["hist12_deviation_ppb"] = f["xch4_ppb"].astype(float) - base
    ang = np.arctan2(f["wind_u_ms"].astype(float), f["wind_v_ms"].astype(float))
    f["wind_dir_sin"], f["wind_dir_cos"] = np.sin(ang), np.cos(ang)
    return f.drop(columns=["dewpoint_2m_k", "sp_prev12_pa", "_sp", "_t2m"], errors="ignore")


def refresh_hist12_development() -> dict:
    """Recompute hist12_deviation_ppb in development_v4.csv with HIST12_MIN_PRIOR (no network, labels untouched)."""
    import pandas as pd

    from .ml_satellite import _engineer_features
    path = V4_DIR / "development_v4.csv"
    d = pd.read_csv(path)
    d["period"] = d["period"].astype(str)
    hist = _engineer_features(db_history())
    h = add_v4_features(d[["grid_cell", "period", "xch4_ppb", "wind_u_ms", "wind_v_ms", "temperature_2m_k"]],
                        pd.DataFrame(columns=["grid_cell", "period", "n_valid_retrievals", "solar_zenith_deg"]),
                        pd.DataFrame(columns=["grid_cell", "period", "dewpoint_2m_k", "surface_pressure_pa", "sp_prev12_pa", "temperature_2m_k"]), hist)
    d["hist12_deviation_ppb"] = h["hist12_deviation_ppb"].to_numpy()
    d.to_csv(path, index=False)
    prov_path = V4_DIR / "development_v4.provenance.json"
    prov = json.loads(prov_path.read_text(encoding="utf-8"))
    prov["missing_fraction_new"]["hist12_deviation_ppb"] = round(float(d["hist12_deviation_ppb"].isna().mean()), 4)
    prov["hist12_min_prior_months"] = HIST12_MIN_PRIOR
    prov_path.write_text(json.dumps(prov, indent=2, default=str), encoding="utf-8")
    return {"missing_fraction": prov["missing_fraction_new"]["hist12_deviation_ppb"]}


def db_history() -> Any:
    from .ml_satellite import _load_history
    return _load_history()


def build_development_v4() -> tuple[Any, dict]:
    """The v2 snapshot rows (unchanged features, unchanged split) + v4 labels + v4 features. Original file untouched."""
    import pandas as pd

    from .ml_satellite import _engineer_features
    base = pd.read_csv(BASE_DATASET)
    base["period"] = base["period"].astype(str)
    cov24 = emit_granules("EMITL2BCH4ENH", "2024_2025", "2024-01-01T00:00:00Z", "2025-12-31T23:59:59Z")
    if not cov24.get("granules"):
        raise RuntimeError("EMIT 2024-2025 coverage missing")
    lab = label_cells(base, plume_events_all(include_2026=False), coverage_fraction(base, [cov24]))
    d = base.merge(lab.drop(columns=["lat", "lon"]), on=["grid_cell", "period"], how="left")
    hist = _engineer_features(db_history())
    extra = s5p_extra_table(months("2024-01", "2025-12"))
    era = era5_table(d[["grid_cell", "period", "lat", "lon"]])
    d = add_v4_features(d, extra, era, hist)
    prov = {
        "built_at": _now(), "base_dataset": BASE_DATASET.name, "base_sha256": hashlib.sha256(BASE_DATASET.read_bytes()).hexdigest(),
        "rows": int(len(d)), "label_v2_counts": d["label"].value_counts().to_dict(), "label_v4_counts": d["label_v4"].value_counts().to_dict(),
        "v2_negatives_now_unknown": int(((d["label"] == 0) & (d["label_v4"] == -1)).sum()),
        "v2_positives_not_v4_positive": int(((d["label"] == 1) & (d["label_v4"] != 1)).sum()),
        "positives_outside_emit_survey": int(((d["label_v4"] == 1) & ~d["positive_in_emit_survey"]).sum()),
        "emit_coverage_source": f"EMITL2BCH4ENH {len(cov24['granules'])} granules retrieved {cov24['retrieved_at']}",
        "new_features": {k: v[0] for k, v in NEW_FEATURES.items()},
        "missing_fraction_new": {k: round(float(d[k].isna().mean()), 4) for k in NEW_FEATURES},
        "synthetic_rows": 0,
    }
    V4_DIR.mkdir(parents=True, exist_ok=True)
    d.to_csv(V4_DIR / "development_v4.csv", index=False)
    (V4_DIR / "development_v4.provenance.json").write_text(json.dumps(prov, indent=2, default=str), encoding="utf-8")
    return d, prov


def build_external_2026() -> tuple[Any, dict]:
    """Independent external set: 2026-01..2026-10, never used by any earlier model, built with the v2 feature code."""
    import pandas as pd

    from .ml_satellite import _engineer_features
    from .ml_supervised import BLOCK_DEG, CANDIDATE_FEATURES, finish_features, neighbour_features
    ext_months = months(*EXTERNAL_PERIOD)
    s5p26 = pd.concat([s5p_frame(p) for p in ext_months], ignore_index=True)
    hist = db_history()
    keep = ["grid_cell", "period", "date", "observation_date", "lat", "lon", "value", "uncertainty", "aod", "aerosol_height", "quality_flag"]
    hist = hist[hist["period"] >= "2024-10"][keep]  # 12 months of real history for the temporal features
    allh = pd.concat([hist, s5p26[keep]], ignore_index=True).sort_values(["grid_cell", "period"]).reset_index(drop=True)
    feats = _engineer_features(allh)
    feats = feats[(feats["xch4_ppb"] >= 1500) & (feats["xch4_ppb"] <= 2500)]
    feats = neighbour_features(feats)
    feats = feats[feats["period"] >= EXTERNAL_PERIOD[0]].reset_index(drop=True)
    cov = emit_granules("EMITL2BCH4ENH", "2026", "2026-01-01T00:00:00Z", "2026-10-31T23:59:59Z")
    lab = label_cells(feats, plume_events_all(include_2026=True), coverage_fraction(feats, [cov]))
    d = feats.merge(lab.drop(columns=["lat", "lon"]), on=["grid_cell", "period"], how="left")
    labelled = d[d["label_v4"] >= 0].copy()
    # v2-compatible label for the active model's own task definition: positive, or EMIT centre-covered with no plume
    era = era5_table(labelled[["grid_cell", "period", "lat", "lon"]])
    labelled = labelled.merge(era[["grid_cell", "period"] + [c for c in ("wind_u_ms", "wind_v_ms", "temperature_2m_k", "surface_pressure_pa",
                                                                       "precipitation_m") if c in era]], on=["grid_cell", "period"], how="left")
    labelled = finish_features(labelled)
    full_hist = _engineer_features(pd.concat([db_history()[keep], s5p26[keep]], ignore_index=True).sort_values(["grid_cell", "period"]))
    extra = s5p26[["grid_cell", "period", "n_valid_retrievals", "solar_zenith_deg"]]
    labelled = add_v4_features(labelled, extra, era, full_hist)
    labelled["block"] = (np.floor(labelled["lat"] / BLOCK_DEG).astype(int).astype(str) + "_" + np.floor(labelled["lon"] / BLOCK_DEG).astype(int).astype(str))
    labelled["split"] = "external_2026"
    labelled["label"] = labelled["label_v4"]
    cols = (["grid_cell", "period", "lat", "lon", "block", "split", "label", "label_v4", "label_v4_source", "plume_ids", "emit_coverage_fraction",
             "plume_nearby_same_month", "plume_same_cell_adjacent_month", "max_emission_kg_h", "positive_in_emit_survey"]
            + CANDIDATE_FEATURES + list(NEW_FEATURES))
    labelled = labelled[cols].sort_values(["period", "grid_cell"]).reset_index(drop=True)
    unknown = d[d["label_v4"] < 0]
    prov = {
        "built_at": _now(), "period": EXTERNAL_PERIOD, "independence": "No row of this period was used by any earlier GasGuard model, "
        "threshold or calibration; it was scored only after all v4 candidates were frozen.",
        "s5p_months": ext_months, "s5p_cell_months": int(len(feats)), "labelled_rows": int(len(labelled)),
        "positives": int((labelled["label"] == 1).sum()), "verified_negatives": int((labelled["label"] == 0).sum()),
        "unknown_excluded": int(len(unknown)), "unknown_breakdown": unknown["label_v4_source"].value_counts().to_dict(),
        "positive_cells": int(labelled.loc[labelled["label"] == 1, "grid_cell"].nunique()),
        "positive_sources": labelled.loc[labelled["label"] == 1, "label_v4_source"].value_counts().to_dict(),
        "positives_in_emit_survey": int(labelled.loc[labelled["label"] == 1, "positive_in_emit_survey"].sum()),
        "emit_coverage": f"EMITL2BCH4ENH {len(cov['granules'])} granules retrieved {cov['retrieved_at']}",
        "plume_events_2026_india": int(sum(1 for e in plume_events_all(True) if e["date"] >= "2026")),
        "missing_fraction": {k: round(float(labelled[k].isna().mean()), 4) for k in CANDIDATE_FEATURES + list(NEW_FEATURES)},
        "synthetic_rows": 0,
    }
    labelled.to_csv(V4_DIR / "external_2026.csv", index=False)
    (V4_DIR / "external_2026.provenance.json").write_text(json.dumps(prov, indent=2, default=str), encoding="utf-8")
    return labelled, prov


def s5p_consistency_check(period: str = "2025-12") -> dict:
    """The v4 S5P export must reproduce the stored v2 XCH4 values (same product, grid and composite rule)."""
    import pandas as pd
    v4 = s5p_frame(period)[["grid_cell", "value"]]
    conn = connect()
    db = pd.DataFrame(rows(conn, "SELECT grid_cell, value FROM external_observation WHERE source_code='satellite_methane' AND period=?", (period,)))
    conn.close()
    m = v4.merge(db, on="grid_cell", suffixes=("_v4", "_db"))
    diff = (m["value_v4"] - m["value_db"]).abs()
    return {"period": period, "matched_cells": int(len(m)), "v4_cells": int(len(v4)), "db_cells": int(len(db)),
            "median_abs_diff_ppb": round(float(diff.median()), 4), "p99_abs_diff_ppb": round(float(diff.quantile(0.99)), 4)}
