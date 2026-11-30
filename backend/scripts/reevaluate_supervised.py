"""Independent re-evaluation of the ACTIVE supervised methane-plume model (2026-11-27).

Read-only: loads the registered artifact and the exact dataset snapshot it was trained on, recomputes every metric
from the stored predictions path, and runs data-integrity and leakage checks. Nothing is retrained, registered,
promoted or overwritten. Output: data/processed/supervised/reevaluation_<date>.json

usage (from backend/):  python -m scripts.reevaluate_supervised
"""
from __future__ import annotations

import hashlib
import json
import sys
import warnings
from datetime import date
from pathlib import Path

import numpy as np

warnings.filterwarnings("ignore")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.ml_supervised import (DATASET_DIR, FEATURES, PIPELINE, SPLIT, _baselines, _metrics, _pr_curve,  # noqa: E402
                               _spatial_cv, load_active_supervised, load_dataset)

ID_LIKE = {"lat", "lon", "latitude", "longitude", "grid_cell", "period", "month", "year", "block", "date", "split"}


def _roc_points(y, p, n=25):
    from sklearn.metrics import roc_curve
    fpr, tpr, thr = roc_curve(y, p)
    idx = np.unique(np.linspace(0, len(fpr) - 1, n).astype(int))
    return [{"fpr": round(float(fpr[i]), 4), "tpr": round(float(tpr[i]), 4)} for i in idx]


def _classwise(y, p, thr):
    from sklearn.metrics import precision_recall_fscore_support
    pred = (p >= thr).astype(int)
    pr, rc, f1, sup = precision_recall_fscore_support(y, pred, labels=[0, 1], zero_division=0)
    names = {0: "NO VERIFIED PLUME DETECTED", 1: "METHANE PLUME DETECTED"}
    return {names[k]: {"precision": round(float(pr[k]), 4), "recall": round(float(rc[k]), 4), "f1": round(float(f1[k]), 4), "support": int(sup[k])} for k in (0, 1)}


def _location_only_auc(train, test):
    """Diagnostic, not a candidate: how well location ALONE ranks the test labels (label/tasking bias indicator)."""
    from sklearn.metrics import average_precision_score, roc_auc_score
    from xgboost import XGBClassifier
    pos_w = float((train["label"] == 0).sum() / max(1, (train["label"] == 1).sum()))
    m = XGBClassifier(n_estimators=200, max_depth=3, learning_rate=0.05, scale_pos_weight=pos_w, random_state=42, n_jobs=4, eval_metric="aucpr")
    m.fit(train[["lat", "lon"]], train["label"])
    p = m.predict_proba(test[["lat", "lon"]])[:, 1]
    return {"roc_auc": round(float(roc_auc_score(test["label"], p)), 4), "average_precision": round(float(average_precision_score(test["label"], p)), 4)}


