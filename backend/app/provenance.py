"""Cross-source provenance and acquisition independence for methane-plume reference records.

Carbon Mapper republishes plumes from several instruments, including NASA EMIT. GasGuard also ingests NASA EMIT plume
complexes directly. The same acquisition can therefore appear as two database records, and one acquisition (one scene)
can contain several plumes. Verification must count **independent acquisitions**, not records.

This module never modifies or deletes `ground_truth_observation` rows. It derives:

* `gt_observation_provenance` — per record: platform, instrument, provider, canonical acquisition id and how it was
  derived, scene time and plume bounds (from the stored raw provider record).
* `gt_crosssource_match` — every candidate pair that was examined, with the decision, confidence, distance, time
  difference and the reasons.
* `gt_acquisition_group` — the independent-acquisition cluster each record belongs to.

Decisions (rules `xsrc-v1`):

CONFIRMED_DUPLICATE
    Same canonical acquisition id (same instrument and scene timestamp) and centres ≤ 5 km apart, or one centre inside
    the other record's published plume bounds.
PROBABLE_DUPLICATE
    Same acquisition id and 5–25 km apart (plume-complex centroid vs plume origin can differ by several km), or no
    acquisition id on at least one record but the same instrument, ≤ 120 s and ≤ 5 km apart.
SAME_ACQUISITION_DISTINCT_PLUME
    Same acquisition id but > 25 km apart: different plumes, one acquisition (counted once for independence).
UNCERTAIN
    Same instrument, different scene ids, ≤ 120 s apart and ≤ 25 km (adjacent scenes of one overpass may image one
    plume). Treated conservatively as the same acquisition for independence counts and flagged.
INDEPENDENT_ACQUISITIONS
    Different instruments (or the same instrument on different days), ≤ 5 km and ≤ 30 days apart: separate
    acquisitions that may observe the same source. Both count.

Pairs further than 25 km, or more than 1 day apart (and not INDEPENDENT_ACQUISITIONS), are not related and are not
stored. Proximity alone never makes a duplicate.
"""
from __future__ import annotations

import json
import math
import re
from datetime import datetime, timezone

from .db import connect, rows

RULES = "xsrc-v1"
DUP_KM = 5.0
PROBABLE_KM = 25.0
SAME_PASS_S = 120.0
INDEP_KM = 5.0
INDEP_DAYS = 30.0

SCHEMA = """
CREATE TABLE IF NOT EXISTS gt_observation_provenance (
    obs_id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    platform TEXT,
    instrument TEXT,
    provider TEXT,
    acquisition_id TEXT,
    acquisition_basis TEXT,
    scene_time TEXT,
    plume_bounds TEXT,
    rules_version TEXT NOT NULL,
    derived_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gtp_acq ON gt_observation_provenance(acquisition_id);
CREATE TABLE IF NOT EXISTS gt_crosssource_match (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    obs_a INTEGER NOT NULL,
    obs_b INTEGER NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('CONFIRMED_DUPLICATE','PROBABLE_DUPLICATE','SAME_ACQUISITION_DISTINCT_PLUME',
                                                'UNCERTAIN','INDEPENDENT_ACQUISITIONS')),
    confidence TEXT NOT NULL CHECK (confidence IN ('high','medium','low')),
    distance_km REAL,
    dt_seconds REAL,
    reasons_json TEXT NOT NULL,
    rules_version TEXT NOT NULL,
    decided_at TEXT NOT NULL,
    UNIQUE(obs_a, obs_b, rules_version)
);
CREATE TABLE IF NOT EXISTS gt_acquisition_group (
    obs_id INTEGER NOT NULL,
    group_id TEXT NOT NULL,
    uncertain INTEGER NOT NULL DEFAULT 0,
    rules_version TEXT NOT NULL,
    PRIMARY KEY (obs_id, rules_version)
);
"""

SAME_ACQ = {"CONFIRMED_DUPLICATE", "PROBABLE_DUPLICATE", "SAME_ACQUISITION_DISTINCT_PLUME", "UNCERTAIN"}

_CM_INSTRUMENT = {"emi": ("ISS", "EMIT"), "tan": ("Tanager-1", "Tanager"), "av3": ("aircraft", "AVIRIS-3"),
                  "ang": ("aircraft", "AVIRIS-NG"), "gao": ("aircraft", "GAO")}


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def init_provenance_schema(conn=None) -> None:
    own = conn is None
    conn = conn or connect()
    conn.executescript(SCHEMA)
    conn.commit()
    if own:
        conn.close()


