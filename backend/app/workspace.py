"""Investigation workspace: one searchable index over BOTH pipelines without merging them.

* Pipeline A (historical, table `investigation`) and Pipeline B (live, table `live_investigation`) stay in their own
  tables; this module only reads them and keeps user metadata (archive / bookmark / note / origin) in the additive
  table `investigation_meta`. Nothing here deletes or edits an investigation record.
* "Archive" hides a record from default lists; it is reversible and never deletes data.
* Comparison and timeline only use values stored with each investigation and label when values are not comparable
  (different pipelines, models, windows). A difference in concentration is never presented as a change in emissions.
"""
from __future__ import annotations

import contextvars
import json
import math
from datetime import datetime, timezone
from typing import Any

from .db import connect, one, rows

# Set per request by a middleware from the X-GasGuard-Origin header ("qa" for automated test runs).
request_origin: contextvars.ContextVar[str | None] = contextvars.ContextVar("request_origin", default=None)

SCHEMA = """
CREATE TABLE IF NOT EXISTS investigation_meta (
    kind TEXT NOT NULL CHECK (kind IN ('live','historical')),
    inv_id TEXT NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0,
    bookmarked INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    origin TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (kind, inv_id)
);
"""
STATUSES = ("ANOMALY_DETECTED", "MODEL_ANOMALY_NO_ENHANCEMENT", "NO_ANOMALY_DETECTED", "INSUFFICIENT_EVIDENCE", "LIVE_DATA_UNAVAILABLE")


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def init_workspace_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    conn.commit()
    conn.close()


def record_origin(kind: str, inv_id: str) -> None:
    """Tag a newly created investigation with its origin: 'qa' (automated tests) or 'scheduled' (a watch)."""
    origin = request_origin.get()
    if origin not in ("qa", "scheduled"):
        return
    conn = connect()
    conn.execute("""INSERT INTO investigation_meta (kind, inv_id, origin, updated_at) VALUES (?,?,?,?)
                    ON CONFLICT(kind, inv_id) DO UPDATE SET origin=excluded.origin, updated_at=excluded.updated_at""",
                 (kind, inv_id, origin, _now()))
    conn.commit()
    conn.close()


# ---------------------------------------------------------------------------
# Unified index
# ---------------------------------------------------------------------------

def _live_rows(conn) -> list[dict]:
    data = rows(conn, """SELECT id, created_at, status, freshness, aoi_kind, aoi_label, state, centroid_lat, centroid_lon,
                                observation_time, model_name, model_version, methane_ppb, baseline_ppb, deviation_ppb,
                                evidence_quality, observation_window_start, observation_window_end,
                                json_extract(result_json, '$.summary.plume_probability') AS plume_score,
                                json_extract(result_json, '$.summary.cells_flagged') AS cells_flagged,
                                json_extract(result_json, '$.summary.cells_scored') AS cells_scored,
                                json_extract(result_json, '$.model.kind') AS model_kind
                         FROM live_investigation""")
    out = []
    for r in data:
        status = {"ENHANCEMENT_DETECTED": "ANOMALY_DETECTED", "NO_ENHANCEMENT_DETECTED": "NO_ANOMALY_DETECTED"}.get(r["status"], r["status"])
        out.append({
            "kind": "live", "id": r["id"], "created_at": r["created_at"], "status": status, "freshness": r["freshness"],
            "label": r["aoi_label"], "state": r["state"], "lat": r["centroid_lat"], "lon": r["centroid_lon"],
            "observation_time": r["observation_time"], "window": [r["observation_window_start"], r["observation_window_end"]],
            "methane_ppb": r["methane_ppb"], "baseline_ppb": r["baseline_ppb"], "deviation_ppb": r["deviation_ppb"],
            "model": f"{r['model_name']} {r['model_version']}" if r["model_name"] else None, "model_kind": r["model_kind"],
            "model_score": r["plume_score"] if r["model_kind"] == "supervised" else None,
            "score_kind": "model plume score (experimental supervised)" if r["model_kind"] == "supervised" else None,
            "evidence_quality": r["evidence_quality"], "findings": r["cells_flagged"], "cells_scored": r["cells_scored"],
            "url": f"/live?id={r['id']}",
        })
    return out


