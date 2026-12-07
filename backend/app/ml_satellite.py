"""Real-data Sentinel-5P methane anomaly pipeline.

No leak labels exist in any of the integrated datasets. This module therefore
trains an unsupervised Isolation Forest on monthly TROPOMI XCH4 features and
reports statistical anomaly percentiles. It never reports accuracy, a leak
probability or a confirmed leak.
"""
from __future__ import annotations

import json
import math
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np

from .config import MODEL_DIR, S5P_DATASET
from .db import connect, one, rows
from .providers import IST, now_ist

GEO_PATH = Path(__file__).resolve().parents[1] / "data/geo/india_states.geojson"
MODEL_NAME = "s5p_ch4_iforest"
MODEL_VERSION = "v1.0.0"
PIPELINE = "satellite_methane"
FEATURES = [
    "xch4_ppb",
    "uncertainty_ppb",
    "aod",
    "aerosol_height_m",
    "spatial_deviation_ppb",
    "temporal_z",
    "quality_limited",
    "aerosol_missing",
    "month_sin",
    "month_cos",
]
TRAIN_START = "2024-01-01"
TRAIN_END = "2024-12-31"
TEST_START = "2025-01-01"
TEST_END = "2025-12-31"
ELEVATED_PERCENTILE = 1.0
POTENTIAL_PERCENTILE = 5.0


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    radius = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    return 2 * radius * math.asin(math.sqrt(a))


def _load_history() -> Any:
    import pandas as pd

    conn = connect()
    data = rows(conn, """
        SELECT id, period, observation_date, lat, lon, grid_cell, value, unit, uncertainty,
               aerosol_optical_depth, aerosol_height, quality_flag, quality
        FROM external_observation
        WHERE source_code='satellite_methane' AND is_demo=0 AND value IS NOT NULL
    """)
    conn.close()
    frame = pd.DataFrame(data)
    if frame.empty:
        return frame
    frame["period"] = frame["period"].astype(str)
    frame["date"] = pd.to_datetime(frame["observation_date"], errors="coerce")
    frame = frame.dropna(subset=["date"])
    frame["grid_cell"] = frame["grid_cell"].fillna(frame["lat"].round(2).astype(str) + ":" + frame["lon"].round(2).astype(str))
    frame = frame.groupby(["grid_cell", "period"], as_index=False).agg(
        observation_id=("id", "first"),
        observation_date=("observation_date", "first"),
        date=("date", "first"),
        lat=("lat", "mean"),
        lon=("lon", "mean"),
        value=("value", "mean"),
        uncertainty=("uncertainty", "mean"),
        aod=("aerosol_optical_depth", "mean"),
        aerosol_height=("aerosol_height", "mean"),
        quality_flag=("quality_flag", "first"),
        quality=("quality", "first"),
    )
    frame = frame.sort_values(["grid_cell", "date"]).reset_index(drop=True)
    return frame


def _engineer_features(frame: Any) -> Any:
    import pandas as pd

    frame = frame.copy()
    frame["xch4_ppb"] = frame["value"].astype(float)
    frame["uncertainty_ppb"] = frame["uncertainty"].astype(float)
    frame["aod"] = frame["aod"].astype(float)
    frame["aerosol_height_m"] = frame["aerosol_height"].astype(float)
    frame["quality_limited"] = (frame["quality_flag"] != "good").astype(float)
    frame["aerosol_missing"] = frame["aod"].isna().astype(float)
    month = frame["date"].dt.month.astype(float)
    frame["month_sin"] = np.sin(2 * np.pi * month / 12)
    frame["month_cos"] = np.cos(2 * np.pi * month / 12)
    # Vectorised grouped rolling (2026-12-08); identical to the former per-group lambda (tests/test_perf_equivalence.py).
    shifted = frame.groupby("grid_cell", sort=False)["xch4_ppb"].shift(1)
    roll = shifted.groupby(frame["grid_cell"], sort=False)
    frame["prev_mean_3"] = roll.rolling(3, min_periods=1).mean().reset_index(level=0, drop=True).reindex(frame.index)
    frame["prev_std_3"] = roll.rolling(3, min_periods=2).std().reset_index(level=0, drop=True).reindex(frame.index)
    frame["temporal_z"] = (frame["xch4_ppb"] - frame["prev_mean_3"]) / frame["prev_std_3"]
    frame["temporal_z"] = frame["temporal_z"].replace([np.inf, -np.inf], np.nan)
    frame["period_median"] = frame.groupby("period")["xch4_ppb"].transform("median")
    frame["spatial_deviation_ppb"] = frame["xch4_ppb"] - frame["period_median"]
    return frame