def km(a_lat: float, a_lon: float, b_lat: float, b_lon: float) -> float:
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(b_lon - a_lon) / 2) ** 2
    return 2 * 6371.0088 * math.asin(math.sqrt(min(1.0, h)))


def _t(s: str | None) -> datetime | None:
    if not s:
        return None
    s = s.strip().replace(" ", "T")
    if s.endswith("+00"):
        s += ":00"
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _raw(raw_json: str | None) -> dict:
    if not raw_json:
        return {}
    try:
        return json.loads(raw_json)
    except ValueError:
        # raw records were stored truncated to 4,000 characters; recover the leading scalar fields only
        out = {}
        for k, v in re.findall(r'"([a-z_]+)":\s*"([^"]*)"', raw_json[:4000]):
            out.setdefault(k, v)
        return out


def derive(rec: dict) -> dict:
    """Provenance for one stored record (`source`, `source_id`, `raw_json`, `observed_at`)."""
    src, sid = rec["source"], str(rec["source_id"])
    raw = _raw(rec.get("raw_json"))
    out = {"platform": None, "instrument": None, "provider": None, "acquisition_id": None, "acquisition_basis": None,
           "scene_time": None, "plume_bounds": None}
    if src == "carbon_mapper":
        code = (raw.get("instrument") or "").lower() or (re.match(r"^([a-z]+)\d{8}t", sid) or [None, None])[1]
        plat, inst = _CM_INSTRUMENT.get(code or "", (raw.get("platform") or None, (code or "").upper() or None))
        out.update(platform=raw.get("platform") or plat, instrument=inst, provider=raw.get("provider") or "Carbon Mapper")
        m = re.match(r"^([a-z]+)(\d{8})t(\d{6})([a-z0-9]*)", sid)
        if m and inst:
            ts = f"{m.group(2)}T{m.group(3)}"
            scene = m.group(4) if inst == "Tanager" else ""  # Tanager ids carry a scene code after the time
            out.update(acquisition_id=f"{inst.upper()}:{ts}" + (f":{scene}" if scene else ""),
                       acquisition_basis="Carbon Mapper plume_id: instrument + scene timestamp",
                       scene_time=f"{m.group(2)[:4]}-{m.group(2)[4:6]}-{m.group(2)[6:]}T{m.group(3)[:2]}:{m.group(3)[2:4]}:{m.group(3)[4:]}Z")
        b = raw.get("plume_bounds")
        if b:
            try:
                bb = json.loads(b) if isinstance(b, str) else b
                if isinstance(bb, list) and len(bb) == 4:
                    out["plume_bounds"] = json.dumps([float(x) for x in bb])
            except (ValueError, TypeError):
                pass
    elif src == "nasa_emit_plm":
        out.update(platform="ISS", instrument="EMIT", provider="NASA JPL (LP DAAC, CMR)")
        m = re.match(r"^EMIT_L2B_CH4PLM_\d+_(\d{8})T(\d{6})_", sid)
        if m:
            ts = f"{m.group(1)}T{m.group(2)}"
            out.update(acquisition_id=f"EMIT:{ts}", acquisition_basis="EMIT granule title: scene timestamp",
                       scene_time=f"{m.group(1)[:4]}-{m.group(1)[4:6]}-{m.group(1)[6:]}T{m.group(2)[:2]}:{m.group(2)[2:4]}:{m.group(2)[4:]}Z")
    return out


def _inside(lat: float, lon: float, bounds_json: str | None, pad_km: float = 2.0) -> bool:
    if not bounds_json:
        return False
    w, s, e, n = json.loads(bounds_json)
    dlat = pad_km / 111.32
    dlon = pad_km / (111.32 * max(0.2, math.cos(math.radians(lat))))
    return (s - dlat) <= lat <= (n + dlat) and (w - dlon) <= lon <= (e + dlon)


