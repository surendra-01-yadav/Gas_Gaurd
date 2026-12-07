"""Phase-1 scientific intelligence for live methane findings.

Three read-only analyses built on records that already exist. Nothing here retrains, refits or promotes a model, and
nothing here writes to an observation table. The only writes are to two derived tables (`methane_event`,
`methane_event_observation`) that can be rebuilt from scratch at any time.

1. explain_finding   Exact TreeSHAP attribution of the XGBoost model that produced a stored finding (the model version
                     recorded on the finding, not whichever model is active now), recomputed from the inputs stored with
                     the finding and checked against the stored probability.
2. evidence_fusion   Which independent instruments did or did not observe the finding's analysis cell near the
                     acquisition time, classified with documented rules. Absence of a detection is never absence of an
                     emission.
3. events            Live findings grouped into methane events: one event per 0.25 deg analysis cell and per chain of
                     acquisitions no more than EVENT_GAP_DAYS apart.

Four quantities are kept apart everywhere:
  model probability     a ranking score from the experimental classifier (not the probability of a plume or a leak)
  evidence strength     what independent observations support the finding
  data quality          how good the Sentinel-5P observation itself is
  scientific uncertainty  what the measurement cannot tell (column average, 28 km cell, weak model skill)
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .db import connect, one, rows
from .verification import signal_for

ROOT = Path(__file__).resolve().parents[1]
EMIT_COVERAGE = ROOT / "data/external/labels/emit_ch4enh_coverage_india_2024_2025.json"

FUSION_RULES = "fusion-v1"
EVENT_RULES = "events-v2"  # v2: only findings with a measured methane enhancement (verification.signal_for) form events
# Spatial unit of an event: one 0.25 deg Sentinel-5P composite cell (~27.75 km). It is the resolution of the analysis,
# so a finer grouping is impossible, and merging neighbouring cells would merge sources that the data can separate.
# Temporal linkage: consecutive independent acquisitions of the same cell belong to one event when they are at most
# EVENT_GAP_DAYS apart (four 30-day windows: the same 120-day look-back the verification engine uses for repeats).
EVENT_GAP_DAYS = 120
# Two 30-day windows are independent acquisitions when they share less than half their time (verification rule).
WINDOW_OVERLAP_MAX = 0.5
# An event is "persistent" when it has at least this many independent acquisitions and was flagged in at least this
# share of the independent windows in which the cell was actually observed.
PERSISTENT_MIN_ACQ = 3
PERSISTENT_MIN_RATE = 0.5
ACTIVE_DAYS = 45

SCIENTIFIC_UNCERTAINTY = [
    "Sentinel-5P measures a column-average methane mixing ratio, not a surface concentration or an emission rate.",
    "The analysis cell is 0.25 deg (about 28 km); a source cannot be located inside it.",
    "The classifier's skill is weak: test ROC-AUC 0.63, and 0.55 under region-blocked cross-validation (unseen regions).",
    "Training labels come from targeted airborne/satellite acquisitions and are geographically clustered.",
    "No finding is a confirmed leak, emission source or safety hazard; confirmation needs field measurement.",
]


# --------------------------------------------------------------------------- shared helpers
def _parse(t: str | None) -> datetime | None:
    if not t:
        return None
    try:
        d = datetime.fromisoformat(str(t).replace("Z", "+00:00").replace(" ", "T"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _iso(d: datetime) -> str:
    return d.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _km(a_lat: float, a_lon: float, b_lat: float, b_lon: float) -> float:
    x = math.radians(b_lon - a_lon) * math.cos(math.radians((a_lat + b_lat) / 2))
    y = math.radians(b_lat - a_lat)
    return 6371.0088 * math.hypot(x, y)


def _point_in_ring(lat: float, lon: float, ring: list[list[float]]) -> bool:
    """Ray casting on a [lon, lat] ring."""
    inside = False
    n = len(ring)
    for i in range(n):
        x1, y1 = ring[i][0], ring[i][1]
        x2, y2 = ring[(i + 1) % n][0], ring[(i + 1) % n][1]
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / ((y2 - y1) or 1e-12) + x1:
            inside = not inside
    return inside


def resolve_artifact(path: str | None) -> str | None:
    """The registry stores the training machine's absolute path; elsewhere the file sits in MODEL_DIR."""
    if not path:
        return None
    if os.path.exists(path):
        return path
    from . import config
    alt = str(Path(config.MODEL_DIR) / Path(path.replace("\\", "/")).name)
    return alt if os.path.exists(alt) else None


