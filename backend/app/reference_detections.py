"""Phase 3: ingestion of TROPOMI-scale methane plume reference detections (SRON weekly plumes, CAMS Methane Hotspot Explorer).

Design rules
* Reference detections live in their own tables (reference_*). They are never merged into the training
  tables (external_observation) or the supervised datasets.
* Every downloaded file is kept unchanged under data/external/reference/<source>/ with its SHA-256, URL,
  HTTP validators and retrieval time. Ingestion is idempotent: the same file or record is never stored twice.
* Records keep their original identifiers / values; a changed value for an existing record is stored as a
  new version row (source-version tracking) instead of overwriting history.
* SRON and CAMS both derive from Sentinel-5P/TROPOMI with the Schuit et al. (2023) detection pipeline;
  they are cross-matched and treated as one event when they describe the same overpass and location.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

from .db import connect, one, rows

ROOT = Path(__file__).resolve().parents[1]
REF_DIR = ROOT / "data/external/reference"
GEO_PATH = ROOT / "data/geo/india_states.geojson"
USER_AGENT = "GasGuardAI-research-ingest/1.0"
TIMEOUT_S = 60
RETRIES = 3

SOURCES: dict[str, dict] = {
    "sron_weekly": {
        "name": "SRON weekly TROPOMI methane plume maps",
        "organisation": "SRON Netherlands Institute for Space Research",
        "landing": "https://www.sron.nl/en/pillars/science/earth/methane/methane-plume-maps/",
        "listing_url": "https://ftp.sron.nl/pub/memo/CSVs/",
        "access": "Public HTTPS directory listing (no registration); one versioned CSV per week since 2023 week 1.",
        "fields": "index, date (YYYYMMDD), time_UTC, lat, lon (approximate source, 0.01 deg), source_rate_t/h, uncertainty_t/h",
        "licence": "CC BY 4.0; credit SRON (earth.sron.nl/methane-emissions) and cite Schuit et al. 2023, doi:10.5194/acp-23-9071-2023; "
                   "contains modified Copernicus Sentinel-5P data.",
        "method": "Two-step machine-learning plume detection on TROPOMI XCH4 (Schuit et al. 2023), manual expert check, "
                  "automated mass-balance source rate.",
        "independence": "TROPOMI_DERIVED",
    },
    "cams_hotspot": {
        "name": "CAMS Methane Hotspot Explorer",
        "organisation": "Copernicus Atmosphere Monitoring Service (ECMWF), detections by the SRON/Schuit et al. pipeline",
        "landing": "https://atmosphere.copernicus.eu/ghg-services/cams-methane-hotspot-explorer",
        "url": "https://sites.ecmwf.int/data/cams/products/methane_emissions/data/data.csv",
        "access": "Public HTTPS CSV (no registration); full archive in one file, updated weekly.",
        "fields": "id (orbit_..._S5P), date, time_UTC, lat, lon, source_rate_t/h, uncertainty_t/h, source_type, source_country",
        "licence": "Copernicus/CAMS product, free use with attribution to CAMS; provided 'as is'.",
        "method": "Same two-step ML detection (v1.2 switched stage 2 to XGBoost, Jun 2026), two-expert manual verification, "
                  "IME source rate with ERA5/GEOS-FP effective-wind ensemble; location = most upwind plume pixel (0.01 deg, "
                  "significant uncertainty, no per-record location error).",
        "independence": "TROPOMI_DERIVED",
    },
}

# Independence of every evidence type used in GasGuard (documented, also served by the API).
INDEPENDENCE_LEVELS = {
    "GROUND_OR_AIRCRAFT": {"rank": 1, "description": "In-situ or airborne measurement independent of any satellite.",
                           "sources_in_gasguard": []},
    "HIGH_RES_SATELLITE": {"rank": 2, "description": "30-60 m imaging spectrometers (different sensor, orbit and retrieval).",
                           "sources_in_gasguard": ["carbon_mapper (EMIT, Tanager)", "nasa_emit"]},
    "TROPOMI_DERIVED": {"rank": 3, "description": "Plume detections from Sentinel-5P/TROPOMI by an external algorithm. Shares the "
                                                  "satellite input with GasGuard's features, so agreement is NOT independent validation.",
                        "sources_in_gasguard": list(SOURCES)},
    "GASGUARD_PREDICTION": {"rank": 4, "description": "GasGuard supervised model plume score (experimental).",
                            "sources_in_gasguard": ["s5p_ch4_plume_xgb v2.0.1"]},
    "UNVERIFIED_ANOMALY": {"rank": 5, "description": "Statistical anomaly without any detection claim.",
                           "sources_in_gasguard": ["s5p_ch4_iforest v1.0.0"]},
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS reference_source_file (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_code TEXT NOT NULL,
    url TEXT NOT NULL,
    filename TEXT NOT NULL,
    local_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    retrieved_at TEXT NOT NULL,
    http_last_modified TEXT,
    http_etag TEXT,
    rows_parsed INTEGER NOT NULL DEFAULT 0,
    rows_rejected INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    UNIQUE(source_code, filename, sha256)
);
CREATE TABLE IF NOT EXISTS reference_detection (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_code TEXT NOT NULL,
    record_key TEXT NOT NULL,
    source_record_id TEXT,
    detected_at_utc TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    rate_t_h REAL,
    rate_unc_t_h REAL,
    source_type TEXT,
    country TEXT,
    in_india INTEGER NOT NULL DEFAULT 0,
    india_state TEXT,
    orbit INTEGER,
    first_file_id INTEGER REFERENCES reference_source_file(id),
    last_file_id INTEGER REFERENCES reference_source_file(id),
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    version_count INTEGER NOT NULL DEFAULT 1,
    event_id TEXT,
    raw_json TEXT NOT NULL,
    UNIQUE(source_code, record_key)
);
CREATE INDEX IF NOT EXISTS idx_refdet_time ON reference_detection(detected_at_utc);
CREATE INDEX IF NOT EXISTS idx_refdet_india ON reference_detection(in_india);
CREATE TABLE IF NOT EXISTS reference_detection_version (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    detection_id INTEGER NOT NULL REFERENCES reference_detection(id),
    file_id INTEGER NOT NULL REFERENCES reference_source_file(id),
    rate_t_h REAL,
    rate_unc_t_h REAL,
    source_type TEXT,
    recorded_at TEXT NOT NULL,
    UNIQUE(detection_id, file_id)
);
CREATE TABLE IF NOT EXISTS reference_rejected_row (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_id INTEGER NOT NULL REFERENCES reference_source_file(id),
    row_number INTEGER NOT NULL,
    reason TEXT NOT NULL,
    raw TEXT NOT NULL,
    UNIQUE(file_id, row_number)
);
CREATE TABLE IF NOT EXISTS reference_ingestion_run (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_code TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    report_json TEXT
);
"""


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def init_reference_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    conn.commit()
    conn.close()