def decide(a: dict, b: dict) -> dict | None:
    """Decision for one pair of records with provenance (`lat`, `lon`, `observed_at`, plus derive() fields), or None."""
    if a.get("lat") is None or b.get("lat") is None:
        return None
    d = km(a["lat"], a["lon"], b["lat"], b["lon"])
    ta, tb = _t(a.get("scene_time") or a.get("observed_at")), _t(b.get("scene_time") or b.get("observed_at"))
    dt = abs((ta - tb).total_seconds()) if ta and tb else None
    reasons: list[str] = []
    same_inst = bool(a.get("instrument")) and a.get("instrument") == b.get("instrument")
    aa, ab = a.get("acquisition_id"), b.get("acquisition_id")
    if aa and ab and aa == ab:
        reasons.append(f"same acquisition id {aa}")
        if a.get("source") and a.get("source") == b.get("source"):
            reasons.append(f"both listed by {a['source']} as separate plumes; centres {d:.1f} km apart")
            return {"decision": "SAME_ACQUISITION_DISTINCT_PLUME", "confidence": "high", "distance_km": round(d, 3), "dt_seconds": dt, "reasons": reasons}
        inside = _inside(a["lat"], a["lon"], b.get("plume_bounds")) or _inside(b["lat"], b["lon"], a.get("plume_bounds"))
        if d <= DUP_KM or inside:
            reasons.append(f"centres {d:.1f} km apart" + ("; centre inside the other record's plume bounds" if inside else ""))
            return {"decision": "CONFIRMED_DUPLICATE", "confidence": "high", "distance_km": round(d, 3), "dt_seconds": dt, "reasons": reasons}
        if d <= PROBABLE_KM:
            reasons.append(f"centres {d:.1f} km apart (plume-complex centroid vs plume origin can differ)")
            return {"decision": "PROBABLE_DUPLICATE", "confidence": "medium", "distance_km": round(d, 3), "dt_seconds": dt, "reasons": reasons}
        reasons.append(f"centres {d:.1f} km apart: different plumes in one scene")
        return {"decision": "SAME_ACQUISITION_DISTINCT_PLUME", "confidence": "high", "distance_km": round(d, 3), "dt_seconds": dt, "reasons": reasons}
    if same_inst and dt is not None and dt <= SAME_PASS_S:
        if (not aa or not ab) and d <= DUP_KM:
            reasons += ["acquisition id missing on at least one record", f"same instrument {a['instrument']}", f"{dt:.0f} s and {d:.1f} km apart"]
            return {"decision": "PROBABLE_DUPLICATE", "confidence": "medium", "distance_km": round(d, 3), "dt_seconds": dt, "reasons": reasons}
        if d <= PROBABLE_KM:
            reasons += [f"same instrument {a['instrument']}, different scene ids", f"{dt:.0f} s and {d:.1f} km apart (adjacent scenes of one overpass)"]
            return {"decision": "UNCERTAIN", "confidence": "low", "distance_km": round(d, 3), "dt_seconds": dt, "reasons": reasons}
        return None
    if dt is not None and d <= INDEP_KM and dt <= INDEP_DAYS * 86400 and not (same_inst and dt <= SAME_PASS_S):
        reasons += [f"{'different instruments ' + str(a.get('instrument')) + ' / ' + str(b.get('instrument')) if not same_inst else 'same instrument on a different overpass'}",
                    f"{d:.1f} km and {dt / 86400:.1f} days apart"]
        return {"decision": "INDEPENDENT_ACQUISITIONS", "confidence": "high" if not same_inst else "medium", "distance_km": round(d, 3),
                "dt_seconds": dt, "reasons": reasons}
    return None


class _UF:
    def __init__(self):
        self.p: dict = {}

    def find(self, x):
        self.p.setdefault(x, x)
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]
            x = self.p[x]
        return x

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.p[max(ra, rb)] = min(ra, rb)