def load_live_finding(inv_id: str, ref: str) -> tuple[dict, dict, dict]:
    conn = connect()
    inv = one(conn, "SELECT id, created_at, status, pollutant, aoi_label, state, result_json FROM live_investigation WHERE id=?", (inv_id,))
    conn.close()
    if not inv:
        raise KeyError(f"live investigation {inv_id} not found")
    result = json.loads(inv.pop("result_json") or "{}")
    for f in result.get("findings") or []:
        if f.get("ref") == ref:
            return inv, result, f
    raise KeyError(f"finding {ref} not found in {inv_id}")


# --------------------------------------------------------------------------- 1. explainable AI
_ART_CACHE: dict[str, Any] = {}


def _artifact_for(name: str, version: str) -> tuple[dict, dict] | None:
    import joblib

    from .ml_supervised import PIPELINE
    conn = connect()
    reg = one(conn, "SELECT * FROM model_registry WHERE pipeline=? AND name=? AND version=? ORDER BY id DESC LIMIT 1", (PIPELINE, name, version))
    conn.close()
    path = resolve_artifact(reg["artifact_path"]) if reg else None
    if not path:
        return None
    key = f"{path}:{os.path.getmtime(path)}"
    if key not in _ART_CACHE:
        if len(_ART_CACHE) > 4:
            _ART_CACHE.clear()
        _ART_CACHE[key] = joblib.load(path)
    return reg, _ART_CACHE[key]


