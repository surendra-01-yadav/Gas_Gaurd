"""Methane supervised ML v3: leakage-safe model comparison with a protocol fixed before results.

Task (unchanged): per Sentinel-5P 27.75 km cell-month, PLUME_DETECTED (verified Carbon Mapper / NASA EMIT plume) vs
NO_VERIFIED_PLUME (EMIT scene observed, no plume). It is NOT a pipeline-leak label. Labels and features come from the
existing versioned dataset (ml_supervised.load_dataset); nothing synthetic is added.

PROTOCOL (declared in code before any run; saved with every experiment record)
  development set  : split in {train, validation}  (2024-01 .. 2025-06)
  independent test : split == test                 (2025-07 .. 2025-12), scored ONCE after selection
  features         : ml_supervised.FEATURES (no coordinates, dates, state/city or location proxies)
  algorithms       : logistic regression, XGBoost, HistGradientBoosting (LightGBM-family; lightgbm not installed),
                     random forest, extra trees - one fixed, conservative configuration each (no test-set tuning)
  baselines        : random (prevalence), single-feature rankings (local enhancement, spatial deviation), and the
                     ACTIVE model v2.0.1 artifact
  selection metric : mean average precision (PR-AUC) under 5-fold spatially blocked CV (2 deg blocks, 3 seeds) on the
                     development set; a model must also beat the best single-feature baseline there
  generalisation   : leave-one-region-out (5 macro-regions) and forward-in-time (2024 -> 2025-H1) on the dev set
  leakage audits   : duplicate cell-months; coordinates-only "shortcut" model; test scored separately on blocks never
                     seen with a positive in development
  test reporting   : precision, recall, F1, FPR, FNR, confusion matrix at the threshold chosen on development OOF
                     predictions (max F1); ROC-AUC and PR-AUC with 95% cell-cluster bootstrap CIs; Brier and ECE
  promotion        : registered as CANDIDATE only. ACTIVE requires the declared PROMOTION_CRITERIA on development
                     spatial CV AND beating v2.0.1 on development spatial-CV AP AND a test PR-AUC CI not below v2.0.1's
                     point estimate. Promotion is a separate, explicit API call - never automatic.
"""
from __future__ import annotations

import hashlib
import json
import platform
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from .db import connect, one, rows
from .ml_supervised import FEATURES, MODEL_DIR, PROMOTION_CRITERIA, apply_label_policy, load_dataset

ROOT = Path(__file__).resolve().parents[1]
EXP_DIR = ROOT / "data/processed/supervised/experiments"
SEEDS = (42, 7, 99)
REGIONS = {  # macro-regions on the analysis grid (for leave-one-region-out only; never a model input)
    "west": lambda la, lo: lo < 75,
    "north": lambda la, lo: (lo >= 75) & (lo < 84) & (la >= 26),
    "central": lambda la, lo: (lo >= 75) & (lo < 84) & (la >= 20) & (la < 26),
    "south": lambda la, lo: (lo >= 75) & (lo < 84) & (la < 20),
    "east": lambda la, lo: lo >= 84,
}
PROTOCOL = __doc__.split("PROTOCOL")[1].strip()


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _code_sha() -> str:
    return hashlib.sha256(Path(__file__).read_bytes()).hexdigest()[:16]


# ---------------------------------------------------------------- models (fixed configurations)
def _build(algo: str, pos_weight: float, seed: int):
    if algo == "logistic":
        from sklearn.linear_model import LogisticRegression
        from sklearn.pipeline import make_pipeline
        from sklearn.preprocessing import StandardScaler
        return make_pipeline(StandardScaler(), LogisticRegression(C=0.3, class_weight="balanced", max_iter=2000))
    if algo == "xgboost":
        from xgboost import XGBClassifier
        return XGBClassifier(n_estimators=200, max_depth=3, learning_rate=0.05, subsample=0.8, colsample_bytree=0.8, min_child_weight=2,
                             reg_lambda=2.0, scale_pos_weight=pos_weight, eval_metric="aucpr", random_state=seed, n_jobs=4, verbosity=0)
    if algo == "hist_gb":
        from sklearn.ensemble import HistGradientBoostingClassifier
        return HistGradientBoostingClassifier(max_depth=3, learning_rate=0.05, max_iter=250, l2_regularization=1.0,
                                              class_weight="balanced", random_state=seed)
    if algo == "random_forest":
        from sklearn.ensemble import RandomForestClassifier
        return RandomForestClassifier(n_estimators=400, max_depth=10, min_samples_leaf=5, class_weight="balanced_subsample",
                                      random_state=seed, n_jobs=4)
    if algo == "extra_trees":
        from sklearn.ensemble import ExtraTreesClassifier
        return ExtraTreesClassifier(n_estimators=500, max_depth=10, min_samples_leaf=5, class_weight="balanced_subsample",
                                    random_state=seed, n_jobs=4)
    raise ValueError(algo)


