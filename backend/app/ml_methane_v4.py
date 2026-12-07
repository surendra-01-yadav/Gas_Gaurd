"""Methane supervised ML v4: label-quality, feature and model study with an untouched 2026 external validation.

Task (unchanged): per Sentinel-5P 27.75 km cell-month, VERIFIED PLUME (Carbon Mapper / NASA EMIT) vs VERIFIED NO PLUME
under adequate EMIT observation. Not a pipeline-leak label. No synthetic rows, no location features.

PROTOCOL (fixed in code before any v4 result was produced; stored verbatim in every record)
  data          development = 2024-01..2025-06 rows of plume-ds-fa8c817322e1 (+ v4 labels and features, file untouched)
                holdout_2025h2 = the original 2025-07..2025-12 test split (read by v2.0.1, v2.1 and v3, so NOT independent
                any more; reported for continuity only)
                external_2026 = 2026-01..2026-10, built after the v2/v3 studies, never read by any earlier model;
                scored exactly once, after every v4 choice is frozen
  yardstick     every development comparison is scored on the SAME labels: label_v4 in {0,1} (verified positive vs
                verified negative under adequate observation), whatever label policy the model was trained on
  validation    spatially blocked CV: StratifiedGroupKFold, 5 folds on 2-deg blocks; selection seeds (42, 7),
                confirmation seeds (11, 23, 57) re-scored on fresh fold assignments to limit selection optimism;
                leave-one-region-out (5 macro-regions); forward in time (fit 2024, score 2025-H1)
  stages        1 label policy  2 feature ablation  3 algorithms (fixed configs)  4 imbalance strategies
                5 hyper-parameter search  6 calibration + thresholds (out-of-fold only)  7 freeze  8 final read
  selection     mean spatial-CV average precision on the yardstick; a smaller / simpler option wins ties within 0.002;
                the selected model must beat the best single-feature ranking under the same CV
  thresholds    from out-of-fold calibrated development predictions only: balanced (max F1), high-confidence
                (max precision with recall >= 0.10), high-sensitivity (recall >= 0.70)
  promotion     GATES below, all required; even a full pass only registers a CANDIDATE - activation stays a
                separate, explicit governance.promote() call
"""
from __future__ import annotations

import hashlib
import json
import platform
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import numpy as np

from .ml_supervised import FEATURES as V2_FEATURES
from .ml_v4_data import NEW_FEATURES, V4_DIR

ROOT = Path(__file__).resolve().parents[1]
EXP_DIR = ROOT / "data/processed/supervised/experiments"
FIG_DIR = ROOT.parent / "docs/ml_v4/figures"
MODEL_DIR = ROOT / "data/models"
PROTOCOL = __doc__.split("PROTOCOL")[1].strip()
SEL_SEEDS, CONF_SEEDS = (42, 7), (11, 23, 57)
TIE = 0.002
REGIONS = {
    "west": lambda la, lo: lo < 75,
    "north": lambda la, lo: (lo >= 75) & (lo < 84) & (la >= 26),
    "central": lambda la, lo: (lo >= 75) & (lo < 84) & (la >= 20) & (la < 26),
    "south": lambda la, lo: (lo >= 75) & (lo < 84) & (la < 20),
    "east": lambda la, lo: lo >= 84,
}
LABEL_POLICIES = {
    "v2_original": "Positive = catalogued plume in cell-month; negative = EMIT scene covering the cell centre, no plume in the cell.",
    "v4_adequate": "Positive as v2; negative only with >= 50% EMIT coverage of the cell box and no plume in the 8 neighbours "
                   "that month or in the same cell +-1 month; everything else UNKNOWN (excluded, never flipped).",
    "v4_survey_matched": "v4_adequate, and positives outside the systematic EMIT survey (targeted Tanager acquisitions in "
                         "cells EMIT did not observe that month) are UNKNOWN, so both classes come from one observing population.",
}
FEATURE_GROUPS = {
    "concentration": ["xch4_ppb"],
    "anomalies": ["spatial_deviation_ppb", "temporal_z", "temporal_delta_ppb", "hist12_deviation_ppb"],
    "neighbourhood": ["local_enhancement_ppb", "neighbour_std_ppb", "neighbour_count"],
    "meteorology": ["wind_speed_ms", "wind_u_ms", "wind_v_ms", "wind_dir_sin", "wind_dir_cos", "temperature_2m_k", "precipitation_m",
                    "relative_humidity_pct", "pressure_anomaly_pa"],
    "observation_quality": ["uncertainty_ppb", "aod", "n_valid_retrievals", "solar_zenith_deg"],
}
F_V2 = list(V2_FEATURES)  # the active model's 15 features
F_V2_CLEAN = [f for f in F_V2 if f != "quality_limited"]  # quality_limited is constant 0 in every row (audit)
F_ALL = F_V2_CLEAN + list(NEW_FEATURES)
LIVE_COMPUTABLE = set(F_V2) | {k for k, v in NEW_FEATURES.items() if v[1]}

GATES = {
    "external_pr_auc_gain_ci_above_zero": "paired cell-bootstrap 95% CI of (candidate AP - active AP) on external_2026 lies above 0",
    "external_roc_auc_ge_0.65": "ROC-AUC >= 0.65 on external_2026",
    "external_precision_and_recall_improved": "at each model's own balanced threshold, candidate precision > active precision "
                                              "AND candidate recall >= active recall on external_2026",
    "spatial_cv_meets_v2_criteria": "development spatial CV (confirmation seeds) ROC-AUC >= 0.65 and AP >= 2x prevalence",
    "temporal_generalisation_improved": "forward-in-time (2024 -> 2025-H1) ROC-AUC >= 0.60 and above the active configuration's",
    "calibration_reliable": "external_2026 ECE <= 0.02 and Brier skill score vs prevalence > 0",
    "sufficient_independent_positives": "external_2026 has >= 50 positive cell-months, >= 15 positive cells and >= 10 positives "
                                        "in cells never positive in development",
    "features_computable_live": "every model feature is produced by the live pipeline today",
}


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


# =========================================================================== data
def load_development() -> Any:
    import pandas as pd
    d = pd.read_csv(V4_DIR / "development_v4.csv")
    d["period"] = d["period"].astype(str)
    return d


def load_external() -> Any:
    import pandas as pd
    d = pd.read_csv(V4_DIR / "external_2026.csv")
    d["period"] = d["period"].astype(str)
    return d


def policy_labels(d: Any, policy: str) -> np.ndarray:
    if policy == "v2_original":
        return d["label"].to_numpy(int)
    y = d["label_v4"].to_numpy(int).copy()
    if policy == "v4_survey_matched":
        y[(y == 1) & ~d["positive_in_emit_survey"].astype(bool).to_numpy()] = -1
    return y


# =========================================================================== models
class FocalXGB:
    """XGBoost with a focal-loss objective (gamma, alpha); gradients by central differences on the raw margin."""

    def __init__(self, params: dict, seed: int, gamma: float = 2.0, alpha: float = 0.75):
        self.params, self.seed, self.gamma, self.alpha = params, seed, gamma, alpha

    def _loss(self, x, y):
        p = np.clip(1 / (1 + np.exp(-x)), 1e-7, 1 - 1e-7)
        return -(y * self.alpha * (1 - p) ** self.gamma * np.log(p) + (1 - y) * (1 - self.alpha) * p ** self.gamma * np.log(1 - p))

    def fit(self, X, y):
        import xgboost as xgb
        y = np.asarray(y, float)

        def obj(margin, dtrain):
            e = 1e-3
            lp, l0, lm = self._loss(margin + e, y), self._loss(margin, y), self._loss(margin - e, y)
            return (lp - lm) / (2 * e), np.maximum((lp - 2 * l0 + lm) / e ** 2, 1e-6)
        p = self.params
        self.booster = xgb.train({"max_depth": p.get("max_depth", 3), "eta": p.get("learning_rate", 0.05), "subsample": 0.8,
                                  "colsample_bytree": 0.8, "min_child_weight": p.get("min_child_weight", 2), "lambda": p.get("reg_lambda", 2.0),
                                  "seed": self.seed, "nthread": 4, "base_score": 0.5},
                                 xgb.DMatrix(np.asarray(X, float), label=y, missing=np.nan), num_boost_round=p.get("n_estimators", 200), obj=obj)
        return self

    def predict_proba(self, X):
        import xgboost as xgb
        m = self.booster.predict(xgb.DMatrix(np.asarray(X, float), missing=np.nan), output_margin=True)
        q = 1 / (1 + np.exp(-m))
        return np.column_stack([1 - q, q])