def explain_finding(inv_id: str, ref: str) -> dict:
    """Full TreeSHAP explanation of one stored live finding, recomputed with the model version that produced it."""
    import numpy as np
    import pandas as pd

    from .ml_supervised import FEATURE_DEFINITIONS

    inv, result, f = load_live_finding(inv_id, ref)
    m = f.get("model") or {}
    base = {
        "investigation_id": inv_id, "ref": ref, "grid_cell": f.get("grid_cell"), "lat": f.get("lat"), "lon": f.get("lon"),
        "scientific_uncertainty": SCIENTIFIC_UNCERTAINTY,
        "data_quality": _data_quality(f),
        "evidence_strength": {"verification": (f.get("verification") or {}).get("classification"),
                              "label": (f.get("verification") or {}).get("label"),
                              "why": (f.get("verification") or {}).get("why")},
    }
    if m.get("kind") != "supervised":
        return {**base, "available": False,
                "reason": "This finding was scored by the unsupervised Isolation Forest only. It produces an anomaly score "
                          "without per-feature attribution, so no explanation is computed rather than an invented one.",
                "model": {"kind": m.get("kind"), "name": m.get("name"), "version": m.get("version"), "score": m.get("score"),
                          "percentile": m.get("percentile")}}
    loaded = _artifact_for(m["name"], m["version"])
    if not loaded:
        return {**base, "available": False, "reason": f"Model file for {m['name']} {m['version']} is not available on this server.",
                "model": {"kind": "supervised", "name": m["name"], "version": m["version"]}}
    reg, art = loaded
    feats: list[str] = art["features"]
    # Prefer the full-precision inputs stored with the cell (live_observation.features_json["supervised"]): the
    # finding's own copy is rounded to 5 decimals, and tiny values such as precipitation (~1e-6 m/day) round to 0,
    # which can cross a tree split and change the score.
    inputs, input_source = m.get("inputs") or {}, "finding (rounded to 5 decimals)"
    conn = connect()
    row = one(conn, "SELECT features_json FROM live_observation WHERE investigation_id=? AND grid_cell=? AND features_json IS NOT NULL LIMIT 1",
              (inv_id, f.get("grid_cell")))
    conn.close()
    try:
        full = (json.loads(row["features_json"]) or {}).get("supervised") if row else None
    except (TypeError, ValueError):
        full = None
    if full and all(k in full for k in feats):
        inputs, input_source = full, "live_observation.features_json (full precision)"
    X = pd.DataFrame([[np.nan if inputs.get(k) is None else float(inputs[k]) for k in feats]], columns=feats, dtype=float)

    import xgboost as xgb
    contrib = art["model"].get_booster().predict(xgb.DMatrix(X, feature_names=feats, missing=np.nan), pred_contribs=True)[0]
    bias = float(contrib[-1])
    margin = float(contrib.sum())
    p_cal = float(art["calibrator"].predict_proba(X)[:, 1][0])
    stored = m.get("plume_probability")
    threshold = float(art["threshold"])

    meta = art["metadata"]
    res = meta.get("results") or {}
    global_imp = {d["feature"]: d for d in res.get("feature_importance") or []}
    items = []
    for j, k in enumerate(feats):
        v = X.iat[0, j]
        items.append({
            "feature": k, "definition": FEATURE_DEFINITIONS.get(k, ""),
            "value": None if not np.isfinite(v) else round(float(v), 5),
            "missing": not np.isfinite(v),
            "contribution_log_odds": round(float(contrib[j]), 5),
            "direction": "towards plume class" if contrib[j] > 0 else ("away from plume class" if contrib[j] < 0 else "none"),
            "global_permutation_ap_drop": (global_imp.get(k) or {}).get("permutation_ap_drop"),
        })
    items.sort(key=lambda d: -abs(d["contribution_log_odds"]))
    # waterfall: base value -> each contribution (largest first) -> final margin
    run, steps = bias, []
    for it in items:
        start = run
        run += it["contribution_log_odds"]
        steps.append({"feature": it["feature"], "start": round(start, 5), "end": round(run, 5), "delta": it["contribution_log_odds"]})

    test = (res.get("test") or {})
    cv = (res.get("spatial_cv") or {})
    reproduced = stored is not None and abs(p_cal - float(stored)) <= 0.002
    positives = [it for it in items if it["contribution_log_odds"] > 0][:3]
    negatives = [it for it in items if it["contribution_log_odds"] < 0][:3]
    return {
        **base, "available": True,
        "model": {
            "kind": "supervised", "name": reg["name"], "version": reg["version"], "algorithm": reg["algorithm"],
            "registry_id": reg["id"], "registry_status": reg["status"], "active_now": bool(reg["active"]),
            "status_on_finding": m.get("status"),
            "meets_promotion_criteria": bool(res.get("meets_promotion_criteria")),
            "training_period": [reg["training_start"], reg["training_end"]], "dataset_version": reg["training_dataset"],
            "calibration": meta.get("calibration"),
        },
        "classification": "METHANE PLUME DETECTED" if p_cal >= threshold else "NO VERIFIED PLUME DETECTED",
        "classification_on_finding": m.get("predicted_class"),
        "model_probability": {
            "value": round(p_cal, 5), "stored_value": stored, "threshold": round(threshold, 5),
            "reproduced": reproduced, "input_source": input_source,
            "reproduction_note": ("Recomputed from the inputs stored with the finding; matches the stored value."
                                  if reproduced else
                                  "Recomputed value differs from the stored one by more than 0.002, so this explanation describes "
                                  "the recomputed score. Known cause: some inputs stored up to 2026-11-21 were rounded (see "
                                  "KNOWN_LIMITATIONS.md). 52 of 1,368 stored findings are affected; none after 2026-11-21."),
            "meaning": m.get("probability_meaning") or "Ranking score, not the probability that a plume or leak is present.",
        },
        "shap": {
            "method": "Exact TreeSHAP (xgboost pred_contribs) on the uncalibrated booster, in log-odds. Platt calibration "
                      "is monotonic, so the ranking of contributions is unchanged by it.",
            "base_value_log_odds": round(bias, 5), "output_log_odds": round(margin, 5),
            "uncalibrated_probability": round(1 / (1 + math.exp(-margin)), 5),
            "contributions": items, "waterfall": steps,
        },
        "decision_explanation": _decision_text(p_cal, threshold, positives, negatives),
        "missing_features": [it["feature"] for it in items if it["missing"]],
        "validation": {
            "test": {k: test.get(k) for k in ("roc_auc", "average_precision", "precision", "recall", "prevalence")},
            "spatial_cv": {k: cv.get(k) for k in ("roc_auc_mean", "average_precision_mean", "ap_lift_mean")},
            "note": "Test = temporal holdout 2025-07..2025-12; spatial CV = region-blocked folds (generalisation to unseen regions).",
        },
        "limitations": _limitations(reg, meta),
    }


def _limitations(reg: dict, meta: dict) -> list[str]:
    extra = meta.get("limitations")
    extra = extra if isinstance(extra, list) else [extra]
    return [str(x) for x in [reg.get("limitations"), *extra] if x]


def _decision_text(p: float, thr: float, pos: list[dict], neg: list[dict]) -> str:
    side = "at or above" if p >= thr else "below"
    s = f"Score {p:.3f} is {side} the decision threshold {thr:.3f}."
    if pos:
        s += " Largest pushes towards the plume class: " + ", ".join(d["feature"] for d in pos) + "."
    if neg:
        s += " Largest pushes away: " + ", ".join(d["feature"] for d in neg) + "."
    return s + " This explains the model's output, not whether methane is being emitted."