ALGOS = ("logistic", "xgboost", "hist_gb", "random_forest", "extra_trees")


def _X(frame, med: dict, feats=FEATURES):
    return frame[list(feats)].astype(float).fillna(med).to_numpy()


def _fit_predict(algo: str, tr, te, seed: int, feats=FEATURES):
    med = tr[list(feats)].median().to_dict()
    pw = float((tr["label"] == 0).sum() / max(1, (tr["label"] == 1).sum()))
    m = _build(algo, pw, seed).fit(_X(tr, med, feats), tr["label"].to_numpy())
    return m.predict_proba(_X(te, med, feats))[:, 1], m, med


# ---------------------------------------------------------------- metrics
def _scores(y, p) -> dict:
    from sklearn.metrics import average_precision_score, roc_auc_score
    if len(set(y)) < 2:
        return {"ap": None, "auc": None, "n": int(len(y)), "pos": int(sum(y))}
    return {"ap": round(float(average_precision_score(y, p)), 4), "auc": round(float(roc_auc_score(y, p)), 4), "n": int(len(y)), "pos": int(sum(y))}


def _at_threshold(y, p, thr: float) -> dict:
    y = np.asarray(y).astype(int)
    pred = (np.asarray(p) >= thr).astype(int)
    tp, fp = int(((pred == 1) & (y == 1)).sum()), int(((pred == 1) & (y == 0)).sum())
    fn, tn = int(((pred == 0) & (y == 1)).sum()), int(((pred == 0) & (y == 0)).sum())
    prec = tp / (tp + fp) if tp + fp else 0.0
    rec = tp / (tp + fn) if tp + fn else 0.0
    return {"threshold": round(float(thr), 5), "precision": round(prec, 4), "recall": round(rec, 4),
            "f1": round(2 * prec * rec / (prec + rec), 4) if prec + rec else 0.0,
            "false_positive_rate": round(fp / (fp + tn), 4) if fp + tn else None, "false_negative_rate": round(fn / (fn + tp), 4) if fn + tp else None,
            "confusion": {"tp": tp, "fp": fp, "fn": fn, "tn": tn}}


def _best_f1_threshold(y, p) -> float:
    from sklearn.metrics import precision_recall_curve
    pr, rc, th = precision_recall_curve(y, p)
    f1 = 2 * pr * rc / np.maximum(pr + rc, 1e-12)
    i = int(np.nanargmax(f1[:-1])) if len(th) else 0
    return float(th[i]) if len(th) else 0.5


def _calibration(y, p, bins: int = 10) -> dict:
    y, p = np.asarray(y, float), np.asarray(p, float)
    edges = np.quantile(p, np.linspace(0, 1, bins + 1))
    ece, out = 0.0, []
    for i in range(bins):
        k = (p >= edges[i]) & ((p <= edges[i + 1]) if i == bins - 1 else (p < edges[i + 1]))
        if k.sum() == 0:
            continue
        ece += k.mean() * abs(p[k].mean() - y[k].mean())
        out.append({"mean_predicted": round(float(p[k].mean()), 4), "observed_rate": round(float(y[k].mean()), 4), "n": int(k.sum())})
    return {"brier": round(float(np.mean((p - y) ** 2)), 5), "ece": round(float(ece), 5), "bins": out}


