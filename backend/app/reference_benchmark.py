"""Phase 3: India coverage analysis, spatial-temporal matching engine and benchmark of the existing GasGuard models
against TROPOMI-scale reference detections (SRON / CAMS), with Carbon Mapper / NASA EMIT as the high-resolution
(independent-sensor) comparison.

Nothing here trains, registers or activates a model. GasGuard scores are produced with the ACTIVE artifacts loaded
read-only (s5p_ch4_plume_xgb v2.0.1 and s5p_ch4_iforest v1.0.0). Agreement between GasGuard and SRON/CAMS is
agreement between two algorithms that read the same Sentinel-5P data; it is reported as such, never as validation.
"""
from __future__ import annotations

import json
import math
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import numpy as np

from .db import connect, rows
from .reference_detections import SOURCES, haversine_km, init_reference_schema

ROOT = Path(__file__).resolve().parents[1]
BENCH_DIR = ROOT / "data/processed/benchmark"
BENCH_DIR.mkdir(parents=True, exist_ok=True)
ARCHIVE_PERIOD = ("2024-01", "2025-12")
CELL_HALF_DEG = 0.1247          # half of the 27.75 km archive sampling pitch
NEIGHBOUR_DEG = 0.40            # 8-neighbourhood, as in the model features
EDGE_UNCERTAIN_KM = 5.5         # ~ one TROPOMI pixel: source estimates closer than this to a cell edge are ambiguous
CLUSTER_KM = 25.0               # events closer than this are treated as one source region
NATIVE_SCALES_KM = (3.5, 7.0, 14.0, 28.0)
V2_PERIODS = {"v2_train": ("2024-01", "2025-03"), "v2_validation": ("2025-04", "2025-06"), "v2_test": ("2025-07", "2025-12")}
PHASE2_TOP_REGIONS = {"13_47": "Assam oil fields", "11_36": "Ahmedabad / Gujarat", "9_36": "Mumbai", "14_38": "Delhi NCR"}


def _rk(r: float) -> str:
    return f"{r:g}".replace(".", "p")


def _clean(o: Any) -> Any:
    """Strict JSON: NaN/inf become null (missing), numpy scalars become Python numbers."""
    if isinstance(o, dict):
        return {str(k): _clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_clean(v) for v in o]
    if isinstance(o, (np.floating, float)):
        return float(o) if math.isfinite(float(o)) else None
    if isinstance(o, np.integer):
        return int(o)
    if isinstance(o, np.bool_):
        return bool(o)
    return o


def _write(name: str, payload: Any) -> Any:
    payload = _clean(payload)
    (BENCH_DIR / f"{name}.json").write_text(json.dumps(payload, indent=2, default=_json_default, allow_nan=False), encoding="utf-8")
    return payload


def _json_default(o):
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating,)):
        return None if not np.isfinite(o) else float(o)
    if isinstance(o, (np.bool_,)):
        return bool(o)
    return str(o)


def _period_group(period: str) -> str:
    for k, (a, b) in V2_PERIODS.items():
        if a <= period <= b:
            return k
    return "outside_archive"


# ---------------------------------------------------------------------------
# Events (SRON + CAMS de-duplicated)
# ---------------------------------------------------------------------------

def events(india_only: bool = True) -> Any:
    """One row per detection event. Representative values come from CAMS when present (it carries id, type, country),
    otherwise SRON. Both source values are kept for the rate comparison."""
    import pandas as pd
    init_reference_schema()
    conn = connect()
    recs = pd.DataFrame(rows(conn, """SELECT d.*, f.filename FROM reference_detection d JOIN reference_source_file f ON f.id=d.first_file_id"""))
    conn.close()
    if recs.empty:
        return recs
    ev_india = recs.groupby("event_id")["in_india"].max()
    recs["event_in_india"] = recs["event_id"].map(ev_india)
    if india_only:
        recs = recs[recs["event_in_india"] == 1]
    recs["published"] = recs["filename"].str.extract(r"_v(\d{8})")[0]
    out = []
    for eid, g in recs.groupby("event_id"):
        cams = g[g["source_code"] == "cams_hotspot"]
        sron = g[g["source_code"] == "sron_weekly"]
        rep = cams.iloc[0] if len(cams) else g.iloc[0]
        pubs = sron["published"].dropna()
        first_pub = str(pubs.min()) if len(pubs) else None
        det = datetime.fromisoformat(rep["detected_at_utc"].replace("Z", "+00:00"))
        out.append({
            "event_id": eid, "detected_at_utc": rep["detected_at_utc"], "date": rep["detected_at_utc"][:10], "period": rep["detected_at_utc"][:7],
            "iso_week": f"{det.isocalendar()[0]}-W{det.isocalendar()[1]:02d}",
            "lat": float(rep["lat"]), "lon": float(rep["lon"]), "rate_t_h": rep["rate_t_h"], "rate_unc_t_h": rep["rate_unc_t_h"],
            "source_type": (cams["source_type"].iloc[0] if len(cams) else None), "india_state": g["india_state"].dropna().iloc[0] if g["india_state"].notna().any() else None,
            "sources": ",".join(sorted(g["source_code"].unique())), "n_records": int(len(g)),
            "sron_rate_t_h": float(sron["rate_t_h"].iloc[0]) if len(sron) and pd.notna(sron["rate_t_h"].iloc[0]) else None,
            "cams_rate_t_h": float(cams["rate_t_h"].iloc[0]) if len(cams) and pd.notna(cams["rate_t_h"].iloc[0]) else None,
            "position_spread_km": round(max(haversine_km(g["lat"].iloc[i], g["lon"].iloc[i], rep["lat"], rep["lon"]) for i in range(len(g))), 2),
            "sron_first_published": first_pub,
            "publication_delay_days": ((datetime.strptime(first_pub, "%Y%m%d").replace(tzinfo=timezone.utc) - det).days if first_pub else None),
            "cams_id": cams["source_record_id"].iloc[0] if len(cams) else None,
        })
    df = pd.DataFrame(out).sort_values("detected_at_utc").reset_index(drop=True)
    df["cluster"] = _clusters(df)
    return df