def _historical_rows(conn) -> list[dict]:
    data = rows(conn, """SELECT id, created_at, status, state, location_label, lat, lon, period_start, period_end,
                                evidence_mode, summary_json, infrastructure_name, gas_name FROM investigation""")
    out = []
    for r in data:
        summ = json.loads(r["summary_json"] or "{}")
        n = summ.get("finding_count")
        if r["status"] in ("insufficient_evidence",) or (summ.get("coverage") or {}).get("scored_observations") == 0:
            status = "INSUFFICIENT_EVIDENCE"
        else:
            status = "ANOMALY_DETECTED" if (n or 0) > 0 else "NO_ANOMALY_DETECTED"
        out.append({
            "kind": "historical", "id": r["id"], "created_at": r["created_at"], "status": status, "freshness": "HISTORICAL",
            "label": r["location_label"], "state": r["state"], "lat": r["lat"], "lon": r["lon"],
            "observation_time": None, "window": [r["period_start"], r["period_end"]],
            "methane_ppb": None, "baseline_ppb": None, "deviation_ppb": None,
            "model": " ".join(str(x) for x in ((summ.get("model") or {}).get("name"), (summ.get("model") or {}).get("version")) if x) or None,
            "model_kind": "unsupervised", "model_score": None, "score_kind": None,
            "evidence_quality": None, "findings": n, "cells_scored": (summ.get("coverage") or {}).get("scored_observations"),
            "max_risk": summ.get("max_risk"), "demo": r["evidence_mode"] == "demo", "url": f"/analysis/{r['id']}",
        })
    return out


def search(q: str | None = None, kind: str | None = None, status: str | None = None, state: str | None = None,
           date_from: str | None = None, date_to: str | None = None, quality: str | None = None, bookmarked: bool = False,
           include_archived: bool = False, origin: str | None = None, sort: str = "newest", limit: int = 50, offset: int = 0) -> dict:
    init_workspace_schema()
    conn = connect()
    items = (_live_rows(conn) if kind in (None, "", "live") else []) + (_historical_rows(conn) if kind in (None, "", "historical") else [])
    meta = {(m["kind"], m["inv_id"]): m for m in rows(conn, "SELECT * FROM investigation_meta")}
    conn.close()
    for it in items:
        m = meta.get((it["kind"], it["id"])) or {}
        it.update({"archived": bool(m.get("archived")), "bookmarked": bool(m.get("bookmarked")), "note": m.get("note"),
                   "origin": m.get("origin") or "unknown"})
    total_all = len(items)
    archived_hidden = 0
    out = []
    ql = (q or "").strip().lower()
    for it in items:
        if it["archived"] and not include_archived:
            archived_hidden += 1
            continue
        if status and it["status"] != status:
            continue
        if state and (it["state"] or "").lower() != state.lower():
            continue
        if quality and (it["evidence_quality"] or "").lower() != quality.lower():
            continue
        if bookmarked and not it["bookmarked"]:
            continue
        if origin and it["origin"] != origin:
            continue
        day = (it["created_at"] or "")[:10]
        if date_from and day < date_from[:10]:
            continue
        if date_to and day > date_to[:10]:
            continue
        if ql:
            hay = " ".join(str(it.get(k) or "") for k in ("id", "label", "state", "status", "note")).lower()
            coord = _coord_query(ql)
            if coord:
                if it["lat"] is None or abs(it["lat"] - coord[0]) > 0.5 or abs(it["lon"] - coord[1]) > 0.5:
                    continue
            elif ql not in hay:
                continue
        out.append(it)
    if sort == "oldest":
        out.sort(key=lambda r: r["created_at"] or "")
    elif sort == "score":
        # only real stored scores are ranked; records without a comparable score go last (never invented)
        out.sort(key=lambda r: (r["model_score"] is None, -(r["model_score"] or 0), r["created_at"] or ""))
    elif sort == "location":
        out.sort(key=lambda r: ((r["label"] or "").lower(), r["created_at"] or ""))
    else:
        out.sort(key=lambda r: r["created_at"] or "", reverse=True)
    return {"total": len(out), "total_all": total_all, "archived_hidden": archived_hidden, "offset": offset, "limit": limit,
            "items": out[offset: offset + limit],
            "notes": {"model_score": "Only live investigations with the supervised model carry a model plume score (a ranking, "
                                     "not a probability). Historical archive investigations use the Isolation Forest and have none."}}


