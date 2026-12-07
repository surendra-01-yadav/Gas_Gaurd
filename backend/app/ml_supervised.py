"""Supervised methane-plume classifier (primary ML model).

Task: METHANE PLUME DETECTED / NO VERIFIED PLUME DETECTED for a Sentinel-5P
27.75 km grid cell over a 30-day (training: calendar-month) composite.
Labels come from ml_labels (Carbon Mapper + NASA EMIT). This is NOT a
pipeline-leak classifier; see docs/SUPERVISED_ML.md.

Candidates: XGBoost and Random Forest, trained on the same features, the same
temporal split and the same spatial-block cross-validation. Selection uses
validation + spatial CV only; the independent test set is read once, after
selection. The Isolation Forest v1.0.0 stays registered as a supplementary
unsupervised detector and is never modified here.
"""
from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path
from typing import Any

import numpy as np

from .db import connect, one, rows
from .providers import now_ist

ROOT = Path(__file__).resolve().parents[1]
MODEL_DIR = ROOT / "data/models"
DATASET_DIR = ROOT / "data/processed/supervised"
DATASET_DIR.mkdir(parents=True, exist_ok=True)
ERA5_CACHE = DATASET_DIR / "era5_land_cell_month.csv"
PIPELINE = "satellite_methane_supervised"
ERA5_COLLECTION = "ECMWF/ERA5_LAND/DAILY_AGGR"
ERA5_BANDS = {"u_component_of_wind_10m": "wind_u_ms", "v_component_of_wind_10m": "wind_v_ms",
              "temperature_2m": "temperature_2m_k", "surface_pressure": "surface_pressure_pa",
              "total_precipitation_sum": "precipitation_m"}
NEIGHBOUR_RADIUS_DEG = 0.40  # 8-neighbourhood on the 0.2493 deg sampling grid
BLOCK_DEG = 2.0
SPLIT = {"train": ("2024-01", "2025-03"), "validation": ("2025-04", "2025-06"), "test": ("2025-07", "2025-12")}
LABEL_NAMES = {1: "METHANE PLUME DETECTED", 0: "NO VERIFIED PLUME DETECTED"}

# Only features that are also computed for every live observation. No lat/lon,
# no calendar month and no observation date: those would let the model learn
# where and when airborne/space imagers were tasked rather than methane physics.
CANDIDATE_FEATURES = [
    "xch4_ppb",               # 30-day median XCH4
    "uncertainty_ppb",        # retrieval uncertainty (observation quality)
    "aod",                    # aerosol optical depth (quality / interference)
    "aerosol_height_m",
    "quality_limited",        # 1 when uncertainty > 20 ppb or AOD > 0.3
    "spatial_deviation_ppb",  # vs India-wide window median (background)
    "local_enhancement_ppb",  # vs mean of neighbouring cells (neighbourhood statistic)
    "neighbour_std_ppb",
    "neighbour_count",
    "temporal_z",             # vs previous 3 windows (temporal variation)
    "temporal_delta_ppb",
    "wind_speed_ms",          # ERA5-Land, window mean of daily means (vector mean)
    "wind_u_ms",
    "wind_v_ms",
    "temperature_2m_k",
    "surface_pressure_pa",
    "precipitation_m",
]
# Excluded after the data audit of v2.0.0 (reasons are physical / design reasons, not test-set scores).
EXCLUDED_FEATURES = {
    "aerosol_height_m": "Near-constant retrieval a-priori value in the S5P CH4 product (median 3000.2 m, std 4.2 m); "
                        "v2.0.0 split on sub-metre noise in it.",
    "surface_pressure_pa": "Terrain-elevation proxy, i.e. a location proxy. Location is deliberately excluded because "
                           "Tanager positives come from targeted acquisitions (mostly Gujarat oil & gas and city landfills).",
}
FEATURES = [f for f in CANDIDATE_FEATURES if f not in EXCLUDED_FEATURES]
FEATURE_DEFINITIONS = {
    "xch4_ppb": "Sentinel-5P OFFL L3 XCH4 bias-corrected, median of the window composite, 27.75 km sample (ppb)",
    "uncertainty_ppb": "Median retrieval uncertainty (ppb)",
    "aod": "Median aerosol optical depth from the S5P CH4 product",
    "aerosol_height_m": "Median aerosol height (m)",
    "quality_limited": "1 if uncertainty > 20 ppb or AOD > 0.3 (historical: product quality flag), else 0",
    "spatial_deviation_ppb": "xch4 minus India-wide median of the same window",
    "local_enhancement_ppb": f"xch4 minus mean of valid cells within {NEIGHBOUR_RADIUS_DEG} deg in the same window",
    "neighbour_std_ppb": "Standard deviation of those neighbouring cells",
    "neighbour_count": "Number of valid neighbouring cells (0-8)",
    "temporal_z": "(xch4 - mean of previous 3 windows) / std of previous 3 windows",
    "temporal_delta_ppb": "xch4 minus mean of previous 3 windows",
    "wind_speed_ms": "ERA5-Land 10 m wind speed of the window-mean (u, v) vector (m/s)",
    "wind_u_ms": "ERA5-Land 10 m eastward wind, window mean of daily means (m/s)",
    "wind_v_ms": "ERA5-Land 10 m northward wind, window mean of daily means (m/s)",
    "temperature_2m_k": "ERA5-Land 2 m temperature, window mean (K)",
    "surface_pressure_pa": "ERA5-Land surface pressure, window mean (Pa)",
    "precipitation_m": "ERA5-Land daily total precipitation, window mean (m/day)",
}


# ---------------------------------------------------------------------------
# Feature engineering shared by training and live inference
# ---------------------------------------------------------------------------

def neighbour_features(frame: Any, period_col: str = "period") -> Any:
    """Local-neighbourhood statistics per window (same definition for training and live)."""
    from scipy.spatial import cKDTree

    # Vectorised (2026-12-08): all neighbour pairs within the radius at once, then bincount sums. Identical to the former
    # per-cell loop (max difference 7e-13 ppb on the 72k-row archive; tests/test_perf_equivalence.py) and ~19x faster.
    frame = frame.copy()
    n = len(frame)
    mean, std, cnt = np.full(n, np.nan), np.full(n, np.nan), np.zeros(n)
    lat_lon = frame[["lat", "lon"]].to_numpy(float)
    xch4 = frame["xch4_ppb"].to_numpy(float)
    for _, idx in frame.groupby(period_col).indices.items():
        pts, vals, m = lat_lon[idx], xch4[idx], len(idx)
        pairs = cKDTree(pts).query_pairs(NEIGHBOUR_RADIUS_DEG, output_type="ndarray")
        a = np.concatenate([pairs[:, 0], pairs[:, 1]])
        b = np.concatenate([pairs[:, 1], pairs[:, 0]])
        ok = np.isfinite(vals[b])  # a neighbour without a value does not count
        a, b = a[ok], b[ok]
        c = np.bincount(a, minlength=m).astype(float)
        mu = np.divide(np.bincount(a, weights=vals[b], minlength=m), c, out=np.full(m, np.nan), where=c > 0)
        dev2 = np.bincount(a, weights=(vals[b] - mu[a]) ** 2, minlength=m)
        sd = np.where(c >= 2, np.sqrt(np.divide(dev2, c, out=np.zeros(m), where=c > 0)), np.nan)  # population std, as np.std
        mean[idx], std[idx], cnt[idx] = mu, sd, c
    frame["nbr_mean"], frame["neighbour_std_ppb"], frame["neighbour_count"] = mean, std, cnt
    frame["local_enhancement_ppb"] = frame["xch4_ppb"] - frame["nbr_mean"]
    return frame


def finish_features(frame: Any) -> Any:
    frame = frame.copy()
    frame["temporal_delta_ppb"] = frame["xch4_ppb"] - frame["prev_mean_3"]
    if {"wind_u_ms", "wind_v_ms"} <= set(frame.columns):
        frame["wind_speed_ms"] = np.hypot(frame["wind_u_ms"].astype(float), frame["wind_v_ms"].astype(float))
    for f in CANDIDATE_FEATURES:
        if f not in frame.columns:
            frame[f] = np.nan
        frame[f] = frame[f].astype(float).replace([np.inf, -np.inf], np.nan)
    return frame