def _training_frame(history: Any) -> tuple[Any, dict]:
    import pandas as pd

    frame = _engineer_features(history)
    total = int(len(frame))
    physical = frame[(frame["xch4_ppb"] >= 1500) & (frame["xch4_ppb"] <= 2500)]
    usable = physical.dropna(subset=["temporal_z"])
    usable = usable[(usable["date"] >= pd.Timestamp(TRAIN_START)) & (usable["date"] <= pd.Timestamp(TRAIN_END))]
    usable = usable.drop_duplicates(subset=["grid_cell", "period"])
    info = {
        "rows_total": total,
        "rows_physical_range": int(len(physical)),
        "rows_with_temporal_baseline": int(len(usable)),
        "excluded_physical_range": total - int(len(physical)),
        "excluded_no_temporal_baseline": int(len(physical) - len(usable)),
    }
    return usable, info


def _aligned_matrix(frame: Any, medians: dict) -> Any:
    import pandas as pd

    matrix = pd.DataFrame(index=frame.index)
    for feature in FEATURES:
        matrix[feature] = frame[feature].astype(float)
    for column in ("uncertainty_ppb", "aod", "aerosol_height_m"):
        matrix[column] = matrix[column].fillna(medians.get(column, 0.0))
    matrix["temporal_z"] = matrix["temporal_z"].fillna(0.0)
    return matrix[FEATURES].replace([np.inf, -np.inf], 0.0)


def _score_quantiles(scores: np.ndarray) -> dict:
    quantiles = [0, 0.5, 1, 5, 25, 50, 75, 95, 99, 99.5, 100]
    return {f"q{q:g}": round(float(np.percentile(scores, q)), 5) for q in quantiles}


def next_version() -> str:
    """Next patch version after the highest registered version of this model."""
    conn = connect()
    versions = [r["version"] for r in rows(conn, "SELECT version FROM model_registry WHERE name=?", (MODEL_NAME,))]
    conn.close()
    parsed = []
    for v in versions:
        try:
            parsed.append(tuple(int(x) for x in v.lstrip("v").split(".")))
        except ValueError:
            continue
    major, minor, patch = max(parsed) if parsed else (1, 0, -1)
    return f"v{major}.{minor}.{patch + 1}"


def activate_model(model_id: int) -> dict:
    conn = connect()
    found = one(conn, "SELECT id, name, version, artifact_path FROM model_registry WHERE id=? AND pipeline=?", (model_id, PIPELINE))
    if not found or not Path(found["artifact_path"]).exists():
        conn.close()
        raise ValueError("Unknown model or missing artifact.")
    conn.execute("UPDATE model_registry SET active=0 WHERE pipeline=?", (PIPELINE,))
    conn.execute("UPDATE model_registry SET active=1 WHERE id=?", (model_id,))
    conn.commit()
    conn.close()
    return {"activated": found["id"], "name": found["name"], "version": found["version"]}


def _training_fingerprint(frame: Any) -> str:
    import hashlib

    digest = hashlib.sha256()
    for key, period, value in frame[["grid_cell", "period", "xch4_ppb"]].sort_values(["grid_cell", "period"]).itertuples(index=False):
        digest.update(f"{key}|{period}|{value:.4f}".encode())
    return digest.hexdigest()