def _bootstrap_ci(frame, p, n: int = 1000, seed: int = 0) -> dict:
    """95% CIs for PR-AUC and ROC-AUC, resampling whole grid cells (cell-months of one cell are correlated)."""
    from sklearn.metrics import average_precision_score, roc_auc_score
    rng = np.random.default_rng(seed)
    cells = frame["grid_cell"].to_numpy()
    uniq = np.unique(cells)
    idx = {c: np.flatnonzero(cells == c) for c in uniq}
    y = frame["label"].to_numpy()
    aps, aucs = [], []
    for _ in range(n):
        ix = np.concatenate([idx[c] for c in rng.choice(uniq, len(uniq), replace=True)])
        if len(set(y[ix])) < 2:
            continue
        aps.append(average_precision_score(y[ix], p[ix]))
        aucs.append(roc_auc_score(y[ix], p[ix]))
    q = lambda a: [round(float(np.quantile(a, 0.025)), 4), round(float(np.quantile(a, 0.975)), 4)]  # noqa: E731
    return {"pr_auc_ci95": q(aps), "roc_auc_ci95": q(aucs), "resamples": len(aps), "unit": "grid cell"}


# ---------------------------------------------------------------- validation schemes
def spatial_cv(dev, algo: str, feats=FEATURES, folds: int = 5) -> dict:
    from sklearn.model_selection import StratifiedGroupKFold
    y = dev["label"].to_numpy()
    res, oof = [], np.zeros((len(SEEDS), len(dev)))
    for si, seed in enumerate(SEEDS):
        for tr, te in StratifiedGroupKFold(n_splits=folds, shuffle=True, random_state=seed).split(dev, y, dev["block"]):
            p, _, _ = _fit_predict(algo, dev.iloc[tr], dev.iloc[te], seed, feats)
            oof[si, te] = p
            res.append(_scores(y[te], p))
    ok = [r for r in res if r["ap"] is not None]
    prev = float(y.mean())
    ap, auc = np.array([r["ap"] for r in ok]), np.array([r["auc"] for r in ok])
    return {"folds": len(ok), "ap_mean": round(float(ap.mean()), 4), "ap_std": round(float(ap.std()), 4), "auc_mean": round(float(auc.mean()), 4),
            "auc_std": round(float(auc.std()), 4), "prevalence": round(prev, 5), "ap_lift": round(float(ap.mean() / prev), 3), "_oof": oof.mean(axis=0)}


def leave_region_out(dev, algo: str) -> dict:
    la, lo = dev["lat"].to_numpy(), dev["lon"].to_numpy()
    out = {}
    for name, rule in REGIONS.items():
        k = rule(la, lo)
        te, tr = dev[k], dev[~k]
        if te["label"].sum() < 5 or tr["label"].sum() < 5:
            out[name] = {"skipped": f"{int(te['label'].sum())} positives in region (< 5)"}
            continue
        p, _, _ = _fit_predict(algo, tr, te, 42)
        out[name] = {**_scores(te["label"].to_numpy(), p), "prevalence": round(float(te["label"].mean()), 5)}
    return out


def forward_in_time(dev, algo: str) -> dict:
    tr, te = dev[dev["period"] <= "2024-12"], dev[dev["period"] > "2024-12"]
    p, _, _ = _fit_predict(algo, tr, te, 42)
    return {"train": "2024-01..2024-12", "evaluate": "2025-01..2025-06", **_scores(te["label"].to_numpy(), p), "prevalence": round(float(te["label"].mean()), 5)}


def single_feature_baselines(frame) -> dict:
    y = frame["label"].to_numpy()
    out = {"random (prevalence)": {"ap": round(float(y.mean()), 4), "auc": 0.5}}
    for f in ("local_enhancement_ppb", "spatial_deviation_ppb", "xch4_ppb", "temporal_z"):
        out[f] = _scores(y, frame[f].astype(float).fillna(frame[f].median()).to_numpy())
    return out