def era5_sample(points: list[tuple[float, float]], start: str, end: str) -> list[dict]:
    """ERA5-Land daily aggregates averaged over [start, end) at the given (lat, lon) points via Earth Engine."""
    from .live_providers import _ee

    ee = _ee()
    col = ee.ImageCollection(ERA5_COLLECTION).filterDate(start, end).select(list(ERA5_BANDS))
    n = col.size().getInfo()
    if not n:
        return [dict.fromkeys(ERA5_BANDS.values()) | {"era5_days": 0} for _ in points]
    img = col.mean().rename(list(ERA5_BANDS.values()))
    fc = ee.FeatureCollection([ee.Feature(ee.Geometry.Point([lon, lat]), {"i": i}) for i, (lat, lon) in enumerate(points)])
    out = img.reduceRegions(collection=fc, reducer=ee.Reducer.first(), scale=11132, tileScale=4).getInfo()["features"]
    res = [dict.fromkeys(ERA5_BANDS.values()) | {"era5_days": int(n)} for _ in points]
    for f in out:
        p = f["properties"]
        res[int(p["i"])].update({k: p.get(k) for k in ERA5_BANDS.values()})
    return res


def _era5_for_cell_months(cells: Any) -> Any:
    """ERA5-Land monthly means for labelled cell-months, cached on disk (provenance: GEE ERA5-Land DAILY_AGGR)."""
    import pandas as pd

    cached = pd.read_csv(ERA5_CACHE) if ERA5_CACHE.exists() else pd.DataFrame(columns=["grid_cell", "period"])
    have = set(zip(cached["grid_cell"], cached["period"]))
    todo = cells[[(g, p) not in have for g, p in zip(cells["grid_cell"], cells["period"])]]
    new = []
    for period, sub in todo.groupby("period"):
        start = pd.Timestamp(f"{period}-01")
        end = start + pd.offsets.MonthBegin(1)
        pts = list(zip(sub["lat"].astype(float), sub["lon"].astype(float)))
        for k in range(0, len(pts), 2500):
            vals = era5_sample(pts[k:k + 2500], start.strftime("%Y-%m-%d"), end.strftime("%Y-%m-%d"))
            for (g, v) in zip(sub["grid_cell"].iloc[k:k + 2500], vals):
                new.append({"grid_cell": g, "period": period, **v})
    if new:
        cached = pd.concat([cached, pd.DataFrame(new)], ignore_index=True)
        cached.to_csv(ERA5_CACHE, index=False)
    return cached


LABEL_POLICIES = {
    "v2_original": "Positive = verified plume in cell-month; negative = EMIT scene, no plume (v2.0.x definition).",
    "matched_coverage": "As v2_original, but positives must also lie in an EMIT-observed cell-month, so both classes come "
                        "from the same observing population (removes Tanager-only targeted positives).",
    "pure_negatives": "As v2_original, but a no-plume cell-month is set to UNCERTAIN (excluded) when a verified plume was "
                      "seen in a neighbouring cell that month or in the same cell the month before/after.",
    "matched_pure": "matched_coverage + pure_negatives.",
    "strong_plumes": "pure_negatives, and positives only where the catalogued rate is >= 1000 kg/h; weaker or unrated "
                     "plume cells become UNCERTAIN (closer to what a 27.75 km TROPOMI composite could register).",
}


def load_dataset(version: str | None = None) -> Any:
    """Read a stored dataset snapshot (default: the one built by build_dataset) without re-querying providers."""
    import pandas as pd
    if version is None:
        files = sorted(DATASET_DIR.glob("plume-ds-*.provenance.json"), key=lambda p: p.stat().st_mtime)
        cands = [f for f in files if "surface_pressure_pa" in json.loads(f.read_text(encoding="utf-8")).get("feature_missing_fraction", {})]
        version = json.loads(cands[-1].read_text(encoding="utf-8"))["dataset_version"]
    return pd.read_csv(DATASET_DIR / f"{version}.csv")


def apply_label_policy(data: Any, policy: str) -> Any:
    """Return the rows that keep a binary label under `policy`; rows judged uncertain are dropped, never flipped."""
    from .ml_labels import plume_context
    if policy not in LABEL_POLICIES:
        raise ValueError(f"Unknown label policy {policy}")
    if policy == "v2_original":
        return data.copy()
    ctx = plume_context(data)
    d = data.copy()
    keep = np.ones(len(d), dtype=bool)
    if policy in ("matched_coverage", "matched_pure"):
        keep &= ~((d["label"] == 1) & ~d["emit_covered"].astype(bool)).to_numpy()
    if policy in ("pure_negatives", "matched_pure", "strong_plumes"):
        keep &= ~((d["label"] == 0).to_numpy() & (ctx["plume_nearby_same_month"].to_numpy() | ctx["plume_same_cell_adjacent_month"].to_numpy()))
    if policy == "strong_plumes":
        weak = (d["label"] == 1).to_numpy() & ~(ctx["max_emission_kg_h"].to_numpy() >= 1000)
        keep &= ~weak
    return d[keep].reset_index(drop=True)


def build_dataset() -> tuple[Any, dict]:
    """Labelled, featurised dataset from the historical archive (Pipeline A only)."""
    import pandas as pd

    from .ml_labels import build_labels
    from .ml_satellite import _engineer_features, _load_history

    history = _load_history()
    feats = _engineer_features(history)
    feats = feats[(feats["xch4_ppb"] >= 1500) & (feats["xch4_ppb"] <= 2500)]
    feats = neighbour_features(feats)
    labelled, prov = build_labels(feats)
    data = labelled.merge(feats.drop(columns=["lat", "lon"]), on=["grid_cell", "period"], how="left")
    era5 = _era5_for_cell_months(data[["grid_cell", "period", "lat", "lon"]])
    data = data.merge(era5, on=["grid_cell", "period"], how="left")
    data = finish_features(data)
    data["block"] = (np.floor(data["lat"] / BLOCK_DEG).astype(int).astype(str) + "_" +
                     np.floor(data["lon"] / BLOCK_DEG).astype(int).astype(str))
    data["split"] = "unused"
    for name, (a, b) in SPLIT.items():
        data.loc[(data["period"] >= a) & (data["period"] <= b), "split"] = name
    cols = ["grid_cell", "period", "lat", "lon", "block", "split", "label", "emit_only_label", "label_source", "emit_covered"] + CANDIDATE_FEATURES
    data = data[cols].sort_values(["period", "grid_cell"]).reset_index(drop=True)
    digest = hashlib.sha256(pd.util.hash_pandas_object(data[["grid_cell", "period", "label"] + CANDIDATE_FEATURES], index=False).values.tobytes()).hexdigest()
    prov.update({
        "dataset_version": f"plume-ds-{digest[:12]}",
        "dataset_sha256": digest,
        "features_source": "external_observation (Sentinel-5P archive, Pipeline A) + ERA5-Land DAILY_AGGR (Google Earth Engine)",
        "rows": int(len(data)),
        "split_counts": {s: {"rows": int((data["split"] == s).sum()), "positives": int(((data["split"] == s) & (data["label"] == 1)).sum())}
                         for s in SPLIT},
        "feature_missing_fraction": {f: round(float(data[f].isna().mean()), 4) for f in CANDIDATE_FEATURES},
        "synthetic_rows": 0,
    })
    path = DATASET_DIR / f"{prov['dataset_version']}.csv"
    if not path.exists():
        data.to_csv(path, index=False)
    (DATASET_DIR / f"{prov['dataset_version']}.provenance.json").write_text(json.dumps(prov, indent=2), encoding="utf-8")
    prov["file"] = str(path)
    return data, prov


# ---------------------------------------------------------------------------
# Training, evaluation, selection
# ---------------------------------------------------------------------------

PROMOTION_CRITERIA = {
    "description": "Declared before training. A candidate may be promoted only if, on VALIDATION and on spatial-block CV "
                   "(never the test set), ROC-AUC >= 0.65 and average precision >= 2x the positive prevalence.",
    "min_roc_auc": 0.65,
    "min_ap_lift": 2.0,
}
SELECTION_RULE = ("Primary: mean spatial-block CV average precision (generalisation to unseen regions); "
                  "secondary: validation average precision; ties within 0.005 go to fewer validation false positives at the "
                  "chosen threshold. The test set is evaluated only after selection.")