DEFAULTS = {
    "logistic": {"C": 0.3},
    "xgboost": {"n_estimators": 200, "max_depth": 3, "learning_rate": 0.05, "min_child_weight": 2, "subsample": 0.8, "colsample_bytree": 0.8, "reg_lambda": 2.0},
    "lightgbm": {"n_estimators": 200, "num_leaves": 8, "learning_rate": 0.05, "min_child_samples": 30, "subsample": 0.8, "colsample_bytree": 0.8, "reg_lambda": 2.0},
    "catboost": {"iterations": 300, "depth": 4, "learning_rate": 0.05, "l2_leaf_reg": 3.0},
    "random_forest": {"n_estimators": 400, "max_depth": 10, "min_samples_leaf": 5},
    "extra_trees": {"n_estimators": 500, "max_depth": 10, "min_samples_leaf": 5},
    "hist_gb": {"max_depth": 3, "learning_rate": 0.05, "max_iter": 250, "l2_regularization": 1.0},
}
SIMPLICITY = ["logistic", "hist_gb", "xgboost", "lightgbm", "catboost", "random_forest", "extra_trees"]


def build(algo: str, params: dict, pos_weight: float, seed: int, weighted: bool = True):
    from sklearn.impute import SimpleImputer
    from sklearn.pipeline import make_pipeline
    pw = pos_weight if weighted else 1.0
    p = {**DEFAULTS.get(algo, {}), **params}
    if algo == "logistic":
        from sklearn.linear_model import LogisticRegression
        from sklearn.preprocessing import StandardScaler
        return make_pipeline(SimpleImputer(strategy="median"), StandardScaler(),
                             LogisticRegression(C=p["C"], class_weight="balanced" if weighted else None, max_iter=3000))
    if algo == "xgboost":
        from xgboost import XGBClassifier
        return XGBClassifier(**p, scale_pos_weight=pw, eval_metric="aucpr", tree_method="hist", random_state=seed, n_jobs=4, verbosity=0)
    if algo == "lightgbm":
        from lightgbm import LGBMClassifier
        return LGBMClassifier(**p, subsample_freq=1, scale_pos_weight=pw, random_state=seed, n_jobs=4, verbose=-1)
    if algo == "catboost":
        from catboost import CatBoostClassifier
        return CatBoostClassifier(**p, scale_pos_weight=pw, random_seed=seed, thread_count=4, verbose=0, allow_writing_files=False)
    if algo == "random_forest":
        from sklearn.ensemble import RandomForestClassifier
        return make_pipeline(SimpleImputer(strategy="median"), RandomForestClassifier(
            **p, class_weight="balanced_subsample" if weighted else None, random_state=seed, n_jobs=4))
    if algo == "extra_trees":
        from sklearn.ensemble import ExtraTreesClassifier
        return make_pipeline(SimpleImputer(strategy="median"), ExtraTreesClassifier(
            **p, class_weight="balanced_subsample" if weighted else None, random_state=seed, n_jobs=4))
    if algo == "hist_gb":
        from sklearn.ensemble import HistGradientBoostingClassifier
        return HistGradientBoostingClassifier(**p, class_weight="balanced" if weighted else None, random_state=seed)
    raise ValueError(algo)


def fit_model(algo: str, params: dict, X, y, seed: int, strategy: str = "weighted"):
    """Fit with an imbalance strategy. Returns an object with predict_proba."""
    X, y = np.asarray(X, float), np.asarray(y, int)
    pw = float((y == 0).sum() / max(1, (y == 1).sum()))
    rng = np.random.default_rng(seed)
    if strategy == "weighted":
        return build(algo, params, pw, seed).fit(X, y)
    if strategy == "unweighted":
        return build(algo, params, 1.0, seed, weighted=False).fit(X, y)
    if strategy == "undersample_10to1":
        pos, neg = np.flatnonzero(y == 1), np.flatnonzero(y == 0)
        keep = np.concatenate([pos, rng.choice(neg, min(len(neg), 10 * len(pos)), replace=False)])
        return build(algo, params, 10.0 if len(neg) >= 10 * len(pos) else pw, seed).fit(X[keep], y[keep])
    if strategy == "hard_negative_mining":
        first = build(algo, params, pw, seed).fit(X, y)
        s = first.predict_proba(X)[:, 1]
        pos, neg = np.flatnonzero(y == 1), np.flatnonzero(y == 0)
        hard = neg[np.argsort(-s[neg])][: int(0.3 * len(neg))]
        rest = np.setdiff1d(neg, hard)
        keep = np.concatenate([pos, hard, rng.choice(rest, int(0.2 * len(rest)), replace=False)])
        return build(algo, params, float((y[keep] == 0).sum() / max(1, len(pos))), seed).fit(X[keep], y[keep])
    if strategy == "focal_loss":
        if algo != "xgboost":
            raise ValueError("focal loss implemented for xgboost only")
        return FocalXGB(params, seed).fit(X, y)
    raise ValueError(strategy)


# =========================================================================== metrics
def ranking(y, p) -> dict:
    from sklearn.metrics import average_precision_score, roc_auc_score
    y = np.asarray(y, int)
    if len(set(y.tolist())) < 2:
        return {"ap": None, "auc": None, "n": int(len(y)), "pos": int(y.sum())}
    return {"ap": round(float(average_precision_score(y, p)), 4), "auc": round(float(roc_auc_score(y, p)), 4),
            "n": int(len(y)), "pos": int(y.sum()), "prevalence": round(float(y.mean()), 5)}


def ece(y, p, bins: int = 10) -> float:
    y, p = np.asarray(y, float), np.asarray(p, float)
    edges = np.quantile(p, np.linspace(0, 1, bins + 1))
    e = 0.0
    for i in range(bins):
        k = (p >= edges[i]) & ((p <= edges[i + 1]) if i == bins - 1 else (p < edges[i + 1]))
        if k.any():
            e += k.mean() * abs(p[k].mean() - y[k].mean())
    return float(e)


def full_metrics(y, p, thr: float) -> dict:
    """Every threshold and ranking metric the report needs."""
    from sklearn.metrics import matthews_corrcoef
    y, p = np.asarray(y, int), np.asarray(p, float)
    pred = (p >= thr).astype(int)
    tp, fp = int(((pred == 1) & (y == 1)).sum()), int(((pred == 1) & (y == 0)).sum())
    fn, tn = int(((pred == 0) & (y == 1)).sum()), int(((pred == 0) & (y == 0)).sum())
    prec = tp / (tp + fp) if tp + fp else 0.0
    rec = tp / (tp + fn) if tp + fn else 0.0
    spec = tn / (tn + fp) if tn + fp else 0.0
    prev = float(y.mean())
    brier = float(np.mean((p - y) ** 2))
    return {**ranking(y, p), "threshold": round(float(thr), 5), "accuracy": round((tp + tn) / len(y), 4), "precision": round(prec, 4),
            "recall": round(rec, 4), "f1": round(2 * prec * rec / (prec + rec), 4) if prec + rec else 0.0, "specificity": round(spec, 4),
            "balanced_accuracy": round((rec + spec) / 2, 4), "mcc": round(float(matthews_corrcoef(y, pred)), 4) if len(set(pred)) > 1 else 0.0,
            "false_positive_rate": round(fp / (fp + tn), 4) if fp + tn else None, "npv": round(tn / (tn + fn), 4) if tn + fn else None,
            "confusion_matrix": {"tn": tn, "fp": fp, "fn": fn, "tp": tp}, "brier": round(brier, 5),
            "brier_skill_vs_prevalence": round(1 - brier / max(1e-12, prev * (1 - prev)), 4), "ece": round(ece(y, p), 5),
            "flagged": tp + fp}