def _data_quality(f: dict) -> dict:
    o = f.get("observation") or {}
    me = f.get("measured") or {}
    inputs = (f.get("model") or {}).get("inputs") or {}
    return {"evidence_quality": f.get("evidence_quality"), "n_overpass": o.get("n_overpass"),
            "uncertainty_ppb": me.get("uncertainty_ppb"), "aerosol_optical_depth": me.get("aerosol_optical_depth"),
            "quality_limited": inputs.get("quality_limited"), "freshness": o.get("classification"),
            "latest_overpass_utc": o.get("latest_overpass_utc"),
            "missing_features": (f.get("model") or {}).get("missing_features") or []}


# --------------------------------------------------------------------------- 2. multi-satellite evidence fusion
_EMIT_MEMO: dict[str, Any] = {}


def _emit_coverage() -> dict | None:
    if not EMIT_COVERAGE.exists():
        return None
    key = str(EMIT_COVERAGE.stat().st_mtime)
    if key not in _EMIT_MEMO:
        raw = json.loads(EMIT_COVERAGE.read_text(encoding="utf-8"))
        grans = []
        for g in raw.get("granules") or []:
            rings = []
            for poly in g.get("polygons") or []:
                for s in poly:  # CMR "lat lon lat lon ..." strings
                    nums = [float(x) for x in s.split()]
                    rings.append([[nums[i + 1], nums[i]] for i in range(0, len(nums) - 1, 2)])
            grans.append({"title": g.get("title"), "t": _parse(g.get("time_start")), "rings": rings})
        _EMIT_MEMO.clear()
        _EMIT_MEMO[key] = {"period": [_parse(x) for x in raw.get("query_period") or [None, None]], "granules": grans,
                           "retrieved_at": raw.get("retrieved_at"), "collection": raw.get("collection")}
    return _EMIT_MEMO[key]


def emit_coverage_for(lat: float, lon: float, footprint: list | None, acq: datetime, days: int) -> dict:
    cov = _emit_coverage()
    if not cov:
        return {"known": False, "reason": "EMIT coverage record not available"}
    p0, p1 = cov["period"]
    lo, hi = acq - timedelta(days=days), acq + timedelta(days=days)
    if not (p0 and p1 and p0 <= lo and hi <= p1):
        return {"known": False, "reason": f"EMIT coverage is recorded only for {p0:%Y-%m-%d}..{p1:%Y-%m-%d}" if p0 and p1 else "no coverage period"}
    pts = [(lat, lon)] + ([(p[1], p[0]) for p in footprint] if footprint else [])
    hits = []
    for g in cov["granules"]:
        if not g["t"] or not (lo <= g["t"] <= hi):
            continue
        if any(_point_in_ring(a, b, ring) for ring in g["rings"] for a, b in pts):
            hits.append({"granule": g["title"], "time": _iso(g["t"])})
    return {"known": True, "granules": hits, "source": f"{cov['collection']} via NASA CMR (retrieved {cov['retrieved_at']})"}


def _tropomi_catalogue(lat: float, lon: float, acq: datetime, km: float, days: int) -> list[dict]:
    d = km / 111.0
    conn = connect()
    rs = rows(conn, """SELECT source_code, source_record_id, detected_at_utc, lat, lon, rate_t_h, source_type FROM reference_detection
                       WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ? AND detected_at_utc BETWEEN ? AND ?""",
              (lat - d, lat + d, lon - d * 1.3, lon + d * 1.3, _iso(acq - timedelta(days=days)), _iso(acq + timedelta(days=days))))
    conn.close()
    out = []
    for r in rs:
        dk = _km(lat, lon, r["lat"], r["lon"])
        if dk <= km:
            out.append({**r, "distance_km": round(dk, 1)})
    return sorted(out, key=lambda r: r["distance_km"])