MODEL_NAMES = {"xgboost": "s5p_ch4_plume_xgb", "random_forest": "s5p_ch4_plume_rf"}


def _xgb(params: dict, pos_weight: float):
    from xgboost import XGBClassifier
    return XGBClassifier(n_estimators=params["n_estimators"], max_depth=params["max_depth"], learning_rate=params["learning_rate"],
                         subsample=0.8, colsample_bytree=0.8, min_child_weight=params["min_child_weight"], reg_lambda=1.0,
                         scale_pos_weight=pos_weight, eval_metric="aucpr", tree_method="hist", random_state=42, n_jobs=4)


def _rf(params: dict, pos_weight: float):
    from sklearn.ensemble import RandomForestClassifier
    return RandomForestClassifier(n_estimators=params["n_estimators"], max_depth=params["max_depth"],
                                  min_samples_leaf=params["min_samples_leaf"], max_features="sqrt",
                                  class_weight="balanced_subsample", random_state=42, n_jobs=4)


GRIDS = {
    "xgboost": [{"n_estimators": n, "max_depth": d, "learning_rate": lr, "min_child_weight": m}
                for n, lr in ((300, 0.03), (150, 0.06)) for d in (2, 3, 4) for m in (1, 5)],
    "random_forest": [{"n_estimators": 400, "max_depth": d, "min_samples_leaf": leaf} for d in (4, 6, 10, None) for leaf in (5, 20)],
}
BUILDERS = {"xgboost": _xgb, "random_forest": _rf}


def _matrix(frame: Any, algo: str, medians: dict):
    """XGBoost handles NaN natively; Random Forest gets TRAIN-split medians."""
    X = frame[FEATURES].astype(float).replace([np.inf, -np.inf], np.nan)
    return X if algo == "xgboost" else X.fillna(medians)


def _metrics(y, p, threshold: float) -> dict:
    from sklearn.metrics import (accuracy_score, average_precision_score, brier_score_loss, confusion_matrix, f1_score,
                                 precision_score, recall_score, roc_auc_score)
    y = np.asarray(y).astype(int)
    pred = (p >= threshold).astype(int)
    tn, fp, fn, tp = confusion_matrix(y, pred, labels=[0, 1]).ravel()
    both = len(set(y.tolist())) == 2
    return {
        "n": int(len(y)), "positives": int(y.sum()), "prevalence": round(float(y.mean()), 5), "threshold": round(float(threshold), 5),
        "accuracy": round(float(accuracy_score(y, pred)), 4),
        "precision": round(float(precision_score(y, pred, zero_division=0)), 4),
        "recall": round(float(recall_score(y, pred, zero_division=0)), 4),
        "f1": round(float(f1_score(y, pred, zero_division=0)), 4),
        "roc_auc": round(float(roc_auc_score(y, p)), 4) if both else None,
        "average_precision": round(float(average_precision_score(y, p)), 4) if both else None,
        "brier": round(float(brier_score_loss(y, p)), 5) if (np.min(p) >= 0 and np.max(p) <= 1) else None,
        "confusion_matrix": {"tn": int(tn), "fp": int(fp), "fn": int(fn), "tp": int(tp)},
        "false_positive_rate": round(float(fp / max(1, fp + tn)), 4),
    }


def _pr_curve(y, p, points: int = 25) -> list[dict]:
    from sklearn.metrics import precision_recall_curve
    prec, rec, thr = precision_recall_curve(y, p)
    idx = np.unique(np.linspace(0, len(thr) - 1, min(points, len(thr))).astype(int))
    return [{"threshold": round(float(thr[i]), 5), "precision": round(float(prec[i]), 4), "recall": round(float(rec[i]), 4)} for i in idx]


def _choose_threshold(y, p) -> float:
    """Maximise F1 on validation (calibrated probabilities)."""
    from sklearn.metrics import precision_recall_curve
    prec, rec, thr = precision_recall_curve(y, p)
    f1 = 2 * prec[:-1] * rec[:-1] / np.maximum(1e-9, prec[:-1] + rec[:-1])
    return float(thr[int(np.argmax(f1))]) if len(thr) else 0.5


def _spatial_cv(frame: Any, algo: str, params: dict, folds: int = 5) -> dict:
    from sklearn.metrics import average_precision_score, roc_auc_score
    from sklearn.model_selection import StratifiedGroupKFold
    y = frame["label"].to_numpy()
    aps, aucs, prevs = [], [], []
    for tr, te in StratifiedGroupKFold(n_splits=folds, shuffle=True, random_state=42).split(frame, y, frame["block"]):
        a, b = frame.iloc[tr], frame.iloc[te]
        med = a[FEATURES].median().to_dict()
        pw = float((a["label"] == 0).sum() / max(1, (a["label"] == 1).sum()))
        m = BUILDERS[algo](params, pw).fit(_matrix(a, algo, med), a["label"])
        p = m.predict_proba(_matrix(b, algo, med))[:, 1]
        if b["label"].nunique() == 2:
            aps.append(average_precision_score(b["label"], p))
            aucs.append(roc_auc_score(b["label"], p))
            prevs.append(float(b["label"].mean()))
    return {"folds": len(aps), "grouping": f"{BLOCK_DEG:g} deg lat/lon blocks (no block in both train and test fold)",
            "periods": "train + validation periods (2024-01 to 2025-06); test period never used",
            "average_precision_mean": round(float(np.mean(aps)), 4), "average_precision_std": round(float(np.std(aps)), 4),
            "roc_auc_mean": round(float(np.mean(aucs)), 4), "roc_auc_std": round(float(np.std(aucs)), 4),
            "prevalence_mean": round(float(np.mean(prevs)), 5),
            "ap_lift_mean": round(float(np.mean(aps) / max(1e-9, np.mean(prevs))), 3)}


def _feature_importance(model, X, y) -> list[dict]:
    from sklearn.inspection import permutation_importance
    r = permutation_importance(model, X, y, scoring="average_precision", n_repeats=10, random_state=42, n_jobs=1)
    native = getattr(model, "feature_importances_", np.zeros(len(FEATURES)))
    out = [{"feature": f, "permutation_ap_drop": round(float(r.importances_mean[i]), 5),
            "permutation_ap_drop_std": round(float(r.importances_std[i]), 5), "native_importance": round(float(native[i]), 5)}
           for i, f in enumerate(FEATURES)]
    return sorted(out, key=lambda d: -d["permutation_ap_drop"])


def _error_analysis(frame: Any, p, threshold: float) -> dict:
    f = frame.assign(prob=p, pred=(p >= threshold).astype(int))
    fp = f[(f["pred"] == 1) & (f["label"] == 0)]
    fn = f[(f["pred"] == 0) & (f["label"] == 1)]
    tp = f[(f["pred"] == 1) & (f["label"] == 1)]

    def describe(d):
        return {k: (round(float(d[k].median()), 3) if len(d) else None)
                for k in ("xch4_ppb", "spatial_deviation_ppb", "local_enhancement_ppb", "temporal_delta_ppb", "uncertainty_ppb", "wind_speed_ms")}

    def src(d):
        return d["label_source"].str.split(",").explode().value_counts().to_dict() if len(d) else {}
    return {
        "false_positives": int(len(fp)), "false_negatives": int(len(fn)), "true_positives": int(len(tp)),
        "median_features": {"false_positive": describe(fp), "false_negative": describe(fn), "true_positive": describe(tp)},
        "false_negative_label_sources": src(fn), "true_positive_label_sources": src(tp),
        "top_false_positives": fp.sort_values("prob", ascending=False).head(8)[
            ["grid_cell", "period", "lat", "lon", "prob", "xch4_ppb", "local_enhancement_ppb"]].round(4).to_dict("records"),
        "notes": "False negatives are expected for small point sources (tens to hundreds of kg/h) that a 27.75 km, 30-day "
                 "TROPOMI composite cannot resolve. False positives are cells EMIT covered without a reported plume; they "
                 "may include real emissions the imager missed (cloud, sensitivity), so they are not proven clean.",
    }


