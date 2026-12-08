"""Pipeline B — live methane investigation.

SELECT LOCATION -> FETCH LATEST AVAILABLE DATA -> VALIDATE FRESHNESS ->
PREPROCESS -> RUN TRAINED MODEL -> DETECT ENHANCEMENT -> CORRELATE EVIDENCE ->
GENERATE INVESTIGATION -> (frontend) VISUALISE -> EXPLAIN

Rules enforced here:
* Observations come from the provider at request time (or from the live cache,
  keeping the original retrieval timestamp). Historical rows are never
  substituted; if the provider fails the result is LIVE_DATA_UNAVAILABLE.
* The persisted model is applied with the training preprocessing; it is never
  refitted here and live rows are never written to the training tables.
* Measured values, model outputs and illustrative visual parameters are
  labelled separately. No emission rate, pressure, plume height or velocity is
  invented.
"""
from __future__ import annotations

import hashlib
import json
import math
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from typing import Any

import numpy as np
from shapely.geometry import box, mapping, shape
from shapely.validation import make_valid

from . import live_providers as lp
from .db import connect, one, rows
from .live_providers import UTC, ProviderUnavailable, iso, parse_iso, utc_now

MAX_AOI_KM2 = 650_000
DEFAULT_POINT_RADIUS_KM = 30.0
CELL_HALF_DEG = 0.1247  # half of the 27.75 km sampling pitch (0.2493 deg)
MAX_FINDINGS = 6
CORROBORATION_DAYS = 30
# ENHANCEMENT_DETECTED: at least one flagged cell has a measured enhancement (verification.signal_for);
# MODEL_ANOMALY_NO_ENHANCEMENT: the model flagged cells, but none is above its usual level beyond the retrieval uncertainty.
STATUS = ("ENHANCEMENT_DETECTED", "MODEL_ANOMALY_NO_ENHANCEMENT", "NO_ENHANCEMENT_DETECTED", "INSUFFICIENT_EVIDENCE", "LIVE_DATA_UNAVAILABLE")

SCHEMA = """
CREATE TABLE IF NOT EXISTS live_investigation (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    parent_id TEXT,
    status TEXT NOT NULL,
    freshness TEXT NOT NULL,
    provider TEXT NOT NULL,
    dataset TEXT,
    aoi_kind TEXT NOT NULL,
    aoi_label TEXT NOT NULL,
    aoi_geojson TEXT NOT NULL,
    state TEXT,
    centroid_lat REAL,
    centroid_lon REAL,
    observation_time TEXT,
    observation_window_start TEXT,
    observation_window_end TEXT,
    retrieval_at TEXT,
    cache_hit INTEGER NOT NULL DEFAULT 0,
    force_refresh INTEGER NOT NULL DEFAULT 0,
    coverage_json TEXT,
    model_id INTEGER,
    model_name TEXT,
    model_version TEXT,
    model_score REAL,
    model_percentile REAL,
    methane_ppb REAL,
    baseline_ppb REAL,
    baseline_kind TEXT,
    deviation_ppb REAL,
    evidence_quality TEXT,
    spatial_resolution TEXT,
    missing_json TEXT,
    result_json TEXT NOT NULL,
    duration_ms INTEGER
);
CREATE INDEX IF NOT EXISTS idx_live_inv_created ON live_investigation(created_at DESC);
CREATE TABLE IF NOT EXISTS live_observation (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    investigation_id TEXT NOT NULL REFERENCES live_investigation(id) ON DELETE CASCADE,
    provider_code TEXT NOT NULL,
    dataset TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    grid_cell TEXT,
    value REAL,
    unit TEXT,
    latest_overpass_value REAL,
    uncertainty REAL,
    aod REAL,
    aerosol_height REAL,
    n_overpass INTEGER,
    window_start TEXT,
    window_end TEXT,
    first_overpass TEXT,
    latest_overpass TEXT,
    retrieval_at TEXT NOT NULL,
    freshness TEXT NOT NULL,
    features_json TEXT,
    score REAL,
    percentile REAL,
    band TEXT,
    seasonal_baseline REAL,
    flagged INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_live_obs_inv ON live_observation(investigation_id);
CREATE TABLE IF NOT EXISTS live_investigation_evidence (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    investigation_id TEXT NOT NULL REFERENCES live_investigation(id) ON DELETE CASCADE,
    finding_ref TEXT,
    kind TEXT NOT NULL,
    provider_code TEXT NOT NULL,
    observed_at TEXT,
    retrieved_at TEXT,
    classification TEXT NOT NULL,
    payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_evidence_inv ON live_investigation_evidence(investigation_id);
CREATE VIEW IF NOT EXISTS historical_training_observation AS
    SELECT * FROM external_observation WHERE source_code='satellite_methane' AND is_demo=0;
"""


def init_live_schema() -> None:
    lp.init_live_provider_schema()
    conn = connect()
    conn.executescript(SCHEMA)
    have = {r[1] for r in conn.execute("PRAGMA table_info(live_observation)")}
    for col, kind in (("plume_probability", "REAL"), ("predicted_class", "TEXT"), ("supervised_model", "TEXT")):
        if col not in have:
            conn.execute(f"ALTER TABLE live_observation ADD COLUMN {col} {kind}")  # additive, keeps existing rows
    conn.commit()
    conn.close()
    reclassify_stored_statuses()  # audited, runs once per stored investigation (live_status_revision)


def _supervised_inputs(frame: Any, data: dict, force: bool, inv_id: str, result: dict) -> tuple[Any, dict]:
    """Neighbourhood + ERA5-Land features for the supervised classifier (same definitions as training)."""
    from .ml_supervised import ERA5_BANDS, finish_features, neighbour_features

    if frame.empty:
        return frame, {"available": False}
    f = neighbour_features(frame)
    meta: dict[str, Any]
    try:
        era = lp.era5_window(list(zip(f["lat"], f["lon"])), data["window_start"], data["window_end"], force=force, inv_id=inv_id)
        vals = era["data"]["values"]
        for col in ERA5_BANDS.values():
            f[col] = [v.get(col) for v in vals]
        meta = {"available": True, "collection": era["data"]["collection"], "days_in_window": era["data"]["days"],
                "retrieved_at": era["retrieved_at"], "cache_hit": era["cache_hit"]}
        if era["data"]["days"] < 20:
            result["missing"].append(f"ERA5-Land covers only {era['data']['days']} day(s) of the 30-day window (reanalysis latency).")
    except ProviderUnavailable as exc:
        meta = {"available": False, "error": str(exc)}
        result["missing"].append("ERA5-Land meteorology unavailable: wind and temperature features are treated as missing by the model.")
    return finish_features(f), meta


# ---------------------------------------------------------------------------
# Location
# ---------------------------------------------------------------------------

def _area_km2(geometry: Any) -> float:
    lat = geometry.centroid.y
    return geometry.area * 111.32 * 111.32 * max(math.cos(math.radians(lat)), 0.01)