def thresholds_from_oof(y, p) -> dict:
    from sklearn.metrics import precision_recall_curve
    pr, rc, th = precision_recall_curve(y, p)
    pr, rc = pr[:-1], rc[:-1]
    f1 = 2 * pr * rc / np.maximum(pr + rc, 1e-12)
    out = {"balanced_max_f1": float(th[int(np.argmax(f1))])}
    # high-confidence is never looser than balanced (fix after the 2026-12-07 run, where max-F1 recall was < 0.10 and the
    # recall floor pushed "high confidence" below the balanced threshold; found on out-of-fold data, not on a test set)
    ok = (rc >= 0.10) & (th >= out["balanced_max_f1"])
    out["high_confidence"] = float(th[ok][int(np.argmax(pr[ok]))]) if ok.any() else out["balanced_max_f1"]
    ok = rc >= 0.70
    out["high_sensitivity"] = float(th[ok].max()) if ok.any() else float(th.min())
    return out


def cluster_bootstrap(frame, y, scores: dict[str, np.ndarray], n: int = 1000, seed: int = 0, pairs=()) -> dict:
    """95% CIs (resampling grid cells) for AP/AUC of each score, and for paired AP/AUC differences."""
    from sklearn.metrics import average_precision_score, roc_auc_score
    rng = np.random.default_rng(seed)
    cells = frame["grid_cell"].to_numpy()
    uniq = np.unique(cells)
    idx = {c: np.flatnonzero(cells == c) for c in uniq}
    y = np.asarray(y, int)
    acc: dict[str, list] = {f"{k}:{m}": [] for k in scores for m in ("ap", "auc")}
    for a, b in pairs:
        acc[f"{a}-{b}:ap_diff"], acc[f"{a}-{b}:auc_diff"] = [], []
    for _ in range(n):
        ix = np.concatenate([idx[c] for c in rng.choice(uniq, len(uniq), replace=True)])
        if len(set(y[ix].tolist())) < 2:
            continue
        res = {}
        for k, s in scores.items():
            res[k] = (average_precision_score(y[ix], s[ix]), roc_auc_score(y[ix], s[ix]))
            acc[f"{k}:ap"].append(res[k][0])
            acc[f"{k}:auc"].append(res[k][1])
        for a, b in pairs:
            acc[f"{a}-{b}:ap_diff"].append(res[a][0] - res[b][0])
            acc[f"{a}-{b}:auc_diff"].append(res[a][1] - res[b][1])
    return {k: [round(float(np.quantile(v, 0.025)), 4), round(float(np.quantile(v, 0.975)), 4)] for k, v in acc.items() if v}


# =========================================================================== cross-validation
def spatial_oof(dev, feats: list[str], algo: str, params: dict, train_y: np.ndarray, eval_y: np.ndarray, seeds=SEL_SEEDS,
                strategy: str = "weighted", groups: str = "block") -> dict:
    """Spatially blocked CV. Trains on fold rows labelled under the training policy; scores fold rows on the yardstick."""
    from sklearn.model_selection import StratifiedGroupKFold
    X = dev[feats].astype(float).replace([np.inf, -np.inf], np.nan).to_numpy()
    g = dev[groups].to_numpy()
    strat = (eval_y == 1).astype(int)
    oof = np.zeros((len(seeds), len(dev)))
    aps, aucs, prevs = [], [], []
    for si, seed in enumerate(seeds):
        for tr, te in StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=seed).split(X, strat, g):
            tr = tr[train_y[tr] >= 0]
            m = fit_model(algo, params, X[tr], train_y[tr], seed, strategy)
            oof[si, te] = m.predict_proba(X[te])[:, 1]
            k = te[eval_y[te] >= 0]
            r = ranking(eval_y[k], oof[si, k])
            if r["ap"] is not None:
                aps.append(r["ap"])
                aucs.append(r["auc"])
                prevs.append(r["prevalence"])
    mask = eval_y >= 0
    return {"ap_mean": round(float(np.mean(aps)), 4), "ap_sd": round(float(np.std(aps)), 4), "auc_mean": round(float(np.mean(aucs)), 4),
            "auc_sd": round(float(np.std(aucs)), 4), "prevalence": round(float(np.mean(prevs)), 5),
            "ap_lift": round(float(np.mean(aps) / np.mean(prevs)), 3), "folds": len(aps), "seeds": list(seeds),
            "pooled": ranking(eval_y[mask], oof.mean(axis=0)[mask]), "_oof": oof.mean(axis=0)}


def leave_region_out(dev, feats, algo, params, train_y, eval_y, strategy="weighted") -> dict:
    X = dev[feats].astype(float).replace([np.inf, -np.inf], np.nan).to_numpy()
    la, lo = dev["lat"].to_numpy(), dev["lon"].to_numpy()
    out = {}
    for name, rule in REGIONS.items():
        k = rule(la, lo)
        tr = np.flatnonzero(~k & (train_y >= 0))
        te = np.flatnonzero(k & (eval_y >= 0))
        if eval_y[te].sum() < 5:
            out[name] = {"skipped": f"{int(eval_y[te].sum())} positives (< 5)"}
            continue
        p = fit_model(algo, params, X[tr], train_y[tr], 42, strategy).predict_proba(X[te])[:, 1]
        out[name] = ranking(eval_y[te], p)
    ok = [v for v in out.values() if "auc" in v and v["auc"] is not None]
    out["_mean"] = {"auc": round(float(np.mean([v["auc"] for v in ok])), 4), "ap_lift": round(float(np.mean([v["ap"] / v["prevalence"] for v in ok])), 3)}
    return out


def forward_in_time(dev, feats, algo, params, train_y, eval_y, strategy="weighted") -> dict:
    X = dev[feats].astype(float).replace([np.inf, -np.inf], np.nan).to_numpy()
    per = dev["period"].to_numpy()
    tr = np.flatnonzero((per <= "2024-12") & (train_y >= 0))
    te = np.flatnonzero((per > "2024-12") & (eval_y >= 0))
    p = fit_model(algo, params, X[tr], train_y[tr], 42, strategy).predict_proba(X[te])[:, 1]
    seen = set(dev.loc[(per <= "2024-12") & (eval_y == 1), "grid_cell"])
    new = ~dev["grid_cell"].iloc[te].isin(seen).to_numpy()
    return {"fit": "2024-01..2024-12", "score": "2025-01..2025-06", **ranking(eval_y[te], p),
            "new_site_positives": int(eval_y[te][new].sum()), "new_sites_vs_all_negatives": ranking(eval_y[te][new | (eval_y[te] == 0)], p[new | (eval_y[te] == 0)])}


# =========================================================================== the study
MISSINGNESS_MAX_DEVIATION = 0.05


def missingness_audit(dev, yard: np.ndarray) -> dict:
    """ROC-AUC of 'feature is missing' against the yardstick labels; |AUC - 0.5| > 0.05 blocks the feature."""
    from sklearn.metrics import roc_auc_score
    m = yard >= 0
    out = {}
    for f in F_ALL:
        miss = dev[f].isna().to_numpy()[m]
        auc = float(roc_auc_score(yard[m], miss.astype(float))) if 0 < miss.sum() < len(miss) else 0.5
        out[f] = {"missing_fraction": round(float(miss.mean()), 4), "indicator_auc": round(auc, 4),
                  "blocked": abs(auc - 0.5) > MISSINGNESS_MAX_DEVIATION}
    return out


def _choose(results: dict[str, dict], order: list[str]) -> str:
    top = max(r["ap_mean"] for r in results.values())
    return next(k for k in order if k in results and results[k]["ap_mean"] >= top - TIE)


def _strip(r: dict) -> dict:
    return {k: v for k, v in r.items() if not k.startswith("_")}


