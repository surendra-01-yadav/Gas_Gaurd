"""Data-drift and data-quality monitoring (reports only; never retrains or promotes anything).

DATA DRIFT IS NOT MODEL DEGRADATION. Drift says recent inputs differ from the training data; whether the model got
worse can only be measured when new independent labels exist for the recent period.

Methane (active supervised model): population stability index (PSI) and two-sample KS test of every model feature,
recent live inputs (live_observation.features_json, last N days) vs the model's development data; plus the live
plume-score distribution vs the development out-of-time scores.
Six pollutants: newest archive months vs the same calendar months of earlier years (PSI of values), cell completeness,
and processor-version changes seen in recent live investigations (Sentinel-5P reprocessing changes the data).
PSI bands (conventional): < 0.10 stable, 0.10-0.25 moderate shift, > 0.25 major shift.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np

from .db import connect, one, rows

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data/monitoring"
SCHEMA = """
CREATE TABLE IF NOT EXISTS monitoring_report (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    scope TEXT NOT NULL,
    status TEXT NOT NULL,
    summary TEXT NOT NULL,
    report_path TEXT NOT NULL
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def init_monitoring_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    conn.commit()
    conn.close()


def psi(ref, cur, bins: int = 10) -> float | None:
    ref, cur = np.asarray(ref, float), np.asarray(cur, float)
    ref, cur = ref[np.isfinite(ref)], cur[np.isfinite(cur)]
    if len(ref) < 50 or len(cur) < 50:
        return None
    edges = np.unique(np.quantile(ref, np.linspace(0, 1, bins + 1)))
    if len(edges) < 3:
        return None
    edges[0], edges[-1] = -np.inf, np.inf
    r = np.histogram(ref, edges)[0] / len(ref)
    c = np.histogram(cur, edges)[0] / len(cur)
    r, c = np.clip(r, 1e-4, None), np.clip(c, 1e-4, None)
    return round(float(np.sum((c - r) * np.log(c / r))), 4)


def _band(v: float | None) -> str:
    return "insufficient data" if v is None else "stable" if v < 0.10 else "moderate shift" if v < 0.25 else "major shift"


def methane_drift(days: int = 30) -> dict:
    from scipy.stats import ks_2samp

    from .ml_supervised import FEATURES, apply_label_policy, load_dataset
    since = (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
    conn = connect()
    # one row per (cell, window): repeated runs over the same window are the same observation
    live = rows(conn, """SELECT features_json, plume_probability, window_end FROM live_observation WHERE dataset LIKE '%CH4%' AND retrieval_at >= ?
                         GROUP BY grid_cell, window_end""", (since,))
    act = one(conn, "SELECT name, version FROM model_registry WHERE pipeline='satellite_methane_supervised' AND active=1")
    conn.close()
    feats = []
    for r in live:
        try:
            feats.append(((json.loads(r["features_json"] or "{}") or {}).get("supervised") or {}))
        except (TypeError, ValueError):
            pass
    dev = apply_label_policy(load_dataset(), "v2_original")
    dev = dev[dev["split"].isin(["train", "validation"])]
    # seasonal matching: compare with development rows from the same calendar months as the live windows
    live_months = sorted({int(str(r["window_end"])[5:7]) for r in live if r.get("window_end")} |
                         {(int(str(r["window_end"])[5:7]) - 2) % 12 + 1 for r in live if r.get("window_end")})
    if live_months:
        same = dev[dev["period"].str[5:7].astype(int).isin(live_months)]
        if len(same) >= 500:
            dev = same
    out = {"model": f"{act['name']} {act['version']}" if act else None, "window_days": days, "live_rows": len(feats), "reference_rows": int(len(dev)),
           "reference": f"model development data (2024-01..2025-06), calendar months {live_months} (seasonally matched)", "features": {}}
    if len(feats) < 50:
        out["status"] = "insufficient live data"
        return out
    for f in FEATURES:
        cur = np.array([x.get(f) if x.get(f) is not None else np.nan for x in feats], float)
        ref = dev[f].astype(float).to_numpy()
        v = psi(ref, cur)
        ks = ks_2samp(ref[np.isfinite(ref)], cur[np.isfinite(cur)]) if np.isfinite(cur).sum() > 20 else None
        out["features"][f] = {"psi": v, "band": _band(v), "ks_stat": round(float(ks.statistic), 4) if ks else None,
                              "missing_live": round(float(np.mean(~np.isfinite(cur))), 4), "missing_reference": round(float(np.mean(~np.isfinite(ref))), 4),
                              "median_live": None if not np.isfinite(cur).any() else round(float(np.nanmedian(cur)), 4),
                              "median_reference": round(float(np.nanmedian(ref)), 4)}
    shifted = [f for f, v in out["features"].items() if v["band"] == "major shift"]
    out["major_shift_features"] = shifted
    pp = np.array([r["plume_probability"] for r in live if r["plume_probability"] is not None], float)
    out["live_plume_score"] = {"n": int(len(pp)), "median": round(float(np.median(pp)), 4) if len(pp) else None,
                               "share_above_0.5": round(float(np.mean(pp >= 0.5)), 4) if len(pp) else None}
    out["status"] = "drift detected in " + ", ".join(shifted) if shifted else "no major feature drift"
    out["note"] = ("Live features are 30-day windows ending at the newest overpass; development features are calendar months, so "
                   "some shift (e.g. temporal_z, wind) is expected from the different aggregation. Model performance on the "
                   "live period cannot be measured until independent labels for it are matched to features.")
    return out


def pollutant_drift(recent_months: int = 3) -> dict:
    from .pollutants import POLLUTANTS
    out = {}
    conn = connect()
    for code, cfg in POLLUTANTS.items():
        if cfg["pipeline"] == "methane":
            continue
        periods = [r["period"] for r in rows(conn, "SELECT DISTINCT period FROM pollutant_observation WHERE pollutant=? ORDER BY period DESC LIMIT ?", (code, recent_months))]
        if not periods:
            continue
        months = sorted({p[5:7] for p in periods})
        cur = [r["value"] for r in rows(conn, f"SELECT value FROM pollutant_observation WHERE pollutant=? AND period IN ({','.join('?' * len(periods))})", (code, *periods))]
        ref = [r["value"] for r in rows(conn, f"""SELECT value FROM pollutant_observation WHERE pollutant=? AND substr(period,6,2) IN ({','.join('?' * len(months))})
                                              AND period < ?""", (code, *months, min(periods)))]
        cells = {r["period"]: r["n"] for r in rows(conn, f"SELECT period, COUNT(*) n FROM pollutant_observation WHERE pollutant=? AND period IN ({','.join('?' * len(periods))}) GROUP BY period", (code, *periods))}
        typical = one(conn, "SELECT AVG(n) a FROM (SELECT COUNT(*) n FROM pollutant_observation WHERE pollutant=? GROUP BY period)", (code,))["a"]
        procs = {}
        for r in rows(conn, "SELECT result_json FROM live_investigation WHERE pollutant=? ORDER BY created_at DESC LIMIT 50", (code,)):
            try:
                pv = json.loads(r["result_json"]).get("processor_version")
            except (TypeError, ValueError):
                pv = None
            if pv:
                procs[pv] = procs.get(pv, 0) + 1
        v = psi(ref, cur)
        out[code] = {"recent_periods": sorted(periods), "psi_vs_same_months_earlier_years": v, "band": _band(v),
                     "median_recent": round(float(np.median(cur)), 5), "median_reference": round(float(np.median(ref)), 5) if ref else None,
                     "cells_recent": cells, "cells_typical": round(typical or 0), "completeness_drop": any(n < 0.9 * (typical or 0) for n in cells.values()),
                     "live_processor_versions": procs}
    conn.close()
    return out


def run_monitoring() -> dict:
    init_monitoring_schema()
    rep = {"created_at": _now(), "methane": methane_drift(), "pollutants": pollutant_drift(),
           "principle": "Reports only. Drift never triggers retraining or promotion; data drift is not proof of model degradation."}
    flags = [f"CH4: {rep['methane']['status']}"] + [f"{k}: {v['band']}" + (" + completeness drop" if v["completeness_drop"] else "") for k, v in rep["pollutants"].items()]
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"drift_{rep['created_at'].replace(':', '').replace('-', '')}.json"
    path.write_text(json.dumps(rep, indent=2, default=str), encoding="utf-8")
    conn = connect()
    conn.execute("INSERT INTO monitoring_report (created_at, scope, status, summary, report_path) VALUES (?,?,?,?,?)",
                 (rep["created_at"], "all", "completed", "; ".join(flags), str(path)))
    conn.commit()
    conn.close()
    rep["path"] = str(path)
    return rep


def latest_report() -> dict | None:
    init_monitoring_schema()
    conn = connect()
    r = one(conn, "SELECT * FROM monitoring_report ORDER BY id DESC LIMIT 1")
    conn.close()
    if not r:
        return None
    p = Path(r["report_path"])
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else dict(r)