def evidence_fusion(inv_id: str, ref: str) -> dict:
    from . import verification as V

    inv, result, f = load_live_finding(inv_id, ref)
    o = f.get("observation") or {}
    acq = _parse(o.get("latest_overpass_utc"))
    lat, lon = f["lat"], f["lon"]
    ring = (f.get("footprint") or [])
    days, km = V.PLUME_MATCH_DAYS, V.PLUME_MATCH_KM
    sources: list[dict] = []
    # primary: the Sentinel-5P finding itself
    sources.append({
        "source": "Sentinel-5P TROPOMI", "role": "primary observation", "independent": False, "kind": "direct measurement",
        "observed": True, "supports": signal_for(f, "CH4")["enhanced"], "signal": signal_for(f, "CH4"),
        "observed_at": o.get("latest_overpass_utc"),
        "window": [o.get("window_start"), o.get("window_end")], "n_overpass": o.get("n_overpass"),
        "measurement": {"xch4_30d_median_ppb": (f.get("measured") or {}).get("xch4_30d_median_ppb"),
                        "seasonal_deviation_ppb": (f.get("baselines") or {}).get("seasonal_deviation_ppb")},
        "footprint_km": 27.75,
    })
    if not acq:
        return {"investigation_id": inv_id, "ref": ref, "classification": "INSUFFICIENT COVERAGE", "rules": FUSION_RULES,
                "why": "The finding has no acquisition time, so coincident observations cannot be searched.", "sources": sources}
    pe = V.plume_evidence(f, acq)
    recs = pe.get("records") or []
    by_source: dict[str, list[dict]] = {}
    for r in recs:
        inside = bool(ring) and _point_in_ring(r["lat"], r["lon"], ring) if r.get("lat") is not None else False
        by_source.setdefault(r["source"], []).append({**r, "inside_cell": inside})
    names = {"carbon_mapper": "Carbon Mapper (Tanager / AVIRIS-3 / EMIT republished)", "nasa_emit_plm": "NASA EMIT plume complexes"}
    for code in ("carbon_mapper", "nasa_emit_plm"):
        hits = by_source.get(code) or []
        sources.append({"source": names[code], "code": code, "role": "independent instrument", "independent": True,
                        "kind": "independent remote measurement", "observed": bool(hits) or None, "supports": bool(hits),
                        "detections": hits, "coverage_known": False,
                        "note": "Catalogue lists detections only; scenes without a plume are not published, so a missing record is not a negative observation."
                                if code == "carbon_mapper" else None})
    emit_cov = emit_coverage_for(lat, lon, ring, acq, days)
    emit_src = sources[-1]
    emit_src["coverage"] = emit_cov
    emit_src["coverage_known"] = emit_cov.get("known")
    if emit_cov.get("known"):
        emit_src["observed"] = bool(emit_cov["granules"]) or bool(emit_src["detections"])
    tro = _tropomi_catalogue(lat, lon, acq, km, days)
    sources.append({"source": "SRON / CAMS TROPOMI plume catalogues", "role": "same instrument, different processing", "independent": False,
                    "kind": "external detection from the same satellite", "observed": None, "supports": bool(tro), "detections": tro[:20],
                    "note": "Derived from Sentinel-5P TROPOMI like the primary finding: agreement corroborates the processing, not the measurement."})
    wind = f.get("wind") or {}
    sources.append({"source": "Meteorology", "role": "context", "independent": False, "kind": "modelled",
                    "observed": bool(wind.get("available")), "supports": None,
                    "detail": {k: wind.get(k) for k in ("source", "valid_time_utc", "speed_ms", "direction_from_deg")} if wind.get("available") else None,
                    "note": "Near-surface model wind; context only, never evidence for or against an emission."})

    indep_sources = sorted({r["source"] for r in recs})
    n_acq = int(pe.get("independent_acquisitions") or 0)
    instruments = sorted({str(r.get("instrument") or r.get("platform") or r["source"]) for r in recs})
    passes = o.get("n_overpass") or 0
    if passes and passes < 3:
        cls, why = "INSUFFICIENT COVERAGE", f"The Sentinel-5P observation itself has only {passes} valid pass(es) in its window."
    elif len(instruments) >= 2 or n_acq >= 2:
        cls, why = "MULTIPLE SOURCES SUPPORTING", (f"{n_acq} independent acquisition(s) from {', '.join(instruments)} detected methane plumes "
                                                   f"within {km:g} km and {days} days of the overpass.")
    elif n_acq == 1:
        cls, why = "SINGLE SOURCE SUPPORTING", f"One independent acquisition ({', '.join(instruments)}) detected a methane plume within {km:g} km and {days} days."
    elif emit_cov.get("known") and emit_cov["granules"]:
        cls, why = "CONFLICTING EVIDENCE", (f"NASA EMIT imaged this cell {len(emit_cov['granules'])} time(s) within {days} days and published no plume. "
                                           "EMIT (60 m pixels) detects point sources above its detection limit; a diffuse enhancement "
                                           "seen by TROPOMI can be below it, so this weakens, but does not refute, the finding.")
    elif emit_cov.get("known"):
        cls, why = "INSUFFICIENT COVERAGE", f"No independent instrument is known to have imaged this cell within {days} days of the overpass."
    else:
        cls, why = "NO INDEPENDENT EVIDENCE", ("No independent plume detection is stored for this cell and time, and independent coverage "
                                               "cannot be determined for this period. This is not evidence that no emission occurred.")
    timeline = sorted(
        [{"time": o.get("latest_overpass_utc"), "source": "Sentinel-5P", "event": "latest overpass in the flagged window"}]
        + [{"time": r.get("observed_at"), "source": r["source"], "event": f"plume detection {r.get('distance_km')} km from cell centre"} for r in recs]
        + [{"time": g["time"], "source": "nasa_emit (coverage)", "event": "EMIT scene over the cell"} for g in (emit_cov.get("granules") or [])]
        + [{"time": r["detected_at_utc"], "source": r["source_code"], "event": f"TROPOMI catalogue detection {r['distance_km']} km away"} for r in tro[:20]],
        key=lambda e: e["time"] or "")
    return {
        "investigation_id": inv_id, "ref": ref, "grid_cell": f.get("grid_cell"), "lat": lat, "lon": lon, "footprint": ring,
        "acquisition_utc": _iso(acq), "match_km": km, "match_days": days, "rules": FUSION_RULES,
        "classification": cls, "why": why, "independent_sources_supporting": indep_sources,
        "independent_acquisitions": n_acq, "uncertain_grouping": bool(pe.get("uncertain_grouping")),
        "sources": sources, "timeline": timeline,
        "caveats": ["Missing observations are never treated as evidence of absence.",
                    "Agreement between satellites is corroboration, not ground-truth validation.",
                    "Plume detection points are where airborne/satellite imagers saw a plume; they are not pipeline locations."],
    }