def main() -> dict:
    loaded = load_active_supervised()
    if not loaded:
        raise SystemExit("No active supervised model.")
    reg, art = loaded
    model, cal, thr, feats = art["model"], art["calibrator"], float(art["threshold"]), list(art["features"])
    artifact_sha = hashlib.sha256(Path(reg["artifact_path"]).read_bytes()).hexdigest()
    data = load_dataset(reg["training_dataset"].split("+")[0])
    out: dict = {
        "evaluated_at": date.today().isoformat(),
        "model": {"id": reg["id"], "name": reg["name"], "version": reg["version"], "pipeline": reg["pipeline"], "algorithm": reg["algorithm"],
                  "artifact_sha256": artifact_sha, "training_dataset": reg["training_dataset"], "threshold": thr, "features": feats},
        "mode": "read-only re-evaluation of the registered artifact (no retraining, no registry change)",
    }

    # ---------------- dataset integrity ----------------
    dup_rows = int(data.duplicated(["grid_cell", "period"]).sum())
    neg = data[data["label"] == 0]
    out["dataset"] = {
        "rows": int(len(data)), "positives": int((data["label"] == 1).sum()), "negatives": int((data["label"] == 0).sum()),
        "positive_cells": int(data.loc[data["label"] == 1, "grid_cell"].nunique()),
        "duplicate_cell_months": dup_rows,
        "label_sources": {str(k): int(v) for k, v in data["label_source"].value_counts().items()},
        "negatives_without_emit_coverage": int((~neg["emit_covered"].astype(bool)).sum()),
        "missing_fraction": {f: round(float(data[f].isna().mean()), 4) for f in feats},
        "split_counts": {s: {"rows": int((data["split"] == s).sum()), "positives": int(((data["split"] == s) & (data["label"] == 1)).sum())} for s in SPLIT},
    }

    # ---------------- leakage checks ----------------
    train, val, test = (data[data["split"] == s].reset_index(drop=True) for s in ("train", "validation", "test"))
    fvec = lambda d: {tuple("nan" if v != v else round(float(v), 6) for v in row) for row in d[feats].astype(float).to_numpy()}  # noqa: E731
    shared_vectors = fvec(train) & fvec(test)
    train_pos_cells = set(train.loc[train["label"] == 1, "grid_cell"])
    test_pos_cells = set(test.loc[test["label"] == 1, "grid_cell"])
    out["leakage_checks"] = {
        "identifier_features_used": sorted(set(feats) & ID_LIKE),
        "calendar_or_location_proxies_excluded": ["surface_pressure_pa (elevation = location proxy)", "aerosol_height_m (a-priori constant)", "lat/lon", "calendar month"],
        "temporal_order": {"train_max": train["period"].max(), "validation_min": val["period"].min(), "validation_max": val["period"].max(), "test_min": test["period"].min(),
                           "strictly_ordered": bool(train["period"].max() < val["period"].min() <= val["period"].max() < test["period"].min())},
        "identical_feature_vectors_train_and_test": len(shared_vectors),
        "duplicate_cell_months": dup_rows,
        "test_positive_cells_also_positive_in_train": {"count": len(test_pos_cells & train_pos_cells), "of": len(test_pos_cells),
                                                       "note": "same places recur across periods (a temporal hold-out, not a spatial one); see spatial-block CV and the location-only diagnostic"},
        "threshold_and_calibration_fitted_on": "validation split (2025-04..06); test split read only here",
    }

    # ---------------- test metrics, recomputed ----------------
    Xt = test[feats].astype(float).replace([np.inf, -np.inf], np.nan)
    p = cal.predict_proba(Xt)[:, 1]
    y = test["label"].to_numpy().astype(int)
    m = _metrics(y, p, thr)
    out["test_recomputed"] = {**m, "class_wise": _classwise(y, p, thr), "pr_curve": _pr_curve(y, p), "roc_curve": _roc_points(y, p)}
    stored = json.loads(reg["metrics_json"] or "{}").get("test", {}) if "metrics_json" in reg.keys() else {}
    if not stored:
        from app.db import connect
        c = connect()
        stored = json.loads(c.execute("SELECT metrics_json FROM model_registry WHERE id=?", (reg["id"],)).fetchone()[0]).get("test", {})
        c.close()
    out["test_stored_in_registry"] = {k: stored.get(k) for k in ("precision", "recall", "f1", "roc_auc", "average_precision", "confusion_matrix")}
    out["reproduces_registry"] = all(stored.get(k) == m[k] for k in ("precision", "recall", "roc_auc", "average_precision"))

    # ---------------- generalisation: region-blocked CV (same features, the registered hyper-parameters) ----------------
    dev = data[data["split"].isin(["train", "validation"])].reset_index(drop=True)
    params = {k: v for k, v in model.get_params().items() if k in ("n_estimators", "max_depth", "learning_rate", "min_child_weight")}
    out["spatial_block_cv"] = _spatial_cv(dev, "xgboost", params)
    out["temporal_validation"] = {"description": "train 2024-01..2025-03 -> validation 2025-04..06 -> test 2025-07..12 (forward in time)",
                                  "test_roc_auc": m["roc_auc"], "test_average_precision": m["average_precision"], "prevalence": m["prevalence"],
                                  "ap_lift_over_prevalence": round((m["average_precision"] or 0) / max(1e-9, m["prevalence"]), 2)}

    # ---------------- baselines and diagnostics ----------------
    out["baselines"] = _baselines(test)
    out["location_only_diagnostic"] = _location_only_auc(train, test)
    try:
        imp = model.get_booster().get_score(importance_type="gain")
        tot = sum(imp.values()) or 1
        out["feature_importance_gain"] = sorted(({"feature": feats[int(k[1:])] if k.startswith("f") and k[1:].isdigit() else k, "share": round(v / tot, 4)} for k, v in imp.items()), key=lambda r: -r["share"])
    except Exception as exc:  # noqa: BLE001
        out["feature_importance_gain"] = f"unavailable: {exc}"
    out["interpretation"] = (
        "Model score = Platt-calibrated ranking score on the 2025-Q2 labelled population; it is NOT a verified plume or leak probability. "
        "Skill is weak: judge by ROC-AUC and the lift of average precision over prevalence, not by accuracy (the classes are ~1:65).")
    path = DATASET_DIR / f"reevaluation_{out['evaluated_at']}.json"
    path.write_text(json.dumps(out, indent=2, default=str), encoding="utf-8")
    out["written_to"] = str(path)
    return out


if __name__ == "__main__":
    r = main()
    t = r["test_recomputed"]
    print(json.dumps({"model": f"{r['model']['name']} {r['model']['version']}", "reproduces_registry": r["reproduces_registry"],
                      "test": {k: t[k] for k in ("n", "positives", "prevalence", "precision", "recall", "f1", "roc_auc", "average_precision", "confusion_matrix")},
                      "class_wise": t["class_wise"], "spatial_block_cv": {k: v for k, v in r["spatial_block_cv"].items() if not isinstance(v, list)},
                      "baselines": r["baselines"], "location_only": r["location_only_diagnostic"], "leakage": r["leakage_checks"],
                      "dataset": {k: v for k, v in r["dataset"].items() if k != "missing_fraction"},
                      "top_features": r["feature_importance_gain"][:6] if isinstance(r["feature_importance_gain"], list) else r["feature_importance_gain"],
                      "written_to": r["written_to"]}, indent=1, default=str))