def _clusters(df: Any) -> list[int]:
    """Connected components of events within CLUSTER_KM (approximate source regions)."""
    from scipy.spatial import cKDTree
    if df.empty:
        return []
    lat0 = float(df["lat"].mean())
    xy = np.column_stack([df["lon"] * 111.32 * math.cos(math.radians(lat0)), df["lat"] * 110.57])
    parent = list(range(len(df)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for i, j in cKDTree(xy).query_pairs(CLUSTER_KM):
        a, b = find(i), find(j)
        if a != b:
            parent[a] = b
    roots = {}
    return [roots.setdefault(find(i), len(roots)) for i in range(len(df))]


# ---------------------------------------------------------------------------
# GasGuard archive scores (active models, read-only)
# ---------------------------------------------------------------------------

def archive_scores(force: bool = False) -> Any:
    """Score every archive cell-month (India, 2024-01..2025-12) with the ACTIVE supervised model and the Isolation Forest."""
    import pandas as pd

    from .live_pipeline import load_active_artifact
    from .ml_satellite import ELEVATED_PERCENTILE, POTENTIAL_PERCENTILE, _aligned_matrix, _engineer_features, _load_history, _percentiles
    from .ml_supervised import _era5_for_cell_months, finish_features, load_active_supervised, neighbour_features
    loaded = load_active_supervised()
    if not loaded:
        raise RuntimeError("No active supervised model.")
    reg, art = loaded
    path = BENCH_DIR / f"gasguard_archive_scores_{reg['name']}_{reg['version']}.csv"
    if path.exists() and not force:
        return pd.read_csv(path)
    feats = _engineer_features(_load_history())
    feats = feats[(feats["xch4_ppb"] >= 1500) & (feats["xch4_ppb"] <= 2500)].reset_index(drop=True)
    feats = neighbour_features(feats)
    era5 = _era5_for_cell_months(feats[["grid_cell", "period", "lat", "lon"]])
    feats = finish_features(feats.merge(era5, on=["grid_cell", "period"], how="left"))
    X = feats[art["features"]].astype(float)
    feats["plume_score"] = art["calibrator"].predict_proba(X if art["algorithm"] == "xgboost" else X.fillna(art["medians"]))[:, 1]
    feats["gasguard_flag"] = feats["plume_score"] >= art["threshold"]
    _, ifa = load_active_artifact()
    m = _aligned_matrix(feats, ifa["medians"])
    s = ifa["model"].decision_function(ifa["scaler"].transform(m))
    feats["if_score"] = s
    feats["if_percentile"] = _percentiles(s, ifa["train_scores_sorted"])
    feats["if_flag"] = (feats["if_percentile"] <= POTENTIAL_PERCENTILE) & (feats["spatial_deviation_ppb"] > 0)
    feats["period_group"] = feats["period"].map(_period_group)
    cols = ["grid_cell", "period", "period_group", "lat", "lon", "xch4_ppb", "local_enhancement_ppb", "spatial_deviation_ppb",
            "uncertainty_ppb", "plume_score", "gasguard_flag", "if_score", "if_percentile", "if_flag"]
    out = feats[cols]
    out.to_csv(path, index=False)
    (BENCH_DIR / "gasguard_archive_scores.provenance.json").write_text(json.dumps({
        "supervised_model": f"{reg['name']} {reg['version']} (active, loaded read-only; threshold {art['threshold']:.5f})",
        "supplementary_model": "s5p_ch4_iforest v1.0.0 (active, read-only; flag = <=5th percentile and positive deviation)",
        "rows": int(len(out)), "file": path.name, "generated_at": _now(),
        "note": "Rows in 2024-01..2025-03 overlap the v2.0.1 training period (labelled rows only were used for training)."}, indent=2), encoding="utf-8")
    return out


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


# ---------------------------------------------------------------------------
# Native-scale same-overpass sampling (Sentinel-5P L3 OFFL via Earth Engine, India events only)
# ---------------------------------------------------------------------------

def native_scale_samples(ev: Any, batch: int = 40) -> Any:
    """Same-overpass XCH4 around each event at several aggregation radii, background annulus, valid-pixel fraction and
    a downwind disk displaced 10 km along the ERA5-Land wind at the detection hour. Cached per event (incremental)."""
    import pandas as pd

    from . import config
    from .live_providers import S5P_VALUE_BAND, _ee
    path = BENCH_DIR / "native_scale_samples.csv"
    cached = pd.read_csv(path) if path.exists() else pd.DataFrame(columns=["event_id"])
    todo = ev[~ev["event_id"].isin(set(cached["event_id"]))]
    if todo.empty:
        return cached
    ee = _ee()
    col = ee.ImageCollection(config.S5P_DATASET).select(S5P_VALUE_BAND)
    wind = ee.ImageCollection("ECMWF/ERA5_LAND/HOURLY").select(["u_component_of_wind_10m", "v_component_of_wind_10m"])

    def per_event(f):
        t = ee.Date(f.get("t"))
        pt = f.geometry()
        imgs = col.filterDate(t.advance(-100, "minute"), t.advance(100, "minute")).filterBounds(pt)
        img = imgs.mosaic().rename("x")
        valid = img.mask().rename("v")
        out = {"n_images": imgs.size()}
        for r in NATIVE_SCALES_KM:
            red = img.reduceRegion(ee.Reducer.mean().combine(ee.Reducer.count(), sharedInputs=True), pt.buffer(r * 1000), 2000, maxPixels=1e7)
            out[f"mean_{_rk(r)}km"] = red.get("x_mean")
            out[f"count_{_rk(r)}km"] = red.get("x_count")
        tot = ee.Image.constant(1).rename("c").reduceRegion(ee.Reducer.count(), pt.buffer(28000), 2000)
        out["pixels_28km"] = tot.get("c")
        bg = img.reduceRegion(ee.Reducer.median().combine(ee.Reducer.stdDev(), sharedInputs=True).combine(ee.Reducer.count(), sharedInputs=True),
                              pt.buffer(150000).difference(pt.buffer(50000)), 5000, maxPixels=1e8)
        out["bg_median"], out["bg_std"], out["bg_count"] = bg.get("x_median"), bg.get("x_stdDev"), bg.get("x_count")
        w = wind.filterDate(t.advance(-30, "minute"), t.advance(31, "minute")).first()
        uv = ee.Algorithms.If(w, ee.Image(w).reduceRegion(ee.Reducer.first(), pt, 11132), ee.Dictionary({}))
        uv = ee.Dictionary(uv)
        u, v = uv.get("u_component_of_wind_10m", None), uv.get("v_component_of_wind_10m", None)
        out["wind_u"], out["wind_v"] = u, v
        lat = ee.Number(f.get("lat"))
        down = ee.Algorithms.If(ee.Algorithms.IsEqual(u, None), None, ee.Algorithms.If(ee.Algorithms.IsEqual(v, None), None, ee.Number(1)))

        def downwind():
            uu, vv = ee.Number(u), ee.Number(v)
            sp = uu.hypot(vv).max(0.1)
            dlon = uu.divide(sp).multiply(10).divide(lat.multiply(math.pi / 180).cos().multiply(111.32))
            dlat = vv.divide(sp).multiply(10).divide(110.57)
            p2 = ee.Geometry.Point([ee.Number(f.get("lon")).add(dlon), lat.add(dlat)])
            return img.reduceRegion(ee.Reducer.mean(), p2.buffer(7000), 2000).get("x")
        out["downwind_mean_7km"] = ee.Algorithms.If(down, downwind(), None)
        return ee.Feature(None, out).set("event_id", f.get("event_id"))

    new = []
    for k in range(0, len(todo), batch):
        part = todo.iloc[k:k + batch]
        fc = ee.FeatureCollection([ee.Feature(ee.Geometry.Point([r.lon, r.lat]), {
            "t": int(datetime.fromisoformat(r.detected_at_utc.replace("Z", "+00:00")).timestamp() * 1000),
            "event_id": r.event_id, "lat": r.lat, "lon": r.lon}) for r in part.itertuples()])
        try:
            got = fc.map(per_event).getInfo()["features"]
            for g in got:
                new.append({**g["properties"], "sampled_at": _now(), "error": None})
        except Exception as exc:  # noqa: BLE001 - keep the failure, never invent values
            for r in part.itertuples():
                new.append({"event_id": r.event_id, "sampled_at": _now(), "error": f"{type(exc).__name__}: {str(exc)[:160]}"})
    out = pd.concat([cached, pd.DataFrame(new)], ignore_index=True)
    out.to_csv(path, index=False)
    return out


# ---------------------------------------------------------------------------
# Matching engine
# ---------------------------------------------------------------------------

def _archive_index(scores: Any) -> dict:
    return {p: g.reset_index(drop=True) for p, g in scores.groupby("period")}


def match_events(ev: Any, scores: Any, native: Any | None = None) -> Any:
    """Per reference event: archive cell-month assignment, coverage, GasGuard score/flag, neighbourhood, native-scale
    enhancement, Carbon Mapper / EMIT co-location and a benchmark category."""
    import pandas as pd

    from .ml_labels import plume_events
    idx = _archive_index(scores)
    grid = scores.drop_duplicates("grid_cell")[["grid_cell", "lat", "lon"]].reset_index(drop=True)
    hr = pd.DataFrame(plume_events())
    hr["t"] = pd.to_datetime(hr["date"], utc=True)
    out = []
    for e in ev.itertuples():
        rec: dict[str, Any] = {"event_id": e.event_id}
        in_archive = ARCHIVE_PERIOD[0] <= e.period <= ARCHIVE_PERIOD[1]
        # grid assignment independent of month (cell geometry)
        d = (grid["lat"] - e.lat).abs().clip(lower=0) + (grid["lon"] - e.lon).abs()
        gi = int(d.idxmin())
        gcell = grid.iloc[gi]
        inside = abs(gcell["lat"] - e.lat) <= CELL_HALF_DEG + 1e-6 and abs(gcell["lon"] - e.lon) <= CELL_HALF_DEG + 1e-6
        edge_km = min(CELL_HALF_DEG - abs(gcell["lat"] - e.lat), CELL_HALF_DEG - abs(gcell["lon"] - e.lon)) * 111.0
        rec.update({"cell": gcell["grid_cell"] if inside else None, "cell_lat": gcell["lat"], "cell_lon": gcell["lon"],
                    "distance_to_cell_centre_km": round(haversine_km(e.lat, e.lon, gcell["lat"], gcell["lon"]), 2),
                    "distance_to_cell_edge_km": round(edge_km, 2), "near_cell_edge": bool(inside and edge_km < EDGE_UNCERTAIN_KM),
                    "in_archive_period": in_archive, "period_group": _period_group(e.period)})
        if in_archive and inside:
            month = idx.get(e.period)
            row = month[month["grid_cell"] == gcell["grid_cell"]] if month is not None else None
            covered = row is not None and len(row) == 1
            rec["archive_covered"] = covered
            if covered:
                r = row.iloc[0]
                rec.update({"plume_score": r["plume_score"], "gasguard_flag": bool(r["gasguard_flag"]), "if_flag": bool(r["if_flag"]),
                            "if_percentile": r["if_percentile"], "composite_local_enhancement_ppb": r["local_enhancement_ppb"],
                            "composite_xch4_ppb": r["xch4_ppb"]})
            nb = month[(month["lat"].sub(gcell["lat"]).abs() <= NEIGHBOUR_DEG) & (month["lon"].sub(gcell["lon"]).abs() <= NEIGHBOUR_DEG)
                       & (month["grid_cell"] != gcell["grid_cell"])] if month is not None else None
            rec["neighbour_flag"] = bool(nb is not None and nb["gasguard_flag"].any())
            rec["neighbour_max_score"] = float(nb["plume_score"].max()) if nb is not None and len(nb) else None
        # high-resolution (independent sensor) co-location
        t = pd.Timestamp(e.detected_at_utc)
        if len(hr):
            dist = np.array([haversine_km(e.lat, e.lon, a, b) for a, b in zip(hr["lat"], hr["lon"])])
            dt = (hr["t"] - t).dt.total_seconds().abs().to_numpy() / 86400
            near_t = (dist <= 25) & (dt <= 30)
            near_any = dist <= 25
            rec["highres_within_25km_30d"] = int(near_t.sum())
            rec["highres_within_25km_any_time"] = int(near_any.sum())
            if near_t.any():
                j = int(np.argmin(np.where(near_t, dist, np.inf)))
                rec.update({"highres_nearest_km": round(float(dist[j]), 2), "highres_dt_days": round(float(dt[j]), 1),
                            "highres_source": f"{hr['source'].iloc[j]}:{hr['instrument'].iloc[j]}", "highres_rate_kg_h": hr["emission_kg_h"].iloc[j],
                            "highres_sector": hr["sector"].iloc[j]})
            elif near_any.any():
                j = int(np.argmin(np.where(near_any, dist, np.inf)))
                rec.update({"highres_site_nearest_km": round(float(dist[j]), 2)})
        out.append(rec)
    m = ev.merge(pd.DataFrame(out), on="event_id", how="left")
    if native is not None and len(native):
        m = m.merge(native, on="event_id", how="left")
        for r in NATIVE_SCALES_KM:
            m[f"enh_{_rk(r)}km_ppb"] = m[f"mean_{_rk(r)}km"] - m["bg_median"]
            m[f"z_{_rk(r)}km"] = m[f"enh_{_rk(r)}km_ppb"] / m["bg_std"]
        m["enh_downwind_7km_ppb"] = m["downwind_mean_7km"] - m["bg_median"]
        # counts come from two reducers with slightly different edge weighting; clip to the physical maximum
        m["valid_fraction_28km"] = (m["count_28km"] / m["pixels_28km"]).clip(upper=1.0)
    m["category"] = m.apply(_category, axis=1)
    return m


def _category(r) -> str:
    if not r.get("in_archive_period"):
        return "outside_archive_period"
    if r.get("cell") is None or (isinstance(r.get("cell"), float) and math.isnan(r.get("cell"))):
        return "insufficient_coverage (outside archive grid)"
    if not r.get("archive_covered"):
        return "insufficient_coverage (no valid retrieval that month)"
    if r.get("gasguard_flag"):
        return "matched"
    if r.get("neighbour_flag") and r.get("near_cell_edge"):
        return "uncertain_match (neighbouring cell flagged, source near cell edge)"
    if r.get("neighbour_flag"):
        return "uncertain_match (neighbouring cell flagged)"
    return "unmatched_reference"


# ---------------------------------------------------------------------------
# Reports
# ---------------------------------------------------------------------------

def india_coverage(ev: Any, all_events: Any) -> dict:
    import pandas as pd

    from .ml_supervised import load_dataset
    ds = load_dataset()
    pos = ds[ds["label"] == 1].drop_duplicates("grid_cell")[["grid_cell", "lat", "lon", "block"]]
    clusters = ev.groupby("cluster").agg(lat=("lat", "mean"), lon=("lon", "mean"), events=("event_id", "count"),
                                         first=("date", "min"), last=("date", "max"), state=("india_state", lambda s: s.dropna().mode().iloc[0] if s.notna().any() else None),
                                         types=("source_type", lambda s: ",".join(sorted(s.dropna().unique())))).reset_index()
    clusters["nearest_phase2_positive_km"] = [min(haversine_km(a, b, c, d) for c, d in zip(pos["lat"], pos["lon"])) for a, b in zip(clusters["lat"], clusters["lon"])]
    clusters["block2"] = (np.floor(clusters["lat"] / 2).astype(int).astype(str) + "_" + np.floor(clusters["lon"] / 2).astype(int).astype(str))
    new_regions = clusters[clusters["nearest_phase2_positive_km"] > 50]
    pos_cov = [min((haversine_km(a, b, c, d) for c, d in zip(ev["lat"], ev["lon"])), default=np.inf) for a, b in zip(pos["lat"], pos["lon"])]
    rates = pd.to_numeric(ev["rate_t_h"], errors="coerce")
    both = ev.dropna(subset=["sron_rate_t_h", "cams_rate_t_h"])
    out = {
        "global": {"records": int(all_events["n_records"].sum()), "events": int(len(all_events)),
                   "events_by_source_mix": all_events["sources"].value_counts().to_dict(),
                   "period": [all_events["date"].min(), all_events["date"].max()]},
        "india": {
            "events": int(len(ev)), "records": int(ev["n_records"].sum()), "period": [ev["date"].min(), ev["date"].max()],
            "events_by_source_mix": ev["sources"].value_counts().to_dict(),
            "events_in_archive_period_2024_2025": int(ev["period"].between(*ARCHIVE_PERIOD).sum()),
            "unique_dates": int(ev["date"].nunique()), "unique_source_locations_0p1deg": int(ev.assign(k=(ev["lat"].round(1).astype(str) + ev["lon"].round(1).astype(str)))["k"].nunique()),
            "source_regions_25km_clusters": int(ev["cluster"].nunique()),
            "events_per_cluster": ev["cluster"].value_counts().describe().round(2).to_dict(),
            "state_distribution": ev["india_state"].fillna("unassigned (offshore/border; CAMS country=India)").value_counts().to_dict(),
            "source_type_distribution (CAMS only)": ev["source_type"].fillna("not provided (SRON-only event)").value_counts().to_dict(),
            "monthly_counts": ev["period"].value_counts().sort_index().to_dict(),
            "weekly_counts_summary": ev["iso_week"].value_counts().describe().round(2).to_dict(),
            "weeks_with_detections": int(ev["iso_week"].nunique()),
            "rate_t_h": {"n": int(rates.notna().sum()), "min": float(rates.min()), "median": float(rates.median()), "p90": float(rates.quantile(0.9)), "max": float(rates.max())},
            "missing": {c: int(ev[c].isna().sum()) for c in ("rate_t_h", "rate_unc_t_h", "source_type", "india_state")},
            "duplicates": {"records_merged_into_events": int(ev["n_records"].sum() - len(ev)),
                           "cross_source_events": int((ev["sources"] == "cams_hotspot,sron_weekly").sum()),
                           "sron_vs_cams_rate_identical_fraction": round(float((both["sron_rate_t_h"] == both["cams_rate_t_h"]).mean()), 3) if len(both) else None,
                           "sron_vs_cams_position_spread_km_max": float(ev["position_spread_km"].max())},
            "publication_delay_days_sron": pd.to_numeric(ev["publication_delay_days"], errors="coerce").describe().round(1).to_dict(),
        },
        "vs_phase2_positive_cells": {
            "phase2_positive_cells": int(len(pos)),
            "phase2_cells_with_a_reference_event_within_25km": int((np.array(pos_cov) <= 25).sum()),
            "reference_clusters_within_50km_of_a_phase2_positive": int((clusters["nearest_phase2_positive_km"] <= 50).sum()),
            "reference_clusters_new_regions_gt_50km": int(len(new_regions)),
            "events_in_new_regions": int(new_regions["events"].sum()),
            "events_in_phase2_top4_blocks": int(ev.assign(b=(np.floor(ev["lat"] / 2).astype(int).astype(str) + "_" + np.floor(ev["lon"] / 2).astype(int).astype(str)))["b"].isin(PHASE2_TOP_REGIONS).sum()),
            "top_new_regions": new_regions.sort_values("events", ascending=False).head(15)[["lat", "lon", "events", "state", "types", "first", "last", "nearest_phase2_positive_km"]].round(3).to_dict("records"),
        },
        "clusters": clusters.sort_values("events", ascending=False).round(3).to_dict("records"),
        "location_note": "Coordinates are approximate source locations (most upwind TROPOMI plume pixel, 0.01 deg); they are not facility locations.",
    }
    return out


def benchmark(m: Any, scores: Any, ev: Any) -> dict:
    import pandas as pd
    from sklearn.metrics import roc_auc_score
    arch = m[m["in_archive_period"] == True]  # noqa: E712
    cat = arch["category"].value_counts().to_dict()
    covered = arch[arch["archive_covered"] == True]  # noqa: E712
    india_scores = scores.copy()
    from .reference_detections import india_state  # noqa: F401  (archive is India-only by construction)
    ev_cells = set(zip(covered["cell"], covered["period"]))
    india_scores["has_reference_event"] = [(g, p) in ev_cells for g, p in zip(india_scores["grid_cell"], india_scores["period"])]
    # cells within neighbourhood of any event that month (to avoid calling GasGuard-only what is a neighbour of a detection)
    near = set()
    for r in arch.itertuples():
        if isinstance(r.cell_lat, float):
            for g in india_scores[(india_scores["period"] == r.period) & (india_scores["lat"].sub(r.cell_lat).abs() <= NEIGHBOUR_DEG)
                                  & (india_scores["lon"].sub(r.cell_lon).abs() <= NEIGHBOUR_DEG)]["grid_cell"]:
                near.add((g, r.period))
    india_scores["near_reference_event"] = [(g, p) in near for g, p in zip(india_scores["grid_cell"], india_scores["period"])]

    def agreement(df):
        y = df["has_reference_event"].to_numpy()
        res = {"cell_months": int(len(df)), "with_reference_event": int(y.sum())}
        if 0 < y.sum() < len(y):
            for col, name in (("plume_score", "gasguard_xgb_v2.0.1"), ("if_score", "isolation_forest_v1.0.0"), ("xch4_ppb", "raw_xch4"),
                              ("local_enhancement_ppb", "local_enhancement")):
                s = df[col].fillna(df[col].median()).to_numpy()
                s = -s if col == "if_score" else s
                res[f"roc_auc_{name}"] = round(float(roc_auc_score(y, s)), 4)
            res["flag_rate_in_event_cells"] = round(float(df.loc[y, "gasguard_flag"].mean()), 4)
            res["flag_rate_elsewhere"] = round(float(df.loc[~y, "gasguard_flag"].mean()), 4)
            res["if_flag_rate_in_event_cells"] = round(float(df.loc[y, "if_flag"].mean()), 4)
        return res
    by_group = {g: agreement(india_scores[india_scores["period_group"] == g]) for g in V2_PERIODS}
    by_group["all_archive"] = agreement(india_scores)
    # Control for site memory: v2.0.1 was trained on Carbon Mapper/EMIT labels at 59 cells; many SRON/CAMS events sit at the
    # same persistent sources. Restrict to cells > 50 km from every Phase-2 positive cell.
    from .ml_supervised import load_dataset
    ds = load_dataset()
    pos = ds[ds["label"] == 1].drop_duplicates("grid_cell")[["lat", "lon"]].to_numpy()
    cells = india_scores.drop_duplicates("grid_cell")[["grid_cell", "lat", "lon"]]
    far = {g for g, a, b in zip(cells["grid_cell"], cells["lat"], cells["lon"]) if min(haversine_km(a, b, c, d) for c, d in pos) > 50}
    new_reg = india_scores[india_scores["grid_cell"].isin(far)]
    by_group["new_regions_only (>50 km from any Phase-2 positive cell)"] = {
        **agreement(new_reg), "test_period_only": agreement(new_reg[new_reg["period_group"] == "v2_test"])}
    # within-site temporal agreement: cells with >=1 event month
    ev_cell_set = {g for g, _ in ev_cells}
    site = india_scores[india_scores["grid_cell"].isin(ev_cell_set)]
    temporal = {"cells_with_events": len(ev_cell_set), "cell_months": int(len(site)),
                "flag_rate_event_months": round(float(site.loc[site["has_reference_event"], "gasguard_flag"].mean()), 4) if len(site) else None,
                "flag_rate_non_event_months_same_cells": round(float(site.loc[~site["has_reference_event"], "gasguard_flag"].mean()), 4) if len(site) else None}
    gg_only = india_scores[india_scores["gasguard_flag"] & ~india_scores["near_reference_event"]]
    rates = covered.assign(r=pd.to_numeric(covered["rate_t_h"], errors="coerce"))
    rate_bins = {}
    for lo, hi in ((0, 10), (10, 20), (20, 40), (40, 1e9)):
        sub = rates[(rates["r"] >= lo) & (rates["r"] < hi)]
        rate_bins[f"{lo}-{'inf' if hi > 1e8 else hi} t/h"] = {"events": int(len(sub)), "gasguard_matched": int(sub["gasguard_flag"].fillna(False).sum())}
    hr = m.dropna(subset=["highres_nearest_km"]) if "highres_nearest_km" in m else m.iloc[0:0]
    out = {
        "scope": "India reference events (SRON/CAMS, de-duplicated) vs GasGuard archive 2024-01..2025-12 (monthly 27.75 km composites)",
        "categories": cat,
        "category_definitions": {
            "matched": "Event inside a cell-month that the active model flags (score >= threshold).",
            "uncertain_match": "Containing cell not flagged but a neighbouring cell is (source location uncertain ~ one TROPOMI pixel).",
            "unmatched_reference": "Cell had a valid monthly retrieval and was not flagged. Not a GasGuard 'false negative' with certainty: a "
                                   "single-day plume can vanish in a 30-day median.",
            "insufficient_coverage": "No valid archive retrieval for that cell-month or outside the grid; nothing can be concluded.",
        },
        "agreement_by_period": by_group,
        "within_site_temporal_agreement": temporal,
        "gasguard_only_flags": {"cell_months": int(len(gg_only)), "of_all_flags": int(india_scores["gasguard_flag"].sum()),
                                "by_period_group": gg_only["period_group"].value_counts().to_dict(),
                                "note": "Flagged cell-months with no SRON/CAMS event in the cell or its neighbours that month. They are "
                                        "unverified model flags, not confirmed false positives: SRON/CAMS only report clear-sky plumes "
                                        "above their detection limit."},
        "matching_by_reference_rate": rate_bins,
        "spatial": {"distance_to_cell_centre_km": covered["distance_to_cell_centre_km"].describe().round(2).to_dict(),
                    "events_near_cell_edge": int(arch["near_cell_edge"].fillna(False).sum())},
        "highres_comparison (independent sensor)": {
            "events_with_highres_plume_within_25km_30d": int(len(hr)),
            "events_with_highres_plume_within_25km_any_time": int((m.get("highres_within_25km_any_time", pd.Series(dtype=float)) > 0).sum()),
            "distance_km": hr["highres_nearest_km"].describe().round(2).to_dict() if len(hr) else {},
            "rate_pairs": [{"event": r.event_id, "reference_t_h": r.rate_t_h, "highres_kg_h": r.highres_rate_kg_h, "dt_days": r.highres_dt_days,
                            "km": r.highres_nearest_km, "highres": r.highres_source} for r in hr.itertuples()][:40],
            "note": "High-resolution plumes are point-source snapshots (typically 0.1-3 t/h); TROPOMI references are >~5 t/h events. "
                    "Rates are compared only where co-located within 25 km and 30 days, and differences are expected.",
        },
        "independence_statement": "SRON/CAMS detections and GasGuard features both come from Sentinel-5P TROPOMI. Agreement is algorithm "
                                  "agreement on shared input, not independent validation.",
    }
    return out


def native_scale_report(m: Any) -> dict:
    if "enh_7km_ppb" not in m:
        return {"available": False}
    ok = m[m["error"].isna() & m["n_images"].fillna(0).gt(0)] if "error" in m else m
    res = {"events_sampled": int(len(m)), "events_with_same_overpass_image": int(len(ok)),
           "events_with_no_image_or_error": int(len(m) - len(ok)),
           "valid_fraction_28km": ok["valid_fraction_28km"].describe().round(3).to_dict(),
           "enhancement_ppb_by_radius": {}, "fraction_z_ge_2": {}}
    for r in NATIVE_SCALES_KM:
        e = ok[f"enh_{_rk(r)}km_ppb"].dropna()
        z = ok[f"z_{_rk(r)}km"].dropna()
        res["enhancement_ppb_by_radius"][f"{r:g} km"] = {"n": int(len(e)), "median": round(float(e.median()), 2) if len(e) else None,
                                                         "p25": round(float(e.quantile(.25)), 2) if len(e) else None, "p75": round(float(e.quantile(.75)), 2) if len(e) else None}
        res["fraction_z_ge_2"][f"{r:g} km"] = round(float((z >= 2).mean()), 3) if len(z) else None
    d = ok["enh_downwind_7km_ppb"].dropna()
    res["downwind_7km_enhancement_ppb"] = {"n": int(len(d)), "median": round(float(d.median()), 2) if len(d) else None}
    comp = ok.dropna(subset=["composite_local_enhancement_ppb", "enh_7km_ppb"])
    res["same_day_vs_30day_composite"] = {"n": int(len(comp)), "same_day_7km_median_ppb": round(float(comp["enh_7km_ppb"].median()), 2) if len(comp) else None,
                                          "composite_27.75km_local_enhancement_median_ppb": round(float(comp["composite_local_enhancement_ppb"].median()), 2) if len(comp) else None}
    res["interpretation"] = ("The enhancement measured on the detection overpass shrinks as the averaging radius grows and is largely "
                             "absent from the 30-day, 27.75 km composite used by GasGuard. This quantifies the aggregation-scale "
                             "mismatch: event-scale references need same-overpass, native-pixel features (~7 km), not monthly 27.75 km medians.")
    return res


def live_comparison(ev_all: Any) -> dict:
    """GasGuard live investigations (2026) vs reference events falling inside a scored live cell and its window."""
    import pandas as pd
    conn = connect()
    obs = pd.DataFrame(rows(conn, """SELECT o.investigation_id, o.grid_cell, o.lat, o.lon, o.window_start, o.window_end, o.flagged,
                                     o.plume_probability, i.created_at FROM live_observation o JOIN live_investigation i ON i.id=o.investigation_id
                                     WHERE o.plume_probability IS NOT NULL"""))
    conn.close()
    if obs.empty:
        return {"available": False}
    obs = obs.sort_values("created_at").drop_duplicates(["grid_cell", "window_end"], keep="last")
    hits = []
    for e in ev_all.itertuples():
        t = e.detected_at_utc
        c = obs[(obs["lat"].sub(e.lat).abs() <= CELL_HALF_DEG) & (obs["lon"].sub(e.lon).abs() <= CELL_HALF_DEG)
                & (obs["window_start"] <= t) & (obs["window_end"] >= t)]
        for r in c.itertuples():
            hits.append({"event_id": e.event_id, "detected_at_utc": t, "grid_cell": r.grid_cell, "flagged": bool(r.flagged),
                         "model_plume_score": r.plume_probability, "window_end": r.window_end})
    hdf = pd.DataFrame(hits)
    return {"distinct_live_cell_windows_scored": int(len(obs)),
            "reference_events_inside_a_scored_live_cell_window": int(hdf["event_id"].nunique()) if len(hdf) else 0,
            "of_which_flagged_by_gasguard": int(hdf.drop_duplicates("event_id")["flagged"].sum()) if len(hdf) else 0,
            "examples": hdf.head(20).to_dict("records") if len(hdf) else [],
            "note": "Live windows cover only the areas users investigated in 2026; this is an opportunistic comparison, not coverage-complete."}


def readiness(cov: dict, bench: dict, native: dict) -> dict:
    """Is a new supervised training experiment justified? Declared criteria; no training is performed here."""
    ind = cov["india"]
    crit = {
        "independent_source_regions_ge_30": ind["source_regions_25km_clusters"] >= 30,
        "new_regions_outside_phase2_sites_ge_10": cov["vs_phase2_positive_cells"]["reference_clusters_new_regions_gt_50km"] >= 10,
        "detection_months_ge_12": len(ind["monthly_counts"]) >= 12,
        "labels_independent_of_feature_sensor": False,
        "explicit_negative_evidence_available": False,
        "same_overpass_signal_present_at_native_scale": bool(native.get("fraction_z_ge_2", {}).get("7 km") and native["fraction_z_ge_2"]["7 km"] >= 0.3),
    }
    return {
        "criteria": crit,
        "decision": ("A new supervised experiment is NOT justified as an independent plume detector. The reference detections are "
                     "TROPOMI-derived (circular with GasGuard's input) and carry no negative evidence. A clearly-labelled "
                     "'TROPOMI plume-detection emulation' experiment is technically feasible (diverse regions, many months) but must "
                     "use same-overpass native-scale features, region-blocked validation and an independent-sensor check; its results "
                     "could only be described as agreement with the SRON/CAMS algorithm."),
        "proposed_protocol": {
            "target": "SRON/CAMS event present on an overpass within a 7 km TROPOMI-scale cell (event = de-duplicated SRON+CAMS record)",
            "unit": "single overpass x native-scale cell (~7 km), not 30-day 27.75 km composites",
            "negatives": "cells observed clear-sky on the same overpass (valid-pixel fraction >= 0.5) with no event within 50 km +-1 day "
                         "= 'no reference detection under observable conditions' (NOT confirmed emission-free); cloudy/low-coverage cells = unknown",
            "uncertain": "cells within 15 km of an event, cells with valid fraction < 0.5, and Aug 2023 (SRON VIIRS cloud-product gap) excluded",
            "features": "same-overpass native-scale enhancement, background statistics, quality; NO location, NO calendar features",
            "validation": "region-blocked CV over 25 km source clusters grouped into 2-deg blocks; Phase-2 test set (2025-07..12) left untouched",
            "independent_check": "Carbon Mapper / EMIT co-located large plumes only (rate >= 3 t/h) as an independent-sensor sanity check",
            "reporting": "every metric labelled 'agreement with SRON/CAMS (shared TROPOMI input)'",
            "not_done_now": "No model is trained, registered or activated in Phase 3.",
        },
    }


def run_all(native: bool = True) -> dict:
    t0 = time.time()
    all_ev = events(india_only=False)
    ev = events(india_only=True)
    scores = archive_scores()
    nat = native_scale_samples(ev) if native else None
    m = match_events(ev, scores, nat)
    m.to_csv(BENCH_DIR / "india_event_matches.csv", index=False)
    cov = _write("india_coverage", india_coverage(ev, all_ev))
    bench = _write("benchmark", benchmark(m, scores, ev))
    nrep = _write("native_scale", native_scale_report(m))
    live = _write("live_comparison", live_comparison(ev))
    ready = _write("training_readiness", readiness(cov, bench, nrep))
    summary = {"generated_at": _now(), "seconds": round(time.time() - t0, 1), "events_india": int(len(ev)), "events_global": int(len(all_ev)),
               "files": ["india_coverage.json", "benchmark.json", "native_scale.json", "live_comparison.json", "training_readiness.json",
                         "india_event_matches.csv"]}
    _write("summary", summary)
    return {"summary": summary, "coverage": cov, "benchmark": bench, "native": nrep, "live": live, "readiness": ready}
