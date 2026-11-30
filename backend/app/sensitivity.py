"""Sensitivity of verification to the plume matching windows (spatial km x temporal days).

Uses only stored data: methane findings from stored live investigations (`live_investigation.result_json`), the stored
Carbon Mapper / NASA EMIT records and their cross-source provenance. For each threshold pair the actual verification
function (`verification.assess_finding`) is re-run, so classification changes are the real behaviour of the engine.

Chance (false) association is estimated with two null models that keep every finding but break the physical link:
  spatial null  — finding moved 150 km east (same time): how often an unrelated location still matches a plume;
  temporal null — finding time shifted by -365 and +365 days (same place): how often a plume at the same site, but at
                  an unrelated time, would be counted. A high temporal-null rate means matches mostly reflect
                  persistent emitters, not coincidence with this overpass.
Findings are de-duplicated by (cell, overpass) so repeated investigations of one area are counted once.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import verification as V
from .db import connect, rows

KMS = [5, 10, 15, 20, 25, 30]
DAYS = [7, 14, 30, 45, 60]
BASE = (20, 30)
OUT = Path(__file__).resolve().parents[1] / "data" / "verification_sensitivity.json"


def _findings() -> list[tuple[dict, dict]]:
    conn = connect()
    rs = rows(conn, "SELECT id, result_json FROM live_investigation WHERE (pollutant IS NULL OR pollutant='CH4') AND result_json IS NOT NULL")
    conn.close()
    seen, out = set(), []
    for r in rs:
        try:
            res = json.loads(r["result_json"])
        except ValueError:
            continue
        for f in res.get("findings") or []:
            acq = (f.get("observation") or {}).get("latest_overpass_utc")
            if f.get("lat") is None or not acq:
                continue
            key = (f.get("grid_cell") or f"{f['lat']:.3f},{f['lon']:.3f}", acq[:13])
            if key in seen:
                continue
            seen.add(key)
            out.append((f, res))
    return out


def _assess(f: dict, res: dict, km: float, days: float) -> dict:
    old = (V.PLUME_MATCH_KM, V.PLUME_MATCH_DAYS)
    V.PLUME_MATCH_KM, V.PLUME_MATCH_DAYS = km, days
    try:
        ctx = {"z_threshold": None, "fires": (res.get("verification") or {}).get("fires") or {"available": False, "reason": "stored"}}
        return V.assess_finding(dict(f), res, ctx)
    finally:
        V.PLUME_MATCH_KM, V.PLUME_MATCH_DAYS = old


def _memo(fn):
    cache: dict = {}

    def w(*a, **k):
        key = repr((a, sorted(k.items())))
        if key not in cache:
            cache[key] = fn(*a, **k)
        return cache[key]
    return w


def run(write: bool = True) -> dict:
    import math

    import app.ecostress as ECO
    import app.ground_truth as GT
    import app.surface_validation as SV
    fs = _findings()
    # Candidate plume records per finding at the widest window (30 km, 60 days), fetched once; narrower windows filter them.
    wide = {}
    for i, (f, _res) in enumerate(fs):
        acq = V._parse((f.get("observation") or {}).get("latest_overpass_utc"))
        wide[i] = {
            "real": GT.plumes_near(f["lat"], f["lon"], V._iso(acq - timedelta(days=max(DAYS))), V._iso(acq + timedelta(days=max(DAYS))), km=max(KMS)) if acq else [],
            "acq": acq}
    orig = {"plumes_near": GT.plumes_near, "nearest_towns": V.nearest_towns, "plants_near": V.plants_near, "confirmations": V.confirmations,
            "repeat_detections": V.repeat_detections, "surface": SV.assess, "eco": ECO.latest}
    V.nearest_towns, V.plants_near, V.confirmations = _memo(V.nearest_towns), _memo(V.plants_near), _memo(V.confirmations)
    V.repeat_detections, SV.assess, ECO.latest = _memo(V.repeat_detections), _memo(SV.assess), _memo(ECO.latest)
    current: dict = {}

    def plumes_from_cache(lat, lon, start, end, km=20):
        # serves the finding currently assessed (or a shifted copy) from its pre-fetched candidates, filtered exactly as the DB query would
        i, dlon = current["i"], current.get("dlon", 0.0)
        if dlon:
            return orig["plumes_near"](lat, lon, start, end, km=km)
        return [r for r in wide[i]["real"] if start <= r["observed_at"] <= end]
    GT.plumes_near = plumes_from_cache
    try:
        base_class: dict[int, str] = {}
        for i, (f, res) in enumerate(fs):
            current.update(i=i, dlon=0.0)
            base_class[i] = _assess(f, res, *BASE)["classification"]
        grid = []
        for km in KMS:
            for days in DAYS:
                matched = records = acqs = same_acq = changed = 0
                changes: dict[str, int] = {}
                null_space = null_time = 0
                for i, (f, res) in enumerate(fs):
                    acq = wide[i]["acq"]
                    current.update(i=i, dlon=0.0)
                    pe = V.plume_evidence(f, acq, km=km, days=days)
                    matched += bool(pe["independent_acquisitions"])
                    records += len(pe["records"])
                    acqs += pe["independent_acquisitions"]
                    same_acq += pe["same_acquisition_records"]
                    c = _assess(f, res, km, days)["classification"]
                    if c != base_class[i]:
                        changed += 1
                        k = f"{base_class[i]}->{c}"
                        changes[k] = changes.get(k, 0) + 1
                    fn = {**f, "nearby_plumes": []}
                    if acq and (V.plume_evidence(fn, acq - timedelta(days=365), km=km, days=days)["independent_acquisitions"]
                                or V.plume_evidence(fn, acq + timedelta(days=365), km=km, days=days)["independent_acquisitions"]):
                        null_time += 1
                    dlon = 150 / (111.32 * max(0.2, abs(math.cos(math.radians(f["lat"])))))
                    current.update(dlon=dlon)
                    if V.plume_evidence({**fn, "lon": f["lon"] + dlon}, acq, km=km, days=days)["independent_acquisitions"]:
                        null_space += 1
                n = len(fs) or 1
                grid.append({"km": km, "days": days, "findings_matched": matched, "plume_records_matched": records,
                             "independent_acquisitions": acqs, "same_acquisition_records_collapsed": same_acq,
                             "classification_changes_vs_baseline": changed, "changes": changes,
                             "match_rate": round(matched / n, 4), "spatial_null_match_rate": round(null_space / n, 4),
                             "temporal_null_match_rate": round(null_time / n, 4), "missing_plume_evidence": len(fs) - matched})
    finally:
        GT.plumes_near = orig["plumes_near"]
        V.nearest_towns, V.plants_near, V.confirmations, V.repeat_detections = orig["nearest_towns"], orig["plants_near"], orig["confirmations"], orig["repeat_detections"]
        SV.assess, ECO.latest = orig["surface"], orig["eco"]
    out = {"generated_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
           "rules_version": V.RULES_VERSION, "baseline": {"km": BASE[0], "days": BASE[1]},
           "unique_methane_findings": len(fs),
           "baseline_classifications": {c: sum(1 for v in base_class.values() if v == c) for c in sorted(set(base_class.values()))},
           "grid": grid}
    if write:
        OUT.write_text(json.dumps(out, indent=1), encoding="utf-8")
    return out


def run_archive() -> dict:
    """Same windows on stored archive (2024-2025) methane findings, which overlap the plume catalogue in time.

    Archive findings come from monthly composites, so the reference time is the middle of the month and the temporal
    window is widened by 15 days; there is no live verification class for them, so only matching statistics are given.
    """
    import math
    conn = connect()
    fs = rows(conn, """SELECT DISTINCT ROUND(lat,3) lat, ROUND(lon,3) lon, substr(observed_at,1,7) m FROM anomaly_finding
                       WHERE source_code='satellite_methane' AND is_demo=0 AND lat IS NOT NULL AND observed_at IS NOT NULL""")
    conn.close()
    grid = []
    for km in KMS:
        for days in DAYS:
            matched = acqs = recs = coll = ns = nt = 0
            for f in fs:
                acq = datetime.fromisoformat(f["m"] + "-15T00:00:00+00:00")
                d = days + 15
                pe = V.plume_evidence({"lat": f["lat"], "lon": f["lon"]}, acq, km=km, days=d)
                matched += bool(pe["independent_acquisitions"])
                acqs += pe["independent_acquisitions"]
                recs += len(pe["records"])
                coll += pe["same_acquisition_records"]
                dlon = 150 / (111.32 * max(0.2, abs(math.cos(math.radians(f["lat"])))))
                ns += bool(V.plume_evidence({"lat": f["lat"], "lon": f["lon"] + dlon}, acq, km=km, days=d)["independent_acquisitions"])
                nt += bool(V.plume_evidence({"lat": f["lat"], "lon": f["lon"]}, acq - timedelta(days=365), km=km, days=d)["independent_acquisitions"]
                           or V.plume_evidence({"lat": f["lat"], "lon": f["lon"]}, acq + timedelta(days=365), km=km, days=d)["independent_acquisitions"])
            n = len(fs) or 1
            grid.append({"km": km, "days": days, "findings_matched": matched, "independent_acquisitions": acqs, "plume_records_matched": recs,
                         "same_acquisition_records_collapsed": coll, "match_rate": round(matched / n, 4),
                         "spatial_null_match_rate": round(ns / n, 4), "temporal_null_match_rate": round(nt / n, 4)})
    return {"unique_archive_findings": len(fs), "grid": grid}


if __name__ == "__main__":
    import sys
    if "--archive" in sys.argv:
        a = run_archive()
        prev = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
        prev["archive"] = a
        OUT.write_text(json.dumps(prev, indent=1), encoding="utf-8")
        print("unique archive findings", a["unique_archive_findings"])
        for g in a["grid"]:
            print(f"{g['km']:>3} km {g['days']:>3} d  matched {g['findings_matched']:>4} ({g['match_rate']:.3f})  acq {g['independent_acquisitions']:>4}  rec {g['plume_records_matched']:>4}"
                  f"  collapsed {g['same_acquisition_records_collapsed']:>3}  null_space {g['spatial_null_match_rate']:.3f}  null_time {g['temporal_null_match_rate']:.3f}")
        raise SystemExit(0)
    r = run()
    print(json.dumps({k: v for k, v in r.items() if k != "grid"}, indent=1))
    for g in r["grid"]:
        print(f"{g['km']:>3} km {g['days']:>3} d  matched {g['findings_matched']:>4}  acq {g['independent_acquisitions']:>4}  rec {g['plume_records_matched']:>4}"
              f"  collapsed {g['same_acquisition_records_collapsed']:>3}  changes {g['classification_changes_vs_baseline']:>3}"
              f"  null_space {g['spatial_null_match_rate']:.3f}  null_time {g['temporal_null_match_rate']:.3f}  {g['changes']}")