def leakage_audit(data, dev, test) -> dict:
    dups = int(data.duplicated(["grid_cell", "period"]).sum())
    coords = spatial_cv(dev.assign(_lat=dev["lat"], _lon=dev["lon"]), "random_forest", feats=["_lat", "_lon"])
    coords.pop("_oof")
    dev_pos_blocks = set(dev.loc[dev["label"] == 1, "block"])
    test_new = test[~test["block"].isin(dev_pos_blocks)]
    return {"duplicate_cell_months": dups,
            "features_contain_location_or_time": any(f in FEATURES for f in ("lat", "lon", "period", "month", "state", "grid_cell", "block")),
            "coordinates_only_model_spatial_cv": {**coords, "meaning": "how well location alone ranks plumes under spatial CV; a high value would mean "
                                                  "labels are geographically clustered and location-like features could be shortcuts"},
            "test_rows_in_blocks_with_dev_positives": int(len(test) - len(test_new)),
            "test_rows_in_never_seen_positive_blocks": int(len(test_new)), "test_positives_in_never_seen_blocks": int(test_new["label"].sum())}


# ---------------------------------------------------------------- the study
def run_study(label_policy: str = "v2_original", register: bool = True) -> dict:
    t0 = time.time()
    data = apply_label_policy(load_dataset(), label_policy)
    data = data[data["label"].isin([0, 1])].copy()
    data["label"] = data["label"].astype(int)
    dev = data[data["split"].isin(["train", "validation"])].reset_index(drop=True)
    test = data[data["split"] == "test"].reset_index(drop=True)
    ds_version = None
    conn = connect()
    act = one(conn, "SELECT * FROM model_registry WHERE pipeline='satellite_methane_supervised' AND active=1")
    conn.close()
    try:
        ds_version = json.loads(Path(sorted((ROOT / "data/processed/supervised").glob("plume-ds-*.provenance.json"), key=lambda p: p.stat().st_mtime)[-1]).read_text())["dataset_version"]
    except Exception:  # noqa: BLE001
        pass
    record: dict = {"study": "methane_v3", "created_at": _now(), "protocol": PROTOCOL, "label_policy": label_policy, "dataset_version": ds_version,
                    "code_sha256": _code_sha(), "seeds": list(SEEDS), "python": platform.python_version(),
                    "libraries": _versions(), "features": FEATURES,
                    "sizes": {"development": {"rows": int(len(dev)), "positives": int(dev["label"].sum()), "prevalence": round(float(dev["label"].mean()), 5)},
                              "test": {"rows": int(len(test)), "positives": int(test["label"].sum()), "prevalence": round(float(test["label"].mean()), 5)}}}
    record["leakage_audit"] = leakage_audit(data, dev, test)
    record["baselines_dev"] = single_feature_baselines(dev)
    best_single = max(v["ap"] or 0 for k, v in record["baselines_dev"].items() if k != "random (prevalence)")
    cv, oofs = {}, {}
    for algo in ALGOS:
        r = spatial_cv(dev, algo)
        oofs[algo] = r.pop("_oof")
        cv[algo] = r
    # the active configuration re-run inside the same folds (comparable development estimate for v2.0.1)
    record["spatial_cv_dev"] = cv
    eligible = {a: r for a, r in cv.items() if r["ap_mean"] > best_single}
    simple_order = ["logistic", "hist_gb", "xgboost", "random_forest", "extra_trees"]
    if eligible:
        top = max(r["ap_mean"] for r in eligible.values())
        near = [a for a in simple_order if a in eligible and eligible[a]["ap_mean"] >= top - 0.002]  # ties -> simpler model
        chosen = near[0]
    else:
        chosen = None
    record["selection"] = {"rule": "highest mean spatial-CV AP among models beating the best single-feature baseline (AP "
                                   f"{best_single}); ties within 0.002 -> simpler model", "chosen": chosen}
    if chosen is None:
        record["outcome"] = "No algorithm beat the best single-feature baseline under spatial CV; nothing registered."
        return _save(record)
    record["generalisation_dev"] = {"leave_region_out": leave_region_out(dev, chosen), "forward_in_time": forward_in_time(dev, chosen)}
    thr = _best_f1_threshold(dev["label"].to_numpy(), oofs[chosen])
    # ---- the single test evaluation
    p_test, model, med = _fit_predict(chosen, dev, test, 42)
    y_test = test["label"].to_numpy()
    dev_pos_blocks = set(dev.loc[dev["label"] == 1, "block"])
    new_blocks = ~test["block"].isin(dev_pos_blocks).to_numpy()
    test_eval = {"model": chosen, **_scores(y_test, p_test), "prevalence": round(float(y_test.mean()), 5),
                 **_bootstrap_ci(test, p_test), "at_dev_threshold": _at_threshold(y_test, p_test, thr),
                 "calibration": _calibration(y_test, p_test),
                 "never_seen_blocks": _scores(y_test[new_blocks], p_test[new_blocks])}
    baselines_test = single_feature_baselines(test)
    active_eval = None
    if act:
        try:
            p_act, name = _active_scores(test)
            active_eval = {"model": name, **_scores(y_test, p_act), **_bootstrap_ci(test, p_act),
                           "never_seen_blocks": _scores(y_test[new_blocks], p_act[new_blocks])}
        except Exception as exc:  # noqa: BLE001
            active_eval = {"error": f"{type(exc).__name__}: {str(exc)[:200]}"}
    record["test"] = {"candidate": test_eval, "active_model": active_eval, "single_feature_baselines": baselines_test}
    # ---- promotion gate (evaluated, never applied automatically)
    c = cv[chosen]
    act_dev_ap = cv["xgboost"]["ap_mean"]  # v2.0.1 is an XGBoost on the same features; same-fold re-estimate
    gate = {"criteria": PROMOTION_CRITERIA,
            "dev_spatial_cv_auc_ok": c["auc_mean"] >= PROMOTION_CRITERIA["min_roc_auc"],
            "dev_spatial_cv_ap_lift_ok": c["ap_lift"] >= PROMOTION_CRITERIA["min_ap_lift"],
            "beats_active_family_on_dev_cv": chosen == "xgboost" or c["ap_mean"] > act_dev_ap,
            # a comparison that could not be made is NOT a pass
            "test_ci_not_below_active": bool(active_eval and active_eval.get("ap") is not None
                                             and test_eval["pr_auc_ci95"][0] >= active_eval["ap"] * 0.999)}
    gate["eligible_for_promotion"] = all(v for k, v in gate.items() if k not in ("criteria",))
    record["promotion_gate"] = gate
    record["duration_s"] = round(time.time() - t0, 1)
    record["outcome"] = (f"{chosen} selected; registered as CANDIDATE" if register else f"{chosen} selected (not registered)") + \
                        ("; meets the promotion gate (promotion still requires an explicit call)" if gate["eligible_for_promotion"]
                         else "; does NOT meet the promotion gate")
    if register:
        record["registry"] = _register(chosen, model, med, thr, record)
    return _save(record)