def _iforest_baseline(test: Any) -> dict | None:
    """Rank test rows with the preserved Isolation Forest (read-only) as an unsupervised reference."""
    import pandas as pd
    from sklearn.metrics import average_precision_score, roc_auc_score

    from .live_pipeline import load_active_artifact
    from .ml_satellite import FEATURES as IF_FEATURES, _aligned_matrix
    loaded = load_active_artifact()
    if not loaded:
        return None
    _, art = loaded
    hist = test.copy()
    month = pd.to_datetime(hist["period"] + "-15").dt.month
    hist["month_sin"], hist["month_cos"] = np.sin(2 * np.pi * month / 12), np.cos(2 * np.pi * month / 12)
    hist["aerosol_missing"] = hist["aod"].isna().astype(float)
    m = _aligned_matrix(hist, art["medians"])
    score = -art["model"].decision_function(art["scaler"].transform(m[IF_FEATURES]))
    return {"roc_auc": round(float(roc_auc_score(test["label"], score)), 4),
            "average_precision": round(float(average_precision_score(test["label"], score)), 4),
            "note": "Anomaly score used as a ranking against plume labels; the Isolation Forest never saw labels."}


def _baselines(test: Any) -> dict:
    from sklearn.metrics import average_precision_score, roc_auc_score
    out: dict[str, Any] = {"prevalence_test": round(float(test["label"].mean()), 5)}
    for f in ("local_enhancement_ppb", "spatial_deviation_ppb", "xch4_ppb"):
        s = test[f].fillna(test[f].median())
        out[f"single_feature_{f}"] = {"roc_auc": round(float(roc_auc_score(test["label"], s)), 4),
                                      "average_precision": round(float(average_precision_score(test["label"], s)), 4)}
    out["isolation_forest_v1.0.0"] = _iforest_baseline(test)
    return out


def next_version(name: str) -> str:
    conn = connect()
    vs = [r["version"] for r in rows(conn, "SELECT version FROM model_registry WHERE name=?", (name,))]
    conn.close()
    parsed = []
    for v in vs:
        try:
            parsed.append(tuple(int(x) for x in v.lstrip("v").split(".")))
        except ValueError:
            continue
    if not parsed:
        return "v2.0.0"
    a, b, c = max(parsed)
    return f"v{a}.{b}.{c + 1}"


def train_supervised(version: str | None = None, activate: str = "auto", register: bool = True) -> dict:
    """Train + evaluate XGBoost and Random Forest; register both under new versions; never overwrite.

    activate: 'auto' promotes the selected model only if it meets PROMOTION_CRITERIA; 'none' registers only.
    """
    import joblib
    from sklearn.calibration import CalibratedClassifierCV
    from sklearn.frozen import FrozenEstimator
    from sklearn.metrics import average_precision_score

    if version:
        for name in MODEL_NAMES.values():
            if (MODEL_DIR / f"{name}_{version}.joblib").exists():
                raise FileExistsError(f"{name}_{version}.joblib exists; model files are never overwritten.")
    data, prov = build_dataset()
    train, val, test = (data[data["split"] == s].reset_index(drop=True) for s in ("train", "validation", "test"))
    dev = data[data["split"].isin(["train", "validation"])].reset_index(drop=True)
    medians = {k: float(v) for k, v in train[FEATURES].median().to_dict().items()}
    pos_weight = float((train["label"] == 0).sum() / max(1, (train["label"] == 1).sum()))
    results: dict[str, dict] = {}
    fitted: dict[str, Any] = {}
    for algo in ("xgboost", "random_forest"):
        search = []
        for params in GRIDS[algo]:  # hyper-parameters chosen on validation AP only
            m = BUILDERS[algo](params, pos_weight).fit(_matrix(train, algo, medians), train["label"])
            search.append((float(average_precision_score(val["label"], m.predict_proba(_matrix(val, algo, medians))[:, 1])), params))
        _, best = max(search, key=lambda t: t[0])
        t0 = time.perf_counter()
        model = BUILDERS[algo](best, pos_weight).fit(_matrix(train, algo, medians), train["label"])
        train_s = time.perf_counter() - t0
        # Platt calibration on validation with the fitted model frozen; the test set is untouched.
        cal = CalibratedClassifierCV(FrozenEstimator(model), method="sigmoid").fit(_matrix(val, algo, medians), val["label"])
        p_val = cal.predict_proba(_matrix(val, algo, medians))[:, 1]
        thr = _choose_threshold(val["label"].to_numpy(), p_val)
        results[algo] = {"params": best, "validation_search": [{"ap": round(a, 4), **p} for a, p in search],
                         "validation": _metrics(val["label"].to_numpy(), p_val, thr),
                         "spatial_cv": _spatial_cv(dev, algo, best), "training_time_s": round(train_s, 3)}
        fitted[algo] = (model, cal, thr)

    def meets(r: dict) -> bool:
        v, cv = r["validation"], r["spatial_cv"]
        return ((v["roc_auc"] or 0) >= PROMOTION_CRITERIA["min_roc_auc"]
                and (v["average_precision"] or 0) >= PROMOTION_CRITERIA["min_ap_lift"] * v["prevalence"]
                and cv["roc_auc_mean"] >= PROMOTION_CRITERIA["min_roc_auc"]
                and cv["ap_lift_mean"] >= PROMOTION_CRITERIA["min_ap_lift"])
    for algo in results:
        results[algo]["meets_promotion_criteria"] = meets(results[algo])
    order = sorted(results, key=lambda k: (-results[k]["spatial_cv"]["average_precision_mean"], -(results[k]["validation"]["average_precision"] or 0)))
    if abs(results[order[0]]["spatial_cv"]["average_precision_mean"] - results[order[1]]["spatial_cv"]["average_precision_mean"]) < 0.005:
        order.sort(key=lambda k: results[k]["validation"]["confusion_matrix"]["fp"])
    selected = order[0]

    # Independent test evaluation: once, after selection, for both candidates.
    for algo, (model, cal, thr) in fitted.items():
        Xt = _matrix(test, algo, medians)
        t0 = time.perf_counter()
        p = cal.predict_proba(Xt)[:, 1]
        inf_ms = (time.perf_counter() - t0) / max(1, len(test)) * 1000
        r = results[algo]
        r["test"] = _metrics(test["label"].to_numpy(), p, thr)
        r["test"]["pr_curve"] = _pr_curve(test["label"].to_numpy(), p)
        r["test_uncalibrated_average_precision"] = round(float(average_precision_score(test["label"], model.predict_proba(Xt)[:, 1])), 4)
        r["inference_ms_per_cell"] = round(inf_ms, 4)
        r["error_analysis"] = _error_analysis(test, p, thr)
        r["feature_importance"] = _feature_importance(model, Xt, test["label"].to_numpy())
        emit_rows = test[test["emit_only_label"] >= 0]
        n_pos = int((emit_rows["emit_only_label"] == 1).sum())
        r["emit_only_sensitivity"] = (
            {"evaluable": False, "positives": n_pos, "reason": "fewer than 10 EMIT-only positives in the test period"} if n_pos < 10 else
            {"evaluable": True, **_metrics(emit_rows["emit_only_label"].to_numpy(), cal.predict_proba(_matrix(emit_rows, algo, medians))[:, 1], thr)})
    baselines = _baselines(test)
    if not register:
        return {"selected": selected, "results": results, "baselines": baselines, "dataset": prov, "dry_run": True}

    created = now_ist()
    registered = {}
    for algo, (model, cal, thr) in fitted.items():
        name = MODEL_NAMES[algo]
        ver = version or next_version(name)
        path = MODEL_DIR / f"{name}_{ver}.joblib"
        if path.exists():
            raise FileExistsError(f"{path.name} exists; model files are never overwritten.")
        meta = {
            "name": name, "version": ver, "pipeline": PIPELINE,
            "algorithm": {"xgboost": "XGBoostClassifier", "random_forest": "RandomForestClassifier"}[algo],
            "task": "Binary: METHANE PLUME DETECTED vs NO VERIFIED PLUME DETECTED (S5P cell, 30-day window). Not a pipeline-leak classifier.",
            "created_at": created, "dataset": prov, "split": SPLIT, "features": FEATURES, "feature_definitions": {f: FEATURE_DEFINITIONS[f] for f in FEATURES}, "excluded_features": EXCLUDED_FEATURES,
            "imputation": "native NaN handling" if algo == "xgboost" else "train-split medians", "train_medians": medians,
            "class_imbalance": f"{'scale_pos_weight' if algo == 'xgboost' else 'class_weight=balanced_subsample'} (neg/pos = {pos_weight:.1f})",
            "calibration": "Platt (sigmoid) on the validation split; probabilities describe the labelled population only",
            "threshold": thr, "threshold_rule": "max F1 on validation", "selection_rule": SELECTION_RULE,
            "promotion_criteria": PROMOTION_CRITERIA, "selected_as_primary": algo == selected, "results": results[algo],
            "baselines": baselines, "seed": 42,
            "limitations": ("Labels mark verified high-resolution plume detections (Carbon Mapper / NASA EMIT) inside a 27.75 km cell, "
                            "and EMIT scenes without a reported plume; they are not leak labels. Positives from targeted Tanager "
                            "acquisitions have no matching negative coverage, which can bias the model toward places that were tasked. "
                            "A 'no plume' label is not proof of no emission. Probabilities are calibrated on the 2025 Q2 validation "
                            "split and say how often similar cells had a verified plume in that labelled population; they are not the "
                            "probability of a gas leak."),
        }
        joblib.dump({"model": model, "calibrator": cal, "threshold": thr, "features": FEATURES, "medians": medians,
                     "algorithm": algo, "metadata": meta}, path)
        path.with_suffix(".json").write_text(json.dumps(meta, indent=2, default=str), encoding="utf-8")
        conn = connect()
        cur = conn.execute(
            """INSERT INTO model_registry (name,version,pipeline,algorithm,training_dataset,training_start,training_end,test_start,
               test_end,n_train,n_test,feature_json,params_json,metrics_json,score_distribution_json,limitations,artifact_path,created_at,active)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)""",
            (name, ver, PIPELINE, meta["algorithm"], prov["dataset_version"], SPLIT["train"][0], SPLIT["train"][1], SPLIT["test"][0],
             SPLIT["test"][1], len(train), len(test), json.dumps(FEATURES), json.dumps(results[algo]["params"]),
             json.dumps({k: results[algo][k] for k in ("validation", "spatial_cv", "test", "meets_promotion_criteria",
                                                       "training_time_s", "inference_ms_per_cell")}, default=str),
             json.dumps({"threshold": thr}), meta["limitations"], str(path), created))
        conn.commit()
        registered[algo] = {"id": int(cur.lastrowid), "name": name, "version": ver, "path": str(path)}
        conn.close()
    promoted = None
    if activate == "auto" and results[selected]["meets_promotion_criteria"]:
        promoted = activate_supervised(registered[selected]["id"])
    report = {"selected": selected, "promoted": promoted, "registered": registered, "results": results, "baselines": baselines,
              "dataset": prov, "selection_rule": SELECTION_RULE, "promotion_criteria": PROMOTION_CRITERIA, "created_at": created}
    out = DATASET_DIR / f"comparison_{registered[selected]['name']}_{registered[selected]['version']}.json"
    out.write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")
    report["report_path"] = str(out)
    return report