def rebuild(conn=None) -> dict:
    """(Re)derive provenance, pair decisions and acquisition groups for all stored CH4 plume records. Idempotent."""
    own = conn is None
    conn = conn or connect()
    init_provenance_schema(conn)
    recs = rows(conn, """SELECT id, source, source_id, lat, lon, observed_at, raw_json FROM ground_truth_observation
                         WHERE kind='independent_remote_measurement' AND pollutant='CH4' ORDER BY id""")
    now = _now()
    conn.execute("DELETE FROM gt_observation_provenance WHERE rules_version=?", (RULES,))
    conn.execute("DELETE FROM gt_crosssource_match WHERE rules_version=?", (RULES,))
    conn.execute("DELETE FROM gt_acquisition_group WHERE rules_version=?", (RULES,))
    enriched = []
    for r in recs:
        p = derive(r)
        conn.execute("""INSERT INTO gt_observation_provenance (obs_id, source, source_id, platform, instrument, provider, acquisition_id,
                        acquisition_basis, scene_time, plume_bounds, rules_version, derived_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                     (r["id"], r["source"], r["source_id"], p["platform"], p["instrument"], p["provider"], p["acquisition_id"],
                      p["acquisition_basis"], p["scene_time"], p["plume_bounds"], RULES, now))
        enriched.append({**r, **p})
    uf = _UF()
    unc: set = set()
    counts: dict[str, int] = {}
    pending: list[tuple[dict, dict, dict]] = []
    enriched.sort(key=lambda x: (_t(x.get("scene_time") or x["observed_at"]) or datetime.min.replace(tzinfo=timezone.utc)))
    times = [(_t(x.get("scene_time") or x["observed_at"])) for x in enriched]
    for i, a in enumerate(enriched):
        uf.find(a["id"])
        for j in range(i + 1, len(enriched)):
            if times[i] and times[j] and (times[j] - times[i]).total_seconds() > INDEP_DAYS * 86400:
                break
            b = enriched[j]
            dec = decide(a, b)
            if not dec:
                continue
            pending.append((a, b, dec))
    # one-to-one: within an acquisition a record is the duplicate of at most one record from another source (closest first)
    used: set = set()
    for a, b, dec in sorted(pending, key=lambda x: (x[2]["decision"] not in ("CONFIRMED_DUPLICATE", "PROBABLE_DUPLICATE"), x[2]["distance_km"])):
        if dec["decision"] in ("CONFIRMED_DUPLICATE", "PROBABLE_DUPLICATE") and a.get("acquisition_id") and a.get("acquisition_id") == b.get("acquisition_id"):
            ka, kb = (a["id"], b["source"]), (b["id"], a["source"])
            if ka in used or kb in used:
                dec = {**dec, "decision": "SAME_ACQUISITION_DISTINCT_PLUME", "confidence": "medium",
                       "reasons": dec["reasons"] + ["one of the records is already matched to a closer plume from the other source"]}
            else:
                used.update((ka, kb))
        lo, hi = sorted((a["id"], b["id"]))
        conn.execute("""INSERT INTO gt_crosssource_match (obs_a, obs_b, decision, confidence, distance_km, dt_seconds, reasons_json, rules_version,
                        decided_at) VALUES (?,?,?,?,?,?,?,?,?)""",
                     (lo, hi, dec["decision"], dec["confidence"], dec["distance_km"], dec["dt_seconds"], json.dumps(dec["reasons"]), RULES, now))
        counts[dec["decision"]] = counts.get(dec["decision"], 0) + 1
        if dec["decision"] in SAME_ACQ:
            uf.union(a["id"], b["id"])
            if dec["decision"] == "UNCERTAIN":
                unc.update((a["id"], b["id"]))
    # records sharing an acquisition id are one acquisition even if no pair decision linked them (e.g. far-apart plumes of one scene)
    by_acq: dict[str, int] = {}
    for r in enriched:
        if r.get("acquisition_id"):
            if r["acquisition_id"] in by_acq:
                uf.union(by_acq[r["acquisition_id"]], r["id"])
            else:
                by_acq[r["acquisition_id"]] = r["id"]
    groups: dict[int, list[dict]] = {}
    for r in enriched:
        groups.setdefault(uf.find(r["id"]), []).append(r)
    for root, members in groups.items():
        ids = sorted({m["acquisition_id"] for m in members if m.get("acquisition_id")})
        gid = ids[0] if ids else f"record:{root}"
        flag = any(m["id"] in unc for m in members)
        for m in members:
            conn.execute("INSERT INTO gt_acquisition_group (obs_id, group_id, uncertain, rules_version) VALUES (?,?,?,?)", (m["id"], gid, int(flag), RULES))
    conn.commit()
    summary = {"rules_version": RULES, "records_examined": len(recs), "pair_decisions": counts, "independent_acquisitions": len(groups),
               "records_in_multi_record_acquisitions": sum(len(m) for m in groups.values() if len(m) > 1),
               "by_source": {s: sum(1 for r in recs if r["source"] == s) for s in sorted({r["source"] for r in recs})}}
    if own:
        conn.close()
    return summary


def summary() -> dict:
    conn = connect()
    init_provenance_schema(conn)
    n = rows(conn, "SELECT COUNT(*) n FROM gt_observation_provenance WHERE rules_version=?", (RULES,))[0]["n"]
    if not n:
        res = rebuild(conn)
        conn.close()
        return res
    dec = {r["decision"]: r["n"] for r in rows(conn, "SELECT decision, COUNT(*) n FROM gt_crosssource_match WHERE rules_version=? GROUP BY decision", (RULES,))}
    g = rows(conn, "SELECT COUNT(DISTINCT group_id) g, SUM(uncertain) u FROM gt_acquisition_group WHERE rules_version=?", (RULES,))[0]
    ex = rows(conn, """SELECT m.decision, m.confidence, m.distance_km, m.dt_seconds, m.reasons_json, a.source sa, a.source_id ia, b.source sb, b.source_id ib
                       FROM gt_crosssource_match m JOIN ground_truth_observation a ON a.id=m.obs_a JOIN ground_truth_observation b ON b.id=m.obs_b
                       WHERE m.rules_version=? AND a.source<>b.source ORDER BY m.decision, m.distance_km LIMIT 40""", (RULES,))
    conn.close()
    return {"rules_version": RULES, "records_examined": n, "pair_decisions": dec, "independent_acquisitions": g["g"],
            "records_flagged_uncertain": g["u"] or 0, "cross_source_examples": [{**e, "reasons": json.loads(e.pop("reasons_json"))} for e in ex]}


def group_records(records: list[dict]) -> dict:
    """Group reference plume records (each with at least `source`, `source_id`) into independent acquisitions.

    Records stored in `ground_truth_observation` use their stored acquisition group; records that are not stored (for
    example a live Carbon Mapper lookup) are matched to stored ones by source id, else derived from their id.
    """
    conn = connect()
    init_provenance_schema(conn)
    out_records, seen = [], set()
    for r in records:
        key = (r.get("source") or "carbon_mapper", str(r.get("source_id") or r.get("id") or r.get("plume_id") or ""))
        if key in seen:
            continue  # the same stored record reached through two lookups
        seen.add(key)
        g = rows(conn, """SELECT g.group_id, g.uncertain, p.platform, p.instrument, p.acquisition_id FROM ground_truth_observation o
                          JOIN gt_acquisition_group g ON g.obs_id=o.id AND g.rules_version=?
                          LEFT JOIN gt_observation_provenance p ON p.obs_id=o.id AND p.rules_version=?
                          WHERE o.source=? AND o.source_id=?""", (RULES, RULES, key[0], key[1]))
        if g:
            gg = g[0]
            out_records.append({**r, "source": key[0], "source_id": key[1], "acquisition_group": gg["group_id"], "acquisition_id": gg["acquisition_id"],
                                "instrument": gg["instrument"], "platform": gg["platform"], "uncertain_grouping": bool(gg["uncertain"])})
        else:
            p = derive({"source": key[0], "source_id": key[1], "raw_json": None, "observed_at": r.get("observed_at")})
            out_records.append({**r, "source": key[0], "source_id": key[1], "acquisition_group": p["acquisition_id"] or f"unstored:{key[1]}",
                                "acquisition_id": p["acquisition_id"], "instrument": p["instrument"], "platform": p["platform"], "uncertain_grouping": False})
    conn.close()
    groups: dict[str, list[dict]] = {}
    for r in out_records:
        groups.setdefault(r["acquisition_group"], []).append(r)
    for gid, members in groups.items():
        for i, m in enumerate(sorted(members, key=lambda x: (x.get("distance_km") or 0))):
            m["duplicate_status"] = "PRIMARY" if i == 0 else "SAME_ACQUISITION"
    return {"records": out_records, "independent_acquisitions": len(groups),
            "same_acquisition_records": sum(len(m) - 1 for m in groups.values()),
            "instruments": sorted({r["instrument"] for r in out_records if r.get("instrument")}),
            "uncertain_grouping": any(r["uncertain_grouping"] for r in out_records)}