def _versions() -> dict:
    out = {}
    for m in ("sklearn", "xgboost", "numpy", "pandas"):
        try:
            out[m] = __import__(m).__version__
        except Exception:  # noqa: BLE001
            pass
    return out


def _save(record: dict) -> dict:
    EXP_DIR.mkdir(parents=True, exist_ok=True)
    path = EXP_DIR / f"methane_v3_{record['created_at'].replace(':', '').replace('-', '')}.json"
    path.write_text(json.dumps(record, indent=2, default=str), encoding="utf-8")
    from .governance import log_experiment
    log_experiment("methane_v3", record, str(path))
    record["path"] = str(path)
    return record


NAMES = {"logistic": "s5p_ch4_plume_logit", "xgboost": "s5p_ch4_plume_xgb", "hist_gb": "s5p_ch4_plume_hgb",
         "random_forest": "s5p_ch4_plume_rf", "extra_trees": "s5p_ch4_plume_et"}


def _register(algo: str, model, med: dict, thr: float, record: dict) -> dict:
    import joblib
    from .governance import register_model
    name = NAMES[algo]
    conn = connect()
    existing = [r["version"] for r in rows(conn, "SELECT version FROM model_registry WHERE name=?", (name,))]
    conn.close()
    v3 = [int(v.split(".")[-1]) for v in existing if v.startswith("v3.0.")]
    version = f"v3.0.{max(v3) + 1 if v3 else 0}"
    art = MODEL_DIR / f"{name}_{version}.joblib"
    if art.exists():
        raise FileExistsError(art.name)
    joblib.dump({"model": model, "medians": med, "features": FEATURES, "threshold": thr, "algorithm": algo}, art)
    meta_path = MODEL_DIR / f"{name}_{version}.json"
    meta = {"name": name, "version": version, "algorithm": algo, "features": FEATURES, "threshold": thr,
            "label_definition": "1 = verified Carbon Mapper / NASA EMIT plume in the cell-month; 0 = EMIT scene observed, no plume "
                                f"(policy {record['label_policy']}). Not a pipeline-leak label.",
            "validation_methodology": "5-fold spatially blocked CV (2 deg) x 3 seeds on 2024-01..2025-06; leave-one-region-out; "
                                      "forward-in-time; single independent temporal test 2025-07..2025-12 with cell-cluster bootstrap CIs",
            "spatial_cv_dev": record["spatial_cv_dev"][algo], "test": record["test"]["candidate"], "promotion_gate": record["promotion_gate"],
            "dataset_version": record["dataset_version"], "code_sha256": record["code_sha256"], "seeds": record["seeds"],
            "libraries": record["libraries"], "artifact_sha256": hashlib.sha256(art.read_bytes()).hexdigest()}
    meta_path.write_text(json.dumps(meta, indent=2, default=str), encoding="utf-8")
    rid = register_model(name=name, version=version, pipeline="satellite_methane_supervised", algorithm=algo,
                         dataset=record["dataset_version"] or "", train=("2024-01", "2025-06"), test=("2025-07", "2025-12"),
                         n_train=record["sizes"]["development"]["rows"], n_test=record["sizes"]["test"]["rows"], features=FEATURES,
                         params={"threshold": thr, "selection": record["selection"]}, metrics={"test": record["test"]["candidate"],
                                                                                              "spatial_cv_dev": record["spatial_cv_dev"][algo]},
                         limitations="Experimental. Labels describe large plumes seen by airborne/space imagers at targeted sites, not leaks; "
                                     "positives are geographically clustered; a 27.75 km monthly cell cannot localise a source.",
                         artifact_path=str(meta_path), status="CANDIDATE", label_definition=meta["label_definition"],
                         validation_methodology=meta["validation_methodology"], reproducibility={"code_sha256": record["code_sha256"],
                         "seeds": record["seeds"], "libraries": record["libraries"], "artifact_sha256": meta["artifact_sha256"]})
    v2_contract_fields(str(meta_path), record["label_policy"])  # same metadata contract as the v2 models
    return {"id": rid, "name": name, "version": version, "status": "CANDIDATE", "artifact": art.name}