def activate_supervised(model_id: int) -> dict:
    """Activate a registered supervised model; rollback = activate the previous id. The Isolation Forest is unaffected."""
    conn = connect()
    found = one(conn, "SELECT id, name, version, artifact_path FROM model_registry WHERE id=? AND pipeline=?", (model_id, PIPELINE))
    if not found or not Path(found["artifact_path"]).exists():
        conn.close()
        raise ValueError("Unknown supervised model or missing artifact.")
    conn.execute("UPDATE model_registry SET active=0 WHERE pipeline=?", (PIPELINE,))
    conn.execute("UPDATE model_registry SET active=1 WHERE id=?", (model_id,))
    conn.commit()
    conn.close()
    _CACHE.clear()
    return {"activated": found["id"], "name": found["name"], "version": found["version"]}


def deactivate_supervised() -> dict:
    """Roll back to the unsupervised-only configuration (Isolation Forest v1.0.0 stays active)."""
    conn = connect()
    conn.execute("UPDATE model_registry SET active=0 WHERE pipeline=?", (PIPELINE,))
    conn.commit()
    conn.close()
    _CACHE.clear()
    return {"supervised_active": None}


def supervised_models() -> list[dict]:
    conn = connect()
    out = rows(conn, "SELECT id,name,version,algorithm,training_dataset,created_at,active,metrics_json FROM model_registry "
                     "WHERE pipeline=? ORDER BY id", (PIPELINE,))
    conn.close()
    for r in out:
        m = json.loads(r.pop("metrics_json") or "{}")
        if "test" in m:
            m["test"].pop("pr_curve", None)
        r["metrics"] = m
        r["active"] = bool(r["active"])
    return out


_CACHE: dict[str, Any] = {}


def load_active_supervised() -> tuple[dict, dict] | None:
    import os

    import joblib
    conn = connect()
    reg = one(conn, "SELECT * FROM model_registry WHERE pipeline=? AND active=1 ORDER BY id DESC LIMIT 1", (PIPELINE,))
    conn.close()
    # The registry stores the training machine's absolute path; on another machine (the hosted app) the file is in
    # MODEL_DIR under the same name (same fallback as live_pipeline.load_active_artifact).
    from .intelligence import resolve_artifact
    path = resolve_artifact(reg["artifact_path"]) if reg else None
    if not path:
        return None
    key = f"{path}:{os.path.getmtime(path)}"
    if key not in _CACHE:
        _CACHE.clear()
        _CACHE[key] = joblib.load(path)
    return reg, _CACHE[key]


def operating_modes(reg: dict, art: dict) -> dict:
    """Thresholds per operating mode: from the artifact metadata, else from the model's `.modes.json` sidecar (derived on
    the model's own validation data, never on a test set), else the registered threshold only."""
    t = (art.get("metadata") or {}).get("thresholds")
    if t:
        return dict(t)
    side = MODEL_DIR / f"{reg['name']}_{reg['version']}.modes.json"
    if side.exists():
        return dict(json.loads(side.read_text(encoding="utf-8"))["thresholds"])
    return {"balanced_max_f1": float(art["threshold"])}