def _coord_query(q: str) -> tuple[float, float] | None:
    parts = [p for p in q.replace(";", ",").replace(" ", ",").split(",") if p]
    if len(parts) != 2:
        return None
    try:
        lat, lon = float(parts[0]), float(parts[1])
    except ValueError:
        return None
    return (lat, lon) if -90 <= lat <= 90 and -180 <= lon <= 180 else None


def _exists(conn, kind: str, inv_id: str) -> bool:
    table = "live_investigation" if kind == "live" else "investigation"
    return one(conn, f"SELECT id FROM {table} WHERE id=?", (inv_id,)) is not None


def update_meta(kind: str, inv_id: str, archived: bool | None = None, bookmarked: bool | None = None, note: str | None = None) -> dict:
    if kind not in ("live", "historical"):
        raise ValueError("kind must be live or historical.")
    if note is not None and len(note) > 2000:
        raise ValueError("Notes are limited to 2000 characters.")
    init_workspace_schema()
    conn = connect()
    if not _exists(conn, kind, inv_id):
        conn.close()
        raise LookupError("Unknown investigation.")
    conn.execute("INSERT OR IGNORE INTO investigation_meta (kind, inv_id, updated_at) VALUES (?,?,?)", (kind, inv_id, _now()))
    sets, params = ["updated_at=?"], [_now()]
    for col, val in (("archived", archived), ("bookmarked", bookmarked)):
        if val is not None:
            sets.append(f"{col}=?")
            params.append(int(bool(val)))
    if note is not None:
        sets.append("note=?")
        params.append(note.strip() or None)
    conn.execute(f"UPDATE investigation_meta SET {', '.join(sets)} WHERE kind=? AND inv_id=?", (*params, kind, inv_id))
    conn.commit()
    m = one(conn, "SELECT * FROM investigation_meta WHERE kind=? AND inv_id=?", (kind, inv_id))
    conn.close()
    return {**m, "archived": bool(m["archived"]), "bookmarked": bool(m["bookmarked"])}


def bulk_archive(items: list[dict], archived: bool) -> dict:
    if not items or len(items) > 500:
        raise ValueError("Send 1-500 items.")
    done = 0
    for it in items:
        try:
            update_meta(str(it.get("kind")), str(it.get("id")), archived=archived)
            done += 1
        except LookupError:
            continue
    return {"updated": done, "archived": archived, "note": "Archiving only hides records from default lists; nothing is deleted."}


# ---------------------------------------------------------------------------
# Comparison
# ---------------------------------------------------------------------------