def resolve_location(payload: dict) -> dict:
    from .investigations import circle_geometry, state_boundary, state_for_point

    kind = (payload.get("kind") or "").strip()
    state = (payload.get("state") or "").strip() or None
    label = (payload.get("label") or "").strip() or None
    note = None
    if kind == "state" or (not kind and state and payload.get("lat") is None):
        if not state:
            raise ValueError("Choose a state.")
        geometry = state_boundary(state)
        if geometry is None:
            raise ValueError(f"Unknown state: {state}.")
        kind, label = "state", label or state
        note = "State boundary from geoBoundaries ADM1 (generalised)."
    elif kind == "ga":
        conn = connect()
        ga = one(conn, "SELECT ga_id, name, primary_state FROM ga WHERE ga_id=?", ((payload.get("ga_id") or "").strip(),))
        conn.close()
        if not ga or not ga["primary_state"]:
            raise ValueError("Unknown geographical area.")
        state = ga["primary_state"]
        geometry = state_boundary(state)
        label = label or f"{ga['name']} GA ({state})"
        note = "No GA polygon is published; the GA's primary-state boundary is used as the search area."
    elif kind in {"point", "coordinates"} or (payload.get("lat") is not None and payload.get("lon") is not None and kind not in {"bbox", "polygon"}):
        try:
            lat, lon = float(payload["lat"]), float(payload["lon"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("Latitude and longitude must be numbers.") from exc
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise ValueError("Coordinates are out of range.")
        radius = float(payload.get("radius_km") or DEFAULT_POINT_RADIUS_KM)
        if not (1 <= radius <= 300):
            raise ValueError("Point radius must be 1–300 km.")
        geometry = circle_geometry(lat, lon, radius)
        state = state_for_point(lat, lon)
        kind = "point"
        label = label or f"{lat:.4f}, {lon:.4f} (r = {radius:g} km)" + (f" · {state}" if state else "")
        note = f"User-selected coordinates with a {radius:g} km radius; not a verified asset location."
    elif kind == "bbox":
        try:
            west, south, east, north = (float(v) for v in payload["bbox"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("bbox must be [west, south, east, north].") from exc
        if not (west < east and south < north):
            raise ValueError("bbox must be [west, south, east, north] with west<east and south<north.")
        geometry = box(west, south, east, north)
        kind = "bbox"
        label = label or f"Drawn area {south:.2f}–{north:.2f}°N, {west:.2f}–{east:.2f}°E"
        note = "User-drawn rectangle."
    elif kind == "polygon":
        try:
            geometry = shape(payload.get("geojson") or {})
        except Exception as exc:  # noqa: BLE001
            raise ValueError("polygon requires a GeoJSON Polygon.") from exc
        if not geometry.is_valid:
            geometry = make_valid(geometry)
        if geometry.geom_type not in {"Polygon", "MultiPolygon"}:
            raise ValueError("polygon requires a GeoJSON Polygon.")
        label = label or "Drawn polygon"
        note = "User-drawn polygon."
    else:
        raise ValueError("Select a state, GA, coordinates or draw an area.")
    if geometry.is_empty or geometry.area <= 0:
        raise ValueError("The selected area is empty.")
    area = _area_km2(geometry)
    if area > MAX_AOI_KM2:
        raise ValueError(f"The selected area is {area:,.0f} km²; the live query limit is {MAX_AOI_KM2:,} km².")
    if state is None:
        rep = geometry.representative_point()
        state = state_for_point(rep.y, rep.x)
    transport = geometry.simplify(0.02, preserve_topology=True) if kind in {"state", "ga"} else geometry
    centroid = geometry.representative_point()
    return {
        "kind": kind, "label": label, "state": state, "note": note,
        "geometry": geometry, "geojson": mapping(transport),
        "centroid": {"lat": round(centroid.y, 5), "lon": round(centroid.x, 5)},
        "bounds": [round(v, 5) for v in geometry.bounds], "area_km2": round(area, 1),
    }


# ---------------------------------------------------------------------------
# Preprocessing + model (identical to the training pipeline)
# ---------------------------------------------------------------------------

def grid_key(lat: float, lon: float) -> str:
    return f"{round(lat * 4) / 4:.2f}:{round(lon * 4) / 4:.2f}"


def live_feature_frame(cells: list[dict], india_median: float | None, window_end: str) -> Any:
    """Build model features for live cells with the training feature code.

    Each cell's prior windows are laid out as earlier rows of the same grid
    cell, then ``ml_satellite._engineer_features`` (the training function) is
    run, exactly like historical months. Only the spatial reference differs in
    source, not definition: the India-wide median of the same window, fetched
    live, replaces the per-period median of stored India cells.
    """
    import pandas as pd

    from .ml_satellite import _engineer_features

    end = parse_iso(window_end) or utc_now()
    records = []
    for cell in cells:
        if cell.get("value") is None:
            continue
        key = grid_key(cell["lat"], cell["lon"])
        prev = cell.get("prev") or []
        for k in range(len(prev), 0, -1):  # oldest first
            v = prev[k - 1]
            if v is None or not (1000 <= float(v) <= 4000):
                continue
            records.append({"grid_cell": key, "period": f"W-{k}", "date": pd.Timestamp((end - timedelta(days=30 * k)).replace(tzinfo=None)),
                            "lat": cell["lat"], "lon": cell["lon"], "value": float(v), "uncertainty": np.nan, "aod": np.nan,
                            "aerosol_height": np.nan, "quality_flag": "good", "is_current": False})
        unc, aod = cell.get("uncertainty"), cell.get("aod")
        limited = (unc is not None and unc > 20) or (aod is not None and aod > 0.3)
        records.append({"grid_cell": key, "period": "W0", "date": pd.Timestamp((end - timedelta(days=15)).replace(tzinfo=None)),
                        "lat": cell["lat"], "lon": cell["lon"], "value": float(cell["value"]),
                        "uncertainty": unc if unc is not None else np.nan, "aod": aod if aod is not None else np.nan,
                        "aerosol_height": cell.get("aerosol_height") if cell.get("aerosol_height") is not None else np.nan,
                        "quality_flag": "limited" if limited else "good", "is_current": True, "cell": cell})
    if not records:
        return pd.DataFrame()
    frame = pd.DataFrame(records).sort_values(["grid_cell", "date"]).reset_index(drop=True)
    featured = _engineer_features(frame)
    current = featured[featured["is_current"]].copy()
    if india_median is not None:
        current["period_median"] = float(india_median)
        current["spatial_deviation_ppb"] = current["xch4_ppb"] - float(india_median)
    current["prior_windows_used"] = current["grid_cell"].map(frame[~frame["is_current"]].groupby("grid_cell").size()).fillna(0).astype(int)
    return current


_ARTIFACT_CACHE: dict[str, Any] = {}


def load_active_artifact() -> tuple[dict, dict] | None:
    """Load the active registered artifact once per (path, mtime); read-only."""
    import os

    import joblib

    from .ml_satellite import _active_model

    registry = _active_model()
    if not registry:
        return None
    # The registry stores the absolute path of the machine that trained the model (e.g. a Windows PC). On another
    # machine (the hosted app) the same file lives in MODEL_DIR, so fall back to that by file name.
    from pathlib import Path

    from . import config

    path = registry["artifact_path"]
    if not os.path.exists(path):
        path = str(Path(config.MODEL_DIR) / Path(path.replace("\\", "/")).name)
    if not os.path.exists(path):
        return None
    key = f"{path}:{os.path.getmtime(path)}"
    if key not in _ARTIFACT_CACHE:
        _ARTIFACT_CACHE.clear()
        _ARTIFACT_CACHE[key] = joblib.load(path)
    return registry, _ARTIFACT_CACHE[key]


def score_frame(frame: Any) -> tuple[Any, dict]:
    """Apply the persisted scaler + Isolation Forest. Never refits."""
    from .ml_satellite import ELEVATED_PERCENTILE, POTENTIAL_PERCENTILE, _aligned_matrix, _percentiles

    loaded = load_active_artifact()
    if not loaded:
        raise RuntimeError("No trained satellite methane model is registered.")
    registry, artifact = loaded
    physical = frame[(frame["xch4_ppb"] >= 1500) & (frame["xch4_ppb"] <= 2500)].copy()
    excluded = int(len(frame) - len(physical))
    if physical.empty:
        return physical, {"registry": registry, "excluded_physical_range": excluded}
    matrix = _aligned_matrix(physical, artifact["medians"])
    scores = artifact["model"].decision_function(artifact["scaler"].transform(matrix))
    percentiles = _percentiles(scores, artifact["train_scores_sorted"])
    physical["score"] = scores
    physical["percentile"] = percentiles
    positive = physical["spatial_deviation_ppb"] > 0
    physical["band"] = np.select(
        [(percentiles <= ELEVATED_PERCENTILE) & positive, (percentiles <= POTENTIAL_PERCENTILE) & positive,
         percentiles <= POTENTIAL_PERCENTILE],
        ["Elevated positive anomaly", "Positive anomaly below elevated band",
         "Statistical low outlier (negative deviation; not an emission signal)"],
        default="No significant anomaly detected",
    )
    physical["flagged"] = (percentiles <= POTENTIAL_PERCENTILE) & positive
    for feature in artifact["features"]:
        physical[f"model_input__{feature}"] = matrix[feature].to_numpy()
    train_sorted = artifact["train_scores_sorted"]
    grid = np.linspace(min(train_sorted.min(), scores.min()), max(train_sorted.max(), scores.max()), 200)
    ks = float(np.max(np.abs(np.searchsorted(train_sorted, grid, side="right") / len(train_sorted)
                             - np.searchsorted(np.sort(scores), grid, side="right") / len(scores))))
    return physical, {
        "registry": registry,
        "features": artifact["features"],
        "medians": artifact["medians"],
        "excluded_physical_range": excluded,
        "ks_vs_training": round(ks, 4),
        "score_quantiles": {f"q{q}": round(float(np.percentile(scores, q)), 5) for q in (5, 50, 95)},
        "thresholds_percentile": {"elevated": ELEVATED_PERCENTILE, "potential": POTENTIAL_PERCENTILE},
    }


def seasonal_baselines(cells: list[dict], month: int) -> dict[str, dict]:
    """Pipeline A baseline: same grid cell, same calendar month, 2024–2025 archive."""
    if not cells:
        return {}
    lats = [c["lat"] for c in cells]
    lons = [c["lon"] for c in cells]
    conn = connect()
    data = rows(conn, """SELECT grid_cell, period, value FROM external_observation
                         WHERE source_code='satellite_methane' AND is_demo=0 AND value IS NOT NULL
                           AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?""",
                (min(lats) - 0.2, max(lats) + 0.2, min(lons) - 0.2, max(lons) + 0.2))
    conn.close()
    by_cell: dict[str, list[tuple[str, float]]] = {}
    for r in data:
        by_cell.setdefault(r["grid_cell"], []).append((r["period"], float(r["value"])))
    out = {}
    for key, values in by_cell.items():
        same = [v for p, v in values if int(p[5:7]) == month]
        if same:
            out[key] = {"value": round(float(np.mean(same)), 3), "n": len(same), "kind": "same-calendar-month mean, 2024–2025 archive",
                        "periods": sorted(p for p, _ in values if int(p[5:7]) == month)}
        else:
            out[key] = {"value": round(float(np.mean([v for _, v in values])), 3), "n": len(values),
                        "kind": "all-month mean, 2024–2025 archive (no same-month record)", "periods": []}
    return out


# ---------------------------------------------------------------------------
# Investigation
# ---------------------------------------------------------------------------

def _new_id() -> str:
    return f"LIVE-{utc_now().strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:4].upper()}"


def _freshness(latest: datetime | None) -> tuple[str, float | None]:
    if latest is None:
        return "UNAVAILABLE", None
    age = (utc_now() - latest).total_seconds() / 86400
    return ("LIVE" if age <= lp.LIVE_MAX_AGE_DAYS else "DELAYED"), round(age, 2)


def _latest_known_observation() -> dict:
    conn = connect()
    live = one(conn, """SELECT MAX(observation_time) AS t FROM live_investigation WHERE observation_time IS NOT NULL""")
    hist = one(conn, "SELECT MAX(observation_date) AS t FROM external_observation WHERE source_code='satellite_methane' AND is_demo=0")
    conn.close()
    return {"latest_live_observation_on_record": live and live["t"],
            "latest_historical_archive_observation": hist and hist["t"],
            "note": "Shown for context only. Neither is substituted for the unavailable live observation."}


def _quality(row: Any, seasonal: dict | None, independent: bool) -> tuple[str, list[str]]:
    points, notes = 0, []
    n = int(row["cell"].get("n_overpass") or 0)
    if n >= 5:
        points += 1
        notes.append(f"{n} valid overpasses in the 30-day window")
    else:
        notes.append(f"only {n} valid overpass(es) in the 30-day window")
    unc = row["cell"].get("uncertainty")
    if unc is not None and unc <= 15:
        points += 1
        notes.append(f"retrieval uncertainty {unc:.1f} ppb")
    elif unc is not None:
        notes.append(f"high retrieval uncertainty {unc:.1f} ppb")
    aod = row["cell"].get("aod")
    if aod is None or aod <= 0.3:
        points += 1
    else:
        notes.append(f"aerosol optical depth {aod:.2f} > 0.3")
    if int(row.get("prior_windows_used") or 0) >= 2:
        points += 1
        notes.append(f"temporal baseline from {int(row['prior_windows_used'])} prior windows")
    else:
        notes.append("no usable temporal baseline (fewer than 2 prior windows)")
    if seasonal and seasonal.get("n"):
        points += 1
    else:
        notes.append("no historical seasonal baseline for this cell")
    if independent:
        points += 1
        notes.append("independent plume detection inside the cell")
    grade = "Strong" if points >= 5 else "Moderate" if points >= 3 else "Limited"
    return grade, notes


def _sig(v: Any, digits: int = 12) -> float | None:
    """Round to significant digits (not decimals): keeps tiny model inputs exact enough to reproduce a score."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if not np.isfinite(f):
        return None
    return float(f"{f:.{digits}g}")


def _round(v: Any, n: int = 3) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return round(f, n) if math.isfinite(f) else None


def _footprint(lat: float, lon: float) -> list[list[float]]:
    w, e, s, n = lon - CELL_HALF_DEG, lon + CELL_HALF_DEG, lat - CELL_HALF_DEG, lat + CELL_HALF_DEG
    return [[w, s], [e, s], [e, n], [w, n], [w, s]]


# Six user-facing stages; each maps to real backend work below.
STAGES = [
    "Acquiring satellite observations",
    "Validating geographical coverage",
    "Preprocessing atmospheric data",
    "Running ML inference",
    "Validating supporting evidence",
    "Preparing geographical results",
]
_STEP_STAGE = {
    "FETCH LATEST AVAILABLE DATA": 0, "VALIDATE DATA FRESHNESS": 1, "PREPROCESS OBSERVATIONS": 2,
    "RUN TRAINED ML MODEL": 3, "DETECT METHANE ENHANCEMENT": 3, "CORRELATE AVAILABLE EVIDENCE": 4,
    "GENERATE INVESTIGATION": 5,
}


class InvestigationCancelled(RuntimeError):
    pass


def run_live_investigation(payload: dict, progress=None, cancelled=None) -> dict:
    """progress(stage_index, state, detail) is called as real work starts/finishes.

    Methane runs here; every other pollutant has its own pipeline (app.pollutants) with its own product, baseline and method.
    """
    pollutant = str(payload.get("pollutant") or "CH4").upper()
    if pollutant != "CH4":
        from .pollutants import run_investigation
        return run_investigation(payload, progress, cancelled)
    t0 = time.time()

    def notify(stage: int, state: str, detail: str = "") -> None:
        if progress:
            progress(stage, state, detail)
        if cancelled and cancelled():
            raise InvestigationCancelled("Investigation cancelled by the user.")
    force = bool(payload.get("refresh"))
    parent_id = payload.get("parent_id")
    location = resolve_location(payload.get("location") or payload)
    inv_id = _new_id()
    created_at = iso(utc_now())
    steps: list[dict] = []

    def step(name: str, status: str, detail: str, started: float) -> None:
        steps.append({"step": name, "status": status, "detail": detail, "duration_ms": int((time.time() - started) * 1000)})
        stage = _STEP_STAGE.get(name)
        if stage is not None:
            notify(stage, "done" if status == "ok" else status, detail)
            if status == "ok" and stage + 1 < len(STAGES) and name != "RUN TRAINED ML MODEL":
                notify(stage + 1, "running")

    result: dict[str, Any] = {
        "id": inv_id, "created_at": created_at, "parent_id": parent_id, "pipeline": "B_LIVE",
        "_dedupe_previous_observation_time": payload.get("dedupe_previous_observation_time"),
        "location": {k: v for k, v in location.items() if k != "geometry"},
        "provider": lp.CATALOG_BY_CODE["s5p_tropomi"]["name"], "provider_code": "s5p_tropomi",
        "dataset": lp.CATALOG_BY_CODE["s5p_tropomi"]["dataset"], "force_refresh": force,
        "findings": [], "cells": [], "evidence": {}, "missing": [], "steps": steps,
        "retrieval_at": None, "cache_hit": False, "observation_time": None, "freshness": "UNAVAILABLE",
    }
    s = time.time()
    step("SELECT LOCATION", "ok", f"{location['label']} · {location['area_km2']:,.0f} km²", s)

    # 1. Fetch newest overpass time
    notify(0, "running", "Querying Sentinel-5P in Google Earth Engine")
    s = time.time()
    try:
        latest = lp.s5p_latest_overpass(location["geojson"], force=force, inv_id=inv_id)
    except ProviderUnavailable as exc:
        step("FETCH LATEST AVAILABLE DATA", "failed", str(exc), s)
        return _finish_unavailable(result, location, str(exc), t0)
    latest_img = latest["data"]["latest_image_utc"]
    if not latest_img:
        step("FETCH LATEST AVAILABLE DATA", "no_data",
             f"No TROPOMI CH4 image intersects this area in the last {lp.RECENT_SEARCH_DAYS} days.", s)
        return _finish_insufficient(result, location, f"No Sentinel-5P CH4 image intersects this area in the last "
                                    f"{lp.RECENT_SEARCH_DAYS} days (for example polar night, persistent cloud or snow).",
                                    t0, retrieval=latest)
    try:
        window = lp.s5p_window_sample(location["geojson"], latest_img, force=force, inv_id=inv_id)
    except ProviderUnavailable as exc:
        step("FETCH LATEST AVAILABLE DATA", "failed", str(exc), s)
        return _finish_unavailable(result, location, str(exc), t0)
    data = window["data"]
    cells = data["cells"]
    valid = [c for c in cells if c.get("value") is not None]
    catalog = {img["time_start"]: img for img in data.get("image_catalog") or []}
    result.update({
        "gas": "Methane (CH₄)",
        "retrieval_at": window["retrieved_at"], "cache_hit": window["cache_hit"],
        "observation_window_start": data["window_start"], "observation_window_end": data["window_end"],
        "images_in_window": data["images_in_window"], "india_window_median_ppb": _round(data.get("india_window_median")),
        "spatial_resolution": "Sentinel-5P native 5.5 × 7 km; 30-day median composite sampled on the 27.75 km training grid",
    })
    step("FETCH LATEST AVAILABLE DATA", "ok",
         f"{data['images_in_window']} orbit images in window; {len(valid)}/{len(cells)} grid cells with a valid retrieval"
         + (" · served from live cache (original retrieval time kept)" if window["cache_hit"] else ""), s)

    # 2. Freshness and coverage
    s = time.time()
    latest_cell_time = max((parse_iso(c["t_last"]) for c in valid if c.get("t_last")), default=None)
    freshness, age_days = _freshness(latest_cell_time)
    coverage = {
        "cells_sampled": len(cells), "cells_with_valid_retrieval": len(valid),
        "coverage_fraction": round(len(valid) / len(cells), 3) if cells else 0.0,
        "latest_overpass_utc": iso(latest_cell_time), "observation_age_days": age_days,
        "live_threshold_days": lp.LIVE_MAX_AGE_DAYS,
    }
    latest_img_meta = catalog.get(iso(latest_cell_time)) if latest_cell_time else None
    result.update({"coverage": coverage, "freshness": freshness, "observation_time": iso(latest_cell_time),
                   "acquisition_time": iso(latest_cell_time),
                   "processing_time": (latest_img_meta or {}).get("l2_processed_utc"),
                   "ee_ingestion_time": (latest_img_meta or {}).get("ee_ingested_utc"),
                   "product_id": (latest_img_meta or {}).get("product_id")})
    if latest_cell_time and not latest_img_meta:
        result["missing"].append("Processing date unavailable for the newest overpass (not in the cached provider response).")
    if not valid:
        step("VALIDATE DATA FRESHNESS", "no_data", "Images exist but every cell in the area is masked (cloud, snow, water or quality filter).", s)
        return _finish_insufficient(result, location, "Sentinel-5P images cover the area, but no cell passed the retrieval "
                                    "quality filter in the 30-day window.", t0, retrieval=window)
    if coverage["coverage_fraction"] < 0.5:
        result["missing"].append(f"Only {coverage['coverage_fraction']:.0%} of grid cells in the area have a valid retrieval.")
    step("VALIDATE DATA FRESHNESS", "ok", f"{freshness} · newest overpass {iso(latest_cell_time)} "
         f"({age_days:.1f} days old) · coverage {coverage['coverage_fraction']:.0%}", s)

    # 3. Preprocess
    s = time.time()
    frame = live_feature_frame(cells, data.get("india_window_median"), data["window_end"])
    frame, era5_meta = _supervised_inputs(frame, data, force, inv_id, result)
    result["evidence"]["era5_land"] = era5_meta
    if data.get("india_window_median") is None:
        result["missing"].append("India-wide window median unavailable; spatial deviation uses the AOI cells only.")
    step("PREPROCESS OBSERVATIONS", "ok", f"{len(frame)} cells featurised with the training feature code "
         f"(Isolation Forest 10 + supervised 17 features; ERA5-Land {'ok' if era5_meta.get('available') else 'unavailable'}); prior-window baselines for {int((frame['prior_windows_used'] >= 2).sum())} cells", s)

    # 4. Model
    s = time.time()
    try:
        scored, model_info = score_frame(frame)
    except RuntimeError as exc:
        step("RUN TRAINED ML MODEL", "failed", str(exc), s)
        return _finish_insufficient(result, location, str(exc), t0, retrieval=window)
    registry = model_info["registry"]
    iforest_block = {
        "id": registry["id"], "name": registry["name"], "version": registry["version"], "algorithm": registry["algorithm"],
        "kind": "unsupervised", "role": "supplementary anomaly detector",
        "training_period": [registry["training_start"], registry["training_end"]],
        "applied_without_refit": True, "features": model_info.get("features"),
        "ks_live_vs_training_scores": model_info.get("ks_vs_training"),
        "excluded_physical_range": model_info.get("excluded_physical_range"),
        "labels": "Unsupervised: scores are statistical anomaly percentiles, not probabilities.",
    }
    from .ml_supervised import predict_frame, severity_for_probability

    sup_info = None
    if not scored.empty:
        try:
            predicted = predict_frame(scored)
        except Exception as exc:  # noqa: BLE001 - a broken artifact must not hide the unsupervised result
            predicted = None
            result["missing"].append(f"Supervised classifier failed ({type(exc).__name__}); Isolation Forest result shown instead.")
        if predicted is not None:
            scored, sup_info = predicted
    if sup_info:
        reg = sup_info["registry"]
        result["model"] = {
            "id": reg["id"], "name": reg["name"], "version": reg["version"], "algorithm": sup_info["algorithm"],
            "kind": "supervised", "role": "primary classifier", "task": sup_info["task"],
            "classes": ["METHANE PLUME DETECTED", "NO VERIFIED PLUME DETECTED"],
            "dataset_version": sup_info["dataset_version"], "training_period": [reg["training_start"], reg["training_end"]],
            "threshold": round(sup_info["threshold"], 5), "calibration": sup_info["calibration"],
            "test_metrics": sup_info["test_metrics"], "spatial_cv": sup_info["spatial_cv"],
            "status": sup_info["status"], "meets_promotion_criteria": sup_info["meets_promotion_criteria"],
            "top_features": sup_info["top_features"], "features": sup_info["features"], "applied_without_refit": True,
            "labels": ("Trained on verified plume detections (Carbon Mapper, NASA EMIT) and EMIT scenes without a reported plume. "
                       "The probability says how often similar cells had a verified plume; it is not a leak probability."),
        }
        result["supplementary_model"] = iforest_block
    else:
        result["model"] = iforest_block
        result["model"]["role"] = "primary (no supervised model active)"
        result["missing"].append("No supervised plume classifier is active; flags come from the unsupervised Isolation Forest.")
    if scored.empty:
        step("RUN TRAINED ML MODEL", "no_data", "No cell inside the physical range 1500–2500 ppb.", s)
        return _finish_insufficient(result, location, "No observation passed the physical-range filter.", t0, retrieval=window)
    step("RUN TRAINED ML MODEL", "ok", (f"{result['model']['name']} {result['model']['version']} classified {len(scored)} cells "
         f"(no refit; {int(scored['plume_predicted'].sum())} predicted plume) · supplementary {registry['name']} {registry['version']}"
         if sup_info else f"{registry['name']} {registry['version']} scored {len(scored)} cells (no refit); score KS vs training "
         f"{model_info.get('ks_vs_training')}"), s)

    # 5. Detect
    s = time.time()
    month = (parse_iso(data["window_end"]) - timedelta(days=15)).month
    baselines = seasonal_baselines(valid, month)
    if sup_info:
        scored["flagged"] = scored["plume_predicted"].astype(bool)
        scored = scored.sort_values("plume_probability", ascending=False)
    else:
        scored = scored.sort_values("percentile")
    sup_inputs = sup_info["features"] if sup_info else []
    cells_out = []
    for _, r in scored.iterrows():
        c = r["cell"]
        base = baselines.get(r["grid_cell"])
        cells_out.append({
            "lat": c["lat"], "lon": c["lon"], "grid_cell": r["grid_cell"], "value_ppb": _round(r["xch4_ppb"]),
            "score": _round(r["score"], 5), "percentile": _round(r["percentile"], 2), "band": r["band"],
            "flagged": bool(r["flagged"]), "seasonal_baseline_ppb": base["value"] if base else None,
            "n_overpass": c.get("n_overpass"), "latest_overpass_utc": c.get("t_last"), "footprint": _footprint(c["lat"], c["lon"]),
            "plume_probability": _round(r["plume_probability"], 5) if sup_info else None,
            "predicted_class": (r["predicted_class_guarded"] if sup_info else None),
            "input_validation": ({k: r["input_guard"][k] for k in ("input_status", "insufficient_reasons", "physically_invalid",
                                                                   "outside_validated_conditions", "validated_conditions")} if sup_info else None),
            # exact model inputs, stored with 12 significant digits (fixed decimals destroyed tiny values such as
            # precipitation in metres, ~1e-6, so stored inputs could not reproduce the stored score)
            "_inputs": {**{f: _sig(r[f"model_input__{f}"]) for f in model_info["features"]},
                        **({"supervised": {f: _sig(r[f]) for f in sup_inputs},
                            "supervised_missing": list(r["features_missing"])} if sup_info else {})},
        })
    result["cells"] = cells_out
    flagged = scored[scored["flagged"]].head(MAX_FINDINGS)
    step("DETECT METHANE ENHANCEMENT", "ok", (f"{int(scored['flagged'].sum())} cell(s) classified METHANE PLUME DETECTED "
         f"(calibrated probability ≥ {sup_info['threshold']:.3f})" if sup_info else
         f"{int(scored['flagged'].sum())} cell(s) at ≤5th score percentile with positive deviation from the India window median"), s)

    # 6. Correlate evidence
    s = time.time()
    b = location["bounds"]
    bbox = (b[0] - 0.3, b[1] - 0.3, b[2] + 0.3, b[3] + 0.3)
    win_start = parse_iso(data["window_start"]) - timedelta(days=CORROBORATION_DAYS)
    evidence_rows: list[dict] = []

    def safe(fn, *args, **kwargs):
        try:
            return {"ok": True, **fn(*args, **kwargs)}
        except ProviderUnavailable as exc:
            return {"ok": False, "error": str(exc)}

    with ThreadPoolExecutor(max_workers=8) as pool:
        fut_cm = pool.submit(safe, lp.carbon_mapper_plumes, bbox, win_start, utc_now(), force=force, inv_id=inv_id)
        fut_emit = pool.submit(safe, lp.emit_granules, bbox, force=force, inv_id=inv_id)
        top = list(flagged.iterrows())
        wind_futs = {r["grid_cell"]: pool.submit(safe, lp.open_meteo_at, r["cell"]["lat"], r["cell"]["lon"],
                                                 r["cell"].get("t_last") or latest_img, force=force, inv_id=inv_id) for _, r in top}
        metar_futs = {r["grid_cell"]: pool.submit(safe, lp.metar_nearest, r["cell"]["lat"], r["cell"]["lon"], force=force, inv_id=inv_id)
                      for _, r in top[:3]}
        osm_futs = {r["grid_cell"]: pool.submit(safe, lp.osm_infrastructure,
                                                (r["cell"]["lon"] - CELL_HALF_DEG, r["cell"]["lat"] - CELL_HALF_DEG,
                                                 r["cell"]["lon"] + CELL_HALF_DEG, r["cell"]["lat"] + CELL_HALF_DEG),
                                                force=force, inv_id=inv_id) for _, r in top[:2]}
        cm, emit = fut_cm.result(), fut_emit.result()
        winds = {k: f.result() for k, f in wind_futs.items()}
        metars = {k: f.result() for k, f in metar_futs.items()}
        osms = {k: f.result() for k, f in osm_futs.items()}
    plumes = (cm.get("data") or {}).get("plumes", []) if cm["ok"] else []
    result["evidence"]["carbon_mapper"] = {
        "available": cm["ok"], "error": cm.get("error"), "retrieved_at": cm.get("retrieved_at"), "cache_hit": cm.get("cache_hit"),
        "plumes_in_search": len(plumes), "search_window": [iso(win_start), iso(utc_now())],
        "latest_plume_in_search": max((p["observed_at"] for p in plumes if p.get("observed_at")), default=None),
        "classification": "PERIODIC (tasked acquisitions)",
    }
    emit_data = emit.get("data") or {}
    emit_latest = max((g.get("time_start") for g in emit_data.get("granules", []) if g.get("time_start")), default=None)
    result["evidence"]["nasa_emit"] = {
        "available": emit["ok"], "error": emit.get("error"), "retrieved_at": emit.get("retrieved_at"),
        "granules_last_2_years": emit_data.get("hits"), "latest_granule": emit_latest,
        "classification": "DELAYED / SPARSE",
        "in_observation_window": bool(emit_latest and parse_iso(emit_latest) and parse_iso(emit_latest) >= win_start),
    }
    if not cm["ok"]:
        result["missing"].append("Carbon Mapper unavailable: independent plume corroboration could not be checked.")
    evidence_rows.append({"finding_ref": None, "kind": "plume_catalogue", "provider_code": "carbon_mapper",
                          "observed_at": result["evidence"]["carbon_mapper"]["latest_plume_in_search"],
                          "retrieved_at": cm.get("retrieved_at"), "classification": "PERIODIC",
                          "payload": {"summary": result["evidence"]["carbon_mapper"], "plumes": plumes[:50]}})
    evidence_rows.append({"finding_ref": None, "kind": "plume_granules", "provider_code": "nasa_emit", "observed_at": emit_latest,
                          "retrieved_at": emit.get("retrieved_at"), "classification": "DELAYED",
                          "payload": result["evidence"]["nasa_emit"]})

    findings = []
    for idx, (_, r) in enumerate(top, start=1):
        c = r["cell"]
        ref = f"LF-{idx:02d}"
        fp = _footprint(c["lat"], c["lon"])
        in_cell = [p for p in plumes if abs(p["lat"] - c["lat"]) <= CELL_HALF_DEG and abs(p["lon"] - c["lon"]) <= CELL_HALF_DEG]
        near = sorted(
            [{**p, "distance_km": round(lp.haversine_km(c["lat"], c["lon"], p["lat"], p["lon"]), 1)} for p in plumes
             if lp.haversine_km(c["lat"], c["lon"], p["lat"], p["lon"]) <= 50],
            key=lambda p: p["distance_km"])
        if in_cell:
            best = sorted(in_cell, key=lambda p: (p.get("emission_kg_h") or 0), reverse=True)[0]
            source = {
                "kind": "independent_detection", "lat": best["lat"], "lon": best["lon"],
                "label": "Carbon Mapper plume detection coordinate",
                "basis": f"Independent {best.get('platform') or 'Carbon Mapper'} plume detected {str(best.get('observed_at'))[:10]} "
                         f"inside this cell ({best.get('gsd_m') or '~30–60'} m imagery). It locates an atmospheric plume origin; "
                         "it does not by itself confirm a leaking asset.",
                "plume": best,
            }
        else:
            source = {
                "kind": "inferred_region", "lat": c["lat"], "lon": c["lon"],
                "label": "Illustrative origin at cell centroid — source location unknown",
                "basis": "Only satellite-grid evidence is available. The whole 27.75 km cell is the potential source region; "
                         "the ground marker and plume are placed at the cell centroid for illustration only.",
            }
        wind = winds.get(r["grid_cell"], {"ok": False, "error": "not requested"})
        metar = metars.get(r["grid_cell"])
        osm = osms.get(r["grid_cell"])
        wind_block: dict[str, Any] = {"available": False}
        if wind["ok"]:
            at = wind["data"]["at_overpass"]
            if at.get("wind_speed_10m") is not None and at.get("wind_direction_10m") is not None:
                wind_block = {
                    "available": True, "kind": "modelled", "source": wind["data"]["source"],
                    "valid_time_utc": wind["data"]["valid_time_utc"], "speed_ms": at["wind_speed_10m"],
                    "direction_from_deg": at["wind_direction_10m"], "gust_ms": at.get("wind_gusts_10m"),
                    "temperature_c": at.get("temperature_2m"), "relative_humidity_pct": at.get("relative_humidity_2m"),
                    "surface_pressure_hpa": at.get("surface_pressure"), "cloud_cover_pct": at.get("cloud_cover"),
                    "current": wind["data"].get("current"), "retrieved_at": wind["retrieved_at"],
                }
        else:
            result["missing"].append(f"{ref}: wind unavailable ({wind.get('error')}); plume shown with illustrative radial dispersion.")
        metar_block = None
        if metar and metar["ok"] and (metar["data"] or {}).get("station"):
            metar_block = {**metar["data"], "retrieved_at": metar["retrieved_at"]}
        infra_block: dict[str, Any] = {"queried": osm is not None}
        if osm is not None:
            if osm["ok"]:
                feats = osm["data"]["features"]
                for f in feats:
                    f["distance_km"] = round(lp.haversine_km(source["lat"], source["lon"], f["lat"], f["lon"]), 2)
                feats.sort(key=lambda f: f["distance_km"])
                infra_block.update({"available": True, "features": feats[:40], "count": len(feats),
                                    "retrieved_at": osm["retrieved_at"], "mirror": osm["data"].get("mirror")})
            else:
                infra_block.update({"available": False, "error": osm["error"]})
                result["missing"].append(f"{ref}: OpenStreetMap infrastructure context unavailable.")
        base = baselines.get(r["grid_cell"])
        seasonal_dev = _round(float(r["xch4_ppb"]) - base["value"]) if base else None
        quality, quality_notes = _quality(r, base, bool(in_cell))
        if sup_info:
            prob = float(r["plume_probability"])
            severity = severity_for_probability(prob, sup_info["threshold"])
            intensity = round(min(1.0, 0.35 + min(1.0, prob / 0.25) * 0.65), 3)
        else:
            severity = severity_for_percentile(float(r["percentile"]))
            intensity = round(min(1.0, 0.35 + max(0.0, 5.0 - float(r["percentile"])) / 5.0 * 0.65), 3)
        finding = {
            "ref": ref, "grid_cell": r["grid_cell"], "lat": c["lat"], "lon": c["lon"], "footprint": fp,
            "observation": {
                "classification": _freshness(parse_iso(c.get("t_last")))[0],
                "provider": result["provider"], "dataset": result["dataset"],
                "window_start": data["window_start"], "window_end": data["window_end"],
                "first_overpass_utc": c.get("t_first"), "latest_overpass_utc": c.get("t_last"),
                "processing_utc": (catalog.get(c.get("t_last")) or {}).get("l2_processed_utc"),
                "product_id": (catalog.get(c.get("t_last")) or {}).get("product_id"),
                "n_overpass": c.get("n_overpass"), "retrieval_at": window["retrieved_at"], "cache_hit": window["cache_hit"],
            },
            "measured": {
                "xch4_30d_median_ppb": _round(r["xch4_ppb"]),
                "xch4_latest_overpass_ppb": _round(c.get("latest_overpass_value")),
                "uncertainty_ppb": _round(c.get("uncertainty")), "aerosol_optical_depth": _round(c.get("aod"), 4),
                "aerosol_height_m": _round(c.get("aerosol_height"), 1),
            },
            "baselines": {
                "seasonal_ppb": base["value"] if base else None, "seasonal_kind": base["kind"] if base else None,
                "seasonal_periods": base["periods"] if base else [], "seasonal_deviation_ppb": seasonal_dev,
                "recent_prior_windows_mean_ppb": _round(r["prev_mean_3"]),
                "india_window_median_ppb": _round(r["period_median"]),
                "spatial_deviation_ppb": _round(r["spatial_deviation_ppb"]),
                "temporal_z": _round(r["temporal_z"]),
            },
            "model": ({
                "kind": "supervised", "name": result["model"]["name"], "version": result["model"]["version"],
                "algorithm": result["model"]["algorithm"], "status": result["model"]["status"],
                "predicted_class": r["predicted_class_guarded"],
                "plume_probability": _round(r["plume_probability"], 4), "threshold": result["model"]["threshold"],
                "input_validation": r["input_guard"], "operating_modes": r["mode_classes"],
                "probability_meaning": "Model plume score: Platt-scaled on labelled 2025 data where most plumes were at already-known sites. Phase-2 tests showed this calibration does not transfer reliably across regions, so read it as a ranking score, not as the probability that a plume or a leak is present.",
                "contributions": list(r["contributions"]), "missing_features": list(r["features_missing"]),
                "inputs": {f: _round(r[f], 5) for f in sup_inputs},
                "test_metrics": result["model"]["test_metrics"],
                # supplementary unsupervised result (kept under the old keys for compatibility)
                "score": _round(r["score"], 5), "percentile": _round(r["percentile"], 3), "band": r["band"],
                "supplementary": {"name": registry["name"], "version": registry["version"], "score": _round(r["score"], 5),
                                  "percentile": _round(r["percentile"], 3), "band": r["band"]},
            } if sup_info else {
                "kind": "unsupervised", "name": registry["name"], "version": registry["version"], "score": _round(r["score"], 5),
                "percentile": _round(r["percentile"], 3), "band": r["band"],
                "inputs": {f: _round(r[f"model_input__{f}"], 5) for f in model_info["features"]}}),
            "severity": severity, "evidence_quality": quality, "evidence_notes": quality_notes,
            "source": source, "nearby_plumes": near[:5], "wind": wind_block, "metar": metar_block,
            "infrastructure": infra_block, "cams": lp.cams_context(c["lat"], c["lon"]),
            "visual": {
                "plume": "ILLUSTRATIVE", "intensity": intensity,
                "drift": "wind at overpass hour (modelled)" if wind_block["available"] else "none — illustrative radial dispersion (no reliable wind)",
                "note": "Plume particles, their height and spread are a visual aid. No emission rate, pressure, height or velocity is measured or simulated.",
            },
        }
        finding["explanation"] = explain_finding(finding, location)
        findings.append(finding)
        evidence_rows.append({"finding_ref": ref, "kind": "wind_modelled", "provider_code": "open_meteo",
                              "observed_at": wind_block.get("valid_time_utc"), "retrieved_at": wind_block.get("retrieved_at"),
                              "classification": "MODELLED", "payload": wind_block})
        if metar_block:
            evidence_rows.append({"finding_ref": ref, "kind": "wind_measured", "provider_code": "metar",
                                  "observed_at": metar_block.get("observed_at_utc"), "retrieved_at": metar_block.get("retrieved_at"),
                                  "classification": "MEASURED", "payload": metar_block})
        evidence_rows.append({"finding_ref": ref, "kind": "infrastructure", "provider_code": "osm_overpass", "observed_at": None,
                              "retrieved_at": infra_block.get("retrieved_at"), "classification": "CONTEXT", "payload": infra_block})
        evidence_rows.append({"finding_ref": ref, "kind": "source", "provider_code": "carbon_mapper" if in_cell else "s5p_tropomi",
                              "observed_at": (source.get("plume") or {}).get("observed_at") or c.get("t_last"),
                              "retrieved_at": cm.get("retrieved_at") if in_cell else window["retrieved_at"],
                              "classification": "INDEPENDENT_DETECTION" if in_cell else "INFERRED_REGION", "payload": source})
    result["findings"] = findings
    step("CORRELATE AVAILABLE EVIDENCE", "ok",
         f"Carbon Mapper {'ok' if cm['ok'] else 'unavailable'} ({len(plumes)} plumes in search) · EMIT {'ok' if emit['ok'] else 'unavailable'}"
         f" (latest {str(emit_latest)[:10] if emit_latest else 'none'}) · wind for {sum(1 for f in findings if f['wind']['available'])}/{len(findings)} findings", s)

    # 7. Generate investigation
    s = time.time()
    from .verification import classify_result
    result["status"] = None
    status = classify_result(result)["status"]
    # the summary describes the strongest measured enhancement when there is one, otherwise the top model flag
    lead = next((f for f in findings if f["finding_type"] == "ENHANCEMENT"), findings[0] if findings else None)
    best_row = scored.iloc[0]
    best_base = baselines.get(best_row["grid_cell"])
    result.update({
        "status": status,
        "headline": methane_headline(result),
        "summary": {
            "methane_ppb": lead["measured"]["xch4_30d_median_ppb"] if lead else _round(best_row["xch4_ppb"]),
            "baseline_ppb": (lead["baselines"]["seasonal_ppb"] if lead else (best_base or {}).get("value")),
            "baseline_kind": (lead["baselines"]["seasonal_kind"] if lead else (best_base or {}).get("kind")),
            "deviation_ppb": (lead["baselines"]["seasonal_deviation_ppb"] if lead else
                              (_round(float(best_row["xch4_ppb"]) - best_base["value"]) if best_base else None)),
            "model_score": lead["model"]["score"] if lead else _round(best_row["score"], 5),
            "model_percentile": lead["model"]["percentile"] if lead else _round(best_row["percentile"], 3),
            "evidence_quality": lead["evidence_quality"] if lead else _quality(best_row, best_base, False)[0],
            "cells_scored": int(len(scored)), "cells_flagged": int(scored["flagged"].sum()),
            "plume_probability": (lead["model"].get("plume_probability") if lead else
                                  (_round(best_row["plume_probability"], 4) if sup_info else None)),
            "predicted_class": ((lead["model"].get("predicted_class") if lead else "NO VERIFIED PLUME DETECTED") if sup_info else None),
            "model_kind": "supervised" if sup_info else "unsupervised",
            "summary_cell": lead["grid_cell"] if lead else best_row["grid_cell"],
            "enhanced_findings": result["classification"]["enhanced_findings"],
            "model_only_findings": result["classification"]["model_only_findings"],
        },
    })
    result["explanation"] = explain_investigation(result, location)
    step("GENERATE INVESTIGATION", "ok", f"{status} · {inv_id}", s)
    return _store(result, location, evidence_rows, t0)


def severity_for_percentile(percentile: float) -> str:
    """Visual severity from the anomaly-score percentile (training CDF). Not a leak probability."""
    if percentile <= 0.5:
        return "critical"
    if percentile <= 1.0:
        return "high"
    if percentile <= 5.0:
        return "moderate"
    return "low"


def _finish_unavailable(result: dict, location: dict, reason: str, t0: float) -> dict:
    result.update({
        "status": "LIVE_DATA_UNAVAILABLE", "freshness": "UNAVAILABLE", "headline": "LIVE DATA UNAVAILABLE",
        "unavailable_reason": reason, "latest_known": _latest_known_observation(),
        "summary": {}, "observation_time": None,
    })
    result["missing"].append("No live observation could be retrieved; historical data were NOT substituted.")
    result["explanation"] = explain_investigation(result, location)
    return _store(result, location, [], t0)


def _finish_insufficient(result: dict, location: dict, reason: str, t0: float, retrieval: dict | None = None) -> dict:
    result.update({
        "status": "INSUFFICIENT_EVIDENCE", "headline": "INSUFFICIENT EVIDENCE", "insufficient_reason": reason,
        "summary": result.get("summary") or {}, "freshness": result.get("freshness") or "UNAVAILABLE",
        "retrieval_at": result.get("retrieval_at") or (retrieval or {}).get("retrieved_at"),
        "cache_hit": result.get("cache_hit", (retrieval or {}).get("cache_hit", False)),
    })
    if retrieval and retrieval.get("data", {}).get("images_in_search_window") is not None:
        result["search"] = retrieval["data"]
    result["missing"].append("Absence of a valid observation is not a negative detection.")
    result["explanation"] = explain_investigation(result, location)
    return _store(result, location, [], t0)


def _place_for(lat: float, lon: float, basis: str) -> dict:
    """Real OSM place name for a coordinate, or an explicit 'unavailable' record. Never invented."""
    try:
        got = lp.reverse_geocode(lat, lon)
    except ProviderUnavailable as exc:
        return {"found": False, "lat": lat, "lon": lon, "reason": str(exc), "basis": basis}
    return {**got["data"], "retrieved_at": got["retrieved_at"], "basis": basis}


def name_places(result: dict, location: dict) -> None:
    """Attach the OpenStreetMap place name to the searched area and to every finding."""
    c = location.get("centroid") or {}
    if c.get("lat") is not None:
        result.setdefault("location", {})["place"] = _place_for(c["lat"], c["lon"], "Centre of the searched area")
    for f in result.get("findings") or []:
        src = f.get("source") or {}
        if src.get("kind") == "independent_detection":
            f["place"] = _place_for(src["lat"], src["lon"], "Independent plume detection coordinate (Carbon Mapper)")
        else:
            f["place"] = _place_for(f["lat"], f["lon"], "Centre of the ~28 km satellite grid cell; the anomaly covers the whole cell")
        if not f["place"].get("found"):
            result.setdefault("missing", []).append(f"{f.get('ref')}: place name unavailable ({f['place'].get('reason')}); coordinates shown instead.")


def _store(result: dict, location: dict, evidence_rows: list[dict], t0: float) -> dict:
    result["duration_ms"] = int((time.time() - t0) * 1000)
    # Scheduled re-runs pass the previous acquisition: if the newest overpass is the same one, nothing new was observed,
    # so no new investigation is stored (re-processing one acquisition must not look like a new detection).
    prev_obs = result.pop("_dedupe_previous_observation_time", None)
    if prev_obs and result.get("observation_time") and result["observation_time"] == prev_obs:
        return {"id": None, "status": "NO_NEW_ACQUISITION", "observation_time": result["observation_time"], "stored": False,
                "pollutant": result.get("pollutant") or "CH4",
                "message": f"Newest overpass ({result['observation_time']}) is the one already investigated; nothing new to assess."}
    from .verification import classify_result
    classify_result(result)  # measured signal per finding + status (idempotent; insufficient/unavailable results are unchanged)
    name_places(result, location)
    if (result.get("pollutant") or "CH4").upper() == "CH4":
        # plumes photographed by high-resolution satellites inside the area: shown first, also when Sentinel-5P is unavailable
        try:
            from .plume_catalogue import area_plume_report
            result["detected_plumes"] = area_plume_report(location["geometry"], location.get("label") or "this area",
                                                          datetime.fromisoformat(result["created_at"].replace("Z", "+00:00")).date()
                                                          if result.get("created_at") else None)
        except Exception as exc:  # noqa: BLE001 - never block storing the observation
            result["detected_plumes"] = {"error": f"Plume records could not be read ({type(exc).__name__})."}
    try:  # evidence-based verification of every finding (never blocks storing the observation)
        from .verification import assess_result
        assess_result(result, live_queries=True)
    except Exception as exc:  # noqa: BLE001
        result["verification"] = {"classification": None, "label": "Verification unavailable", "summary": f"{type(exc).__name__}: {str(exc)[:200]}"}
    # exact model inputs are stored per observation row, not in the response payload
    model_inputs = {c["grid_cell"]: c.pop("_inputs", None) for c in result.get("cells", [])}
    summary = result.get("summary") or {}
    model = result.get("model") or {}
    conn = connect()
    conn.execute(
        """INSERT INTO live_investigation (id, created_at, parent_id, status, freshness, provider, dataset, aoi_kind, aoi_label,
             aoi_geojson, state, centroid_lat, centroid_lon, observation_time, observation_window_start, observation_window_end,
             retrieval_at, cache_hit, force_refresh, coverage_json, model_id, model_name, model_version, model_score,
             model_percentile, methane_ppb, baseline_ppb, baseline_kind, deviation_ppb, evidence_quality, spatial_resolution,
             missing_json, result_json, duration_ms)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (result["id"], result["created_at"], result.get("parent_id"), result["status"], result.get("freshness") or "UNAVAILABLE",
         result["provider"], result["dataset"], location["kind"], location["label"], json.dumps(location["geojson"]),
         location.get("state"), location["centroid"]["lat"], location["centroid"]["lon"], result.get("observation_time"),
         result.get("observation_window_start"), result.get("observation_window_end"), result.get("retrieval_at"),
         int(bool(result.get("cache_hit"))), int(bool(result.get("force_refresh"))), json.dumps(result.get("coverage")),
         model.get("id"), model.get("name"), model.get("version"), summary.get("model_score"), summary.get("model_percentile"),
         summary.get("methane_ppb"), summary.get("baseline_ppb"), summary.get("baseline_kind"), summary.get("deviation_ppb"),
         summary.get("evidence_quality"), result.get("spatial_resolution"), json.dumps(result.get("missing")),
         json.dumps(result, default=str), result["duration_ms"]),
    )
    flagged = {f["grid_cell"] for f in result.get("findings", [])}
    for c in result.get("cells", []):
        conn.execute(
            """INSERT INTO live_observation (investigation_id, provider_code, dataset, lat, lon, grid_cell, value, unit,
                 latest_overpass_value, uncertainty, aod, aerosol_height, n_overpass, window_start, window_end, first_overpass,
                 latest_overpass, retrieval_at, freshness, features_json, score, percentile, band, seasonal_baseline, flagged,
                 plume_probability, predicted_class, supervised_model)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (result["id"], "s5p_tropomi", result["dataset"], c["lat"], c["lon"], c["grid_cell"], c["value_ppb"], "ppb",
             None, None, None, None, c.get("n_overpass"), result.get("observation_window_start"), result.get("observation_window_end"),
             None, c.get("latest_overpass_utc"), result.get("retrieval_at"), result.get("freshness"),
             json.dumps(model_inputs.get(c["grid_cell"])),
             c.get("score"), c.get("percentile"), c.get("band"), c.get("seasonal_baseline_ppb"), int(c["grid_cell"] in flagged),
             c.get("plume_probability"), c.get("predicted_class"),
             f"{model.get('name')} {model.get('version')}" if model.get("kind") == "supervised" else None),
        )
    for f in result.get("findings", []):
        conn.execute("""UPDATE live_observation SET latest_overpass_value=?, uncertainty=?, aod=?, aerosol_height=?, first_overpass=?
                        WHERE investigation_id=? AND grid_cell=?""",
                     (f["measured"]["xch4_latest_overpass_ppb"], f["measured"]["uncertainty_ppb"], f["measured"]["aerosol_optical_depth"],
                      f["measured"]["aerosol_height_m"], f["observation"]["first_overpass_utc"], result["id"], f["grid_cell"]))
    for e in evidence_rows:
        conn.execute(
            """INSERT INTO live_investigation_evidence (investigation_id, finding_ref, kind, provider_code, observed_at, retrieved_at,
                 classification, payload_json) VALUES (?,?,?,?,?,?,?,?)""",
            (result["id"], e["finding_ref"], e["kind"], e["provider_code"], e.get("observed_at"), e.get("retrieved_at"),
             e["classification"], json.dumps(e["payload"], default=str)),
        )
    conn.commit()
    conn.close()
    from .workspace import record_origin
    record_origin("live", result["id"])
    try:
        conn = connect()
        conn.execute("UPDATE live_investigation SET pollutant=? WHERE id=?", (result.get("pollutant") or "CH4", result["id"]))
        conn.commit()
        conn.close()
    except Exception:  # noqa: BLE001 - column added by init_pollutant_schema; never block storing a result
        pass
    return result


# ---------------------------------------------------------------------------
# Explanations
# ---------------------------------------------------------------------------

def _fmt(v: Any, unit: str = "ppb", digits: int = 1) -> str:
    return "not available" if v is None else f"{v:,.{digits}f} {unit}".strip()


def _compass(deg: float | None) -> str:
    if deg is None:
        return "?"
    names = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
    return names[int((deg % 360) / 22.5 + 0.5) % 16]


def methane_headline(result: dict) -> str:
    """Headline that never calls a below-baseline cell elevated methane."""
    findings = result.get("findings") or []
    status = result.get("status")
    n = len(findings)
    e = sum(1 for f in findings if f.get("finding_type") == "ENHANCEMENT")
    if status == "ENHANCEMENT_DETECTED":
        return (f"More methane than normal found in {e} of the {n} area(s) the computer flagged."
                + (f" In the other {n - e}, methane is not clearly higher than normal." if n > e else ""))
    if status == "MODEL_ANOMALY_NO_ENHANCEMENT":
        return (f"The computer flagged {n} area(s), but in none of them is methane clearly higher than normal. "
                "These are computer flags only, not signs of extra methane.")
    return "Nothing unusual in the newest satellite data. This is not an all-clear: small or cloud-hidden releases can be missed."


def explain_finding(f: dict, location: dict) -> dict:
    """Plain-language explanation; technical detail is kept in ``technical``."""
    m, b, mod, o = f["measured"], f["baselines"], f["model"], f["observation"]
    dev = b["seasonal_deviation_ppb"]
    observed = (
        f"Sentinel-5P measured an average of {_fmt(m['xch4_30d_median_ppb'])} of methane in the air column above this area "
        f"(median of {o.get('n_overpass') or 0} satellite pass(es), {o['window_start'][:10]} to {o['window_end'][:10]}; "
        f"newest pass {str(o.get('latest_overpass_utc'))[:16].replace('T', ' ')} UTC)."
    )
    from .verification import signal_for
    sig = signal_for(f, "CH4")
    base_txt = (f"That is {abs(dev):.1f} ppb {'above' if dev > 0 else 'below'} the normal level for this place and month "
                f"({_fmt(b['seasonal_ppb'])}, from 2024–2025). " if dev is not None else "There is no historical baseline for this cell. ")
    if sig["code"] == "NOT_ELEVATED":
        base_txt += "The methane itself is not elevated here; the model flagged the cell for other factors. "
    elif sig["code"] == "WITHIN_UNCERTAINTY":
        base_txt += (f"That difference is within the measurement uncertainty (±{m.get('uncertainty_ppb')} ppb), so it is not a "
                     "measurable methane enhancement; the model flagged the cell for other factors as well. ")
    if mod.get("kind") == "supervised":
        names = {"local_enhancement_ppb": "methane above neighbouring cells", "neighbour_std_ppb": "variability between neighbouring cells",
                 "spatial_deviation_ppb": "methane above the India-wide level", "temporal_delta_ppb": "change from the previous months",
                 "temporal_z": "change from the previous months", "xch4_ppb": "methane level", "wind_speed_ms": "wind speed",
                 "wind_u_ms": "east-west wind", "wind_v_ms": "north-south wind", "surface_pressure_pa": "surface pressure (terrain height)",
                 "temperature_2m_k": "air temperature", "precipitation_m": "rainfall", "aerosol_height_m": "aerosol height",
                 "aod": "haze (aerosol)", "uncertainty_ppb": "measurement uncertainty", "neighbour_count": "neighbouring coverage",
                 "quality_limited": "measurement quality"}
        drivers = [c for c in mod.get("contributions") or [] if c["contribution_log_odds"] > 0][:3]
        tm = mod.get("test_metrics") or {}
        why = (base_txt + f"The supervised classifier ({mod['algorithm']} {mod['version']}), trained on places where Carbon Mapper or "
               f"NASA EMIT verified a methane plume, put this cell in the METHANE PLUME DETECTED class with a model plume score of "
               f"{mod['plume_probability']:.3f} on a 0–1 scale (decision threshold {mod['threshold']:.3f}). The score ranks cells; "
               "it is not a calibrated probability that a plume is present. "
               + (("Main factors: " + ", ".join(names.get(c["feature"], c["feature"]) for c in drivers) + ". ") if drivers else "")
               + f"The model's skill is limited (independent test: precision {tm.get('precision', 0) * 100:.0f}%, recall "
               f"{tm.get('recall', 0) * 100:.0f}%, ROC-AUC {tm.get('roc_auc') or 0:.2f}), so many flagged cells have no plume. "
               "This is not the probability of a gas leak.")
        sup = mod.get("supplementary") or {}
        if sup.get("percentile") is not None:
            why += f" Supplementary anomaly detector ({sup['name']}): {100 - sup['percentile']:.1f}% of training conditions were less unusual."
    else:
        why = (base_txt + f"The trained model found this cell more unusual than {100 - mod['percentile']:.1f}% of the conditions it learned from. "
               "This is a statistical anomaly score, not a leak probability.")
    where = (f"Satellite grid cell centred at {f['lat']:.4f}°N, {f['lon']:.4f}°E, about 27.75 km across, in {location['label']}. "
             "The whole cell is the observed area; the satellite cannot pinpoint a spot inside it.")
    src = f["source"]
    infra = f["infrastructure"]
    if src["kind"] == "independent_detection":
        p = src["plume"]
        possible = (f"Carbon Mapper independently detected a methane plume at {p['lat']:.4f}, {p['lon']:.4f} on "
                    f"{str(p.get('observed_at'))[:10]}" + (f" ({p['sector']})" if p.get("sector") else "") +
                    ". The 3D origin is placed at that detected coordinate.")
    else:
        possible = "No independent detection pinpoints a source, so the source is unknown. The ground marker at the cell centre is illustrative."
    if infra.get("available") and infra.get("count"):
        kinds: dict[str, int] = {}
        for feat in infra["features"]:
            kinds[feat["kind"]] = kinds.get(feat["kind"], 0) + 1
        possible += (" Mapped in OpenStreetMap inside the cell (context, not attribution): "
                     + ", ".join(f"{n} {k.replace('_', ' ')}" for k, n in kinds.items()) + ".")
    elif infra.get("queried") and not infra.get("available"):
        possible += " Nearby infrastructure could not be retrieved (OpenStreetMap unavailable)."
    elif infra.get("available"):
        possible += " OpenStreetMap shows no pipelines or industrial sites in this cell (mapping may be incomplete)."
    w = f["wind"]
    if w["available"]:
        env = (f"Wind at the satellite pass: {w['speed_ms']:.1f} m/s from the {_compass(w['direction_from_deg'])} "
               f"(modelled, Open-Meteo, {w['valid_time_utc'][:16].replace('T', ' ')} UTC); {w.get('temperature_c')} °C, cloud {w.get('cloud_cover_pct')}%. "
               f"Gas released here would drift toward the {_compass((w['direction_from_deg'] + 180) % 360)}.")
    else:
        env = "No reliable wind for the satellite pass, so the plume shows an illustrative radial spread and implies no direction."
    if f.get("metar"):
        mt = f["metar"]
        env += (f" Measured now at {mt['station']} ({mt['distance_km']} km away): "
                + ("variable wind." if mt.get("wind_variable") else f"{_fmt(mt.get('wind_speed_ms'), 'm/s')} from {mt.get('wind_direction_deg')}°."))
    quality = f"{f['evidence_quality']}: " + "; ".join(f["evidence_notes"]) + "."
    limits = ("The satellite measures the whole air column over kilometres, averaged over 30 days and delivered days after the pass. "
              "It cannot locate a leaking pipeline or building; wetlands, farms, landfills, coal and livestock give similar signals. "
              "Confirming a leak needs field measurement.")
    return {
        "what_was_observed": observed, "why_flagged": why, "where_observed": where, "possible_source": possible,
        "environmental_conditions": env, "evidence_quality": quality, "limitations": limits,
        "technical": {
            "model": (f"{mod['name']} {mod['version']} · P(plume)={mod['plume_probability']} (threshold {mod['threshold']}) · "
                      f"{mod['predicted_class']} · supplementary IF score {mod['score']}, percentile {mod['percentile']:.3f}"
                      if mod.get("kind") == "supervised" else
                      f"{mod['name']} {mod['version']} · score {mod['score']} · percentile {mod['percentile']:.3f} · {mod['band']}"),
            "contributions": mod.get("contributions"), "missing_features": mod.get("missing_features"),
            "temporal_z": b.get("temporal_z"), "recent_prior_windows_mean_ppb": b.get("recent_prior_windows_mean_ppb"),
            "spatial_deviation_ppb": b.get("spatial_deviation_ppb"), "india_window_median_ppb": b.get("india_window_median_ppb"),
            "uncertainty_ppb": m.get("uncertainty_ppb"), "aerosol_optical_depth": m.get("aerosol_optical_depth"),
            "product_id": o.get("product_id"), "processing_utc": o.get("processing_utc"),
        },
        # legacy keys kept for older stored results
        "what_it_means": observed, "environmental_context": env, "scientific_limitation": limits,
    }


def explain_investigation(result: dict, location: dict) -> dict:
    status = result["status"]
    obs = result.get("observation_time")
    if status == "LIVE_DATA_UNAVAILABLE":
        lk = result.get("latest_known") or {}
        return {
            "headline": "LIVE DATA UNAVAILABLE",
            "what_it_means": f"We could not get new satellite data for {location['label']}: {result.get('unavailable_reason')}",
            "why": "Without new data nothing was checked. Older data was not used in its place.",
            "latest_available": (f"Latest live observation on record: {lk.get('latest_live_observation_on_record') or 'none'}; "
                                 f"latest historical archive month: {lk.get('latest_historical_archive_observation') or 'none'} "
                                 "(shown for context only)."),
            "scientific_limitation": "Missing data does not mean there is no gas.",
        }
    if status == "INSUFFICIENT_EVIDENCE":
        return {
            "headline": "INSUFFICIENT EVIDENCE",
            "what_it_means": result.get("insufficient_reason"),
            "why": "Without a good recent satellite reading, this area cannot be checked.",
            "scientific_limitation": "Missing satellite data does not mean there is no methane.",
        }
    s = result["summary"]
    if status == "NO_ENHANCEMENT_DETECTED" and s.get("model_kind") == "supervised":
        m = result.get("model") or {}
        return {
            "headline": "Nothing that looks like a plume",
            "what_it_means": (f"{s['cells_scored']} satellite squares in {location['label']} were checked, using data up to {obs}. "
                              f"The highest computer score was {(s.get('plume_probability') or 0):.3f}, below the {(m.get('threshold') or 0):.3f} "
                              "needed to flag a square."),
            "why": "No square looked like the places where plumes have been photographed before.",
            "scientific_limitation": "The computer misses many real plumes, so this is not an all-clear.",
        }
    if status == "NO_ENHANCEMENT_DETECTED":
        return {
            "headline": "No extra methane found",
            "what_it_means": (f"{s['cells_scored']} satellite squares in {location['label']} were checked, using data up to {obs}. "
                              "None was unusual enough to flag."),
            "why": "No square was both unusual and above the India-wide average.",
            "scientific_limitation": "The satellite can miss small or on-and-off leaks, so this is not an all-clear.",
        }
    if status == "MODEL_ANOMALY_NO_ENHANCEMENT":
        lead = result["findings"][0]
        return {
            "headline": "Flagged by the computer, but methane is not higher than normal",
            "what_it_means": (f"The computer flagged {len(result['findings'])} area(s) in {location['label']}, but in none of them is the "
                              "measured methane clearly higher than usual for that place and month."),
            "why": lead["explanation"]["why_flagged"],
            "scientific_limitation": ("A computer flag without extra measured methane is not evidence of a leak. "
                                      "The flags are kept so they can be compared with later satellite passes."),
        }
    lead = next((f for f in result["findings"] if f.get("finding_type") == "ENHANCEMENT"), result["findings"][0])
    return {
        "headline": "More methane than normal found",
        "what_it_means": lead["explanation"]["what_was_observed"],
        "why": f"{s['cells_flagged']} of {s['cells_scored']} cells were flagged. " + lead["explanation"]["why_flagged"],
        "scientific_limitation": lead["explanation"]["limitations"],
    }


# ---------------------------------------------------------------------------
# Read API
# ---------------------------------------------------------------------------

def list_live(limit: int = 50) -> list[dict]:
    conn = connect()
    data = rows(conn, """SELECT id, created_at, parent_id, status, freshness, provider, aoi_kind, aoi_label, state, centroid_lat,
                                centroid_lon, observation_time, retrieval_at, cache_hit, model_name, model_version, methane_ppb,
                                baseline_ppb, deviation_ppb, evidence_quality, duration_ms, COALESCE(pollutant, 'CH4') AS pollutant
                         FROM live_investigation ORDER BY created_at DESC LIMIT ?""", (limit,))
    conn.close()
    return data


def get_live(inv_id: str) -> dict | None:
    conn = connect()
    row = one(conn, "SELECT result_json FROM live_investigation WHERE id=?", (inv_id,))
    if not row:
        conn.close()
        return None
    result = json.loads(row["result_json"])
    _reclassify_on_read(result)
    result["provider_requests"] = rows(conn, """SELECT provider_code, requested_at, finished_at, status, duration_ms,
                                                       original_retrieval_at, message FROM live_provider_request
                                                WHERE investigation_id=? ORDER BY id""", (inv_id,))
    result["stored_observations"] = one(conn, "SELECT COUNT(*) AS n FROM live_observation WHERE investigation_id=?", (inv_id,))["n"]
    conn.close()
    if (result.get("pollutant") or "CH4").upper() == "CH4" and not result.get("detected_plumes") and result.get("location"):
        try:  # investigations stored before the plume catalogue was added: computed on read from stored records only
            from .plume_catalogue import report_for_location
            created = result.get("created_at")
            rep = report_for_location(result["location"], datetime.fromisoformat(created.replace("Z", "+00:00")).date() if created else None)
            if rep:
                result["detected_plumes"] = {**rep, "computed_on_read": True}
        except Exception:  # noqa: BLE001
            pass
    try:
        from .verification import assess_result, freshness_state
        acq = result.get("observation_time")
        acq_dt = datetime.fromisoformat(acq.replace("Z", "+00:00")) if acq else None
        result["freshness_now"] = freshness_state((result.get("pollutant") or "CH4"), acq_dt)  # recomputed on every read: ages honestly
        from .verification import RULES_VERSION
        stored_rules = (result.get("verification") or {}).get("rules_version")
        if stored_rules != RULES_VERSION:  # stored before (or under older) verification rules: re-assess from stored evidence only
            assess_result(result, live_queries=False)
            result["verification"]["assessed_on_read"] = True
        from .verification import refresh_wording
        refresh_wording(result)  # current plain-language labels for stored verdicts (words only, same verdicts)
        if (result.get("pollutant") or "CH4").upper() == "CH4" and result.get("status") in (
                "ENHANCEMENT_DETECTED", "MODEL_ANOMALY_NO_ENHANCEMENT", "NO_ENHANCEMENT_DETECTED"):
            result["headline"] = methane_headline(result)  # derived text only: same status, current wording
            result["verification"]["stored_rules_version"] = stored_rules
    except Exception:  # noqa: BLE001
        pass
    return result


def _reclassify_on_read(result: dict) -> None:
    """Investigations stored before signal-v1: derive the measured-signal classification from the stored values only."""
    from .verification import SIGNAL_RULES, classify_result
    if (result.get("classification") or {}).get("rules_version") == SIGNAL_RULES:
        return
    before = result.get("status")
    classify_result(result)
    result["classification"]["assessed_on_read"] = True
    if (result.get("pollutant") or "CH4").upper() == "CH4" and result["status"] in (
            "ENHANCEMENT_DETECTED", "MODEL_ANOMALY_NO_ENHANCEMENT", "NO_ENHANCEMENT_DETECTED") and (result["status"] != before or result.get("findings")):
        # stored headlines/explanations predate signal-v1 and could describe a model flag as an enhancement
        result["headline"] = methane_headline(result)
        loc = {**(result.get("location") or {}), "label": (result.get("location") or {}).get("label") or "the selected area"}
        for f in result.get("findings") or []:
            if f.get("finding_type") == "MODEL_ANOMALY":
                try:  # rebuilt from the stored values only; adds the "not above its usual level" statement
                    f["explanation"] = explain_finding(f, loc)
                except (KeyError, TypeError, ValueError):
                    pass
        try:
            result["explanation"] = explain_investigation(result, loc)
        except (KeyError, TypeError):
            pass


def reclassify_stored_statuses() -> dict:
    """One-time, audited update of the stored status column to signal-v1 (stored measurements are not changed).

    Each reviewed investigation gets a row in live_status_revision with its previous status, so the change is reversible.
    """
    from .verification import SIGNAL_RULES, classify_result
    conn = connect()
    conn.execute("""CREATE TABLE IF NOT EXISTS live_status_revision (investigation_id TEXT PRIMARY KEY, previous_status TEXT NOT NULL,
                    new_status TEXT NOT NULL, rules_version TEXT NOT NULL, revised_at TEXT NOT NULL)""")
    todo = rows(conn, """SELECT i.id FROM live_investigation i LEFT JOIN live_status_revision r ON r.investigation_id = i.id
                         WHERE i.status = 'ENHANCEMENT_DETECTED' AND r.investigation_id IS NULL""")
    changed = 0
    for t in todo:
        row = one(conn, "SELECT status, result_json FROM live_investigation WHERE id=?", (t["id"],))
        try:
            res = json.loads(row["result_json"])
        except (TypeError, ValueError):
            continue
        res["status"] = row["status"]
        new = classify_result(res)["status"]
        conn.execute("INSERT INTO live_status_revision VALUES (?,?,?,?,?)", (t["id"], row["status"], new, SIGNAL_RULES, iso(utc_now())))
        if new != row["status"]:
            conn.execute("UPDATE live_investigation SET status=? WHERE id=?", (new, t["id"]))
            changed += 1
    conn.commit()
    conn.close()
    return {"reviewed": len(todo), "changed": changed}


def historical_fingerprint() -> dict:
    """SHA-256 over the historical training observations (Pipeline A)."""
    conn = connect()
    digest = hashlib.sha256()
    n = 0
    for r in conn.execute("""SELECT id, provider_code, grid_cell, period, value, uncertainty, retrieval_at
                             FROM external_observation WHERE is_demo=0 ORDER BY id"""):
        digest.update("|".join("" if v is None else str(v) for v in r).encode())
        n += 1
    by_source = rows(conn, """SELECT source_code, COUNT(*) AS n, MIN(observation_date) AS first, MAX(observation_date) AS last
                              FROM external_observation WHERE is_demo=0 GROUP BY source_code""")
    model = rows(conn, "SELECT id, name, version, active, created_at, training_start, training_end FROM model_registry ORDER BY id")
    counts = {t: one(conn, f"SELECT COUNT(*) AS n FROM {t}")["n"] for t in
              ("investigation", "anomaly_finding", "evidence_observation", "live_investigation", "live_observation")}
    conn.close()
    return {"historical_rows": n, "sha256": digest.hexdigest(), "by_source": by_source, "models": model, "table_counts": counts}