def predict_frame(frame: Any) -> tuple[Any, dict] | None:
    """Calibrated plume probability + class with the active supervised model (no refit). None if none is active."""
    loaded = load_active_supervised()
    if not loaded:
        return None
    reg, art = loaded
    frame = finish_features(frame)
    from .inference_guard import INSUFFICIENT, check_schema, guard_frame, mode_decision
    check_schema(art, reg)  # raises SchemaMismatch: callers fall back to the unsupervised detector, never a silent mismatch
    if frame.columns.duplicated().any():
        raise ValueError(f"duplicated input columns: {sorted(set(frame.columns[frame.columns.duplicated()]))}")
    for f in art["features"]:  # a model feature the caller could not compute is missing, never a crash
        if f not in frame.columns:
            frame[f] = np.nan
    X = frame[art["features"]].astype(float).replace([np.inf, -np.inf], np.nan)
    # physically impossible inputs become missing; completeness and validated-range checks per cell
    X, guards = guard_frame(X, art["features"], (art.get("metadata") or {}).get("dataset", {}).get("dataset_version") or reg.get("training_dataset"))
    p = art["calibrator"].predict_proba(X if art["algorithm"] == "xgboost" else X.fillna(art["medians"]))[:, 1]
    valid = np.array([g["input_status"] == "VALID" for g in guards], dtype=bool)
    out = frame.copy()
    out["plume_probability"] = p
    # a cell with inadequate inputs is never a positive and never a negative: it is INSUFFICIENT EVIDENCE
    out["plume_predicted"] = (p >= art["threshold"]) & valid
    out["predicted_class_guarded"] = np.where(~valid, INSUFFICIENT, np.where(p >= art["threshold"], "METHANE PLUME DETECTED",
                                                                                 "NO VERIFIED PLUME DETECTED"))
    out["input_guard"] = guards
    modes = operating_modes(reg, art)
    out["mode_classes"] = [mode_decision(float(pi), g, modes) for pi, g in zip(p, guards)]
    out["features_missing"] = [[f for f, v in zip(art["features"], row) if not np.isfinite(v)] for row in X.to_numpy()]
    contributions: list[list[dict]] = [[] for _ in range(len(X))]
    if art["algorithm"] == "xgboost" and len(X) and hasattr(art["model"], "get_booster"):
        import xgboost as xgb
        # Exact TreeSHAP contributions of the (uncalibrated) booster, in log-odds; calibration is monotonic.
        contrib = art["model"].get_booster().predict(xgb.DMatrix(X, feature_names=art["features"], missing=np.nan), pred_contribs=True)
        for i, row in enumerate(contrib):
            top = np.argsort(-np.abs(row[:-1]))[:4]
            contributions[i] = [{"feature": art["features"][j], "value": None if not np.isfinite(X.iat[i, j]) else round(float(X.iat[i, j]), 4),
                                 "contribution_log_odds": round(float(row[j]), 4),
                                 "direction": "towards plume" if row[j] > 0 else "away from plume"} for j in top]
    out["contributions"] = contributions
    meta = art["metadata"]
    res = meta["results"]
    return out, {
        "registry": reg, "threshold": float(art["threshold"]), "features": art["features"], "algorithm": meta["algorithm"],
        "task": meta["task"], "dataset_version": meta["dataset"]["dataset_version"], "calibration": meta["calibration"],
        "top_features": [d["feature"] for d in res["feature_importance"][:5]],
        "test_metrics": {k: res["test"].get(k) for k in ("accuracy", "precision", "recall", "f1", "roc_auc", "average_precision", "prevalence")},
        "spatial_cv": {k: res["spatial_cv"].get(k) for k in ("roc_auc_mean", "average_precision_mean", "ap_lift_mean")},
        "meets_promotion_criteria": bool(res.get("meets_promotion_criteria")),
        "input_guard": {"version": "guard-v1", "insufficient_evidence": int((~valid).sum()),
                        "outside_validated_conditions": int(sum(1 for g in guards if g["outside_validated_conditions"]))},
        "status": "PROMOTED" if res.get("meets_promotion_criteria") else
                  "EXPERIMENTAL - below the pre-declared promotion criteria (weak skill); activated as primary by explicit decision",
    }


def severity_for_probability(p: float, threshold: float) -> str:
    """Visual band from the calibrated plume probability. Not a leak probability."""
    if p >= 0.20:
        return "critical"
    if p >= 0.10:
        return "high"
    if p >= threshold:
        return "moderate"
    return "low"


# ---------------------------------------------------------------------------
# v2.1 protocol (phase 2): spatially honest development, frozen before the test
# ---------------------------------------------------------------------------
# Why: the phase-2 leakage study showed that the temporal validation split
# rewards site memory (a no-satellite "cell had a plume before" rule scores
# ROC-AUC 0.97 on it). v2.0.x chose hyper-parameters, calibration and the
# threshold on that split. v2.1 chooses all three under geographic separation.

V21_LABEL_POLICY = "matched_pure"
V21_FEATURE_SETS = {
    "all_v2_0_1_minus_constant": [f for f in FEATURES if f != "quality_limited"],
    "without_weather": [f for f in FEATURES if f not in ("quality_limited", "wind_speed_ms", "wind_u_ms", "wind_v_ms",
                                                         "temperature_2m_k", "precipitation_m")],
}
# Physical prior: more methane relative to the background / neighbours can only make a plume more likely.
MONOTONE_INCREASING = ("xch4_ppb", "spatial_deviation_ppb", "local_enhancement_ppb")
V21_GRIDS = {
    "xgboost": [{"n_estimators": n, "max_depth": d, "learning_rate": 0.05, "min_child_weight": m, "monotone": mono}
                for n in (150,) for d in (1, 2, 3) for m in (5, 20) for mono in (False, True)],
    "random_forest": [{"n_estimators": 400, "max_depth": d, "min_samples_leaf": leaf} for d in (3, 5, 8) for leaf in (10, 40)],
}
V21_SELECTION_RULE = ("Hyper-parameters and feature set chosen by mean ROC-AUC over 2-deg and 4-deg block CV (5 folds x 3 seeds, "
                      "development periods 2024-01..2025-06 only); ties within 0.005 broken by mean AP lift. Platt calibration and "
                      "the max-F1 threshold are fitted on out-of-fold 4-deg block predictions. The final model is refit on all "
                      "development rows. The 2025-H2 test set is read once, after all candidates are frozen.")


class PlattOverModel:
    """Calibrated wrapper: Platt scaling (fitted on out-of-fold predictions) over a fitted classifier."""

    def __init__(self, model, a: float, b: float):
        self.model, self.a, self.b = model, float(a), float(b)

    def predict_proba(self, X):
        raw = self.model.predict_proba(X)[:, 1]
        logit = np.log(np.clip(raw, 1e-6, 1 - 1e-6) / np.clip(1 - raw, 1e-6, 1))
        p = 1.0 / (1.0 + np.exp(-(self.a * logit + self.b)))
        return np.column_stack([1 - p, p])


def _xgb21(params: dict, pos_weight: float, feats: list[str]):
    from xgboost import XGBClassifier
    mono = tuple(1 if (params.get("monotone") and f in MONOTONE_INCREASING) else 0 for f in feats)
    return XGBClassifier(n_estimators=params["n_estimators"], max_depth=params["max_depth"], learning_rate=params["learning_rate"],
                         subsample=0.8, colsample_bytree=0.8, min_child_weight=params["min_child_weight"], reg_lambda=5.0,
                         scale_pos_weight=pos_weight, monotone_constraints=mono, eval_metric="aucpr", tree_method="hist",
                         random_state=42, n_jobs=4)


def _fit21(algo: str, params: dict, frame: Any, feats: list[str], medians: dict):
    pw = float((frame["label"] == 0).sum() / max(1, (frame["label"] == 1).sum()))
    X = frame[feats].astype(float)
    if algo == "xgboost":
        return _xgb21(params, pw, feats).fit(X, frame["label"])
    if algo == "logistic":
        from sklearn.linear_model import LogisticRegression
        from sklearn.pipeline import make_pipeline
        from sklearn.preprocessing import StandardScaler
        return make_pipeline(StandardScaler(), LogisticRegression(C=params.get("C", 1.0), class_weight="balanced", max_iter=3000)).fit(
            X.fillna(medians), frame["label"])
    return _rf(params, pw).fit(X.fillna(medians), frame["label"])


def _pred21(algo: str, model, frame: Any, feats: list[str], medians: dict):
    X = frame[feats].astype(float)
    return model.predict_proba(X if algo == "xgboost" else X.fillna(medians))[:, 1]


def _block(frame: Any, deg: float) -> Any:
    return np.floor(frame["lat"] / deg).astype(int).astype(str) + "_" + np.floor(frame["lon"] / deg).astype(int).astype(str)


def _block_cv21(frame: Any, algo: str, params: dict, feats: list[str], seeds=(42, 7, 99)) -> dict:
    from sklearn.metrics import average_precision_score, roc_auc_score
    from sklearn.model_selection import StratifiedGroupKFold
    res = {}
    for deg in (2.0, 4.0):
        g = _block(frame, deg)
        aucs, aps, prevs = [], [], []
        for seed in seeds:
            for tr, te in StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=seed).split(frame, frame["label"], g):
                a, b = frame.iloc[tr], frame.iloc[te]
                if b["label"].nunique() < 2:
                    continue
                med = a[feats].median().to_dict()
                p = _pred21(algo, _fit21(algo, params, a, feats, med), b, feats, med)
                aucs.append(roc_auc_score(b["label"], p))
                aps.append(average_precision_score(b["label"], p))
                prevs.append(float(b["label"].mean()))
        res[f"block{int(deg)}"] = {"roc_auc_mean": round(float(np.mean(aucs)), 4), "roc_auc_sd": round(float(np.std(aucs)), 4),
                                   "average_precision_mean": round(float(np.mean(aps)), 4),
                                   "ap_lift_mean": round(float(np.mean(aps) / np.mean(prevs)), 3), "folds": len(aucs)}
    res["roc_auc_mean"] = round((res["block2"]["roc_auc_mean"] + res["block4"]["roc_auc_mean"]) / 2, 4)
    res["ap_lift_mean"] = round((res["block2"]["ap_lift_mean"] + res["block4"]["ap_lift_mean"]) / 2, 3)
    return res