def _sample_params(algo: str, n: int, rng) -> list[dict]:
    space = {
        "xgboost": {"n_estimators": [100, 200, 400], "max_depth": [2, 3, 4, 5], "learning_rate": [0.02, 0.05, 0.1], "min_child_weight": [1, 5, 20],
                    "subsample": [0.7, 0.9], "colsample_bytree": [0.6, 0.9], "reg_lambda": [1.0, 5.0, 20.0]},
        "lightgbm": {"n_estimators": [100, 200, 400], "num_leaves": [4, 8, 16, 31], "learning_rate": [0.02, 0.05, 0.1],
                     "min_child_samples": [10, 30, 80], "subsample": [0.7, 0.9], "colsample_bytree": [0.6, 0.9], "reg_lambda": [1.0, 5.0, 20.0]},
        "catboost": {"iterations": [200, 400], "depth": [3, 4, 6], "learning_rate": [0.03, 0.08], "l2_leaf_reg": [1.0, 3.0, 10.0]},
        "hist_gb": {"max_depth": [2, 3, 4], "learning_rate": [0.02, 0.05, 0.1], "max_iter": [150, 300], "l2_regularization": [0.0, 1.0, 10.0]},
        "random_forest": {"n_estimators": [400], "max_depth": [4, 6, 10, None], "min_samples_leaf": [5, 20, 50]},
        "extra_trees": {"n_estimators": [500], "max_depth": [4, 6, 10, None], "min_samples_leaf": [5, 20, 50]},
        "logistic": {"C": [0.01, 0.03, 0.1, 0.3, 1.0, 3.0]},
    }[algo]
    out, seen = [], set()
    while len(out) < n and len(seen) < 500:
        p = {k: v[int(rng.integers(len(v)))] for k, v in space.items()}
        key = json.dumps(p, sort_keys=True, default=str)
        if key not in seen:
            seen.add(key)
            out.append(p)
    return out


def development_study(log: Callable[[str], None] = print, hpo_trials: int = 16) -> dict:
    """Stages 1-6. Development rows only (2024-01..2025-06). Returns the frozen choice and every intermediate result."""
    dev_all = load_development()
    dev = dev_all[dev_all["split"].isin(["train", "validation"])].reset_index(drop=True)
    yard = policy_labels(dev, "v4_adequate")
    rec: dict[str, Any] = {"sizes": {"development_rows": int(len(dev)),
                                     "yardstick_labelled": int((yard >= 0).sum()), "yardstick_positives": int((yard == 1).sum()),
                                     "yardstick_positive_cells": int(dev.loc[yard == 1, "grid_cell"].nunique())}}
    base_cfg = ("xgboost", DEFAULTS["xgboost"])
    # guard: a feature whose missingness alone ranks the labels is a hidden time / place proxy -> never a candidate
    rec["missingness_audit"] = missingness_audit(dev, yard)
    blocked = [f for f, r in rec["missingness_audit"].items() if r["blocked"]]
    if blocked:
        raise RuntimeError(f"Missingness is informative for {blocked}; fix the feature definition before running the study.")

    # stage 0: single-feature rankings under the same yardstick (no fitting)
    m = yard >= 0
    rec["single_feature_dev"] = {f: ranking(yard[m], dev[f].astype(float).fillna(dev[f].median()).to_numpy()[m])
                                 for f in ("local_enhancement_ppb", "spatial_deviation_ppb", "xch4_ppb", "temporal_z", "hist12_deviation_ppb")}
    best_single_ap = max(v["ap"] for v in rec["single_feature_dev"].values())
    # stage 1: label policy (xgboost + lightgbm fixed configs, cleaned v2 features)
    log("stage 1 label policy")
    st1 = {}
    for pol in LABEL_POLICIES:
        ty = policy_labels(dev, pol)
        st1[pol] = {a: _strip(spatial_oof(dev, F_V2_CLEAN, a, DEFAULTS[a], ty, yard)) | {"train_positives": int((ty == 1).sum()),
                                                                                       "train_negatives": int((ty == 0).sum())}
                    for a in ("xgboost", "lightgbm")}
    rec["stage1_label_policy"] = st1
    pol_score = {p: {"ap_mean": float(np.mean([st1[p][a]["ap_mean"] for a in st1[p]]))} for p in st1}
    policy = _choose(pol_score, ["v4_adequate", "v2_original", "v4_survey_matched"])
    rec["stage1_choice"] = {"policy": policy, "mean_ap": pol_score, "rule": "mean of the two algorithms' spatial-CV AP; ties -> cleaner labels"}
    ty = policy_labels(dev, policy)

    # stage 2: feature ablation with the base configuration
    log("stage 2 features")
    sets = {"v2_active_15": F_V2, "v2_clean_14": F_V2_CLEAN, "all_v4_21": F_ALL,
            "methane_only": FEATURE_GROUPS["concentration"] + FEATURE_GROUPS["anomalies"] + FEATURE_GROUPS["neighbourhood"]}
    for g, cols in FEATURE_GROUPS.items():
        sets[f"all_minus_{g}"] = [f for f in F_ALL if f not in cols]
    for f in NEW_FEATURES:
        sets[f"v2_clean_plus_{f}"] = F_V2_CLEAN + [f]
    st2 = {k: _strip(spatial_oof(dev, v, *base_cfg, ty, yard)) | {"n_features": len(v)} for k, v in sets.items()}
    rec["stage2_feature_ablation"] = st2
    # greedy forward add of new features that individually help by > TIE, on top of v2_clean_14
    base_ap = st2["v2_clean_14"]["ap_mean"]
    helpful = [f for f in NEW_FEATURES if st2[f"v2_clean_plus_{f}"]["ap_mean"] > base_ap + TIE]
    if helpful:
        sets["v2_clean_plus_helpful"] = F_V2_CLEAN + helpful
        st2["v2_clean_plus_helpful"] = _strip(spatial_oof(dev, sets["v2_clean_plus_helpful"], *base_cfg, ty, yard)) | {"n_features": len(sets["v2_clean_plus_helpful"])}
    cands = {k: st2[k] for k in ("v2_clean_14", "v2_clean_plus_helpful", "all_v4_21", "methane_only") if k in st2}
    order = sorted(cands, key=lambda k: st2[k]["n_features"])
    fs = _choose(cands, order)
    feats = sets[fs]
    rec["stage2_choice"] = {"feature_set": fs, "features": feats, "helpful_new_features": helpful,
                            "rule": "highest spatial-CV AP among v2_clean_14 / +helpful / all / methane_only; fewer features win ties"}

    # stage 3: algorithms (fixed configurations) + reference rankings
    log("stage 3 algorithms")
    st3, oofs = {}, {}
    for a in SIMPLICITY:
        r = spatial_oof(dev, feats, a, DEFAULTS[a], ty, yard)
        oofs[a] = r.pop("_oof")
        st3[a] = r
    rec["stage3_algorithms"] = st3
    top2 = sorted([a for a in st3 if a in ("xgboost", "lightgbm", "catboost", "hist_gb")], key=lambda a: -st3[a]["ap_mean"])[:2]

    # stage 4: imbalance strategies on the two best boosting families
    log("stage 4 imbalance")
    st4 = {}
    for a in top2:
        for s in ("weighted", "unweighted", "undersample_10to1", "hard_negative_mining") + (("focal_loss",) if a == "xgboost" else ()):
            st4[f"{a}|{s}"] = _strip(spatial_oof(dev, feats, a, DEFAULTS[a], ty, yard, strategy=s))
    rec["stage4_imbalance"] = st4

    # stage 5: random hyper-parameter search (selection seeds), best strategy per family
    log("stage 5 hpo")
    rng = np.random.default_rng(2026)
    st5 = {}
    for a in top2:
        strat = max((k for k in st4 if k.startswith(a + "|")), key=lambda k: st4[k]["ap_mean"]).split("|")[1]
        trials = [{"params": DEFAULTS[a], **_strip(st4[f"{a}|{strat}"])}]
        for p in _sample_params(a, hpo_trials, rng):
            trials.append({"params": p, **_strip(spatial_oof(dev, feats, a, {**DEFAULTS[a], **p}, ty, yard, strategy=strat))})
        best = max(trials, key=lambda t: t["ap_mean"])
        st5[a] = {"strategy": strat, "best": best, "trials": trials}
    rec["stage5_hpo"] = {a: {"strategy": v["strategy"], "best": v["best"], "n_trials": len(v["trials"]),
                             "trials": [{"ap": t["ap_mean"], "auc": t["auc_mean"], **t["params"]} for t in v["trials"]]} for a, v in st5.items()}

    # finalists, re-scored on fresh confirmation seeds (limits the optimism of picking the max over many trials)
    log("confirmation")
    finalists = {a: (a, {**DEFAULTS[a], **st5[a]["best"]["params"]}, st5[a]["strategy"]) for a in st5}
    for a in ("logistic", "random_forest", "extra_trees"):
        finalists[a] = (a, DEFAULTS[a], "weighted")
    conf, conf_oof = {}, {}
    for k, (a, p, s) in finalists.items():
        r = spatial_oof(dev, feats, a, p, ty, yard, seeds=CONF_SEEDS, strategy=s)
        conf_oof[k] = r.pop("_oof")
        conf[k] = r
    # the active model's configuration (v2.0.1 XGBoost settings, v2 labels, 15 features) under the same folds + yardstick
    act = spatial_oof(dev, F_V2, "xgboost", {"n_estimators": 150, "max_depth": 3, "learning_rate": 0.06, "min_child_weight": 5},
                      policy_labels(dev, "v2_original"), yard, seeds=CONF_SEEDS)
    act.pop("_oof")
    rec["confirmation_cv"] = {"candidates": conf, "active_configuration_v2_0_1": act}
    eligible = {k: v for k, v in conf.items() if v["ap_mean"] > best_single_ap}
    if not eligible:
        rec["frozen"] = None
        rec["outcome"] = f"No model beat the best single-feature ranking (AP {best_single_ap}) under spatial CV."
        return rec
    chosen = _choose(eligible, [a for a in SIMPLICITY if a in eligible])
    algo, params, strategy = finalists[chosen]

    # stage 6: calibration and thresholds from out-of-fold predictions only
    log("stage 6 calibration")
    from sklearn.isotonic import IsotonicRegression
    from sklearn.linear_model import LogisticRegression
    m = yard >= 0
    raw = np.clip(conf_oof[chosen][m], 1e-6, 1 - 1e-6)
    yy = yard[m]
    logit = np.log(raw / (1 - raw)).reshape(-1, 1)
    platt = LogisticRegression(C=1e6, max_iter=2000).fit(logit, yy)
    p_platt = platt.predict_proba(logit)[:, 1]
    iso = IsotonicRegression(out_of_bounds="clip", y_min=0, y_max=1).fit(raw, yy)
    p_iso = iso.predict(raw)
    # honest comparison: 2-fold cross-fitting of each calibrator on the OOF scores
    half = (np.arange(len(yy)) % 2 == 0)
    cf = {}
    for name, mk in (("platt", lambda a, b: LogisticRegression(C=1e6, max_iter=2000).fit(np.log(a / (1 - a)).reshape(-1, 1), b)),
                     ("isotonic", lambda a, b: IsotonicRegression(out_of_bounds="clip", y_min=0, y_max=1).fit(a, b))):
        pc = np.zeros(len(yy))
        for tr_m in (half, ~half):
            c = mk(raw[tr_m], yy[tr_m])
            pc[~tr_m] = c.predict_proba(np.log(raw[~tr_m] / (1 - raw[~tr_m])).reshape(-1, 1))[:, 1] if name == "platt" else c.predict(raw[~tr_m])
        cf[name] = {"brier": round(float(np.mean((pc - yy) ** 2)), 6), "ece": round(ece(yy, pc), 5)}
    cal_name = min(cf, key=lambda k: cf[k]["brier"])
    p_cal = p_platt if cal_name == "platt" else p_iso
    thr = thresholds_from_oof(yy, p_cal)
    rec["stage6_calibration"] = {"cross_fitted": cf, "chosen": cal_name, "raw_oof_ece": round(ece(yy, raw), 5),
                                 "thresholds": thr, "oof_at_thresholds": {k: full_metrics(yy, p_cal, v) for k, v in thr.items()}}
    gen = {"leave_region_out": leave_region_out(dev, feats, algo, params, ty, yard, strategy),
           "forward_in_time": forward_in_time(dev, feats, algo, params, ty, yard, strategy),
           "active_configuration_forward_in_time": forward_in_time(dev, F_V2, "xgboost", {"n_estimators": 150, "max_depth": 3, "learning_rate": 0.06,
                                                                                           "min_child_weight": 5}, policy_labels(dev, "v2_original"), yard),
           "active_configuration_leave_region_out": leave_region_out(dev, F_V2, "xgboost", {"n_estimators": 150, "max_depth": 3, "learning_rate": 0.06,
                                                                                             "min_child_weight": 5}, policy_labels(dev, "v2_original"), yard)}
    rec["generalisation_dev"] = gen
    # coordinates-only diagnostic (label geography; never a candidate)
    dd = dev.assign(_lat=dev["lat"], _lon=dev["lon"])
    rec["coordinates_only_diagnostic_cv"] = _strip(spatial_oof(dd, ["_lat", "_lon"], "random_forest", DEFAULTS["random_forest"], ty, yard, seeds=CONF_SEEDS))
    # freeze: refit on every development row labelled under the chosen policy
    X = dev[feats].astype(float).replace([np.inf, -np.inf], np.nan).to_numpy()
    k = ty >= 0
    t0 = time.perf_counter()
    model = fit_model(algo, params, X[k], ty[k], 42, strategy)
    fit_s = time.perf_counter() - t0
    rec["frozen"] = {"algorithm": algo, "params": params, "strategy": strategy, "label_policy": policy, "features": feats,
                     "calibration": cal_name, "thresholds": thr, "train_rows": int(k.sum()), "train_positives": int((ty == 1).sum()),
                     "fit_seconds": round(fit_s, 2), "frozen_at": _now(), "selected_by": "confirmation-seed spatial-CV AP (yardstick labels)"}
    rec["_objects"] = {"model": model, "calibrator": platt if cal_name == "platt" else iso, "cal_name": cal_name}
    rec["best_single_feature_ap_dev"] = best_single_ap
    return rec