# ---------------------------------------------------------------------------
# HTTP with retry, timeout and validators
# ---------------------------------------------------------------------------

def _get(url: str, headers: dict | None = None) -> requests.Response:
    last: Exception | None = None
    for attempt in range(RETRIES):
        try:
            r = requests.get(url, timeout=TIMEOUT_S, headers={"User-Agent": USER_AGENT, **(headers or {})})
            if r.status_code in (200, 304):
                return r
            if r.status_code in (429, 500, 502, 503, 504):
                raise requests.HTTPError(f"HTTP {r.status_code}")
            r.raise_for_status()
            return r
        except (requests.RequestException,) as exc:  # retry transient failures
            last = exc
            time.sleep(2 ** attempt)
    raise RuntimeError(f"GET {url} failed after {RETRIES} attempts: {last}")


# ---------------------------------------------------------------------------
# India geometry
# ---------------------------------------------------------------------------

_STATES: list | None = None


def _india_states():
    global _STATES
    if _STATES is None:
        from shapely.geometry import shape
        from shapely.prepared import prep
        from shapely.validation import make_valid
        g = json.loads(GEO_PATH.read_text(encoding="utf-8"))
        _STATES = []
        for f in g["features"]:
            geom = make_valid(shape(f["geometry"])).buffer(0)
            _STATES.append((f["properties"]["state"], prep(geom), geom.bounds))
    return _STATES