def _oof21(frame: Any, algo: str, params: dict, feats: list[str]) -> np.ndarray:
    from sklearn.model_selection import StratifiedGroupKFold
    oof = np.full(len(frame), np.nan)
    for tr, te in StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=42).split(frame, frame["label"], _block(frame, 4.0)):
        a, b = frame.iloc[tr], frame.iloc[te]
        med = a[feats].median().to_dict()
        oof[te] = _pred21(algo, _fit21(algo, params, a, feats, med), b, feats, med)
    return oof


def develop_v21(algos=("xgboost", "random_forest", "logistic"), label_policy: str = V21_LABEL_POLICY) -> dict:
    """Development only: choose feature set + hyper-parameters per algorithm, calibrate, set thresholds. No test rows."""
    from sklearn.linear_model import LogisticRegression

    data = apply_label_policy(load_dataset(), label_policy)
    dev = data[data["split"].isin(["train", "validation"])].reset_index(drop=True)
    train, val = dev[dev["split"] == "train"], dev[dev["split"] == "validation"]
    grids = {**V21_GRIDS, "logistic": [{"C": c} for c in (0.03, 0.3, 3.0)]}
    out: dict[str, Any] = {"label_policy": label_policy, "dev_rows": int(len(dev)), "dev_positives": int(dev["label"].sum()),
                           "dev_positive_cells": int(dev[dev["label"] == 1]["grid_cell"].nunique()), "candidates": {}}
    for algo in algos:
        search = []
        for fs_name, feats in V21_FEATURE_SETS.items():
            for params in grids[algo]:
                cv = _block_cv21(dev, algo, params, feats)
                search.append({"feature_set": fs_name, "params": params, "cv": cv})
        search.sort(key=lambda r: (-r["cv"]["roc_auc_mean"], -r["cv"]["ap_lift_mean"]))
        best = search[0]
        for r in search[1:]:
            if best["cv"]["roc_auc_mean"] - r["cv"]["roc_auc_mean"] < 0.005 and r["cv"]["ap_lift_mean"] > best["cv"]["ap_lift_mean"]:
                best = r
                break
        feats = V21_FEATURE_SETS[best["feature_set"]]
        oof = _oof21(dev, algo, best["params"], feats)
        raw = np.clip(oof, 1e-6, 1 - 1e-6)
        platt = LogisticRegression(C=1e6, max_iter=1000).fit(np.log(raw / (1 - raw)).reshape(-1, 1), dev["label"])
        a, b = float(platt.coef_[0][0]), float(platt.intercept_[0])
        cal_oof = 1 / (1 + np.exp(-(a * np.log(raw / (1 - raw)) + b)))
        thr = _choose_threshold(dev["label"].to_numpy(), cal_oof)
        med_dev = {k: float(v) for k, v in dev[feats].median().to_dict().items()}
        t0 = time.perf_counter()
        final = _fit21(algo, best["params"], dev, feats, med_dev)
        fit_s = time.perf_counter() - t0
        # Temporal check kept for the (unchanged) promotion criteria: fit on train period, score the validation period.
        med_tr = {k: float(v) for k, v in train[feats].median().to_dict().items()}
        p_val = _pred21(algo, _fit21(algo, best["params"], train, feats, med_tr), val, feats, med_tr)
        seen = set(train[train["label"] == 1]["grid_cell"])
        new_mask = ~val["grid_cell"].isin(seen).to_numpy()
        temporal = _metrics(val["label"].to_numpy(), p_val, float(np.quantile(p_val, 1 - max(1e-3, val["label"].mean()))))
        temporal["note"] = "Threshold here = top-prevalence quantile (ranking metrics are the ones used for promotion)."
        temporal["new_site_positives"] = int(val["label"].to_numpy()[new_mask].sum())
        out["candidates"][algo] = {
            "feature_set": best["feature_set"], "features": feats, "params": best["params"], "spatial_cv": best["cv"],
            "oof_calibrated": _metrics(dev["label"].to_numpy(), cal_oof, thr), "platt": {"a": a, "b": b}, "threshold": thr,
            "temporal_validation": temporal, "final_fit_time_s": round(fit_s, 3),
            "search": [{"feature_set": r["feature_set"], **r["params"], "roc_auc": r["cv"]["roc_auc_mean"], "ap_lift": r["cv"]["ap_lift_mean"]}
                       for r in search],
            "_objects": (final, med_dev),
        }
    return out


def meets_criteria_v21(c: dict) -> dict:
    t, cv = c["temporal_validation"], c["spatial_cv"]
    checks = {
        "temporal_validation_roc_auc_ge_0.65": (t["roc_auc"] or 0) >= PROMOTION_CRITERIA["min_roc_auc"],
        "temporal_validation_ap_ge_2x_prevalence": (t["average_precision"] or 0) >= PROMOTION_CRITERIA["min_ap_lift"] * t["prevalence"],
        "spatial_cv_roc_auc_ge_0.65 (2 and 4 deg blocks)": min(cv["block2"]["roc_auc_mean"], cv["block4"]["roc_auc_mean"]) >= PROMOTION_CRITERIA["min_roc_auc"],
        "spatial_cv_ap_ge_2x_prevalence (2 and 4 deg blocks)": min(cv["block2"]["ap_lift_mean"], cv["block4"]["ap_lift_mean"]) >= PROMOTION_CRITERIA["min_ap_lift"],
    }
    return {"checks": checks, "meets": all(checks.values())}


def _calibration_bins(y, p, bins: int = 8) -> list[dict]:
    order = np.argsort(p)
    out = []
    for chunk in np.array_split(order, bins):
        if len(chunk):
            out.append({"mean_predicted": round(float(p[chunk].mean()), 4), "observed_rate": round(float(y[chunk].mean()), 4), "n": int(len(chunk))})
    return out


def _subgroups(test: Any, p: np.ndarray, thr: float, dev: Any) -> dict:
    from sklearn.metrics import roc_auc_score
    y = test["label"].to_numpy()
    pred = p >= thr
    seen = set(dev[dev["label"] == 1]["grid_cell"])
    known = test["grid_cell"].isin(seen).to_numpy()
    top4 = test["block"].isin(["13_47", "11_36", "9_36", "14_38"]).to_numpy()

    def auc(mask):
        return round(float(roc_auc_score(y[mask], p[mask])), 4) if len(set(y[mask].tolist())) == 2 else None

    def recall(mask):
        m = mask & (y == 1)
        return {"positives": int(m.sum()), "recall": round(float(pred[m].mean()), 4) if m.sum() else None}
    src = test["label_source"].fillna("")
    return {
        "known_sites (cell positive in development)": {**recall(known), "roc_auc_vs_all_negatives": auc(known | (y == 0))},
        "new_sites": {**recall(~known), "roc_auc_vs_all_negatives": auc(~known | (y == 0))},
        "top4_regions (Assam, Ahmedabad, Mumbai, Delhi)": {**recall(top4), "roc_auc": auc(top4)},
        "other_regions": {**recall(~top4), "roc_auc": auc(~top4)},
        "positives_with_tanager": recall(src.str.contains("tan").to_numpy()),
        "positives_with_emit": recall(src.str.contains("emi").to_numpy()),
        "by_month_roc_auc": {per: auc((test["period"] == per).to_numpy()) for per in sorted(test["period"].unique())},
    }


def _eval_block(test: Any, p: np.ndarray, thr: float, dev: Any) -> dict:
    y = test["label"].to_numpy()
    m = _metrics(y, p, thr)
    m["pr_curve"] = _pr_curve(y, p)
    m["calibration_bins"] = _calibration_bins(y, p)
    m["subgroups"] = _subgroups(test, p, thr, dev)
    return m