def _detail(kind: str, inv_id: str) -> dict | None:
    if kind == "live":
        from .live_pipeline import get_live
        r = get_live(inv_id)
        if not r:
            return None
        lead = (r.get("findings") or [None])[0]
        s = r.get("summary") or {}
        model = r.get("model") or {}
        wind = (lead or {}).get("wind") or {}
        return {
            "kind": "live", "id": inv_id, "pipeline": "B · live", "label": r["location"]["label"], "created_at": r["created_at"],
            "status": r["status"], "freshness": r.get("freshness"), "bounds": r["location"].get("bounds"),
            "centroid": r["location"].get("centroid"),
            "observation_time": r.get("acquisition_time") or r.get("observation_time"), "processing_time": r.get("processing_time"),
            "window": [r.get("observation_window_start"), r.get("observation_window_end")], "window_kind": "30-day median ending at the newest overpass",
            "methane_ppb": s.get("methane_ppb"), "baseline_ppb": s.get("baseline_ppb"), "baseline_kind": s.get("baseline_kind"),
            "deviation_ppb": s.get("deviation_ppb"),
            "model": f"{model.get('name')} {model.get('version')}" if model else None, "model_kind": model.get("kind"),
            "model_score": s.get("plume_probability") if model.get("kind") == "supervised" else None,
            "score_kind": "model plume score (ranking, not a probability)" if model.get("kind") == "supervised" else "none stored",
            "findings": s.get("cells_flagged"), "cells_scored": s.get("cells_scored"),
            "evidence_quality": s.get("evidence_quality"),
            "wind": ({"speed_ms": wind.get("speed_ms"), "from_deg": wind.get("direction_from_deg"), "source": wind.get("source"),
                      "kind": "modelled at overpass hour"} if wind.get("available") else None),
            "coverage": r.get("coverage"),
            "finding_points": [{"ref": f["ref"], "lat": f["lat"], "lon": f["lon"], "severity": f["severity"],
                                "value_ppb": f["measured"]["xch4_30d_median_ppb"]} for f in r.get("findings") or []],
        }
    from .investigations import investigation_detail
    d = investigation_detail(inv_id)
    if not d:
        return None
    inv = d.get("investigation", d)
    summ = inv.get("summary") or {}
    findings = d.get("findings") or []
    vals = [f.get("observed_value") for f in findings if isinstance(f.get("observed_value"), (int, float))]
    bases = [f.get("baseline_value") for f in findings if isinstance(f.get("baseline_value"), (int, float))]
    top = findings[0] if findings else {}
    return {
        "kind": "historical", "id": inv_id, "pipeline": "A · historical archive", "label": inv.get("location_label"),
        "created_at": inv.get("created_at"), "status": "ANOMALY_DETECTED" if findings else "NO_ANOMALY_DETECTED",
        "freshness": "HISTORICAL", "bounds": None, "centroid": {"lat": inv.get("lat"), "lon": inv.get("lon")},
        "observation_time": top.get("observed_at"), "processing_time": None,
        "window": [inv.get("period_start"), inv.get("period_end")], "window_kind": "monthly composites across the period",
        "methane_ppb": max(vals) if vals else None, "baseline_ppb": bases[vals.index(max(vals))] if vals and len(bases) == len(vals) else None,
        "baseline_kind": "finding baseline (highest reported finding)", "deviation_ppb": (max(vals) - bases[vals.index(max(vals))]) if vals and len(bases) == len(vals) else None,
        "model": " ".join(str(x) for x in ((summ.get("model") or {}).get("name"), (summ.get("model") or {}).get("version")) if x) or None,
        "model_kind": "unsupervised", "model_score": None, "score_kind": "Isolation Forest percentile (not comparable with live scores)",
        "findings": summ.get("finding_count"), "cells_scored": (summ.get("coverage") or {}).get("scored_observations"),
        "evidence_quality": None, "wind": None, "coverage": summ.get("coverage"),
        "finding_points": [{"ref": f.get("finding_ref"), "lat": f.get("lat"), "lon": f.get("lon"), "severity": (f.get("risk_level") or "").lower(),
                            "value_ppb": f.get("observed_value")} for f in findings if f.get("lat") is not None],
    }


def _overlap(a: dict, b: dict) -> str:
    ca, cb = a.get("centroid") or {}, b.get("centroid") or {}
    if not ca.get("lat") or not cb.get("lat"):
        return "unknown"
    from .reference_detections import haversine_km
    d = haversine_km(ca["lat"], ca["lon"], cb["lat"], cb["lon"])
    return f"{d:.0f} km between area centres"


def compare(items: list[dict]) -> dict:
    if not 2 <= len(items) <= 4:
        raise ValueError("Select 2 to 4 investigations.")
    details = []
    for it in items:
        d = _detail(str(it.get("kind")), str(it.get("id")))
        if d is None:
            raise LookupError(f"Unknown investigation {it.get('id')}.")
        details.append(d)
    caveats = []
    kinds = {d["kind"] for d in details}
    if len(kinds) > 1:
        caveats.append("Live (30-day window ending at the newest overpass) and historical (monthly archive composites) values are "
                       "different aggregations; compare them as context, not as a measured change.")
    models = {d["model"] for d in details}
    if len(models) > 1:
        caveats.append("Different models produced these results; their scores are not on a common scale.")
    if any(d["model_score"] is None for d in details):
        caveats.append("Some investigations carry no model plume score (historical archive runs use the Isolation Forest).")
    caveats.append("A difference in column methane between dates is not, by itself, evidence that emissions increased or decreased: "
                   "meteorology, coverage and retrieval quality also change.")
    ref = details[0]
    pairs = []
    for d in details[1:]:
        delta = (d["methane_ppb"] - ref["methane_ppb"]) if isinstance(d["methane_ppb"], (int, float)) and isinstance(ref["methane_ppb"], (int, float)) else None
        pairs.append({"a": ref["id"], "b": d["id"], "distance": _overlap(ref, d),
                      "methane_difference_ppb": round(delta, 1) if delta is not None else None,
                      "same_pipeline_and_model": d["kind"] == ref["kind"] and d["model"] == ref["model"]})
    return {"investigations": details, "pairs": pairs, "caveats": caveats}