class CalibratedV4:
    """Frozen v4 model + its out-of-fold calibrator; same predict_proba contract as the v2 artifacts."""

    def __init__(self, model, calibrator, cal_name: str):
        self.model, self.calibrator, self.cal_name = model, calibrator, cal_name

    def predict_proba(self, X):
        raw = np.clip(self.model.predict_proba(np.asarray(X, float))[:, 1], 1e-6, 1 - 1e-6)
        if self.cal_name == "platt":
            p = self.calibrator.predict_proba(np.log(raw / (1 - raw)).reshape(-1, 1))[:, 1]
        else:
            p = self.calibrator.predict(raw)
        return np.column_stack([1 - p, p])


def _active_scores(frame) -> tuple[np.ndarray, float, str]:
    import joblib
    art = joblib.load(MODEL_DIR / "s5p_ch4_plume_xgb_v2.0.1.joblib")
    X = frame[art["features"]].astype(float)
    return np.asarray(art["calibrator"].predict_proba(X)[:, 1], float), float(art["threshold"]), "s5p_ch4_plume_xgb v2.0.1 (ACTIVE)"


def _v3_scores(frame) -> np.ndarray:
    import joblib
    b = joblib.load(MODEL_DIR / "s5p_ch4_plume_hgb_v3.0.0.joblib")
    return b["model"].predict_proba(frame[b["features"]].astype(float).fillna(b["medians"]).to_numpy())[:, 1]


def _iforest_scores(frame) -> np.ndarray | None:
    try:
        from .ml_supervised import _iforest_baseline  # noqa: F401
        import pandas as pd

        from .live_pipeline import load_active_artifact
        from .ml_satellite import FEATURES as IF_FEATURES, _aligned_matrix
        loaded = load_active_artifact()
        if not loaded:
            return None
        _, art = loaded
        h = frame.copy()
        month = pd.to_datetime(h["period"] + "-15").dt.month
        h["month_sin"], h["month_cos"] = np.sin(2 * np.pi * month / 12), np.cos(2 * np.pi * month / 12)
        h["aerosol_missing"] = h["aod"].isna().astype(float)
        if "aerosol_height_m" not in h:
            h["aerosol_height_m"] = np.nan
        mm = _aligned_matrix(h, art["medians"])
        return -art["model"].decision_function(art["scaler"].transform(mm[IF_FEATURES]))
    except Exception:  # noqa: BLE001
        return None