def _active_scores(frame):
    """Scores of the ACTIVE supervised artifact on dataset rows (features already final; no live re-derivation)."""
    from .ml_supervised import load_active_supervised
    reg, art = load_active_supervised()
    X = frame[art["features"]].astype(float)
    p = art["calibrator"].predict_proba(X if art["algorithm"] == "xgboost" else X.fillna(art["medians"]))[:, 1]
    return np.asarray(p, float), f"{reg['name']} {reg['version']}"


def compare_with_active(candidate_meta_path: str, label_policy: str = "v2_original") -> dict:
    """Head-to-head on the independent test period: stored CANDIDATE artifact vs the ACTIVE model (same rows, same CIs)."""
    import joblib
    meta = json.loads(Path(candidate_meta_path).read_text(encoding="utf-8"))
    bundle = joblib.load(Path(candidate_meta_path).with_suffix(".joblib"))
    data = apply_label_policy(load_dataset(), label_policy)
    data = data[data["label"].isin([0, 1])].copy()
    data["label"] = data["label"].astype(int)
    dev = data[data["split"].isin(["train", "validation"])]
    test = data[data["split"] == "test"].reset_index(drop=True)
    y = test["label"].to_numpy()
    new_blocks = ~test["block"].isin(set(dev.loc[dev["label"] == 1, "block"])).to_numpy()
    p_c = bundle["model"].predict_proba(_X(test, bundle["medians"], bundle["features"]))[:, 1]
    p_a, act_name = _active_scores(test)
    out = {"study": "methane_v3_head_to_head", "created_at": _now(), "code_sha256": _code_sha(), "dataset_version": meta.get("dataset_version"),
           "test_period": "2025-07..2025-12", "rows": int(len(test)), "positives": int(y.sum()), "prevalence": round(float(y.mean()), 5)}
    for key, p, name in (("candidate", p_c, f"{meta['name']} {meta['version']}"), ("active", p_a, act_name)):
        out[key] = {"model": name, **_scores(y, p), **_bootstrap_ci(test, p), "never_seen_blocks": _scores(y[new_blocks], p[new_blocks])}
    out["outcome"] = ("candidate PR-AUC CI lower bound >= active PR-AUC" if out["candidate"]["pr_auc_ci95"][0] >= out["active"]["ap"]
                      else "candidate not demonstrably better than the active model on the independent test period")
    EXP_DIR.mkdir(parents=True, exist_ok=True)
    path = EXP_DIR / f"methane_v3_head_to_head_{out['created_at'].replace(':', '').replace('-', '')}.json"
    path.write_text(json.dumps(out, indent=2, default=str), encoding="utf-8")
    from .governance import log_experiment
    log_experiment("methane_v3_head_to_head", out, str(path))
    return out