# --------------------------------------------------------------------------- 3. methane event tracking
EVENT_SCHEMA = """
CREATE TABLE IF NOT EXISTS methane_event (
    id TEXT PRIMARY KEY,
    rules_version TEXT NOT NULL,
    grid_cell TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    state TEXT,
    nearest_place TEXT,
    nearest_place_km REAL,
    first_observed TEXT NOT NULL,
    last_observed TEXT NOT NULL,
    n_findings INTEGER NOT NULL,
    n_independent_acquisitions INTEGER NOT NULL,
    n_observed_windows INTEGER,
    flag_rate REAL,
    classification TEXT NOT NULL,
    status TEXT NOT NULL,
    evidence_quality TEXT,
    independent_support INTEGER NOT NULL DEFAULT 0,
    max_probability REAL,
    max_deviation_ppb REAL,
    prior_events INTEGER NOT NULL DEFAULT 0,
    detail_json TEXT NOT NULL,
    built_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_event_cell ON methane_event(grid_cell);
CREATE TABLE IF NOT EXISTS methane_event_observation (
    event_id TEXT NOT NULL REFERENCES methane_event(id) ON DELETE CASCADE,
    investigation_id TEXT NOT NULL,
    finding_ref TEXT NOT NULL,
    window_start TEXT,
    window_end TEXT,
    latest_overpass TEXT,
    independent INTEGER NOT NULL,
    PRIMARY KEY (event_id, investigation_id, finding_ref)
);
CREATE TABLE IF NOT EXISTS methane_event_build (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    fingerprint TEXT NOT NULL,
    built_at TEXT NOT NULL,
    n_events INTEGER NOT NULL
);
"""


def init_event_schema() -> None:
    conn = connect()
    conn.executescript(EVENT_SCHEMA)
    conn.commit()
    conn.close()


def _source_fingerprint(conn) -> str:
    # Unfiltered on purpose: answered from idx_live_inv_created without reading the large result_json pages. Any new
    # investigation (of any gas) triggers a rebuild, which takes a few seconds and gives the same events.
    r = conn.execute("SELECT COUNT(*), MAX(created_at) FROM live_investigation INDEXED BY idx_live_inv_created").fetchone()
    o = conn.execute("SELECT MAX(id) FROM live_observation").fetchone()  # rowid max: instant, changes on every insert
    return hashlib.sha256(json.dumps([EVENT_RULES, list(r), list(o)]).encode()).hexdigest()[:16]


def _independent_windows(wins: list[tuple[datetime, datetime]]) -> list[tuple[datetime, datetime]]:
    """Greedy chronological de-duplication: keep a window only if it overlaps every kept one by < 50%."""
    kept: list[tuple[datetime, datetime]] = []
    for ws, we in sorted(wins, key=lambda w: w[1]):
        dur = max(1.0, (we - ws).total_seconds())
        if all(max(0.0, (min(we, ke) - max(ws, ks)).total_seconds()) < WINDOW_OVERLAP_MAX * dur for ks, ke in kept):
            kept.append((ws, we))
    return kept