def active_mode_thresholds() -> dict:
    """Operating modes for the ACTIVE v2.0.1 artifact, from its own validation split (2025-Q2) - the split its threshold
    and calibration already came from. Never from 2025-H2 or 2026."""
    import joblib
    import pandas as pd
    art = joblib.load(MODEL_DIR / "s5p_ch4_plume_xgb_v2.0.1.joblib")
    d = pd.read_csv(ROOT / "data/processed/supervised/plume-ds-fa8c817322e1.csv")
    val = d[d["split"] == "validation"]
    p = art["calibrator"].predict_proba(val[art["features"]].astype(float))[:, 1]
    t = thresholds_from_oof(val["label"].to_numpy(int), p)
    t["balanced_max_f1"] = float(art["threshold"])  # the registered operating threshold stays as it is
    return t


def false_positive_analysis(frame, y: np.ndarray, p: np.ndarray, thr: float, dev_pos_cells: set) -> dict:
    """Who are the false positives? Compared with true negatives on observation quality, signal and site history."""
    pred = p >= thr
    fp, tn, tp = pred & (y == 0), ~pred & (y == 0), pred & (y == 1)
    cols = ["xch4_ppb", "local_enhancement_ppb", "spatial_deviation_ppb", "temporal_delta_ppb", "uncertainty_ppb", "aod",
            "n_valid_retrievals", "neighbour_std_ppb", "wind_speed_ms", "relative_humidity_pct"]
    med = {name: {c: (round(float(np.nanmedian(frame.loc[m, c].astype(float))), 3) if m.any() and c in frame else None) for c in cols}
           for name, m in (("false_positive", fp), ("true_negative", tn), ("true_positive", tp))}
    known = frame["grid_cell"].isin(dev_pos_cells).to_numpy()
    nvr = frame["n_valid_retrievals"].to_numpy(float) if "n_valid_retrievals" in frame else np.full(len(frame), np.nan)
    low_obs = nvr < np.nanpercentile(nvr, 25)
    enh = frame["local_enhancement_ppb"].to_numpy(float)

    def rate(mask):
        return {"n": int(mask.sum()), "share_of_false_positives": round(float((fp & mask).sum() / max(1, fp.sum())), 4),
                "false_positive_rate_within": round(float((fp & mask).sum() / max(1, ((y == 0) & mask).sum())), 4)}
    reasons = {
        "cell_was_a_plume_site_in_development (site memory)": rate(known),
        "low_observation_density (n_valid_retrievals < 25th pct)": rate(low_obs),
        "no_local_enhancement (local_enhancement <= 0)": rate(enh <= 0),
        "high_aod (> 0.1)": rate(frame["aod"].to_numpy(float) > 0.1),
        "high_neighbour_variability (neighbour_std > 10 ppb)": rate(frame["neighbour_std_ppb"].to_numpy(float) > 10),
    }
    by_block = frame.loc[fp, "block"].value_counts().head(8).to_dict()
    by_month = frame.loc[fp, "period"].value_counts().sort_index().to_dict()
    return {"threshold": round(float(thr), 5), "false_positives": int(fp.sum()), "true_negatives": int(tn.sum()), "true_positives": int(tp.sum()),
            "median_features": med, "candidate_reasons": reasons, "top_blocks": by_block, "by_month": by_month,
            "note": "A false positive here is a cell-month EMIT observed adequately without a catalogued plume. EMIT can miss "
                    "diffuse or sub-detection-limit emissions, so some may be real enhancements; none is proven clean."}


def evaluate_frozen(rec: dict, log: Callable[[str], None] = print) -> dict:
    """Stage 8: the single read of external_2026 (and the continuity holdout) for the frozen candidate and references."""
    fr, ob = rec["frozen"], rec["_objects"]
    cand = CalibratedV4(ob["model"], ob["calibrator"], ob["cal_name"])
    dev_all = load_development()
    dev = dev_all[dev_all["split"].isin(["train", "validation"])]
    dev_pos_cells = set(dev.loc[dev["label_v4"] == 1, "grid_cell"])
    act_modes = active_mode_thresholds()
    rec["active_mode_thresholds"] = {**act_modes, "source": "v2.0.1 validation split (2025-04..06)"}
    rec["gates_declared"] = {"gates": GATES, "declared_before_external_read_at": _now()}
    ext = load_external()
    hold = dev_all[dev_all["split"] == "test"].reset_index(drop=True)
    out = {}
    sets = {"external_2026": (ext, ext["label_v4"].to_numpy(int)),
            "holdout_2025h2_v4_labels": (hold[hold["label_v4"] >= 0].reset_index(drop=True), hold.loc[hold["label_v4"] >= 0, "label_v4"].to_numpy(int)),
            "holdout_2025h2_v2_labels": (hold, hold["label"].to_numpy(int))}
    # coordinates-only diagnostic model fitted on development (label geography check)
    from sklearn.ensemble import RandomForestClassifier
    yd = policy_labels(dev, fr["label_policy"])
    loc = RandomForestClassifier(n_estimators=400, max_depth=10, min_samples_leaf=5, class_weight="balanced_subsample", random_state=42, n_jobs=4)
    loc.fit(dev.loc[yd >= 0, ["lat", "lon"]].to_numpy(float), yd[yd >= 0])
    for name, (frame, y) in sets.items():
        log(f"evaluate {name}")
        X = frame[fr["features"]].astype(float).replace([np.inf, -np.inf], np.nan).to_numpy()
        p_c = cand.predict_proba(X)[:, 1]
        p_a, thr_a, act_name = _active_scores(frame)
        scores = {"candidate_v4": p_c, "active_v2_0_1": p_a, "candidate_v3_0_0_hgb": _v3_scores(frame)}
        ifs = _iforest_scores(frame)
        if ifs is not None:
            scores["isolation_forest_v1_0_0"] = ifs
        for f in ("local_enhancement_ppb", "spatial_deviation_ppb", "xch4_ppb"):
            scores[f"single_feature:{f}"] = frame[f].astype(float).fillna(dev[f].median()).to_numpy()
        new = ~frame["grid_cell"].isin(dev_pos_cells).to_numpy()
        block: dict[str, Any] = {"rows": int(len(frame)), "positives": int(y.sum()), "positive_cells": int(frame.loc[y == 1, "grid_cell"].nunique()),
                                 "prevalence": round(float(y.mean()), 5), "positives_in_cells_never_positive_in_development": int(y[new].sum())}
        block["candidate_v4"] = {k: full_metrics(y, p_c, v) for k, v in fr["thresholds"].items()}
        block["active_v2_0_1"] = {"own_threshold": full_metrics(y, p_a, thr_a),
                                  **{f"mode_{k}": full_metrics(y, p_a, v) for k, v in act_modes.items() if k != "balanced_max_f1"}}
        if name != "holdout_2025h2_v2_labels":
            block["false_positive_analysis"] = {
                "candidate_v4_balanced": false_positive_analysis(frame, y, p_c, fr["thresholds"]["balanced_max_f1"], dev_pos_cells),
                "active_v2_0_1_own_threshold": false_positive_analysis(frame, y, p_a, thr_a, dev_pos_cells)}
            # evidence fusion rule (mirrors verification.signal_for: positive deviation >= 2x retrieval uncertainty), with the
            # 12-month causal baseline standing in for the live seasonal baseline, plus a positive local contrast
            unc = frame["uncertainty_ppb"].to_numpy(float)
            meas = (frame["hist12_deviation_ppb"].to_numpy(float) >= 2 * unc) & (frame["local_enhancement_ppb"].to_numpy(float) > 0)
            block["fusion_rules"] = {
                "measured_enhancement_alone": full_metrics(y, meas.astype(float), 0.5),
                "candidate_balanced_AND_measured": full_metrics(y, ((p_c >= fr["thresholds"]["balanced_max_f1"]) & meas).astype(float), 0.5),
                "candidate_high_sensitivity_AND_measured": full_metrics(y, ((p_c >= fr["thresholds"]["high_sensitivity"]) & meas).astype(float), 0.5),
                "active_own_threshold_AND_measured": full_metrics(y, ((p_a >= thr_a) & meas).astype(float), 0.5),
                "rule": "flag only when the model is positive AND hist12_deviation >= 2 x uncertainty AND local_enhancement > 0"}
            # threshold sensitivity (descriptive only, nothing is chosen from it): what each extra point of precision costs in recall (candidate and active)
            qs = np.quantile(p_c, [0.5, 0.75, 0.9, 0.95, 0.98, 0.99])
            qa = np.quantile(p_a, [0.5, 0.75, 0.9, 0.95, 0.98, 0.99])
            block["threshold_sensitivity"] = {
                "candidate_v4": [{"top_share": round(1 - q, 2), **{k: full_metrics(y, p_c, t)[k] for k in ("threshold", "precision", "recall", "f1", "false_positive_rate", "flagged")}}
                                 for q, t in zip((0.5, 0.75, 0.9, 0.95, 0.98, 0.99), qs)],
                "active_v2_0_1": [{"top_share": round(1 - q, 2), **{k: full_metrics(y, p_a, t)[k] for k in ("threshold", "precision", "recall", "f1", "false_positive_rate", "flagged")}}
                                  for q, t in zip((0.5, 0.75, 0.9, 0.95, 0.98, 0.99), qa)]}
        block["rankings"] = {k: ranking(y, s) for k, s in scores.items()}
        block["rankings"]["random"] = {"ap": round(float(y.mean()), 4), "auc": 0.5}
        block["rankings"]["coordinates_only_diagnostic"] = ranking(y, loc.predict_proba(frame[["lat", "lon"]].to_numpy(float))[:, 1])
        block["new_sites_only"] = {k: ranking(y[new | (y == 0)], scores[k][new | (y == 0)]) for k in ("candidate_v4", "active_v2_0_1")}
        block["bootstrap_ci95"] = cluster_bootstrap(frame, y, {"candidate_v4": p_c, "active_v2_0_1": p_a}, pairs=[("candidate_v4", "active_v2_0_1")])
        block["_scores"] = {"candidate_v4": p_c, "active_v2_0_1": p_a, "y": y}
        if name == "external_2026":
            block["subgroups"] = {
                "survey_positives_only": ranking(y[(y == 0) | frame["positive_in_emit_survey"].astype(bool).to_numpy()],
                                                 p_c[(y == 0) | frame["positive_in_emit_survey"].astype(bool).to_numpy()]),
                "by_month_candidate_auc": {per: ranking(y[(frame["period"] == per).to_numpy()], p_c[(frame["period"] == per).to_numpy()])["auc"]
                                           for per in sorted(frame["period"].unique())},
            }
        out[name] = block
    rec["evaluation"] = out
    # permutation importance on the external set (reporting only; nothing is chosen from it)
    from sklearn.inspection import permutation_importance

    class _W:
        def __init__(self, m):
            self.m = m

        def fit(self, X, y):
            return self

        def predict_proba(self, X):
            return self.m.predict_proba(X)
    Xe = ext[fr["features"]].astype(float).replace([np.inf, -np.inf], np.nan).to_numpy()
    w = _W(cand)
    w.classes_ = np.array([0, 1])
    try:
        from sklearn.metrics import average_precision_score, make_scorer
        pi = permutation_importance(w, Xe, ext["label_v4"].to_numpy(int), n_repeats=10, random_state=42,
                                    scoring=lambda est, X, y: average_precision_score(y, est.predict_proba(X)[:, 1]))
        rec["feature_importance_external_permutation_ap"] = sorted(
            [{"feature": f, "ap_drop": round(float(pi.importances_mean[i]), 5), "sd": round(float(pi.importances_std[i]), 5)}
             for i, f in enumerate(fr["features"])], key=lambda d: -d["ap_drop"])
    except Exception as exc:  # noqa: BLE001
        rec["feature_importance_external_permutation_ap"] = {"error": str(exc)[:200]}
    rec["feature_importance_native"] = _native_importance(ob["model"], fr["features"])
    rec["promotion"] = promotion_decision(rec)
    return rec