# ---------------------------------------------------------------------------
# Timeline for a region
# ---------------------------------------------------------------------------

def timeline(lat: float, lon: float, radius_km: float = 50.0, include_archived: bool = False) -> dict:
    if not (-90 <= lat <= 90 and -180 <= lon <= 180) or not (1 <= radius_km <= 500):
        raise ValueError("Invalid location or radius (1-500 km).")
    from .reference_detections import haversine_km
    idx = search(include_archived=include_archived, limit=100000)["items"]
    near = [dict(it, distance_km=round(haversine_km(lat, lon, it["lat"], it["lon"]), 1)) for it in idx
            if it["lat"] is not None and it["lon"] is not None and haversine_km(lat, lon, it["lat"], it["lon"]) <= radius_km]
    # chronological by OBSERVATION date where known (live acquisition), else by the archive window end
    def obs_key(it):
        return (it["observation_time"] or (it["window"][1] or "") or it["created_at"] or "")[:10]
    near.sort(key=lambda it: (obs_key(it), it["created_at"] or ""))
    events = []
    by_obs: dict[str, list[dict]] = {}
    for it in near:
        by_obs.setdefault(f"{it['kind']}:{obs_key(it)}", []).append(it)
    for key, group in by_obs.items():
        it = group[-1]
        events.append({
            "observation_date": obs_key(it), "kind": it["kind"], "runs": len(group), "ids": [g["id"] for g in group],
            "latest_id": it["id"], "label": it["label"], "status": it["status"], "methane_ppb": it["methane_ppb"],
            "deviation_ppb": it["deviation_ppb"], "model": it["model"], "model_score": it["model_score"],
            "evidence_quality": it["evidence_quality"], "distance_km": it["distance_km"], "url": it["url"],
            "repeat_note": f"{len(group)} runs on the same observation date (re-investigations of the same data, not independent observations)" if len(group) > 1 else None,
        })
    events.sort(key=lambda e: e["observation_date"])
    gaps = []
    live_dates = sorted({e["observation_date"] for e in events if e["kind"] == "live" and e["observation_date"]})
    for a, b in zip(live_dates, live_dates[1:]):
        da, db = datetime.fromisoformat(a), datetime.fromisoformat(b)
        if (db - da).days > 45:
            gaps.append({"from": a, "to": b, "days": (db - da).days})
    anomaly_dates = [e["observation_date"] for e in events if e["status"] == "ANOMALY_DETECTED"]
    assessment = ("No investigation in this area." if not events else
                  "Single observation date: no temporal pattern can be assessed." if len({e["observation_date"] for e in events}) == 1 else
                  f"Anomalies on {len(set(anomaly_dates))} of {len({e['observation_date'] for e in events})} observation dates. "
                  "Repeated coarse satellite anomalies do not establish a continuous or persistent emission source.")
    return {"centre": {"lat": lat, "lon": lon}, "radius_km": radius_km, "events": events, "gaps": gaps, "assessment": assessment,
            "investigations": len(near)}


# ---------------------------------------------------------------------------
# Dashboard (every number is a database count)
# ---------------------------------------------------------------------------