def final_test_evaluation_v21(dev_result: dict, version: str = "v2.1.0", register: bool = True) -> dict:
    """Read the independent 2025-H2 test set ONCE for every frozen candidate and baseline; register v2.1 candidates (inactive)."""
    import joblib
    full = load_dataset()
    policy = dev_result["label_policy"]
    sets = {policy: apply_label_policy(full, policy), "v2_original": full}
    tests = {k: d[d["split"] == "test"].reset_index(drop=True) for k, d in sets.items()}
    devs = {k: d[d["split"].isin(["train", "validation"])].reset_index(drop=True) for k, d in sets.items()}
    models: dict[str, Any] = {}
    for algo, c in dev_result["candidates"].items():
        final, med = c["_objects"]
        cal = PlattOverModel(final, c["platt"]["a"], c["platt"]["b"])
        models[f"{algo}_v2.1"] = ("new", algo, cal, c["features"], med, c["threshold"])
    for name in ("s5p_ch4_plume_xgb", "s5p_ch4_plume_rf"):
        art = joblib.load(MODEL_DIR / f"{name}_v2.0.1.joblib")
        models[f"{name}_v2.0.1"] = ("old", art["algorithm"], art["calibrator"], art["features"], art["medians"], art["threshold"])
    out: dict[str, Any] = {"label_policy": policy, "test_period": SPLIT["test"], "results": {}}
    for tname, test in tests.items():
        dev = devs[tname]
        block: dict[str, Any] = {"rows": int(len(test)), "positives": int(test["label"].sum()), "prevalence": round(float(test["label"].mean()), 5)}
        for mname, (_, algo, cal, feats, med, thr) in models.items():
            X = test[feats].astype(float)
            t0 = time.perf_counter()
            p = cal.predict_proba(X if algo == "xgboost" else X.fillna(med))[:, 1]
            block[mname] = _eval_block(test, p, thr, dev)
            block[mname]["inference_ms_per_cell"] = round((time.perf_counter() - t0) / len(test) * 1000, 4)
        s = test["local_enhancement_ppb"].fillna(dev["local_enhancement_ppb"].median()).to_numpy()
        block["baseline_local_enhancement_only"] = _eval_block(test, s, float(np.quantile(s, 1 - test["label"].mean())), dev)
        seen = test["grid_cell"].isin(set(dev[dev["label"] == 1]["grid_cell"])).astype(float).to_numpy()
        block["reference_site_history_rule (no satellite data)"] = _metrics(test["label"].to_numpy(), seen, 0.5)
        block["baseline_isolation_forest_v1.0.0"] = _iforest_baseline(test)
        out["results"][tname] = block
    created = now_ist()
    out["registered"] = {}
    if register:
        for algo in ("xgboost", "random_forest"):
            c = dev_result["candidates"][algo]
            name = MODEL_NAMES[algo]
            path = MODEL_DIR / f"{name}_{version}.joblib"
            if path.exists():
                raise FileExistsError(f"{path.name} exists; model files are never overwritten.")
            final, med = c["_objects"]
            crit = meets_criteria_v21(c)
            test_main = out["results"][policy][f"{algo}_v2.1"]
            Xt = tests[policy][c["features"]].astype(float)
            importance = _feature_importance_cols(final, Xt if algo == "xgboost" else Xt.fillna(med), tests[policy]["label"].to_numpy(), c["features"])
            results = {"params": c["params"], "feature_set": c["feature_set"], "spatial_cv": {**c["spatial_cv"],
                       "average_precision_mean": round((c["spatial_cv"]["block2"]["average_precision_mean"] + c["spatial_cv"]["block4"]["average_precision_mean"]) / 2, 4)},
                       "validation": c["temporal_validation"], "oof_calibrated": c["oof_calibrated"], "test": test_main,
                       "test_on_v2_original_labels": out["results"]["v2_original"][f"{algo}_v2.1"],
                       "training_time_s": c["final_fit_time_s"], "inference_ms_per_cell": test_main["inference_ms_per_cell"],
                       "feature_importance": importance, "meets_promotion_criteria": crit["meets"], "promotion_checks": crit["checks"]}
            meta = {
                "name": name, "version": version, "pipeline": PIPELINE,
                "algorithm": {"xgboost": "XGBoostClassifier", "random_forest": "RandomForestClassifier"}[algo],
                "task": "Binary: METHANE PLUME DETECTED vs NO VERIFIED PLUME DETECTED (S5P cell, 30-day window). Not a pipeline-leak classifier.",
                "protocol": "v2.1", "label_policy": policy, "label_policy_definition": LABEL_POLICIES[policy],
                "created_at": created, "dataset": json.loads(sorted(DATASET_DIR.glob("plume-ds-fa8c817322e1.provenance.json"))[0].read_text(encoding="utf-8")),
                "split": SPLIT, "features": c["features"], "feature_definitions": {f: FEATURE_DEFINITIONS[f] for f in c["features"]},
                "monotone_increasing": [f for f in MONOTONE_INCREASING if f in c["features"]] if (algo == "xgboost" and c["params"].get("monotone")) else [],
                "imputation": "native NaN handling" if algo == "xgboost" else "development-period medians", "train_medians": med,
                "class_imbalance": "scale_pos_weight" if algo == "xgboost" else "class_weight=balanced_subsample",
                "calibration": "Platt scaling fitted on out-of-fold 4-deg block CV predictions (development periods)",
                "threshold": c["threshold"], "threshold_rule": "max F1 on out-of-fold calibrated predictions",
                "selection_rule": V21_SELECTION_RULE, "promotion_criteria": PROMOTION_CRITERIA, "selected_as_primary": False,
                "results": results, "seed": 42,
                "limitations": ("Development used geographic (2/4-deg block) separation because the temporal split rewards site memory. "
                                "Labels: verified plumes inside EMIT-observed cell-months only; no-plume cell-months next to a verified "
                                "plume (space or +-1 month) are treated as uncertain and excluded. Probabilities describe that labelled "
                                "population, not the probability of a gas leak."),
            }
            joblib.dump({"model": final, "calibrator": PlattOverModel(final, c["platt"]["a"], c["platt"]["b"]), "threshold": c["threshold"],
                         "features": c["features"], "medians": med, "algorithm": algo, "metadata": meta}, path)
            path.with_suffix(".json").write_text(json.dumps(meta, indent=2, default=str), encoding="utf-8")
            conn = connect()
            cur = conn.execute(
                """INSERT INTO model_registry (name,version,pipeline,algorithm,training_dataset,training_start,training_end,test_start,
                   test_end,n_train,n_test,feature_json,params_json,metrics_json,score_distribution_json,limitations,artifact_path,created_at,active)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)""",
                (name, version, PIPELINE, meta["algorithm"], meta["dataset"]["dataset_version"] + f"+{policy}", SPLIT["train"][0], SPLIT["validation"][1],
                 SPLIT["test"][0], SPLIT["test"][1], dev_result["dev_rows"], int(len(tests[policy])), json.dumps(c["features"]), json.dumps(c["params"]),
                 json.dumps({k: results[k] for k in ("validation", "spatial_cv", "test", "meets_promotion_criteria", "training_time_s", "inference_ms_per_cell")}, default=str),
                 json.dumps({"threshold": c["threshold"]}), meta["limitations"], str(path), created))
            conn.commit()
            out["registered"][algo] = {"id": int(cur.lastrowid), "name": name, "version": version, "active": False}
            conn.close()
    out["candidates_dev"] = {a: {k: v for k, v in c.items() if k not in ("_objects", "search")} for a, c in dev_result["candidates"].items()}
    out["criteria"] = {a: meets_criteria_v21(c) for a, c in dev_result["candidates"].items()}
    out["created_at"] = created
    (DATASET_DIR / f"comparison_v21_{version}.json").write_text(json.dumps(out, indent=2, default=str), encoding="utf-8")
    return out


def _feature_importance_cols(model, X, y, feats: list[str]) -> list[dict]:
    from sklearn.inspection import permutation_importance
    r = permutation_importance(model, X, y, scoring="average_precision", n_repeats=10, random_state=42, n_jobs=1)
    return sorted([{"feature": f, "permutation_ap_drop": round(float(r.importances_mean[i]), 5),
                    "permutation_ap_drop_std": round(float(r.importances_std[i]), 5)} for i, f in enumerate(feats)],
                  key=lambda d: -d["permutation_ap_drop"])