def _native_importance(model, feats) -> list[dict]:
    est = model
    if hasattr(est, "steps"):
        est = est.steps[-1][1]
    if hasattr(est, "booster"):
        sc = est.booster.get_score(importance_type="gain")
        vals = [sc.get(f"f{i}", 0.0) for i in range(len(feats))]
    elif hasattr(est, "get_feature_importance"):
        vals = list(est.get_feature_importance())
    elif hasattr(est, "feature_importances_"):
        vals = list(est.feature_importances_)
    elif hasattr(est, "coef_"):
        vals = list(np.abs(est.coef_[0]))
    else:
        return []
    tot = float(np.sum(vals)) or 1.0
    return sorted([{"feature": f, "share": round(float(v) / tot, 4)} for f, v in zip(feats, vals)], key=lambda d: -d["share"])


def promotion_decision(rec: dict) -> dict:
    ev = rec["evaluation"]["external_2026"]
    ci = ev["bootstrap_ci95"]
    c_bal, a_bal = ev["candidate_v4"]["balanced_max_f1"], ev["active_v2_0_1"]["own_threshold"]
    cv = rec["confirmation_cv"]["candidates"].get(rec["frozen"]["algorithm"], {})
    fwd, fwd_a = rec["generalisation_dev"]["forward_in_time"], rec["generalisation_dev"]["active_configuration_forward_in_time"]
    checks = {
        "external_pr_auc_gain_ci_above_zero": ci.get("candidate_v4-active_v2_0_1:ap_diff", [0, 0])[0] > 0,
        "external_roc_auc_ge_0.65": (ev["rankings"]["candidate_v4"]["auc"] or 0) >= 0.65,
        "external_precision_and_recall_improved": c_bal["precision"] > a_bal["precision"] and c_bal["recall"] >= a_bal["recall"],
        "spatial_cv_meets_v2_criteria": cv.get("auc_mean", 0) >= 0.65 and cv.get("ap_lift", 0) >= 2.0,
        "temporal_generalisation_improved": (fwd["auc"] or 0) >= 0.60 and (fwd["auc"] or 0) > (fwd_a["auc"] or 0),
        "calibration_reliable": c_bal["ece"] <= 0.02 and c_bal["brier_skill_vs_prevalence"] > 0,
        "sufficient_independent_positives": ev["positives"] >= 50 and ev["positive_cells"] >= 15
                                            and ev["positives_in_cells_never_positive_in_development"] >= 10,
        "features_computable_live": all(f in LIVE_COMPUTABLE for f in rec["frozen"]["features"]),
    }
    passed = all(checks.values())
    return {"checks": checks, "all_passed": passed, "eligible_for_promotion": passed,
            "decision": ("Gate passed: register as CANDIDATE; activation still needs an explicit governance.promote() call."
                         if passed else "Gate NOT passed: v2.0.1 stays ACTIVE; the v4 model is registered as EXPERIMENTAL for the record."),
            "failed": [k for k, v in checks.items() if not v]}


# =========================================================================== persistence
def _code_sha() -> str:
    h = hashlib.sha256()
    for f in (Path(__file__), Path(__file__).with_name("ml_v4_data.py")):
        h.update(f.read_bytes())
    return h.hexdigest()[:16]


def _versions() -> dict:
    out = {"python": platform.python_version()}
    for m in ("sklearn", "xgboost", "lightgbm", "catboost", "numpy", "pandas"):
        try:
            out[m] = __import__(m).__version__
        except Exception:  # noqa: BLE001
            pass
    return out