def dashboard(include_archived: bool = False) -> dict:
    idx = search(include_archived=include_archived, limit=100000)
    items = idx["items"]

    def count(pred):
        return sum(1 for it in items if pred(it))
    by_status = {s: count(lambda it, s=s: it["status"] == s) for s in STATUSES}
    by_state: dict[str, dict] = {}
    for it in items:
        k = it["state"] or "Unassigned / custom area"
        d = by_state.setdefault(k, {"investigations": 0, "anomaly": 0, "insufficient_or_unavailable": 0})
        d["investigations"] += 1
        d["anomaly"] += it["status"] == "ANOMALY_DETECTED"
        d["insufficient_or_unavailable"] += it["status"] in ("INSUFFICIENT_EVIDENCE", "LIVE_DATA_UNAVAILABLE")
    by_month: dict[str, dict] = {}
    for it in items:
        m = (it["created_at"] or "")[:7]
        d = by_month.setdefault(m, {"live": 0, "historical": 0})
        d[it["kind"]] += 1
    by_day: dict[str, dict] = {}
    for it in items:
        m = (it["created_at"] or "")[:10]
        d = by_day.setdefault(m, {"live": 0, "historical": 0})
        d[it["kind"]] += 1
    conn = connect()
    providers = rows(conn, """SELECT p.code, json_extract(p.metadata_json, '$.name') AS name,
                                     json_extract(p.metadata_json, '$.realtime_class') AS realtime_class,
                                     (SELECT status FROM live_provider_request r WHERE r.provider_code=p.code ORDER BY r.id DESC LIMIT 1) AS last_status,
                                     (SELECT requested_at FROM live_provider_request r WHERE r.provider_code=p.code ORDER BY r.id DESC LIMIT 1) AS last_request,
                                     (SELECT MAX(finished_at) FROM live_provider_request r WHERE r.provider_code=p.code AND r.status IN ('ok','cache_hit')) AS last_success,
                                     (SELECT COUNT(*) FROM live_provider_request r WHERE r.provider_code=p.code AND r.status='error') AS errors,
                                     (SELECT COUNT(*) FROM live_provider_request r WHERE r.provider_code=p.code) AS requests
                              FROM live_provider p ORDER BY p.code""")
    newest_obs = one(conn, "SELECT MAX(observation_time) t FROM live_investigation WHERE observation_time IS NOT NULL")
    archive = one(conn, "SELECT COUNT(*) n, MIN(period) a, MAX(period) b FROM external_observation WHERE source_code='satellite_methane' AND is_demo=0")
    conn.close()
    from pathlib import Path

    from .ml_satellite import _active_model
    # metadata only: read the model's JSON card instead of loading the artifact
    conn = connect()
    reg = one(conn, "SELECT * FROM model_registry WHERE pipeline='satellite_methane_supervised' AND active=1 ORDER BY id DESC LIMIT 1")
    conn.close()
    sup_meta = None
    if reg and Path(reg["artifact_path"]).with_suffix(".json").exists():
        sup_meta = json.loads(Path(reg["artifact_path"]).with_suffix(".json").read_text(encoding="utf-8"))
    sup = (reg, None) if sup_meta else None
    age = None
    if newest_obs and newest_obs["t"]:
        age = round((datetime.now(timezone.utc) - datetime.fromisoformat(newest_obs["t"].replace("Z", "+00:00"))).total_seconds() / 86400, 1)
    repeated = sorted(((k, v) for k, v in by_state.items() if v["investigations"] >= 3), key=lambda kv: -kv[1]["investigations"])
    return {
        "generated_at": _now(), "archived_hidden": idx["archived_hidden"],
        "totals": {"investigations": len(items), "live": count(lambda it: it["kind"] == "live"),
                   "historical": count(lambda it: it["kind"] == "historical"), **{s.lower(): v for s, v in by_status.items()},
                   "bookmarked": count(lambda it: it["bookmarked"]), "qa_tagged": count(lambda it: it["origin"] == "qa")},
        "by_state": dict(sorted(by_state.items(), key=lambda kv: -kv[1]["investigations"])),
        "by_month": dict(sorted(by_month.items())),
        "by_day": dict(sorted(by_day.items())),
        "repeated_areas": [{"state": k, **v} for k, v in repeated[:10]],
        "points": [{"kind": it["kind"], "id": it["id"], "lat": it["lat"], "lon": it["lon"], "status": it["status"]}
                   for it in items if it["lat"] is not None and it["lon"] is not None and not math.isnan(float(it["lat"]))][:3000],
        "data_sources": {"providers": providers, "newest_live_observation": newest_obs["t"] if newest_obs else None,
                         "newest_live_observation_age_days": age,
                         "historical_archive": {"rows": archive["n"], "first_month": archive["a"], "last_month": archive["b"]}},
        "models": {
            "primary": ({"name": sup[0]["name"], "version": sup[0]["version"], "algorithm": sup_meta["algorithm"],
                         "status": "PROMOTED" if sup_meta["results"].get("meets_promotion_criteria") else "EXPERIMENTAL (below promotion criteria)",
                         "test": {k: sup_meta["results"]["test"].get(k) for k in ("roc_auc", "average_precision", "precision", "recall", "f1")}}
                        if sup else None),
            "supplementary": (lambda m: {"name": m["name"], "version": m["version"], "algorithm": m["algorithm"]} if m else None)(_active_model()),
        },
    }