def train_model(version: str | None = None, activate: bool = False) -> dict:
    """Controlled retraining on the historical archive only (Pipeline A).

    A new version is always written; an existing version is never overwritten,
    and the new model becomes active only when ``activate`` is true.
    """
    import joblib
    import pandas as pd
    from sklearn.ensemble import IsolationForest
    from sklearn.preprocessing import RobustScaler

    version = version or next_version()
    conn = connect()
    exists = one(conn, "SELECT id FROM model_registry WHERE name=? AND version=?", (MODEL_NAME, version))
    conn.close()
    if exists:
        raise RuntimeError(f"{MODEL_NAME} {version} already exists; choose a new version (versions are immutable).")
    MODEL_VERSION = version  # noqa: N806  (local override keeps the body below unchanged)
    history = _load_history()
    if history.empty:
        raise RuntimeError("No real Sentinel-5P observations are stored. Run the S5P sync first.")
    train, info = _training_frame(history)
    if len(train) < 500 or train["grid_cell"].nunique() < 50:
        raise RuntimeError("Not enough real Sentinel-5P observations to fit a stable model.")
    medians = {
        "uncertainty_ppb": float(train["uncertainty_ppb"].median()),
        "aod": float(train["aod"].median()),
        "aerosol_height_m": float(train["aerosol_height_m"].median()),
    }
    train_matrix = _aligned_matrix(train, medians)
    # Test features are computed from the same cell history using only prior
    # months; no 2025 value is used to build a 2024 feature.
    featured = _engineer_features(history)
    test = featured[(featured["date"] >= pd.Timestamp(TEST_START)) & (featured["date"] <= pd.Timestamp(TEST_END))]
    test = test.dropna(subset=["xch4_ppb"])
    test = test[(test["xch4_ppb"] >= 1500) & (test["xch4_ppb"] <= 2500)]
    test = test.drop_duplicates(subset=["grid_cell", "period"])
    test_matrix = _aligned_matrix(test, medians)
    if test_matrix.empty:
        raise RuntimeError("No 2025 Sentinel-5P observations are available for the time-based test split.")

    scaler = RobustScaler()
    train_scaled = scaler.fit_transform(train_matrix)
    model = IsolationForest(
        n_estimators=250,
        max_samples=8192,
        contamination="auto",
        random_state=42,
        n_jobs=-1,
    )
    model.fit(train_scaled)
    train_scores = model.decision_function(train_scaled)
    test_scores = model.decision_function(scaler.transform(test_matrix))
    thresholds = {f"q{q:g}": float(np.percentile(train_scores, q)) for q in (0.5, 1, 5)}
    test_anomaly_rates = {
        name: round(float((test_scores <= threshold).mean() * 100), 4)
        for name, threshold in thresholds.items()
    }
    # Two-sample distribution comparison without labels. This measures whether
    # the 2025 feature distribution drifted from 2024; it is not an accuracy.
    grid = np.linspace(min(train_scores.min(), test_scores.min()), max(train_scores.max(), test_scores.max()), 400)
    train_cdf = np.searchsorted(np.sort(train_scores), grid, side="right") / len(train_scores)
    test_cdf = np.searchsorted(np.sort(test_scores), grid, side="right") / len(test_scores)
    ks = float(np.max(np.abs(train_cdf - test_cdf)))

    sample = test_matrix.sample(n=min(2000, len(test_matrix)), random_state=7) if len(test_matrix) > 2000 else test_matrix
    baseline_scores = model.decision_function(scaler.transform(sample))
    sensitivity = {}
    rng = np.random.default_rng(7)
    for feature in FEATURES:
        shuffled = sample.copy()
        shuffled[feature] = rng.permutation(shuffled[feature].to_numpy())
        delta = np.abs(model.decision_function(scaler.transform(shuffled)) - baseline_scores).mean()
        sensitivity[feature] = round(float(delta), 5)

    monthly = []
    if len(test):
        test_scores_series = pd.Series(test_scores, index=test.index)
        for period, group in test.assign(score=test_scores_series).groupby("period"):
            monthly.append({
                "period": str(period),
                "observations": int(len(group)),
                "mean_score": round(float(group["score"].mean()), 5),
                "anomalies_q1": int((group["score"] <= thresholds["q1"]).sum()),
            })
    metrics = {
        "evaluation_kind": "Unsupervised score distribution; no labelled leak data were available, so no accuracy, precision or recall is reported.",
        "train_rows": int(len(train_matrix)),
        "test_rows": int(len(test_matrix)),
        "train_cells": int(train["grid_cell"].nunique()),
        "test_cells": int(test["grid_cell"].nunique()),
        "train_score_quantiles": _score_quantiles(train_scores),
        "test_score_quantiles": _score_quantiles(test_scores) if len(test_scores) else None,
        "train_thresholds": thresholds,
        "test_anomaly_rate_pct_at_train_threshold": test_anomaly_rates,
        "ks_distance_train_vs_test": round(ks, 4),
        "monthly_test": monthly,
        "permutation_score_sensitivity": sensitivity,
        "score_sign_convention": "Lower Isolation Forest decision_function values are more anomalous.",
    }
    params = {"n_estimators": 250, "max_samples": 8192, "contamination": "auto", "random_state": 42,
              "scaler": "RobustScaler", "features": FEATURES}
    limitations = (
        "Unsupervised statistical anomaly detection on monthly 0.25° TROPOMI XCH4 composites. "
        "No labelled leak dataset exists in this build, so scores are not leak probabilities and no accuracy is claimed. "
        "Atmospheric methane anomalies can come from wetlands, agriculture, waste and industrial sources; "
        "they cannot identify a specific buried pipeline."
    )
    metadata = {
        "name": MODEL_NAME,
        "version": MODEL_VERSION,
        "pipeline": PIPELINE,
        "algorithm": "IsolationForest",
        "training_dataset": S5P_DATASET,
        "training_period": [TRAIN_START, TRAIN_END],
        "test_period": [TEST_START, TEST_END],
        "created_at": now_ist(),
        "n_train": int(len(train_matrix)),
        "n_test": int(len(test_matrix)),
        "train_cells": int(train["grid_cell"].nunique()),
        "test_cells": int(test["grid_cell"].nunique()),
        "features": FEATURES,
        "parameters": params,
        "metrics": metrics,
        "score_distribution": _score_quantiles(train_scores),
        "preprocessing": info,
        "medians": medians,
        "limitations": limitations,
        "training_fingerprint_sha256": _training_fingerprint(train),
        "data_source": "external_observation (historical archive, Pipeline A); live tables are never read",
    }
    artifact = {
        "model": model,
        "scaler": scaler,
        "features": FEATURES,
        "medians": medians,
        "train_score_quantiles": {f"q{q:g}": float(np.percentile(train_scores, q)) for q in (0.5, 1, 5, 50, 95, 99)},
        "train_scores_sorted": np.sort(train_scores).astype(float),
        "metadata": metadata,
    }
    artifact_path = MODEL_DIR / f"{MODEL_NAME}_{MODEL_VERSION}.joblib"
    joblib.dump(artifact, artifact_path)
    metadata_path = MODEL_DIR / f"{MODEL_NAME}_{MODEL_VERSION}.json"
    metadata_path.write_text(json.dumps(metadata, indent=2), encoding="utf-8")

    conn = connect()
    if activate:
        conn.execute("UPDATE model_registry SET active=0 WHERE pipeline=?", (PIPELINE,))
    cursor = conn.execute(
        """INSERT INTO model_registry (name,version,pipeline,algorithm,training_dataset,training_start,
             training_end,test_start,test_end,n_train,n_test,feature_json,params_json,metrics_json,
             score_distribution_json,limitations,artifact_path,created_at,active)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (MODEL_NAME, MODEL_VERSION, PIPELINE, "IsolationForest", S5P_DATASET, TRAIN_START, TRAIN_END,
         TEST_START, TEST_END, len(train_matrix), len(test_matrix), json.dumps(FEATURES), json.dumps(params),
         json.dumps(metrics), json.dumps(_score_quantiles(train_scores)), limitations, str(artifact_path), now_ist(),
         1 if activate else 0),
    )
    model_id = int(cursor.lastrowid)
    conn.commit()
    conn.close()
    return {
        "model_id": model_id,
        "model": MODEL_NAME,
        "version": MODEL_VERSION,
        "active": bool(activate),
        "artifact_path": str(artifact_path),
        "metadata_path": str(metadata_path),
        "preprocessing": info,
        "metrics": metrics,
        "note": limitations,
    }


def _active_model() -> dict | None:
    conn = connect()
    found = one(conn, "SELECT * FROM model_registry WHERE pipeline=? AND active=1 ORDER BY created_at DESC LIMIT 1", (PIPELINE,))
    conn.close()
    return found


def _load_artifact() -> tuple[dict, dict] | None:
    import joblib

    registry = _active_model()
    if not registry:
        return None
    path = Path(registry["artifact_path"])
    if not path.exists():
        return None
    return registry, joblib.load(path)


def _state_polygon(state: str):
    from shapely.geometry import shape
    from shapely.prepared import prep

    with GEO_PATH.open("r", encoding="utf-8") as fh:
        features = json.load(fh)["features"]
    match = next((f for f in features if f["properties"].get("state") == state), None)
    return prep(shape(match["geometry"])) if match else None


def _select_area(history: Any, state: str | None, lat: float | None, lon: float | None,
                 aoi_geometry: dict | None = None) -> tuple[Any, str]:
    """Return observations for the selected area and a human-readable note."""
    from shapely.geometry import Point, shape
    import shapely

    if aoi_geometry is not None:
        geometry = shape(aoi_geometry) if isinstance(aoi_geometry, dict) else aoi_geometry
        cells = history[["grid_cell", "lat", "lon"]].drop_duplicates("grid_cell")
        if cells.empty:
            return history.iloc[0:0].copy(), "The selected AOI has no satellite grid cell."
        inside = shapely.intersects_xy(
            geometry, cells["lon"].to_numpy(dtype=float), cells["lat"].to_numpy(dtype=float)
        )
        subset = history[history["grid_cell"].isin(set(cells.loc[inside, "grid_cell"]))]
        return subset, "Satellite grid cells intersecting the selected AOI polygon."
    if lat is not None and lon is not None:
        subset = history.copy()
        subset["distance_km"] = subset.apply(lambda r: _haversine_km(lat, lon, r["lat"], r["lon"]), axis=1)
        subset = subset[subset["distance_km"] <= 60]
        if subset.empty:
            nearest = history.copy()
            nearest["distance_km"] = nearest.apply(lambda r: _haversine_km(lat, lon, r["lat"], r["lon"]), axis=1)
            closest = nearest.nsmallest(1, "distance_km")
            if not closest.empty and closest["distance_km"].iloc[0] <= 150:
                subset = nearest[nearest["grid_cell"].isin(closest["grid_cell"])]
                return subset, f"Nearest satellite grid cell approximately {closest['distance_km'].iloc[0]:.0f} km from the selected point; no cell lies within 60 km."
        return subset, "Satellite grid cells within 60 km of the selected point."
    if state:
        polygon = _state_polygon(state)
        if polygon is not None:
            cells = history[["grid_cell", "lat", "lon"]].drop_duplicates("grid_cell")
            inside = cells[cells.apply(lambda r: polygon.contains(Point(r["lon"], r["lat"])), axis=1)]
            subset = history[history["grid_cell"].isin(set(inside["grid_cell"]))]
            return subset, f"Satellite grid cells inside the {state} boundary."
    return history.iloc[0:0].copy(), "No supported area."


def _percentiles(scores: np.ndarray, train_sorted: np.ndarray) -> np.ndarray:
    if len(train_sorted) == 0:
        return np.full(len(scores), 50.0)
    idx = np.searchsorted(train_sorted, scores, side="right")
    return np.clip(idx / len(train_sorted) * 100.0, 0.0, 100.0)


def _carbon_mapper_corroboration(lat: float, lon: float, observed_at: str) -> list[dict]:
    observed = datetime.fromisoformat(observed_at[:10])
    start = (observed - timedelta(days=30)).date().isoformat()
    end = (observed + timedelta(days=30)).date().isoformat()
    conn = connect()
    candidates = rows(conn, """
        SELECT external_id, observation_date, lat, lon, value, unit, quality
        FROM external_observation
        WHERE source_code='carbon_mapper' AND observation_date BETWEEN ? AND ?
          AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
    """, (start, end, lat - 1.0, lat + 1.0, lon - 1.0, lon + 1.0))
    conn.close()
    found = []
    for item in candidates:
        if _haversine_km(lat, lon, item["lat"], item["lon"]) <= 50:
            found.append(item)
    return found


def infer_for_area(period_start: str, period_end: str, state: str | None = None,
                   lat: float | None = None, lon: float | None = None,
                   infra_code: str | None = None, gas_code: str | None = None,
                   aoi_geometry: dict | None = None) -> dict:
    import pandas as pd

    if gas_code not in (None, "methane") or infra_code in {"lpg", "industrial"}:
        return {"available": False, "reason": "The integrated satellite dataset measures methane only; it is not applicable to this gas or infrastructure category."}
    loaded = _load_artifact()
    if not loaded:
        return {"available": False, "reason": "No trained satellite methane model is registered. Run the model training step first."}
    registry, artifact = loaded
    history = _load_history()
    if history.empty:
        return {"available": False, "reason": "No real Sentinel-5P observations are stored in this database."}
    selected, area_note = _select_area(history, state, lat, lon, aoi_geometry)
    if selected.empty:
        return {"available": False, "reason": "No Sentinel-5P grid cell overlaps the selected area in the stored data.",
                "area_note": area_note}
    featured = _engineer_features(history)
    featured = featured[featured["grid_cell"].isin(set(selected["grid_cell"]))]
    featured = featured[(featured["date"] >= pd.Timestamp(period_start)) & (featured["date"] <= pd.Timestamp(period_end))]
    featured = featured.dropna(subset=["xch4_ppb"])
    featured = featured[(featured["xch4_ppb"] >= 1500) & (featured["xch4_ppb"] <= 2500)]
    featured = featured.drop_duplicates(subset=["grid_cell", "period"])
    if featured.empty:
        return {"available": False, "reason": "No Sentinel-5P observation falls inside the investigation period.",
                "area_note": area_note}
    medians = artifact["medians"]
    matrix = _aligned_matrix(featured, medians)
    scaled = artifact["scaler"].transform(matrix)
    scores = artifact["model"].decision_function(scaled)
    percentiles = _percentiles(scores, artifact["train_scores_sorted"])
    featured = featured.copy()
    featured["score"] = scores
    featured["percentile"] = percentiles
    positive = featured["spatial_deviation_ppb"] > 0
    featured["band"] = np.select(
        [
            (percentiles <= ELEVATED_PERCENTILE) & positive,
            (percentiles <= POTENTIAL_PERCENTILE) & positive,
            percentiles <= POTENTIAL_PERCENTILE,
        ],
        [
            "Elevated positive anomaly",
            "Positive anomaly below elevated band",
            "Statistical low outlier (negative deviation; not an emission signal)",
        ],
        default="No significant anomaly detected",
    )
    return {
        "available": True,
        "model": {
            "registry": registry,
            "name": registry["name"],
            "version": registry["version"],
            "algorithm": registry["algorithm"],
            "training_period": [registry["training_start"], registry["training_end"]],
            "test_period": [registry["test_start"], registry["test_end"]],
            "n_train": registry["n_train"],
            "n_test": registry["n_test"],
            "features": artifact["features"],
            "metrics": json.loads(registry["metrics_json"] or "{}"),
            "limitations": registry["limitations"],
        },
        "area_note": area_note,
        "observations": featured,
        "period": [period_start, period_end],
    }


def build_investigation_evidence(inference: dict, infra_code: str, infra_name: str,
                                 gas_code: str, gas_name: str, state: str | None, ga_id: str | None,
                                 location_label: str) -> dict:
    """Turn scored rows into bounded observation rows and anomaly findings."""
    if not inference.get("available"):
        return {"observations": [], "findings": [], "summary": None, "status": "insufficient_evidence",
                "note": inference.get("reason") or "No real satellite evidence is available."}
    frame = inference["observations"]
    model = inference["model"]
    top = frame.sort_values("percentile").head(80).copy()
    all_flagged = frame[(frame["percentile"] <= POTENTIAL_PERCENTILE) & (frame["spatial_deviation_ppb"] > 0)]
    # Findings are the 8 most anomalous flagged observations; the total is kept so the UI can say so.
    anomalies = all_flagged.sort_values("percentile").head(8)
    observations = []
    for _, row in top.iterrows():
        observations.append({
            "source_code": "satellite_methane",
            "source_name": "Sentinel-5P TROPOMI (Google Earth Engine)",
            "gas_code": "methane",
            "gas_name": "Methane",
            "label": f"Sentinel-5P monthly XCH4 anomaly score · {row['period']}",
            "observed_at": str(row["observation_date"]),
            "value": round(float(row["xch4_ppb"]), 3),
            "baseline": round(float(row["prev_mean_3"]), 3) if not pd_isna(row["prev_mean_3"]) else None,
            "threshold": None,
            "unit": "ppb",
            "data_quality": f"QA flag {row['quality_flag']}; uncertainty {row['uncertainty_ppb'] if not pd_isna(row['uncertainty_ppb']) else 'n/a'} ppb; 0.25° monthly composite",
            "is_demo": 0,
            "series": [],
            "lat": float(row["lat"]),
            "lon": float(row["lon"]),
            "score": float(row["score"]),
            "percentile": float(row["percentile"]),
            "band": str(row["band"]),
            "external_observation_id": int(row["observation_id"]) if not pd_isna(row["observation_id"]) else None,
            "features": {
                feature: (None if pd_isna(row[feature]) else round(float(row[feature]), 6))
                for feature in FEATURES
            },
        })
    findings = []
    for _, row in anomalies.iterrows():
        corroboration = _carbon_mapper_corroboration(float(row["lat"]), float(row["lon"]), str(row["observation_date"])) if infra_code in {"natural_gas", "biogas", "landfill", "sewer"} else []
        confidence = "High" if corroboration else ("Moderate" if row["quality_flag"] == "good" else "Low")
        basis = (
            "An independent Carbon Mapper plume was detected within 50 km and 30 days; this raises confidence in an atmospheric methane anomaly, not in an underground source."
            if corroboration else
            "Unsupervised statistical score on Sentinel-5P features; no independent plume detection within 50 km and 30 days."
        )
        risk_level = "High" if row["percentile"] <= ELEVATED_PERCENTILE else "Moderate"
        limitations = (
            "Atmospheric column methane at 0.25° monthly resolution. Wetlands, agriculture, waste and industrial methane sources are not separated. "
            "The model has no labelled leak data and this score is not a leak probability. Field verification is required before any safety conclusion."
        )
        evidence = {
            "observed_value": round(float(row["xch4_ppb"]), 3),
            "baseline_value": round(float(row["prev_mean_3"]), 3) if not pd_isna(row["prev_mean_3"]) else None,
            "unit": "ppb",
            "model_name": model["name"],
            "model_version": model["version"],
            "model_algorithm": model["algorithm"],
            "training_period": (
                " to ".join(str(x) for x in model["training_period"])
                if isinstance(model["training_period"], (list, tuple)) else str(model["training_period"])
            ),
            "anomaly_score": round(float(row["score"]), 6),
            "anomaly_percentile": round(float(row["percentile"]), 3),
            "classification": str(row["band"]),
            "direction": "positive enhancement relative to the monthly spatial median",
            "temporal_z": None if pd_isna(row["temporal_z"]) else round(float(row["temporal_z"]), 3),
            "spatial_deviation_ppb": round(float(row["spatial_deviation_ppb"]), 3),
            "uncertainty_ppb": None if pd_isna(row["uncertainty_ppb"]) else round(float(row["uncertainty_ppb"]), 3),
            "aerosol_optical_depth": None if pd_isna(row["aod"]) else round(float(row["aod"]), 4),
            "aerosol_height_m": None if pd_isna(row["aerosol_height_m"]) else round(float(row["aerosol_height_m"]), 2),
            "quality_flag": row["quality_flag"],
            "spatial_resolution": "0.25° sampling grid; native TROPOMI footprint",
            "dataset": S5P_DATASET,
            "provider": "Google Earth Engine",
            "carbon_mapper_corroboration": corroboration[:3],
            "leak_probability": None,
            "interpretation": "Statistical atmospheric methane anomaly, not a confirmed leak.",
        }
        findings.append({
            "finding_ref": f"ML-{len(findings) + 1:03d}",
            "infrastructure_code": infra_code,
            "infrastructure_name": infra_name,
            "gas_code": "methane",
            "gas_name": gas_name,
            "state": state,
            "ga_id": ga_id,
            "location_label": f"{location_label} · satellite cell {row['lat']:.3f}, {row['lon']:.3f}",
            "lat": float(row["lat"]),
            "lon": float(row["lon"]),
            "observed_at": str(row["observation_date"]),
            "detection_method": "Isolation Forest anomaly score on Sentinel-5P monthly XCH4 features (unsupervised; no leak labels)",
            "source_code": "satellite_methane",
            "source_name": "Sentinel-5P TROPOMI via Google Earth Engine",
            "observed_value": round(float(row["xch4_ppb"]), 3),
            "baseline_value": round(float(row["prev_mean_3"]), 3) if not pd_isna(row["prev_mean_3"]) else None,
            "threshold_value": None,
            "unit": "ppb",
            "data_quality": f"QA {row['quality_flag']}; uncertainty {row['uncertainty_ppb'] if not pd_isna(row['uncertainty_ppb']) else 'n/a'} ppb",
            "confidence_level": confidence,
            "confidence_basis": basis,
            "risk_level": risk_level,
            "risk_basis": f"{row['band']}; score percentile {row['percentile']:.2f}% relative to the 2024 training distribution. Not a leak probability.",
            "limitations": limitations,
            "evidence": evidence,
            "is_demo": 0,
        })
    if findings:
        headline = f"{len(findings)} positive atmospheric methane anomaly finding(s) from real Sentinel-5P data. They require investigation and are not confirmed leaks."
        status = "completed"
    else:
        headline = (
            "Real Sentinel-5P observations were analysed; no positive methane enhancement fell below the "
            "5th-percentile anomaly threshold in this window. Negative statistical outliers are not treated as "
            "emission findings."
        )
        status = "no_significant_anomaly"
    summary = {
        "finding_count": len(findings),
        "flagged_observations_total": int(len(all_flagged)),
        "finding_cap": 8,
        "observation_count": len(observations),
        "risk_counts": {level: sum(1 for f in findings if f["risk_level"] == level) for level in ("Low", "Moderate", "High", "Critical")},
        "max_risk": max((f["risk_level"] for f in findings), key=lambda r: {"Low": 0, "Moderate": 1, "High": 2, "Critical": 3}[r], default=None),
        "headline": headline,
        "mode_note": (
            "Real Sentinel-5P monthly methane composites analysed with an unsupervised Isolation Forest. "
            "Scores are statistical anomalies, not leak probabilities. Only low-score cells with a positive spatial "
            "enhancement become findings; negative outliers are retained as observations. No synthetic rows were used."
        ),
        "model": {
            "name": model["name"],
            "version": model["version"],
            "algorithm": model["algorithm"],
            "training_period": model["training_period"],
            "test_period": model["test_period"],
            "n_train": model["n_train"],
            "n_test": model["n_test"],
            "features": model["features"],
            "labels": "No labelled leak dataset is available; the pipeline is unsupervised.",
        },
        "coverage": {
            "cells_in_area": int(frame["grid_cell"].nunique()),
            "months_in_period": int(frame["period"].nunique()),
            "scored_observations": int(len(frame)),
            "returned_observations": len(observations),
            "period": inference["period"],
            "area_note": inference["area_note"],
        },
        "thresholds": {"elevated_percentile": ELEVATED_PERCENTILE, "potential_percentile": POTENTIAL_PERCENTILE},
    }
    return {"observations": observations, "findings": findings, "summary": summary, "status": status,
            "note": inference["area_note"]}


def pd_isna(value: Any) -> bool:
    try:
        return bool(np.isnan(value))
    except (TypeError, ValueError):
        return value is None