def india_state(lat: float, lon: float) -> str | None:
    """State whose polygon contains the point (0.02 deg tolerance via buffered check for coastal points)."""
    from shapely.geometry import Point
    if not (6.0 <= lat <= 37.5 and 68.0 <= lon <= 97.5):
        return None
    pt = Point(lon, lat)
    for name, geom, b in _india_states():
        if b[0] - 0.05 <= lon <= b[2] + 0.05 and b[1] - 0.05 <= lat <= b[3] + 0.05 and geom.contains(pt):
            return name
    return None


# ---------------------------------------------------------------------------
# Parsing and validation
# ---------------------------------------------------------------------------

def _num(v: Any) -> float | None:
    try:
        f = float(str(v).strip())
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def parse_rows(text: str, source_code: str) -> tuple[list[dict], list[dict]]:
    """Parse one CSV into normalised records. Returns (records, rejected)."""
    reader = csv.DictReader(io.StringIO(text.lstrip("﻿")))
    good, bad = [], []
    for n, row in enumerate(reader, start=1):
        row = {(k or "").strip(): (v.strip() if isinstance(v, str) else v) for k, v in row.items()}
        reason = None
        date, tm = row.get("date") or "", row.get("time_UTC") or row.get("time_utc") or ""
        lat, lon = _num(row.get("lat")), _num(row.get("lon"))
        try:
            ts = datetime.strptime(f"{date} {tm}", "%Y%m%d %H:%M:%S").replace(tzinfo=timezone.utc)
        except ValueError:
            ts, reason = None, f"unparseable date/time '{date} {tm}'"
        if reason is None and (lat is None or lon is None or not (-90 <= lat <= 90) or not (-180 <= lon <= 180)):
            reason = f"invalid coordinates lat={row.get('lat')} lon={row.get('lon')}"
        rate = _num(row.get("source_rate_t/h"))
        unc = _num(row.get("uncertainty_t/h"))
        if reason is None and rate is not None and rate < 0:
            reason = f"negative source rate {rate}"
        if reason:
            bad.append({"row_number": n, "reason": reason, "raw": json.dumps(row)})
            continue
        sid = row.get("id") or None
        if source_code == "cams_hotspot" and sid:
            key = sid
        else:  # SRON files carry only a per-file index: key on the physical detection (time + 0.01 deg position)
            key = f"{ts.strftime('%Y%m%dT%H%M%S')}_{lat:.2f}_{lon:.2f}"
        orbit = None
        if sid and re.match(r"^\d+_", sid):
            orbit = int(sid.split("_")[0])
        good.append({
            "record_key": key, "source_record_id": sid, "detected_at_utc": ts.isoformat().replace("+00:00", "Z"),
            "lat": lat, "lon": lon, "rate_t_h": rate, "rate_unc_t_h": unc,
            "source_type": (row.get("source_type") or None), "country": (row.get("source_country") or None),
            "orbit": orbit, "raw": row,
        })
    return good, bad


# ---------------------------------------------------------------------------
# File storage + upsert (idempotent)
# ---------------------------------------------------------------------------

def _store_file(conn, source_code: str, url: str, filename: str, content: bytes, resp: requests.Response | None) -> tuple[int, bool]:
    """Keep the original bytes; returns (file_id, is_new). Same name + same hash -> existing row."""
    sha = hashlib.sha256(content).hexdigest()
    found = one(conn, "SELECT id FROM reference_source_file WHERE source_code=? AND filename=? AND sha256=?", (source_code, filename, sha))
    if found:
        return int(found["id"]), False
    folder = REF_DIR / source_code
    folder.mkdir(parents=True, exist_ok=True)
    stem, ext = (filename.rsplit(".", 1) + [""])[:2]
    local = folder / (filename if not (folder / filename).exists() else f"{stem}__{sha[:12]}.{ext}")
    local.write_bytes(content)
    cur = conn.execute(
        """INSERT INTO reference_source_file (source_code,url,filename,local_path,sha256,size_bytes,retrieved_at,http_last_modified,
           http_etag,status) VALUES (?,?,?,?,?,?,?,?,?,?)""",
        (source_code, url, filename, str(local.relative_to(ROOT)), sha, len(content), utc_now(),
         resp.headers.get("Last-Modified") if resp is not None else None, resp.headers.get("ETag") if resp is not None else None, "stored"))
    return int(cur.lastrowid), True


