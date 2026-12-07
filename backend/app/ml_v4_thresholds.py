"""Threshold system, F-beta operating points, false-negative analysis and an early-stopping experiment (2026-12-08).

Selection discipline: every threshold is derived on SELECTION data only -
  active v2.0.1  -> its own validation split (2025-04..06), the split its registered threshold came from
  v4 candidate   -> out-of-fold spatial-CV development predictions (same folds / seeds as the study's confirmation)
The external 2026 set (already read once by the frozen v4 study) is only REPORTED here; nothing is chosen from it.
The early-stopping experiment uses development rows only.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from . import ml_methane_v4 as v4

ROOT = Path(__file__).resolve().parents[1]
OUT_MD = ROOT.parent / "docs/ml_v4/06_THRESHOLDS_AND_ERRORS_GENERATED.md"


def fbeta_optimal(y, p, beta: float) -> float:
    from sklearn.metrics import precision_recall_curve
    pr, rc, th = precision_recall_curve(y, p)
    pr, rc = pr[:-1], rc[:-1]
    b2 = beta * beta
    f = (1 + b2) * pr * rc / np.maximum(b2 * pr + rc, 1e-12)
    return float(th[int(np.argmax(f))])


def precision_constrained(y, p, min_precision: float, min_tp: int = 5) -> float | None:
    """Lowest threshold (max recall) whose selection precision >= min_precision with >= min_tp true positives."""
    from sklearn.metrics import precision_recall_curve
    pr, rc, th = precision_recall_curve(y, p)
    pr, rc = pr[:-1], rc[:-1]
    tp = rc * int(np.sum(y))
    ok = (pr >= min_precision) & (tp >= min_tp)
    return float(th[ok].min()) if ok.any() else None


def recall_constrained(y, p, min_recall: float) -> float:
    from sklearn.metrics import precision_recall_curve
    _, rc, th = precision_recall_curve(y, p)
    ok = rc[:-1] >= min_recall
    return float(th[ok].max()) if ok.any() else float(th.min())


def threshold_rules(y, p) -> dict:
    prev = float(np.mean(y))
    rules = {
        "default_0.5": 0.5,
        "f1_optimal": fbeta_optimal(y, p, 1.0),
        "f0.5_optimal (precision-weighted)": fbeta_optimal(y, p, 0.5),
        "f2_optimal (recall-weighted)": fbeta_optimal(y, p, 2.0),
        "recall_constrained (recall >= 0.60)": recall_constrained(y, p, 0.60),
    }
    pc = precision_constrained(y, p, 3 * prev)
    rules[f"precision_constrained (precision >= 3x prevalence = {3 * prev:.3f}, >= 5 TP)"] = pc
    return rules


def cell_bootstrap_threshold(frame, y, p, thr: float, n: int = 1000, seed: int = 1) -> dict:
    rng = np.random.default_rng(seed)
    cells = frame["grid_cell"].to_numpy()
    uniq = np.unique(cells)
    idx = {c: np.flatnonzero(cells == c) for c in uniq}
    out = {"precision": [], "recall": [], "f1": []}
    for _ in range(n):
        ix = np.concatenate([idx[c] for c in rng.choice(uniq, len(uniq), replace=True)])
        yy, pp = y[ix], p[ix] >= thr
        tp, fp, fn = int((pp & (yy == 1)).sum()), int((pp & (yy == 0)).sum()), int((~pp & (yy == 1)).sum())
        pr = tp / (tp + fp) if tp + fp else 0.0
        rc = tp / (tp + fn) if tp + fn else 0.0
        out["precision"].append(pr)
        out["recall"].append(rc)
        out["f1"].append(2 * pr * rc / (pr + rc) if pr + rc else 0.0)
    return {k: [round(float(np.quantile(v, 0.025)), 4), round(float(np.quantile(v, 0.975)), 4)] for k, v in out.items()}


def sweep(y, p, n: int = 120) -> list[dict]:
    qs = np.unique(np.quantile(p, np.linspace(0.0, 0.995, n)))
    return [{k: m[k] for k in ("threshold", "accuracy", "precision", "recall", "f1", "specificity", "balanced_accuracy", "mcc", "flagged",
                               "confusion_matrix")} for m in (v4.full_metrics(y, p, t) for t in qs)]


def _v4_oof(dev, rec):
    """Out-of-fold development scores of the frozen v4 configuration (confirmation seeds), mapped by its calibrator."""
    import joblib
    fr = rec["frozen"]
    yard = v4.policy_labels(dev, "v4_adequate")
    ty = v4.policy_labels(dev, fr["label_policy"])
    r = v4.spatial_oof(dev, fr["features"], fr["algorithm"], fr["params"], ty, yard, seeds=v4.CONF_SEEDS, strategy=fr["strategy"])
    art = joblib.load(v4.MODEL_DIR / "s5p_ch4_plume_xgb_v4.0.0.joblib")
    cal = art["calibrator"]
    raw = np.clip(r["_oof"], 1e-6, 1 - 1e-6)
    p = cal.calibrator.predict_proba(np.log(raw / (1 - raw)).reshape(-1, 1))[:, 1] if cal.cal_name == "platt" else cal.calibrator.predict(raw)
    m = yard >= 0
    return yard[m], p[m], art


def false_negative_analysis(frame, y, p, thr, dev_pos_cells) -> dict:
    pred = p >= thr
    fn, tp = (~pred) & (y == 1), pred & (y == 1)
    cols = ["max_emission_kg_h", "local_enhancement_ppb", "spatial_deviation_ppb", "hist12_deviation_ppb", "uncertainty_ppb",
            "n_valid_retrievals", "aod", "neighbour_std_ppb", "precipitation_m", "wind_speed_ms"]

    def med(mask):
        return {c: (round(float(np.nanmedian(frame.loc[mask, c].astype(float))), 4) if mask.any() and c in frame else None) for c in cols}
    new = ~frame["grid_cell"].isin(dev_pos_cells).to_numpy()
    surv = frame["positive_in_emit_survey"].astype(bool).to_numpy() if "positive_in_emit_survey" in frame else np.zeros(len(frame), bool)
    em = frame["max_emission_kg_h"].to_numpy(float) if "max_emission_kg_h" in frame else np.full(len(frame), np.nan)

    def share(mask, base):
        return round(float((mask & base).sum() / max(1, base.sum())), 4)
    return {"threshold": round(float(thr), 5), "false_negatives": int(fn.sum()), "true_positives": int(tp.sum()),
            "median_features": {"false_negative": med(fn), "true_positive": med(tp)},
            "share_new_site": {"false_negative": share(new, fn), "true_positive": share(new, tp)},
            "share_emit_survey": {"false_negative": share(surv, fn), "true_positive": share(surv, tp)},
            "share_no_local_enhancement": {"false_negative": share(frame["local_enhancement_ppb"].to_numpy(float) <= 0, fn),
                                           "true_positive": share(frame["local_enhancement_ppb"].to_numpy(float) <= 0, tp)},
            "share_emission_below_500_kg_h": {"false_negative": share(em < 500, fn), "true_positive": share(em < 500, tp)},
            "by_month": {"false_negative": frame.loc[fn, "period"].value_counts().sort_index().to_dict(),
                         "true_positive": frame.loc[tp, "period"].value_counts().sort_index().to_dict()}}


def early_stopping_experiment(dev, rec) -> dict:
    """XGBoost with early stopping on an inner, block-disjoint validation split, inside the same spatial CV (dev only)."""
    from sklearn.model_selection import GroupShuffleSplit, StratifiedGroupKFold
    from xgboost import XGBClassifier
    fr = rec["frozen"]
    feats = fr["features"]
    yard = v4.policy_labels(dev, "v4_adequate")
    ty = v4.policy_labels(dev, fr["label_policy"])
    X = dev[feats].astype(float).replace([np.inf, -np.inf], np.nan).to_numpy()
    g = dev["block"].to_numpy()
    res = {"fixed_400_rounds": [], "early_stopping": [], "rounds_chosen": []}
    for seed in v4.CONF_SEEDS:
        for tr, te in StratifiedGroupKFold(n_splits=5, shuffle=True, random_state=seed).split(X, (yard == 1).astype(int), g):
            tr = tr[ty[tr] >= 0]
            k = te[yard[te] >= 0]
            if len(set(yard[k])) < 2:
                continue
            itr, iva = next(GroupShuffleSplit(n_splits=1, test_size=0.25, random_state=seed).split(X[tr], ty[tr], g[tr]))
            a, b = tr[itr], tr[iva]
            pw = float((ty[a] == 0).sum() / max(1, (ty[a] == 1).sum()))
            base = dict(max_depth=2, learning_rate=0.05, subsample=0.9, colsample_bytree=0.6, min_child_weight=1, reg_lambda=1.0,
                        scale_pos_weight=pw, eval_metric="aucpr", tree_method="hist", random_state=seed, n_jobs=4, verbosity=0)
            m1 = XGBClassifier(n_estimators=400, **base).fit(X[a], ty[a])
            res["fixed_400_rounds"].append(v4.ranking(yard[k], m1.predict_proba(X[k])[:, 1]))
            if len(set(ty[b])) < 2:
                continue
            m2 = XGBClassifier(n_estimators=1000, early_stopping_rounds=40, **base).fit(X[a], ty[a], eval_set=[(X[b], ty[b])], verbose=False)
            res["early_stopping"].append(v4.ranking(yard[k], m2.predict_proba(X[k])[:, 1]))
            res["rounds_chosen"].append(int(m2.best_iteration) + 1)
    summ = {}
    for key in ("fixed_400_rounds", "early_stopping"):
        aps = [r["ap"] for r in res[key]]
        aucs = [r["auc"] for r in res[key]]
        summ[key] = {"ap_mean": round(float(np.mean(aps)), 4), "ap_sd": round(float(np.std(aps)), 4), "auc_mean": round(float(np.mean(aucs)), 4), "folds": len(aps)}
    summ["rounds_chosen_median"] = int(np.median(res["rounds_chosen"]))
    summ["rounds_chosen_range"] = [int(min(res["rounds_chosen"])), int(max(res["rounds_chosen"]))]
    return summ


def run() -> dict:
    import joblib
    import pandas as pd
    files = sorted(v4.EXP_DIR.glob("methane_v4_2*Z.json"))
    rec = json.loads(files[-1].read_text(encoding="utf-8"))
    dev_all = v4.load_development()
    dev = dev_all[dev_all["split"].isin(["train", "validation"])].reset_index(drop=True)
    dev_pos = set(dev.loc[dev["label_v4"] == 1, "grid_cell"])
    ext = v4.load_external()
    y_ext = ext["label_v4"].to_numpy(int)
    out: dict = {"study": "methane_v4_thresholds", "created_at": v4._now(), "based_on_record": files[-1].name, "code_sha256": v4._code_sha(),
                 "selection_discipline": __doc__.strip().split("\n\n")[1], "models": {}}
    # selection sets
    act = joblib.load(v4.MODEL_DIR / "s5p_ch4_plume_xgb_v2.0.1.joblib")
    base = pd.read_csv(ROOT / "data/processed/supervised/plume-ds-fa8c817322e1.csv")
    val = base[base["split"] == "validation"]
    sel = {"active_v2_0_1": (val["label"].to_numpy(int), act["calibrator"].predict_proba(val[act["features"]].astype(float))[:, 1], "validation split 2025-04..06")}
    y_oof, p_oof, art4 = _v4_oof(dev, rec)
    sel["candidate_v4"] = (y_oof, p_oof, "out-of-fold spatial CV, development 2024-01..2025-06")
    ext_scores = {"active_v2_0_1": act["calibrator"].predict_proba(ext[act["features"]].astype(float))[:, 1],
                  "candidate_v4": art4["calibrator"].predict_proba(ext[art4["features"]].astype(float).to_numpy())[:, 1]}
    for name, (ys, ps, src) in sel.items():
        rules = threshold_rules(ys, ps)
        if name == "active_v2_0_1":
            rules["registered (max F1 on validation)"] = float(act["threshold"])
        block = {"selection_data": src, "selection_rows": int(len(ys)), "selection_positives": int(ys.sum()), "rules": {}}
        pe = ext_scores[name]
        for rule, thr in rules.items():
            if thr is None:
                block["rules"][rule] = {"threshold": None, "note": "no threshold reaches this precision on the selection data"}
                continue
            block["rules"][rule] = {"threshold": round(float(thr), 6), "selection": v4.full_metrics(ys, ps, thr),
                                    "external_2026": v4.full_metrics(y_ext, pe, thr),
                                    "external_2026_ci95": cell_bootstrap_threshold(ext, y_ext, pe, thr)}
        block["sweep_selection"] = sweep(ys, ps)
        block["sweep_external_2026"] = sweep(y_ext, pe)
        block["external_rankings"] = v4.ranking(y_ext, pe)
        out["models"][name] = block
    prev = float(y_ext.mean())
    out["always_negative_external_2026"] = {"accuracy": round(1 - prev, 4), "precision": 0.0, "recall": 0.0, "f1": 0.0, "specificity": 1.0,
                                            "balanced_accuracy": 0.5, "mcc": 0.0, "roc_auc": 0.5, "ap": round(prev, 4),
                                            "confusion_matrix": {"tn": int((y_ext == 0).sum()), "fp": 0, "fn": int(y_ext.sum()), "tp": 0}}
    out["false_negative_analysis_external_2026"] = {
        "active_v2_0_1_registered_threshold": false_negative_analysis(ext, y_ext, ext_scores["active_v2_0_1"], float(act["threshold"]), dev_pos),
        "candidate_v4_f2_threshold": false_negative_analysis(ext, y_ext, ext_scores["candidate_v4"],
                                                             out["models"]["candidate_v4"]["rules"]["f2_optimal (recall-weighted)"]["threshold"], dev_pos)}
    out["early_stopping_dev"] = early_stopping_experiment(dev, rec)
    path = v4.EXP_DIR / f"methane_v4_thresholds_{out['created_at'].replace(':', '').replace('-', '')}.json"
    path.write_text(json.dumps(out, indent=1, default=str), encoding="utf-8")
    out["figures"] = figures(out)
    path.write_text(json.dumps(out, indent=1, default=str), encoding="utf-8")
    markdown(out, path.name)
    out["path"] = str(path)
    return out


def figures(out: dict) -> list[str]:
    from .ml_v4_report import ACT, CAND, MUTED, _plt
    plt = _plt()
    v4.FIG_DIR.mkdir(parents=True, exist_ok=True)
    paths = []
    for name, col in (("active_v2_0_1", ACT), ("candidate_v4", CAND)):
        b = out["models"][name]
        fig, axs = plt.subplots(1, 3, figsize=(13, 3.8), sharex=False)
        for ax, metric in zip(axs, ("precision", "recall", "f1")):
            for key, ls, lab in (("sweep_selection", "-", "selection data"), ("sweep_external_2026", "--", "external 2026 (report only)")):
                s = b[key]
                ax.plot([d["threshold"] for d in s], [d[metric] for d in s], ls, color=col if ls == "-" else MUTED, lw=1.5, label=lab)
            for rule, r in b["rules"].items():
                if r.get("threshold") is not None and r["threshold"] <= max(d["threshold"] for d in b["sweep_external_2026"]):
                    ax.axvline(r["threshold"], color=MUTED, lw=0.6, alpha=0.5)
            ax.set(xlabel="Threshold", ylabel=metric.capitalize(), title=f"{metric.upper() if metric == 'f1' else metric.capitalize()} vs threshold")
        axs[0].legend(fontsize=8, frameon=False)
        fig.suptitle(f"{name}: thresholds chosen on {b['selection_data']} (vertical lines)", fontsize=10)
        fig.tight_layout()
        p = v4.FIG_DIR / f"threshold_sweep_{name}.png"
        fig.savefig(p, dpi=150)
        plt.close(fig)
        paths.append(str(p.relative_to(ROOT.parent)).replace("\\", "/"))
    return paths


def _f(v, nd=3):
    return "-" if v is None else f"{v:.{nd}f}"


def markdown(out: dict, record: str) -> None:
    L = ["# Thresholds, F-beta operating points, false negatives and early stopping - generated\n",
         f"From `{record}`. Thresholds are chosen on selection data only (active: validation 2025-Q2; v4: development out-of-fold); "
         "external 2026 is reported, never used to choose.\n"]
    for name, b in out["models"].items():
        L.append(f"## {name} — selection data: {b['selection_data']} ({b['selection_rows']:,} rows, {b['selection_positives']} positives)\n")
        L.append("| Rule | Thr | Sel. P | Sel. R | Sel. F1 | **2026 Acc** | **2026 P** | **2026 R** | **2026 F1** | 2026 Spec | 2026 Bal acc | 2026 MCC | 2026 TP / FP / FN / TN | 2026 P, R, F1 95% CI |\n"
                 "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|")
        for rule, r in b["rules"].items():
            if r.get("threshold") is None:
                L.append(f"| {rule} | — | | | | | | | | | | | {r['note']} | |")
                continue
            s, e, ci = r["selection"], r["external_2026"], r["external_2026_ci95"]
            cm = e["confusion_matrix"]
            L.append(f"| {rule} | {r['threshold']:.4f} | {_f(s['precision'])} | {_f(s['recall'])} | {_f(s['f1'])} | {_f(e['accuracy'])} | {_f(e['precision'])} | "
                     f"{_f(e['recall'])} | {_f(e['f1'])} | {_f(e['specificity'])} | {_f(e['balanced_accuracy'])} | {_f(e['mcc'])} | "
                     f"{cm['tp']} / {cm['fp']:,} / {cm['fn']} / {cm['tn']:,} | {ci['precision']}, {ci['recall']}, {ci['f1']} |")
        L.append(f"\nRanking on 2026: PR-AUC {b['external_rankings']['ap']}, ROC-AUC {b['external_rankings']['auc']}.\n")
    a = out["always_negative_external_2026"]
    L.append(f"## Always-negative baseline (2026)\n\nAccuracy **{a['accuracy']}**, precision 0, recall 0, F1 0, balanced accuracy 0.5, MCC 0 "
             f"(TN {a['confusion_matrix']['tn']:,}, FN {a['confusion_matrix']['fn']}).\n")
    L.append("## False-negative analysis (2026)\n")
    for k, fa in out["false_negative_analysis_external_2026"].items():
        L.append(f"### {k} (threshold {fa['threshold']}): {fa['false_negatives']} missed, {fa['true_positives']} found\n")
        L.append("| Median | Missed (FN) | Found (TP) |\n|---|---:|---:|")
        for c in fa["median_features"]["false_negative"]:
            L.append(f"| {c} | {fa['median_features']['false_negative'][c]} | {fa['median_features']['true_positive'][c]} |")
        for s in ("share_new_site", "share_emit_survey", "share_no_local_enhancement", "share_emission_below_500_kg_h"):
            L.append(f"| {s} | {fa[s]['false_negative']} | {fa[s]['true_positive']} |")
        L.append(f"\nBy month — missed {fa['by_month']['false_negative']}; found {fa['by_month']['true_positive']}.\n")
    es = out["early_stopping_dev"]
    L.append("## Early stopping (development spatial CV only)\n\n| Variant | AP mean ± sd | ROC-AUC mean | Folds |\n|---|---:|---:|---:|")
    for k in ("fixed_400_rounds", "early_stopping"):
        L.append(f"| {k} | {es[k]['ap_mean']} ± {es[k]['ap_sd']} | {es[k]['auc_mean']} | {es[k]['folds']} |")
    L.append(f"\nRounds chosen by early stopping: median {es['rounds_chosen_median']}, range {es['rounds_chosen_range']}.\n")
    L.append("## Figures\n\n" + "\n".join(f"- `{p}`" for p in out.get("figures", [])))
    OUT_MD.write_text("\n".join(L) + "\n", encoding="utf-8")
