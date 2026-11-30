"""Phase-2 development experiments for the supervised plume classifier.

Everything here uses ONLY the development periods (train 2024-01..2025-03 and
validation 2025-04..2025-06). The independent test period (2025-07..2025-12)
is never read by these functions; it is evaluated once, by
ml_supervised.final_test_evaluation, after the configuration is frozen.

Outputs are written to data/processed/supervised/experiments/*.json.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import numpy as np

from .ml_supervised import BLOCK_DEG, DATASET_DIR, apply_label_policy, load_dataset

EXP_DIR = DATASET_DIR / "experiments"
EXP_DIR.mkdir(parents=True, exist_ok=True)
DEV_SPLITS = ("train", "validation")

FEATURE_GROUPS = {
    "s5p_level": ["xch4_ppb", "spatial_deviation_ppb"],
    "quality": ["uncertainty_ppb", "aod"],
    "temporal": ["temporal_z", "temporal_delta_ppb"],
    "neighbourhood": ["local_enhancement_ppb", "neighbour_std_ppb", "neighbour_count"],
    "weather": ["wind_speed_ms", "wind_u_ms", "wind_v_ms", "temperature_2m_k", "precipitation_m"],
}
XGB_PARAMS = {"n_estimators": 150, "max_depth": 3, "learning_rate": 0.06, "min_child_weight": 1}  # v2.0.1 params
RF_PARAMS = {"n_estimators": 400, "max_depth": 10, "min_samples_leaf": 5}                       # v2.0.1 params


def _dev(policy: str = "v2_original") -> Any:
    data = apply_label_policy(load_dataset(), policy)
    return data[data["split"].isin(DEV_SPLITS)].reset_index(drop=True)


def _write(name: str, payload: dict) -> dict:
    payload["generated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    (EXP_DIR / f"{name}.json").write_text(json.dumps(payload, indent=2, default=str), encoding="utf-8")
    return payload


# ---------------------------------------------------------------------------
# 1. Dataset quality and label reliability
# ---------------------------------------------------------------------------

def dataset_quality() -> dict:
    """Label composition, sampling bias and site repetition (all splits are described; no model is fitted)."""
    import pandas as pd

    from .ml_labels import plume_events
    data = load_dataset()
    pos = data[data["label"] == 1]
    ev = pd.DataFrame(plume_events())
    em = ev.get("emission_kg_h")
    region = {"13_47": "Assam oil fields", "11_36": "Ahmedabad / Gujarat", "9_36": "Mumbai", "14_38": "Delhi NCR"}
    blocks = pos["block"].value_counts()
    out = {
        "label_states": {
            "verified_plume_positive": int((data["label"] == 1).sum()),
            "no_verified_plume_observed (EMIT scene, no plume)": int((data["label"] == 0).sum()),
            "unknown / not observed (excluded upstream)": "see dataset provenance unlabelled_excluded",
        },
        "positives_by_instrument_source": pos["label_source"].value_counts().to_dict(),
        "positives_with_emit_scene_coverage": {s: {"with": int(((pos["split"] == s) & pos["emit_covered"]).sum()),
                                                   "without (Tanager-targeted only)": int(((pos["split"] == s) & ~pos["emit_covered"]).sum())}
                                               for s in ("train", "validation", "test")},
        "distinct_positive_cells": int(pos["grid_cell"].nunique()),
        "positive_cell_months": int(len(pos)),
        "positive_cell_months_per_cell": pos.groupby("grid_cell").size().describe().round(2).to_dict(),
        "geographic_concentration": {
            "blocks_with_positives": int(blocks.size), "blocks_total": int(data["block"].nunique()),
            "top4_blocks_share_of_positives": round(float(blocks.head(4).sum() / len(pos)), 3),
            "top_blocks": {f"{b} ({region.get(b, '')})".strip(): int(n) for b, n in blocks.head(8).items()},
        },
        "repeat_site_leakage_in_temporal_split": {
            "validation_positives_at_cells_positive_in_train": _repeat(data, "validation", ("train",)),
            "test_positives_at_cells_positive_in_train_or_validation": _repeat(data, "test", ("train", "validation")),
        },
        "plume_emission_rate_kg_h": (lambda s: {"n_with_rate": int(s.notna().sum()), "n_without_rate": int(s.isna().sum()),
                                                 "median": float(s.median()), "p90": float(s.quantile(0.9)),
                                                 "n_ge_1000": int((s >= 1000).sum()), "n_ge_3000": int((s >= 3000).sum())})(
            pd.to_numeric(em, errors="coerce")) if em is not None else None,
        "resolution_note": ("Reference plumes are mapped at 30-60 m and are mostly < 1.5 t/h. A 27.75 km, 30-day TROPOMI median "
                            "dilutes such a source to well below the ~10-15 ppb single-overpass noise; only the largest or most "
                            "persistent sources can plausibly leave a column signal."),
        "temporal_alignment_note": ("Labels are matched by calendar month to the monthly composite; a plume seen on one day may be "
                                    "absent from most of the 30-day median, and intermittent sources may be missed by EMIT."),
    }
    return _write("dataset_quality", out)


def _repeat(data: Any, target: str, earlier: tuple[str, ...]) -> dict:
    seen = set(data[(data["split"].isin(earlier)) & (data["label"] == 1)]["grid_cell"])
    t = data[(data["split"] == target) & (data["label"] == 1)]
    return {"positives": int(len(t)), "at_previously_positive_cells": int(t["grid_cell"].isin(seen).sum())}


# ---------------------------------------------------------------------------
# 2. Spatial leakage / shortcut investigation (development data only)
# ---------------------------------------------------------------------------

def _cv(frame: Any, feats: list[str], algo: str = "xgboost", group: str = "block2", seeds=(42, 7, 99), folds: int = 5) -> dict:
    from sklearn.metrics import average_precision_score, roc_auc_score
    from sklearn.model_selection import StratifiedGroupKFold

    from .ml_supervised import BUILDERS
    y = frame["label"].to_numpy()
    groups = _groups(frame, group)
    aucs, aps, prevs = [], [], []
    for seed in seeds:
        for tr, te in StratifiedGroupKFold(n_splits=folds, shuffle=True, random_state=seed).split(frame, y, groups):
            a, b = frame.iloc[tr], frame.iloc[te]
            if b["label"].nunique() < 2 or a["label"].nunique() < 2:
                continue
            X_a, X_b = a[feats].astype(float), b[feats].astype(float)
            if algo == "logistic":
                from sklearn.linear_model import LogisticRegression
                from sklearn.pipeline import make_pipeline
                from sklearn.preprocessing import StandardScaler
                med = X_a.median()
                m = make_pipeline(StandardScaler(), LogisticRegression(class_weight="balanced", max_iter=2000)).fit(X_a.fillna(med), a["label"])
                p = m.predict_proba(X_b.fillna(med))[:, 1]
            else:
                params = XGB_PARAMS if algo == "xgboost" else RF_PARAMS
                pw = float((a["label"] == 0).sum() / max(1, (a["label"] == 1).sum()))
                med = X_a.median()
                m = BUILDERS[algo](params, pw).fit(X_a if algo == "xgboost" else X_a.fillna(med), a["label"])
                p = m.predict_proba(X_b if algo == "xgboost" else X_b.fillna(med))[:, 1]
            aucs.append(roc_auc_score(b["label"], p))
            aps.append(average_precision_score(b["label"], p))
            prevs.append(float(b["label"].mean()))
    return {"roc_auc_mean": round(float(np.mean(aucs)), 4), "roc_auc_sd": round(float(np.std(aucs)), 4),
            "ap_mean": round(float(np.mean(aps)), 4), "ap_lift": round(float(np.mean(aps) / np.mean(prevs)), 3),
            "folds": len(aucs), "grouping": group}


def _groups(frame: Any, group: str) -> Any:
    if group == "block2":
        return frame["block"]
    if group == "block4":
        return (np.floor(frame["lat"] / 4).astype(int).astype(str) + "_" + np.floor(frame["lon"] / 4).astype(int).astype(str))
    if group == "cell":
        return frame["grid_cell"]
    raise ValueError(group)


def _temporal(frame: Any, feats: list[str], algo: str = "xgboost") -> dict:
    """Train on the train period, score the validation period (development temporal check)."""
    from sklearn.metrics import average_precision_score, roc_auc_score

    from .ml_supervised import BUILDERS
    a, b = frame[frame["split"] == "train"], frame[frame["split"] == "validation"]
    pw = float((a["label"] == 0).sum() / max(1, (a["label"] == 1).sum()))
    med = a[feats].median()
    params = XGB_PARAMS if algo == "xgboost" else RF_PARAMS
    m = BUILDERS[algo](params, pw).fit(a[feats] if algo == "xgboost" else a[feats].fillna(med), a["label"])
    p = m.predict_proba(b[feats] if algo == "xgboost" else b[feats].fillna(med))[:, 1]
    seen = set(a[a["label"] == 1]["grid_cell"])
    new_site = ~b["grid_cell"].isin(seen)
    res = {"roc_auc": round(float(roc_auc_score(b["label"], p)), 4), "ap": round(float(average_precision_score(b["label"], p)), 4),
           "prevalence": round(float(b["label"].mean()), 4), "positives": int(b["label"].sum())}
    nb = b[new_site]
    res["new_sites_only"] = ({"positives": int(nb["label"].sum()), "roc_auc": round(float(roc_auc_score(nb["label"], p[new_site.to_numpy()])), 4)}
                             if nb["label"].nunique() == 2 else {"positives": int(nb["label"].sum()), "roc_auc": None})
    return res


def leakage_investigation() -> dict:
    """Is the model learning methane physics or location / site identity / sampling patterns?"""
    from .ml_supervised import FEATURES
    dev = _dev()
    dev = dev.assign(lat_f=dev["lat"], lon_f=dev["lon"])
    seen_cells = _site_history_feature(dev)
    out: dict[str, Any] = {"population": "development periods only (2024-01..2025-06)", "rows": int(len(dev)), "positives": int(dev["label"].sum())}
    out["v2_0_1_features"] = {g: _cv(dev, FEATURES, group=g) for g in ("cell", "block2", "block4")}
    out["v2_0_1_features"]["temporal_train_to_validation"] = _temporal(dev, FEATURES)
    out["location_only_lat_lon"] = {g: _cv(dev, ["lat_f", "lon_f"], group=g) for g in ("cell", "block2", "block4")}
    out["location_only_lat_lon"]["temporal_train_to_validation"] = _temporal(dev, ["lat_f", "lon_f"])
    out["site_history_lookup"] = seen_cells
    out["interpretation"] = (
        "Grouping by individual cell lets neighbouring cells of the same source cluster sit in train and test; 2 deg and 4 deg "
        "blocks remove that. A lat/lon-only model scoring high under a random/cell split but at chance under block CV indicates "
        "site memorisation; the satellite-feature model should be judged on block CV and on new sites only.")
    return _write("leakage_investigation", out)


def _site_history_feature(dev: Any) -> dict:
    """Trivial 'known emitter' rule on the validation period: predict plume where train had one."""
    from sklearn.metrics import average_precision_score, roc_auc_score
    train, val = dev[dev["split"] == "train"], dev[dev["split"] == "validation"]
    seen = val["grid_cell"].isin(set(train[train["label"] == 1]["grid_cell"])).astype(float)
    tp = int(((seen == 1) & (val["label"] == 1)).sum())
    return {"rule": "cell had a verified plume in the train period", "validation_roc_auc": round(float(roc_auc_score(val["label"], seen)), 4),
            "validation_ap": round(float(average_precision_score(val["label"], seen)), 4),
            "validation_precision": round(tp / max(1, int(seen.sum())), 4), "validation_recall": round(tp / max(1, int(val["label"].sum())), 4),
            "note": "Uses no satellite data. If it beats the satellite model on the temporal split, that split rewards site memory."}


# ---------------------------------------------------------------------------
# 3. Feature ablation and label-policy experiments
# ---------------------------------------------------------------------------

def ablation(policies=("v2_original", "matched_coverage", "pure_negatives", "matched_pure", "strong_plumes")) -> dict:
    groups = list(FEATURE_GROUPS)
    all_feats = [f for g in groups for f in FEATURE_GROUPS[g]]
    configs = {"all": all_feats}
    for g in groups:
        configs[f"without_{g}"] = [f for f in all_feats if f not in FEATURE_GROUPS[g]]
        configs[f"only_{g}"] = FEATURE_GROUPS[g]
    configs["methane_core (level+temporal+neighbourhood)"] = FEATURE_GROUPS["s5p_level"] + FEATURE_GROUPS["temporal"] + FEATURE_GROUPS["neighbourhood"]
    configs["methane_core+quality"] = configs["methane_core (level+temporal+neighbourhood)"] + FEATURE_GROUPS["quality"]
    out: dict[str, Any] = {"groups": FEATURE_GROUPS, "params": {"xgboost": XGB_PARAMS, "random_forest": RF_PARAMS},
                           "cv": "StratifiedGroupKFold 5 folds x 3 seeds; development periods only", "results": {}}
    for policy in policies:
        dev = _dev(policy)
        res: dict[str, Any] = {"rows": int(len(dev)), "positives": int(dev["label"].sum()), "positive_cells": int(dev[dev["label"] == 1]["grid_cell"].nunique())}
        for name, feats in configs.items():
            res[name] = {"block2": _cv(dev, feats, group="block2"), "block4": _cv(dev, feats, group="block4")}
        res["all_random_forest"] = {"block2": _cv(dev, all_feats, "random_forest", "block2"), "block4": _cv(dev, all_feats, "random_forest", "block4")}
        res["all_logistic_baseline"] = {"block2": _cv(dev, all_feats, "logistic", "block2"), "block4": _cv(dev, all_feats, "logistic", "block4")}
        res["single_local_enhancement"] = _single(dev, "local_enhancement_ppb")
        res["single_temporal_delta"] = _single(dev, "temporal_delta_ppb", sign=-1)
        out["results"][policy] = res
    return _write("ablation", out)


def _single(dev: Any, feat: str, sign: int = 1) -> dict:
    from sklearn.metrics import average_precision_score, roc_auc_score
    s = sign * dev[feat].fillna(dev[feat].median())
    return {"roc_auc": round(float(roc_auc_score(dev["label"], s)), 4), "ap_lift": round(float(average_precision_score(dev["label"], s) / dev["label"].mean()), 3)}


def run_all() -> dict:
    return {"dataset_quality": dataset_quality(), "leakage": leakage_investigation(), "ablation": ablation()}