def save_record(rec: dict) -> Path:
    EXP_DIR.mkdir(parents=True, exist_ok=True)
    clean = {k: v for k, v in rec.items() if not k.startswith("_")}
    for blk in (clean.get("evaluation") or {}).values():
        blk.pop("_scores", None)
    path = EXP_DIR / f"methane_v4_{rec['created_at'].replace(':', '').replace('-', '')}.json"
    path.write_text(json.dumps(clean, indent=2, default=str), encoding="utf-8")
    try:
        from .governance import log_experiment
        log_experiment("methane_v4", clean, str(path))
    except Exception:  # noqa: BLE001
        pass
    return path


def register(rec: dict) -> dict:
    """Store the frozen model (never overwriting) and register it: CANDIDATE if every gate passed, else EXPERIMENTAL."""
    import joblib

    from .governance import register_model
    from .ml_supervised import FEATURE_DEFINITIONS
    fr = rec["frozen"]
    names = {"xgboost": "s5p_ch4_plume_xgb", "lightgbm": "s5p_ch4_plume_lgbm", "catboost": "s5p_ch4_plume_cat", "hist_gb": "s5p_ch4_plume_hgb",
             "random_forest": "s5p_ch4_plume_rf", "extra_trees": "s5p_ch4_plume_et", "logistic": "s5p_ch4_plume_logit"}
    name, version = names[fr["algorithm"]], "v4.0.0"
    art = MODEL_DIR / f"{name}_{version}.joblib"
    if art.exists():
        raise FileExistsError(art.name)
    status = "CANDIDATE" if rec["promotion"]["all_passed"] else "EXPERIMENTAL"
    ob = rec["_objects"]
    ev = rec["evaluation"]["external_2026"]
    defs = {**FEATURE_DEFINITIONS, **{k: v[0] for k, v in NEW_FEATURES.items()}}

    def v2_keys(m: dict, n_rows: int, evaluated_on: str) -> dict:  # same field names as the v2 registry contract
        return {"accuracy": m["accuracy"], "precision": m["precision"], "recall": m["recall"], "f1": m["f1"], "roc_auc": m["auc"],
                "average_precision": m["ap"], "brier": m["brier"], "confusion_matrix": m["confusion_matrix"], "prevalence": m["prevalence"],
                "threshold": m["threshold"], "n": n_rows, "positives": m["pos"], "specificity": m["specificity"],
                "balanced_accuracy": m["balanced_accuracy"], "mcc": m["mcc"], "ece": m["ece"], "evaluated_on": evaluated_on}
    hold = rec["evaluation"]["holdout_2025h2_v2_labels"]
    cand = CalibratedV4(ob["model"], ob["calibrator"], ob["cal_name"])
    Xe = load_external()[fr["features"]].astype(float).to_numpy()
    t0 = time.perf_counter()
    cand.predict_proba(Xe)
    infer_ms = (time.perf_counter() - t0) * 1000 / max(1, len(Xe))
    meta = {"name": name, "version": version, "pipeline": "satellite_methane_supervised", "algorithm": fr["algorithm"], "protocol": "v4",
            "status": status, "features": fr["features"], "feature_definitions": {f: defs.get(f) for f in fr["features"]},
            "label_policy": fr["label_policy"], "label_definition": LABEL_POLICIES[fr["label_policy"]], "params": fr["params"],
            "imbalance_strategy": fr["strategy"], "calibration": f"{fr['calibration']} on out-of-fold spatial-CV predictions",
            "threshold": fr["thresholds"]["balanced_max_f1"], "thresholds": fr["thresholds"],
            "promotion_gate": {**rec["promotion"], "eligible_for_promotion": rec["promotion"]["all_passed"]},
            "split": {"development": ("2024-01", "2025-06"), "holdout_2025h2": ("2025-07", "2025-12"), "external": ("2026-01", "2026-10")},
            "dataset": {"dataset_version": "plume-ds-fa8c817322e1+v4", "external": "external_2026",
                        "synthetic_rows": 0, **{k: rec["external_2026_provenance"].get(k) for k in ("labelled_rows", "positives", "verified_negatives")}},
            "results": {"test": v2_keys(ev["candidate_v4"]["balanced_max_f1"], ev["rows"], "external_2026 (untouched, 2026-01..10)"),
                        "test_on_v2_original_labels": v2_keys(hold["candidate_v4"]["balanced_max_f1"], hold["rows"],
                                                              "holdout 2025-07..12, v2 labels (previously read by other models)"),
                        "spatial_cv": rec["confirmation_cv"]["candidates"].get(fr["algorithm"]),
                        "feature_importance": [{"feature": d["feature"], "native_share": d["share"]} for d in (rec.get("feature_importance_native") or [])],
                        "training_time_s": max(0.001, fr["fit_seconds"]), "inference_ms_per_cell": round(max(1e-5, infer_ms), 5),
                        "meets_promotion_criteria": rec["promotion"]["all_passed"]},
            "limitations": "Labels are verified high-resolution plume detections and adequately observed no-plume scenes, not leaks. "
                           "Positives are few and geographically clustered. Scores rank cell-months; calibrated values describe the "
                           "labelled population only.",
            "code_sha256": rec["code_sha256"], "libraries": rec["libraries"], "created_at": rec["created_at"]}
    joblib.dump({"model": ob["model"], "calibrator": CalibratedV4(ob["model"], ob["calibrator"], ob["cal_name"]),
                 "threshold": meta["threshold"], "features": fr["features"], "medians": {}, "algorithm": fr["algorithm"], "metadata": meta}, art)
    meta["artifact_sha256"] = hashlib.sha256(art.read_bytes()).hexdigest()
    mp = art.with_suffix(".json")
    mp.write_text(json.dumps(meta, indent=2, default=str), encoding="utf-8")
    rid = register_model(name=name, version=version, pipeline="satellite_methane_supervised", algorithm=fr["algorithm"],
                         dataset="plume-ds-fa8c817322e1+v4", train=("2024-01", "2025-06"), test=("2026-01", "2026-10"),
                         n_train=fr["train_rows"], n_test=ev["rows"], features=fr["features"], params={**fr["params"], "strategy": fr["strategy"]},
                         metrics={"external_2026": {k: v for k, v in ev.items() if k != "_scores"}, "spatial_cv": meta["results"]["spatial_cv"]},
                         limitations=meta["limitations"], artifact_path=str(mp), status=status, label_definition=meta["label_definition"],
                         validation_methodology="v4 protocol: spatial block CV (selection + confirmation seeds), leave-one-region-out, "
                                                "forward-in-time, untouched 2026 external validation with cell-cluster bootstrap CIs",
                         reproducibility={"code_sha256": rec["code_sha256"], "libraries": rec["libraries"], "artifact_sha256": meta["artifact_sha256"]})
    return {"id": rid, "name": name, "version": version, "status": status, "artifact": art.name}


def run(register_model: bool = True, log: Callable[[str], None] = print) -> dict:
    t0 = time.time()
    rec: dict[str, Any] = {"study": "methane_v4", "created_at": _now(), "protocol": PROTOCOL, "label_policies": LABEL_POLICIES,
                           "feature_groups": FEATURE_GROUPS, "code_sha256": _code_sha(), "libraries": _versions(),
                           "seeds": {"selection": SEL_SEEDS, "confirmation": CONF_SEEDS}}
    for f in ("development_v4", "external_2026"):
        rec[f"{f}_provenance"] = json.loads((V4_DIR / f"{f}.provenance.json").read_text(encoding="utf-8"))
    rec.update(development_study(log))
    if rec.get("frozen"):
        evaluate_frozen(rec, log)
        EXP_DIR.mkdir(parents=True, exist_ok=True)
        stamp = rec["created_at"].replace(":", "").replace("-", "")
        np.savez_compressed(EXP_DIR / f"methane_v4_{stamp}_scores.npz",
                            **{f"{k}__{s}": v for k, blk in rec["evaluation"].items() for s, v in blk["_scores"].items()})
        try:
            from .ml_v4_report import figures
            rec["figures"] = figures(rec)
        except Exception as exc:  # noqa: BLE001 - a plotting failure must not lose the study record
            rec["figures_error"] = f"{type(exc).__name__}: {str(exc)[:300]}"
        if register_model:
            rec["registry"] = register(rec)
    rec["duration_s"] = round(time.time() - t0, 1)
    rec["record_path"] = str(save_record(rec))
    return rec