def build_events(force: bool = False) -> dict:
    """Rebuild the derived event tables from stored live findings. Idempotent: the same inputs give the same event ids."""
    from .verification import nearest_towns

    init_event_schema()
    conn = connect()
    fp = _source_fingerprint(conn)
    prev = one(conn, "SELECT fingerprint, built_at, n_events FROM methane_event_build WHERE id=1")
    if prev and prev["fingerprint"] == fp and not force:
        conn.close()
        return {"rebuilt": False, "fingerprint": fp, "n_events": prev["n_events"], "built_at": prev["built_at"]}

    obs_by_cell: dict[str, list[dict]] = {}
    for r in conn.execute("""SELECT id, state, result_json FROM live_investigation
                             WHERE COALESCE(pollutant,'CH4')='CH4' AND status='ENHANCEMENT_DETECTED' ORDER BY created_at"""):
        try:
            res = json.loads(r["result_json"])
        except (TypeError, ValueError):
            continue
        for f in res.get("findings") or []:
            o = f.get("observation") or {}
            ws, we = _parse(o.get("window_start")), _parse(o.get("window_end"))
            if not (f.get("grid_cell") and ws and we):
                continue
            if not signal_for(f, "CH4")["enhanced"]:
                continue  # a model flag without a measured enhancement is not a methane event (kept in its investigation)
            m = f.get("model") or {}
            obs_by_cell.setdefault(f["grid_cell"], []).append({
                "inv": r["id"], "ref": f["ref"], "state": r["state"], "lat": f["lat"], "lon": f["lon"], "ws": ws, "we": we,
                "latest": o.get("latest_overpass_utc"), "quality": f.get("evidence_quality"),
                "verification": (f.get("verification") or {}).get("classification"),
                "probability": m.get("plume_probability"), "deviation": (f.get("baselines") or {}).get("seasonal_deviation_ppb"),
                "independent_plumes": bool(f.get("nearby_plumes")),
            })
    # every window in which each cell was actually observed (flagged or not), for the observation frequency
    observed: dict[str, list[tuple[datetime, datetime]]] = {}
    for r in conn.execute("""SELECT DISTINCT grid_cell, window_start, window_end FROM live_observation
                             WHERE dataset='COPERNICUS/S5P/OFFL/L3_CH4' AND grid_cell IS NOT NULL AND value IS NOT NULL"""):
        ws, we = _parse(r["window_start"]), _parse(r["window_end"])
        if ws and we and r["grid_cell"] in obs_by_cell:
            observed.setdefault(r["grid_cell"], []).append((ws, we))

    now = datetime.now(timezone.utc)
    built = _iso(now)
    events, members = [], []
    for cell, obs in obs_by_cell.items():
        obs.sort(key=lambda d: d["we"])
        # chain into events: a gap > EVENT_GAP_DAYS between consecutive windows starts a new event
        chains: list[list[dict]] = [[obs[0]]]
        for d in obs[1:]:
            if (d["ws"] - chains[-1][-1]["we"]).days > EVENT_GAP_DAYS:
                chains.append([d])
            else:
                chains[-1].append(d)
        towns = nearest_towns(obs[0]["lat"], obs[0]["lon"], 1)
        cell_obs_windows = _independent_windows(observed.get(cell, []))
        for idx, ch in enumerate(chains):
            first, last = ch[0]["ws"], ch[-1]["we"]
            indep = _independent_windows([(d["ws"], d["we"]) for d in ch])
            indep_ends = {w[1] for w in indep}
            seen_windows = [w for w in cell_obs_windows if first <= w[1] <= last + timedelta(days=1)]
            n_seen = max(len(seen_windows), len(indep))
            rate = round(len(indep) / n_seen, 3) if n_seen else None
            strong = [d for d in ch if d["quality"] in ("Strong", "Moderate")]
            vcls = [d["verification"] for d in ch if d["verification"]]
            weak = bool(vcls) and all(v in ("INSUFFICIENT_DATA", "LIKELY_FALSE_POSITIVE") for v in vcls)
            if not strong or weak:
                cls = "INSUFFICIENT EVIDENCE"
            elif len(indep) >= PERSISTENT_MIN_ACQ and (rate or 0) >= PERSISTENT_MIN_RATE:
                cls = "PERSISTENT PATTERN"
            elif len(indep) >= 2:
                cls = "RECURRING PATTERN"
            else:
                cls = "NEW OBSERVATION"
            eid = "EVT-CH4-" + cell.replace(":", "_").replace(".", "") + "-" + first.strftime("%Y%m%d")
            probs = [d["probability"] for d in ch if d["probability"] is not None]
            devs = [d["deviation"] for d in ch if d["deviation"] is not None]
            quality = "Strong" if any(d["quality"] == "Strong" for d in ch) else (ch[0]["quality"] or "unknown")
            detail = {
                "rules": {"version": EVENT_RULES, "spatial_unit": "one 0.25 deg Sentinel-5P analysis cell (~27.75 km)",
                          "temporal_link_days": EVENT_GAP_DAYS, "independence": "30-day windows overlapping < 50%",
                          "persistent": f">= {PERSISTENT_MIN_ACQ} independent acquisitions and flagged in >= {int(PERSISTENT_MIN_RATE*100)}% of observed windows"},
                "independent_windows": [[_iso(a), _iso(b)] for a, b in indep],
                "observed_windows": [[_iso(a), _iso(b)] for a, b in seen_windows],
                "verification_classes": sorted({d["verification"] for d in ch if d["verification"]}),
                "sources": ["Sentinel-5P TROPOMI (COPERNICUS/S5P/OFFL/L3_CH4)"] + (["Carbon Mapper (plume listed near the cell)"] if any(d["independent_plumes"] for d in ch) else []),
                "uncertainty": ["Event location is the analysis-cell centre, not a source location.",
                                "Grouping uses only the live investigations that were run; unobserved windows are unknown, not negative."],
            }
            events.append((eid, EVENT_RULES, cell, ch[0]["lat"], ch[0]["lon"], ch[0]["state"],
                           towns[0]["name"] if towns else None, towns[0]["distance_km"] if towns else None,
                           _iso(first), _iso(last), len(ch), len(indep), n_seen, rate, cls,
                           "ACTIVE" if (now - last).days <= ACTIVE_DAYS else "DORMANT", quality,
                           int(any(d["independent_plumes"] for d in ch)), max(probs) if probs else None,
                           max(devs) if devs else None, idx, json.dumps(detail), built))
            seen_keys = set()
            for d in ch:
                k = (eid, d["inv"], d["ref"])
                if k in seen_keys:
                    continue
                seen_keys.add(k)
                members.append((eid, d["inv"], d["ref"], _iso(d["ws"]), _iso(d["we"]), d["latest"], int(d["we"] in indep_ends)))
    with conn:
        conn.execute("DELETE FROM methane_event_observation")
        conn.execute("DELETE FROM methane_event")
        conn.executemany(f"INSERT INTO methane_event VALUES ({','.join('?' * 23)})", events)
        conn.executemany("INSERT OR IGNORE INTO methane_event_observation VALUES (?,?,?,?,?,?,?)", members)
        conn.execute("INSERT OR REPLACE INTO methane_event_build VALUES (1, ?, ?, ?)", (fp, built, len(events)))
    conn.close()
    return {"rebuilt": True, "fingerprint": fp, "n_events": len(events), "n_observations": len(members), "built_at": built}