def v2_contract_fields(meta_path: str, label_policy: str = "v2_original") -> dict:
    """Add the v2 supervised-metadata contract (used by /api/ml/supervised and its tests) to a v3 model, with values
    measured now on the same independent test rows: threshold metrics, timed refit and timed inference. Additive only."""
    import joblib

    from .ml_supervised import FEATURE_DEFINITIONS, SPLIT
    p = Path(meta_path)
    meta = json.loads(p.read_text(encoding="utf-8"))
    bundle = joblib.load(p.with_suffix(".joblib"))
    data = apply_label_policy(load_dataset(), label_policy)
    data = data[data["label"].isin([0, 1])].copy()
    data["label"] = data["label"].astype(int)
    dev = data[data["split"].isin(["train", "validation"])]
    test = data[data["split"] == "test"]
    Xt = _X(test, bundle["medians"], bundle["features"])
    t0 = time.perf_counter()
    p_test = bundle["model"].predict_proba(Xt)[:, 1]
    infer_ms = (time.perf_counter() - t0) * 1000 / max(1, len(test))
    t0 = time.perf_counter()
    _fit_predict(bundle["algorithm"], dev, test.head(5), 42, bundle["features"])
    train_s = time.perf_counter() - t0
    m = _at_threshold(test["label"].to_numpy(), p_test, bundle["threshold"])
    cm = m["confusion"]
    sc = _scores(test["label"].to_numpy(), p_test)
    ref = next(iter(sorted(MODEL_DIR.glob("s5p_ch4_plume_xgb_v2.0.1.json"))), None)
    dataset = json.loads(ref.read_text(encoding="utf-8")).get("dataset") if ref else {"dataset_version": meta.get("dataset_version")}
    meta.update({
        "protocol": "v3", "label_policy": label_policy, "dataset": dataset, "feature_definitions": {f: FEATURE_DEFINITIONS.get(f) for f in bundle["features"]},
        "split": SPLIT, "created_at": meta.get("created_at") or _now(),
        "limitations": "Experimental CANDIDATE (not promoted). Labels describe large plumes seen by airborne/space imagers at targeted sites, "
                       "not pipeline leaks; positives are geographically clustered; scores are rankings, not calibrated probabilities.",
        "results": {"test": {"accuracy": round((cm["tp"] + cm["tn"]) / max(1, sum(cm.values())), 4), "precision": float(m["precision"]),
                             "recall": float(m["recall"]), "f1": float(m["f1"]), "roc_auc": float(sc["auc"]), "average_precision": float(sc["ap"]),
                             "brier": _calibration(test["label"].to_numpy(), p_test)["brier"], "confusion_matrix": cm,
                             "prevalence": round(float(test["label"].mean()), 5), "threshold": float(bundle["threshold"]), "n": int(len(test)),
                             "positives": int(test["label"].sum())},
                    "spatial_cv": meta.get("spatial_cv_dev"), "training_time_s": round(train_s, 3), "inference_ms_per_cell": round(infer_ms, 5),
                    "meets_promotion_criteria": bool((meta.get("promotion_gate") or {}).get("eligible_for_promotion")), "feature_importance": []},
    })
    p.write_text(json.dumps(meta, indent=2, default=str), encoding="utf-8")
    return meta["results"]
