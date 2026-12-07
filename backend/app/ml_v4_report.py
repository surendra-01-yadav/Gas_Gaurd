"""Figures and the auto-generated results tables for the methane v4 study (numbers are written from the record, never typed)."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np

from .ml_methane_v4 import FIG_DIR

ROOT = Path(__file__).resolve().parents[1]
RESULTS_MD = ROOT.parent / "docs/ml_v4/RESULTS_GENERATED.md"
INK, MUTED, GRID = "#1f2933", "#6b7785", "#e4e7eb"
CAND, ACT = "#1f6fb2", "#c2571a"


def _plt():
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    plt.rcParams.update({"font.size": 10, "axes.edgecolor": MUTED, "axes.labelcolor": INK, "xtick.color": MUTED, "ytick.color": MUTED,
                         "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.6})
    return plt


def figures(rec: dict) -> list[str]:
    from sklearn.metrics import precision_recall_curve, roc_curve
    plt = _plt()
    FIG_DIR.mkdir(parents=True, exist_ok=True)
    out = []
    ev = rec["evaluation"]
    for name in ("external_2026", "holdout_2025h2_v2_labels"):
        s = ev[name]["_scores"]
        y = s["y"]
        fig, ax = plt.subplots(1, 2, figsize=(10, 4.2))
        for key, col, lab in (("candidate_v4", CAND, f"v4 candidate ({rec['frozen']['algorithm']})"), ("active_v2_0_1", ACT, "v2.0.1 active (XGBoost)")):
            pr, rc, _ = precision_recall_curve(y, s[key])
            r = ev[name]["rankings"][key]
            ax[0].plot(rc, pr, color=col, lw=1.6, label=f"{lab}  AP {r['ap']:.3f}")
            fpr, tpr, _ = roc_curve(y, s[key])
            ax[1].plot(fpr, tpr, color=col, lw=1.6, label=f"{lab}  AUC {r['auc']:.3f}")
        ax[0].axhline(y.mean(), color=MUTED, ls="--", lw=1, label=f"random (prevalence {y.mean():.3f})")
        ax[1].plot([0, 1], [0, 1], color=MUTED, ls="--", lw=1, label="random")
        ax[0].set(xlabel="Recall", ylabel="Precision", title="Precision-recall", ylim=(0, max(0.2, min(1, 3 * max(ev[name]['rankings'][k]['ap'] for k in ('candidate_v4', 'active_v2_0_1'))))))
        ax[1].set(xlabel="False-positive rate", ylabel="True-positive rate (recall)", title="ROC")
        for a in ax:
            a.legend(fontsize=8, frameon=False, loc="upper right" if a is ax[0] else "lower right")
        fig.suptitle(f"{name}: {ev[name]['rows']:,} cell-months, {ev[name]['positives']} verified plumes", color=INK)
        fig.tight_layout()
        p = FIG_DIR / f"pr_roc_{name}.png"
        fig.savefig(p, dpi=150)
        plt.close(fig)
        out.append(str(p))
    # confusion matrices on external_2026
    blk = ev["external_2026"]
    mats = [(f"v4 {k.replace('_', ' ')}", blk["candidate_v4"][k]) for k in ("high_confidence", "balanced_max_f1", "high_sensitivity")]
    mats.append(("v2.0.1 active, own threshold", blk["active_v2_0_1"]["own_threshold"]))
    fig, axs = plt.subplots(1, 4, figsize=(14, 3.6))
    for ax, (title, m) in zip(axs, mats):
        cm = m["confusion_matrix"]
        arr = np.array([[cm["tn"], cm["fp"]], [cm["fn"], cm["tp"]]])
        ax.imshow(np.log1p(arr), cmap="Blues")
        for (i, j), v in np.ndenumerate(arr):
            ax.text(j, i, f"{v:,}", ha="center", va="center", color=INK if arr[i, j] < arr.max() / 2 else "white", fontsize=11)
        ax.set_xticks([0, 1], ["pred no plume", "pred plume"])
        ax.set_yticks([0, 1], ["no plume", "plume"])
        ax.grid(False)
        ax.set_title(f"{title}\nP {m['precision']:.3f} · R {m['recall']:.3f} · thr {m['threshold']:.4f}", fontsize=9)
    fig.suptitle("Confusion matrices, external 2026 (log-scaled shading)", color=INK)
    fig.tight_layout()
    p = FIG_DIR / "confusion_external_2026.png"
    fig.savefig(p, dpi=150)
    plt.close(fig)
    out.append(str(p))
    # calibration
    s = blk["_scores"]
    fig, ax = plt.subplots(figsize=(5, 4.4))
    for key, col, lab in (("candidate_v4", CAND, "v4 candidate"), ("active_v2_0_1", ACT, "v2.0.1 active")):
        pp, yy = s[key], s["y"]
        order = np.argsort(pp)
        xs, ys = [], []
        for chunk in np.array_split(order, 10):
            xs.append(pp[chunk].mean())
            ys.append(yy[chunk].mean())
        ax.plot(xs, ys, "o-", color=col, label=lab, ms=4)
    lim = max(0.05, max(s["candidate_v4"].max(), s["active_v2_0_1"].max()) * 0.6)
    ax.plot([0, lim], [0, lim], color=MUTED, ls="--", lw=1, label="perfect calibration")
    ax.set(xlabel="Mean predicted probability (decile)", ylabel="Observed plume rate", title="Reliability, external 2026")
    ax.legend(fontsize=8, frameon=False)
    fig.tight_layout()
    p = FIG_DIR / "calibration_external_2026.png"
    fig.savefig(p, dpi=150)
    plt.close(fig)
    out.append(str(p))
    # model comparison (confirmation CV)
    conf = rec["confirmation_cv"]["candidates"]
    keys = sorted(conf, key=lambda k: conf[k]["ap_mean"])
    fig, ax = plt.subplots(figsize=(7, 3.8))
    ax.barh(keys, [conf[k]["ap_mean"] for k in keys], xerr=[conf[k]["ap_sd"] for k in keys], color=CAND, alpha=0.85, error_kw={"ecolor": MUTED})
    a = rec["confirmation_cv"]["active_configuration_v2_0_1"]
    ax.axvline(a["ap_mean"], color=ACT, lw=1.5, label=f"v2.0.1 configuration {a['ap_mean']:.3f}")
    ax.axvline(conf[keys[0]]["prevalence"], color=MUTED, ls="--", lw=1, label="random (prevalence)")
    ax.set(xlabel="Average precision, spatially blocked CV (confirmation seeds, mean ± sd over folds)", title="Model comparison (development)")
    ax.legend(fontsize=8, frameon=False)
    fig.tight_layout()
    p = FIG_DIR / "model_comparison_cv.png"
    fig.savefig(p, dpi=150)
    plt.close(fig)
    out.append(str(p))
    # feature ablation
    ab = rec["stage2_feature_ablation"]
    keys = sorted(ab, key=lambda k: ab[k]["ap_mean"])
    fig, ax = plt.subplots(figsize=(7.5, 0.28 * len(keys) + 1.2))
    ax.barh(keys, [ab[k]["ap_mean"] for k in keys], color=[CAND if k == rec["stage2_choice"]["feature_set"] else "#9fb7cc" for k in keys])
    ax.axvline(ab["v2_clean_14"]["ap_mean"], color=ACT, lw=1.2, label="v2 clean 14 features")
    ax.set(xlabel="Average precision, spatial CV (selection seeds)", title="Feature ablation (XGBoost base configuration)")
    ax.legend(fontsize=8, frameon=False)
    fig.tight_layout()
    p = FIG_DIR / "feature_ablation_cv.png"
    fig.savefig(p, dpi=150)
    plt.close(fig)
    out.append(str(p))
    # feature importance
    fi = rec.get("feature_importance_external_permutation_ap")
    if isinstance(fi, list) and fi:
        fig, ax = plt.subplots(figsize=(7, 0.3 * len(fi) + 1.2))
        fi = list(reversed(fi))
        ax.barh([d["feature"] for d in fi], [d["ap_drop"] for d in fi], xerr=[d["sd"] for d in fi], color=CAND, error_kw={"ecolor": MUTED})
        ax.axvline(0, color=MUTED, lw=0.8)
        ax.set(xlabel="Drop in average precision when the feature is shuffled (external 2026, 10 repeats)", title="Permutation importance, v4 candidate")
        fig.tight_layout()
        p = FIG_DIR / "feature_importance_external_2026.png"
        fig.savefig(p, dpi=150)
        plt.close(fig)
        out.append(str(p))
    def rel(x):
        try:
            return str(Path(x).relative_to(ROOT.parent)).replace("\\", "/")
        except ValueError:
            return str(x)
    return [rel(x) for x in out]


def _f(v, nd=3):
    return "-" if v is None else (f"{v:.{nd}f}" if isinstance(v, float) else str(v))


def results_markdown(record_path: str | Path) -> str:
    rec = json.loads(Path(record_path).read_text(encoding="utf-8"))
    L: list[str] = [f"# Methane v4 study - generated results\n",
                    f"Generated from `{Path(record_path).name}` (code {rec['code_sha256']}). Every number below is copied by code from that record.\n"]
    s = rec["sizes"]
    L.append(f"Development yardstick: {s['yardstick_labelled']:,} labelled rows, {s['yardstick_positives']} positives in {s['yardstick_positive_cells']} cells.\n")
    L.append("## Stage 1 - label policy (spatial CV AP on the common yardstick)\n\n| Policy | Train pos | Train neg | XGBoost AP | XGBoost AUC | LightGBM AP | LightGBM AUC |\n|---|---:|---:|---:|---:|---:|---:|")
    for p, r in rec["stage1_label_policy"].items():
        L.append(f"| {p} | {r['xgboost']['train_positives']} | {r['xgboost']['train_negatives']:,} | {_f(r['xgboost']['ap_mean'])} | {_f(r['xgboost']['auc_mean'])} | "
                 f"{_f(r['lightgbm']['ap_mean'])} | {_f(r['lightgbm']['auc_mean'])} |")
    L.append(f"\nChosen: **{rec['stage1_choice']['policy']}**.\n")
    L.append("## Stage 2 - feature ablation (XGBoost base configuration)\n\n| Feature set | Features | AP mean ± sd | ROC-AUC mean ± sd |\n|---|---:|---:|---:|")
    for k, r in sorted(rec["stage2_feature_ablation"].items(), key=lambda kv: -kv[1]["ap_mean"]):
        L.append(f"| {k} | {r['n_features']} | {_f(r['ap_mean'])} ± {_f(r['ap_sd'])} | {_f(r['auc_mean'])} ± {_f(r['auc_sd'])} |")
    L.append(f"\nChosen: **{rec['stage2_choice']['feature_set']}** ({len(rec['stage2_choice']['features'])} features). "
             f"New features that helped individually: {', '.join(rec['stage2_choice']['helpful_new_features']) or 'none'}.\n")
    L.append("## Stage 3 - algorithms (fixed configurations, selection seeds)\n\n| Algorithm | AP mean ± sd | AP lift | ROC-AUC mean ± sd |\n|---|---:|---:|---:|")
    for k, r in sorted(rec["stage3_algorithms"].items(), key=lambda kv: -kv[1]["ap_mean"]):
        L.append(f"| {k} | {_f(r['ap_mean'])} ± {_f(r['ap_sd'])} | {_f(r['ap_lift'], 2)} | {_f(r['auc_mean'])} ± {_f(r['auc_sd'])} |")
    L.append("\n## Stage 4 - imbalance strategies\n\n| Algorithm / strategy | AP mean | ROC-AUC mean |\n|---|---:|---:|")
    for k, r in sorted(rec["stage4_imbalance"].items(), key=lambda kv: -kv[1]["ap_mean"]):
        L.append(f"| {k} | {_f(r['ap_mean'])} | {_f(r['auc_mean'])} |")
    L.append("\n## Stage 5 - hyper-parameter search (best trial per family, selection seeds)\n\n| Family | Strategy | Trials | Best AP | Best AUC | Params |\n|---|---|---:|---:|---:|---|")
    for a, r in rec["stage5_hpo"].items():
        L.append(f"| {a} | {r['strategy']} | {r['n_trials']} | {_f(r['best']['ap_mean'])} | {_f(r['best']['auc_mean'])} | `{json.dumps(r['best']['params'])}` |")
    L.append("\n## Confirmation (fresh seeds) - the selection table\n\n| Model | AP mean ± sd | AP lift | ROC-AUC mean ± sd | Pooled OOF AP | Pooled OOF AUC |\n|---|---:|---:|---:|---:|---:|")
    cc = rec["confirmation_cv"]
    for k, r in sorted(cc["candidates"].items(), key=lambda kv: -kv[1]["ap_mean"]):
        L.append(f"| {k} | {_f(r['ap_mean'])} ± {_f(r['ap_sd'])} | {_f(r['ap_lift'], 2)} | {_f(r['auc_mean'])} ± {_f(r['auc_sd'])} | {_f(r['pooled']['ap'])} | {_f(r['pooled']['auc'])} |")
    a = cc["active_configuration_v2_0_1"]
    L.append(f"| *v2.0.1 configuration (v2 labels, 15 features)* | {_f(a['ap_mean'])} ± {_f(a['ap_sd'])} | {_f(a['ap_lift'], 2)} | {_f(a['auc_mean'])} ± {_f(a['auc_sd'])} | {_f(a['pooled']['ap'])} | {_f(a['pooled']['auc'])} |")
    L.append(f"\nBest single-feature ranking on development: AP {rec.get('best_single_feature_ap_dev')}. "
             f"Coordinates-only diagnostic under spatial CV: AP {_f(rec['coordinates_only_diagnostic_cv']['ap_mean'])}, AUC {_f(rec['coordinates_only_diagnostic_cv']['auc_mean'])}.\n")
    if not rec.get("frozen"):
        L.append(f"**Outcome:** {rec.get('outcome')}\n")
        return "\n".join(L)
    fr = rec["frozen"]
    L.append(f"## Frozen candidate\n\n`{fr['algorithm']}` · strategy `{fr['strategy']}` · labels `{fr['label_policy']}` · calibration `{fr['calibration']}` · "
             f"{len(fr['features'])} features · frozen {fr['frozen_at']}\n\nThresholds (from out-of-fold development predictions): " +
             ", ".join(f"{k} = {v:.5f}" for k, v in fr["thresholds"].items()) + "\n")
    c6 = rec["stage6_calibration"]
    L.append(f"Calibration (2-fold cross-fitted on OOF scores): " + ", ".join(f"{k} Brier {v['brier']}, ECE {v['ece']}" for k, v in c6["cross_fitted"].items())
             + f"; raw OOF ECE {c6['raw_oof_ece']}.\n")
    L.append("Out-of-fold development performance at each threshold:\n\n| Threshold | Precision | Recall | F1 | Specificity | Flagged |\n|---|---:|---:|---:|---:|---:|")
    for k, m in c6["oof_at_thresholds"].items():
        L.append(f"| {k} ({m['threshold']:.4f}) | {_f(m['precision'])} | {_f(m['recall'])} | {_f(m['f1'])} | {_f(m['specificity'])} | {m['flagged']:,} |")
    g = rec["generalisation_dev"]
    L.append("\n## Generalisation on development\n\n| Check | v4 candidate | v2.0.1 configuration |\n|---|---|---|")
    for reg in ("west", "north", "central", "south", "east", "_mean"):
        c, a2 = g["leave_region_out"].get(reg, {}), g["active_configuration_leave_region_out"].get(reg, {})
        fmt = lambda r: r.get("skipped") or (f"AUC {_f(r.get('auc'))}, AP {_f(r.get('ap'))} ({r.get('pos')} pos)" if "ap" in r else f"AUC {_f(r.get('auc'))}, AP lift {_f(r.get('ap_lift'), 2)}")  # noqa: E731
        L.append(f"| leave-region-out: {reg} | {fmt(c)} | {fmt(a2)} |")
    f1_, f2_ = g["forward_in_time"], g["active_configuration_forward_in_time"]
    L.append(f"| forward in time (2024 -> 2025-H1) | AUC {_f(f1_['auc'])}, AP {_f(f1_['ap'])} | AUC {_f(f2_['auc'])}, AP {_f(f2_['ap'])} |")
    L.append(f"| forward in time, new sites only | AUC {_f(f1_['new_sites_vs_all_negatives']['auc'])} ({f1_['new_site_positives']} pos) | "
             f"AUC {_f(f2_['new_sites_vs_all_negatives']['auc'])} |\n")
    for name, blk in rec["evaluation"].items():
        L.append(f"## {name}\n\n{blk['rows']:,} rows · {blk['positives']} positives in {blk['positive_cells']} cells · prevalence {blk['prevalence']} · "
                 f"{blk['positives_in_cells_never_positive_in_development']} positives in cells never positive in development\n")
        L.append("| Model @ threshold | Thr | Acc | Prec | Recall | F1 | Spec | Bal acc | MCC | FPR | ROC-AUC | PR-AUC | Brier | ECE | TN / FP / FN / TP |\n"
                 "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|")
        rowsets = [(f"v4 {k}", m) for k, m in blk["candidate_v4"].items()] + [("v2.0.1 active (own threshold)", blk["active_v2_0_1"]["own_threshold"])]
        for lab, m in rowsets:
            cm = m["confusion_matrix"]
            L.append(f"| {lab} | {m['threshold']:.4f} | {_f(m['accuracy'])} | {_f(m['precision'])} | {_f(m['recall'])} | {_f(m['f1'])} | {_f(m['specificity'])} | "
                     f"{_f(m['balanced_accuracy'])} | {_f(m['mcc'])} | {_f(m['false_positive_rate'])} | {_f(m['auc'])} | {_f(m['ap'])} | {_f(m['brier'], 4)} | "
                     f"{_f(m['ece'], 4)} | {cm['tn']:,} / {cm['fp']:,} / {cm['fn']} / {cm['tp']} |")
        ci = blk["bootstrap_ci95"]
        L.append(f"\nCell-bootstrap 95% CIs: v4 AP {ci.get('candidate_v4:ap')}, AUC {ci.get('candidate_v4:auc')}; v2.0.1 AP {ci.get('active_v2_0_1:ap')}, "
                 f"AUC {ci.get('active_v2_0_1:auc')}; paired difference (v4 - v2.0.1) AP {ci.get('candidate_v4-active_v2_0_1:ap_diff')}, "
                 f"AUC {ci.get('candidate_v4-active_v2_0_1:auc_diff')}.\n")
        L.append("| Ranking (no threshold) | PR-AUC | ROC-AUC |\n|---|---:|---:|")
        for k, r in sorted(blk["rankings"].items(), key=lambda kv: -(kv[1].get("ap") or 0)):
            L.append(f"| {k} | {_f(r.get('ap'))} | {_f(r.get('auc'))} |")
        ns = blk["new_sites_only"]
        L.append(f"\nNew sites only (positives in cells never positive in development, vs all negatives): v4 AUC {_f(ns['candidate_v4']['auc'])}, "
                 f"AP {_f(ns['candidate_v4']['ap'])}; v2.0.1 AUC {_f(ns['active_v2_0_1']['auc'])}, AP {_f(ns['active_v2_0_1']['ap'])}.\n")
    fi = rec.get("feature_importance_external_permutation_ap")
    if isinstance(fi, list):
        L.append("## Permutation importance (external 2026, AP drop)\n\n| Feature | AP drop | sd |\n|---|---:|---:|")
        L += [f"| {d['feature']} | {d['ap_drop']:.4f} | {d['sd']:.4f} |" for d in fi]
    L.append("\n## Promotion gate\n\n| Gate | Passed |\n|---|---|")
    L += [f"| {k} | {'yes' if v else '**no**'} |" for k, v in rec["promotion"]["checks"].items()]
    L.append(f"\n**Decision:** {rec['promotion']['decision']}\n")
    if rec.get("registry"):
        r = rec["registry"]
        L.append(f"Registry: id {r['id']}, `{r['name']} {r['version']}`, status **{r['status']}**.\n")
    if rec.get("figures"):
        L.append("## Figures\n\n" + "\n".join(f"- `{p}`" for p in rec["figures"]))
    md = "\n".join(L) + "\n"
    RESULTS_MD.parent.mkdir(parents=True, exist_ok=True)
    RESULTS_MD.write_text(md, encoding="utf-8")
    return md