def _upsert(conn, source_code: str, file_id: int, records: list[dict], bad: list[dict]) -> dict:
    stats = {"new": 0, "updated": 0, "unchanged": 0, "rejected": len(bad), "duplicate_in_file": 0}
    seen_keys: set[str] = set()
    now = utc_now()
    for r in records:
        if r["record_key"] in seen_keys:
            stats["duplicate_in_file"] += 1
            continue
        seen_keys.add(r["record_key"])
        ex = one(conn, "SELECT id, rate_t_h, rate_unc_t_h, source_type FROM reference_detection WHERE source_code=? AND record_key=?",
                 (source_code, r["record_key"]))
        if ex is None:
            state = india_state(r["lat"], r["lon"])
            in_india = 1 if (state or (r["country"] or "") == "India") else 0
            cur = conn.execute(
                """INSERT INTO reference_detection (source_code,record_key,source_record_id,detected_at_utc,lat,lon,rate_t_h,rate_unc_t_h,
                   source_type,country,in_india,india_state,orbit,first_file_id,last_file_id,first_seen_at,last_seen_at,raw_json)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (source_code, r["record_key"], r["source_record_id"], r["detected_at_utc"], r["lat"], r["lon"], r["rate_t_h"],
                 r["rate_unc_t_h"], r["source_type"], r["country"], in_india, state, r["orbit"], file_id, file_id, now, now,
                 json.dumps(r["raw"])))
            conn.execute("INSERT OR IGNORE INTO reference_detection_version (detection_id,file_id,rate_t_h,rate_unc_t_h,source_type,recorded_at) "
                         "VALUES (?,?,?,?,?,?)", (cur.lastrowid, file_id, r["rate_t_h"], r["rate_unc_t_h"], r["source_type"], now))
            stats["new"] += 1
            continue
        changed = (ex["rate_t_h"], ex["rate_unc_t_h"], ex["source_type"]) != (r["rate_t_h"], r["rate_unc_t_h"], r["source_type"])
        if changed:
            conn.execute("INSERT OR IGNORE INTO reference_detection_version (detection_id,file_id,rate_t_h,rate_unc_t_h,source_type,recorded_at) "
                         "VALUES (?,?,?,?,?,?)", (ex["id"], file_id, r["rate_t_h"], r["rate_unc_t_h"], r["source_type"], now))
            conn.execute("""UPDATE reference_detection SET rate_t_h=?, rate_unc_t_h=?, source_type=?, last_file_id=?, last_seen_at=?,
                            version_count=version_count+1, raw_json=? WHERE id=?""",
                         (r["rate_t_h"], r["rate_unc_t_h"], r["source_type"], file_id, now, json.dumps(r["raw"]), ex["id"]))
            stats["updated"] += 1
        else:
            conn.execute("UPDATE reference_detection SET last_file_id=?, last_seen_at=? WHERE id=?", (file_id, now, ex["id"]))
            stats["unchanged"] += 1
    for b in bad:
        conn.execute("INSERT OR IGNORE INTO reference_rejected_row (file_id,row_number,reason,raw) VALUES (?,?,?,?)",
                     (file_id, b["row_number"], b["reason"], b["raw"]))
    conn.execute("UPDATE reference_source_file SET rows_parsed=?, rows_rejected=?, status='parsed' WHERE id=?",
                 (len(records), len(bad), file_id))
    return stats


def _run(source_code: str, fn) -> dict:
    init_reference_schema()
    conn = connect()
    cur = conn.execute("INSERT INTO reference_ingestion_run (source_code,started_at,status) VALUES (?,?,?)", (source_code, utc_now(), "running"))
    run_id = int(cur.lastrowid)
    conn.commit()
    report: dict[str, Any] = {"run_id": run_id, "source": source_code, "files_listed": 0, "files_downloaded": 0, "files_skipped_known": 0,
                              "files_unchanged_content": 0, "records": {"new": 0, "updated": 0, "unchanged": 0, "rejected": 0, "duplicate_in_file": 0},
                              "errors": []}
    try:
        fn(conn, report)
        status = "ok" if not report["errors"] else "partial"
    except Exception as exc:  # noqa: BLE001 - record and surface; never fabricate data
        report["errors"].append(f"{type(exc).__name__}: {exc}")
        status = "failed"
    conn.execute("UPDATE reference_ingestion_run SET finished_at=?, status=?, report_json=? WHERE id=?",
                 (utc_now(), status, json.dumps(report), run_id))
    conn.commit()
    conn.close()
    report["status"] = status
    return report


def ingest_cams() -> dict:
    """Conditional GET of the full CAMS archive; a changed file is stored as a new snapshot and upserted."""
    src = SOURCES["cams_hotspot"]

    def work(conn, report):
        report["files_listed"] = 1
        last = one(conn, "SELECT http_etag, http_last_modified FROM reference_source_file WHERE source_code='cams_hotspot' ORDER BY id DESC LIMIT 1")
        headers = {}
        if last and last["http_etag"]:
            headers["If-None-Match"] = last["http_etag"]
        if last and last["http_last_modified"]:
            headers["If-Modified-Since"] = last["http_last_modified"]
        resp = _get(src["url"], headers)
        if resp.status_code == 304:
            report["files_unchanged_content"] = 1
            return
        stamp = (resp.headers.get("Last-Modified") or utc_now())
        try:
            stamp = datetime.strptime(stamp, "%a, %d %b %Y %H:%M:%S %Z").strftime("%Y%m%dT%H%M%S")
        except ValueError:
            stamp = re.sub(r"[^0-9T]", "", stamp)[:15]
        file_id, is_new = _store_file(conn, "cams_hotspot", src["url"], f"cams_methane_hotspots_{stamp}.csv", resp.content, resp)
        if not is_new:
            report["files_unchanged_content"] = 1
            return
        report["files_downloaded"] = 1
        recs, bad = parse_rows(resp.content.decode("utf-8", errors="replace"), "cams_hotspot")
        for k, v in _upsert(conn, "cams_hotspot", file_id, recs, bad).items():
            report["records"][k] += v
        conn.commit()

    return _run("cams_hotspot", work)


def ingest_sron(max_files: int | None = None) -> dict:
    """Download every weekly CSV not yet stored (file names carry a version date, so known files are skipped)."""
    src = SOURCES["sron_weekly"]

    def work(conn, report):
        listing = _get(src["listing_url"]).text
        names = sorted(set(re.findall(r'href="(SRON_Weekly_Methane_Plumes_[^"]+\.csv)"', listing)), key=_sron_sort_key)
        report["files_listed"] = len(names)
        known = {r["filename"] for r in rows(conn, "SELECT filename FROM reference_source_file WHERE source_code='sron_weekly' AND status='parsed'")}
        todo = [n for n in names if n not in known]
        report["files_skipped_known"] = len(names) - len(todo)
        for name in todo[: max_files or len(todo)]:
            url = src["listing_url"] + name
            try:
                resp = _get(url)
                file_id, is_new = _store_file(conn, "sron_weekly", url, name, resp.content, resp)
                if not is_new:
                    report["files_unchanged_content"] += 1
                    continue
                recs, bad = parse_rows(resp.content.decode("utf-8", errors="replace"), "sron_weekly")
                for k, v in _upsert(conn, "sron_weekly", file_id, recs, bad).items():
                    report["records"][k] += v
                report["files_downloaded"] += 1
                conn.commit()
            except Exception as exc:  # noqa: BLE001 - log per file and continue
                report["errors"].append(f"{name}: {type(exc).__name__}: {exc}")

    return _run("sron_weekly", work)


def _sron_sort_key(name: str):
    m = re.search(r"_(\d{4})_(?:wk(\d+)|Supplemental)", name)
    return (int(m.group(1)), int(m.group(2) or 99)) if m else (0, 0)


# ---------------------------------------------------------------------------
# Cross-source de-duplication: SRON and CAMS publish the same detection pipeline
# ---------------------------------------------------------------------------

DEDUP_MAX_DT_S = 180
DEDUP_MAX_KM = 15.0


def haversine_km(lat1, lon1, lat2, lon2) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def assign_events() -> dict:
    """Group records that describe the same overpass detection (|dt| <= 180 s and <= 15 km) into one event id.

    Deterministic and idempotent: recomputed from scratch every time.
    """
    init_reference_schema()
    conn = connect()
    recs = rows(conn, "SELECT id, source_code, detected_at_utc, lat, lon FROM reference_detection ORDER BY detected_at_utc, id")
    ts = [datetime.fromisoformat(r["detected_at_utc"].replace("Z", "+00:00")).timestamp() for r in recs]
    parent = list(range(len(recs)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    j0 = 0
    pairs = 0
    for i in range(len(recs)):
        while ts[i] - ts[j0] > DEDUP_MAX_DT_S:
            j0 += 1
        for j in range(j0, i):
            if haversine_km(recs[i]["lat"], recs[i]["lon"], recs[j]["lat"], recs[j]["lon"]) <= DEDUP_MAX_KM:
                a, b = find(i), find(j)
                if a != b:
                    parent[a] = b
                    pairs += 1
    groups: dict[int, list[int]] = {}
    for i in range(len(recs)):
        groups.setdefault(find(i), []).append(i)
    for members in groups.values():
        first = recs[min(members)]
        eid = f"EV-{first['detected_at_utc'][:19].replace(':', '').replace('-', '')}-{first['lat']:+.2f}{first['lon']:+.2f}"
        for m in members:
            conn.execute("UPDATE reference_detection SET event_id=? WHERE id=?", (eid, recs[m]["id"]))
    conn.commit()
    multi = [m for m in groups.values() if len({recs[i]["source_code"] for i in m}) > 1]
    same_src_multi = [m for m in groups.values() if len(m) > 1 and len({recs[i]["source_code"] for i in m}) == 1]
    conn.close()
    return {"records": len(recs), "events": len(groups), "cross_source_events": len(multi),
            "same_source_multi_record_events": len(same_src_multi), "rule": f"|dt| <= {DEDUP_MAX_DT_S} s and distance <= {DEDUP_MAX_KM} km"}


def ingest_all(max_sron_files: int | None = None) -> dict:
    out = {"cams_hotspot": ingest_cams(), "sron_weekly": ingest_sron(max_sron_files)}
    out["events"] = assign_events()
    return out


def summary() -> dict:
    init_reference_schema()
    conn = connect()
    by_src = rows(conn, """SELECT source_code, COUNT(*) n, SUM(in_india) india, MIN(detected_at_utc) first, MAX(detected_at_utc) last,
                           COUNT(DISTINCT event_id) events FROM reference_detection GROUP BY source_code""")
    files = rows(conn, "SELECT source_code, COUNT(*) n, SUM(rows_parsed) parsed, SUM(rows_rejected) rejected, MAX(retrieved_at) last FROM reference_source_file GROUP BY source_code")
    runs = rows(conn, "SELECT id, source_code, started_at, finished_at, status FROM reference_ingestion_run ORDER BY id DESC LIMIT 10")
    ev = one(conn, "SELECT COUNT(DISTINCT event_id) n, COUNT(DISTINCT CASE WHEN in_india=1 THEN event_id END) india FROM reference_detection")
    conn.close()
    return {"sources": SOURCES, "independence_levels": INDEPENDENCE_LEVELS, "by_source": by_src, "files": files,
            "events_total": ev["n"] if ev else 0, "events_india": ev["india"] if ev else 0, "recent_runs": runs}


# ---------------------------------------------------------------------------
# Globe layer: de-duplicated reference events (served through /api/layers/tropomi_reference_plumes)
# ---------------------------------------------------------------------------

RECENT_DAYS = 30


def reference_layer_features(period_start: str | None, period_end: str | None, geometry: Any | None,
                             source: str | None = None, limit: int = 5000) -> dict:
    """GeoJSON of de-duplicated SRON/CAMS events. One point per event at the estimated source coordinate."""
    from shapely.geometry import Point
    init_reference_schema()
    where, params = ["1=1"], []
    if period_start:
        where.append("d.detected_at_utc >= ?")
        params.append(period_start[:10])
    if period_end:
        where.append("d.detected_at_utc <= ?")
        params.append(period_end[:10] + "T23:59:59Z")
    conn = connect()
    recs = rows(conn, f"""SELECT d.id, d.source_code, d.source_record_id, d.event_id, d.detected_at_utc, d.lat, d.lon, d.rate_t_h,
                          d.rate_unc_t_h, d.source_type, d.country, d.india_state, f.filename, f.retrieved_at
                          FROM reference_detection d JOIN reference_source_file f ON f.id=d.first_file_id
                          WHERE {' AND '.join(where)} ORDER BY d.detected_at_utc""", tuple(params))
    conn.close()
    matches = _match_categories()
    grouped: dict[str, list[dict]] = {}
    for r in recs:
        grouped.setdefault(r["event_id"] or f"rec-{r['id']}", []).append(r)
    now = datetime.now(timezone.utc)
    feats = []
    for eid, group in grouped.items():
        srcs = sorted({g["source_code"] for g in group})
        if source and source not in srcs:
            continue
        rep = next((g for g in group if g["source_code"] == "cams_hotspot"), group[0])
        if geometry is not None and not geometry.intersects(Point(rep["lon"], rep["lat"])):
            continue
        det = datetime.fromisoformat(rep["detected_at_utc"].replace("Z", "+00:00"))
        age = (now - det).days
        feats.append({
            "type": "Feature", "id": f"reference:{eid}",
            "geometry": {"type": "Point", "coordinates": [rep["lon"], rep["lat"]]},
            "properties": {
                "kind": "reference_detection", "layer": "tropomi_reference_plumes", "event_id": eid,
                "detected_at_utc": rep["detected_at_utc"], "observation_date": rep["detected_at_utc"][:10], "period": rep["detected_at_utc"][:7],
                "recency": "RECENT" if age <= RECENT_DAYS else "HISTORICAL", "age_days": age,
                "sources": srcs, "organisations": [SOURCES[s]["organisation"] for s in srcs],
                "rate_t_h": rep["rate_t_h"], "rate_unc_t_h": rep["rate_unc_t_h"], "source_type": rep["source_type"],
                "state": rep["india_state"], "country": rep["country"],
                "cams_id": next((g["source_record_id"] for g in group if g["source_code"] == "cams_hotspot"), None),
                "provenance": [{"source": g["source_code"], "file": g["filename"], "retrieved_at": g["retrieved_at"]} for g in group],
                "location_note": "Estimated source location (most upwind TROPOMI plume pixel, ~0.01 deg; uncertainty several km). Not a facility location.",
                "independence": "TROPOMI-derived reference detection (same satellite input as GasGuard). Not a confirmed leak and not independent validation.",
                "benchmark_category": matches.get(eid),
            },
        })
    matched = len(feats)
    return {"type": "FeatureCollection", "features": feats[:limit],
            "metadata": {"layer": {"code": "tropomi_reference_plumes", "name": "TROPOMI reference plumes (SRON / CAMS)"},
                         "matched": matched, "returned": min(matched, limit), "truncated": matched > limit,
                         "period": [period_start, period_end], "source_filter": source,
                         "note": "De-duplicated SRON + CAMS events (CAMS republishes the SRON detections). Reference detections, not GasGuard predictions."}}


_MATCH_CACHE: dict[str, Any] = {}


def _match_categories() -> dict[str, str]:
    path = ROOT / "data/processed/benchmark/india_event_matches.csv"
    if not path.exists():
        return {}
    key = f"{path.stat().st_mtime}"
    if _MATCH_CACHE.get("key") != key:
        out = {}
        with path.open(encoding="utf-8") as fh:
            for r in csv.DictReader(fh):
                out[r["event_id"]] = r.get("category") or None
        _MATCH_CACHE.update({"key": key, "data": out})
    return _MATCH_CACHE["data"]


def reference_layer_status() -> dict:
    init_reference_schema()
    conn = connect()
    r = one(conn, "SELECT COUNT(DISTINCT event_id) ev, COUNT(*) n, MIN(detected_at_utc) a, MAX(detected_at_utc) b FROM reference_detection")
    conn.close()
    return {"events": r["ev"] or 0, "records": r["n"] or 0, "first": r["a"], "last": r["b"]}