def list_events(classification: str | None = None, state: str | None = None, status: str | None = None, limit: int = 500) -> dict:
    build = build_events()
    conn = connect()
    where, params = ["1=1"], []
    if classification:
        where.append("classification=?")
        params.append(classification)
    if state:
        where.append("state=?")
        params.append(state)
    if status:
        where.append("status=?")
        params.append(status)
    evs = rows(conn, f"""SELECT id, grid_cell, lat, lon, state, nearest_place, nearest_place_km, first_observed, last_observed,
                         n_findings, n_independent_acquisitions, n_observed_windows, flag_rate, classification, status,
                         evidence_quality, independent_support, max_probability, max_deviation_ppb, prior_events
                         FROM methane_event WHERE {' AND '.join(where)}
                         ORDER BY last_observed DESC LIMIT ?""", (*params, limit))
    summary = rows(conn, "SELECT classification, COUNT(*) n FROM methane_event GROUP BY classification")
    conn.close()
    return {"build": build, "rules": EVENT_RULES, "summary": {r["classification"]: r["n"] for r in summary}, "events": evs,
            "disclaimer": "An event groups repeated statistical methane anomalies in one analysis cell. It is not a confirmed leak or emission source."}


def event_detail(event_id: str) -> dict:
    build_events()
    conn = connect()
    ev = one(conn, "SELECT * FROM methane_event WHERE id=?", (event_id,))
    if not ev:
        conn.close()
        raise KeyError(event_id)
    ev["detail"] = json.loads(ev.pop("detail_json"))
    ev["observations"] = rows(conn, """SELECT investigation_id, finding_ref, window_start, window_end, latest_overpass, independent
                                       FROM methane_event_observation WHERE event_id=? ORDER BY window_end""", (event_id,))
    ev["other_events_in_cell"] = rows(conn, "SELECT id, first_observed, last_observed, classification FROM methane_event WHERE grid_cell=? AND id<>? ORDER BY first_observed",
                                      (ev["grid_cell"], event_id))
    conn.close()
    return ev
