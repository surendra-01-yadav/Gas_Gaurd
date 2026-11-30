"""Ground-truth and independent-reference connectors (reusable, incremental, provenance-tracked).

Every connector: retrieval (with 3 attempts and back-off) -> validation -> normalisation -> de-duplication (source id)
-> storage in ground_truth_observation -> run record in ground_truth_run -> coverage report. Nothing is invented: a
connector without its credential reports CREDENTIAL_REQUIRED and stores nothing.

What each source IS (never treated as more):
  carbon_mapper   independent remote measurement: methane / CO2 point-source plumes from airborne and satellite imaging
                  spectrometers (EMIT, Tanager, AVIRIS). Evidence of a plume at a time and place - not of a pipeline leak.
  nasa_emit_plm   independent remote measurement: NASA EMIT L2B methane plume complexes (CMR metadata: time, polygon).
  openaq          surface air-quality monitors (NO2, SO2, CO, O3, PM) aggregated by OpenAQ. Surface concentration, not a
                  column and not an emission. Needs OPENAQ_API_KEY.
  cpcb            CPCB continuous ambient monitoring via data.gov.in (real-time station feed). Needs DATA_GOV_IN_API_KEY.
  ecostress       NASA ECOSTRESS L2T land-surface temperature: discovery via CMR (public); pixel download needs an
                  Earthdata token. Context only.
"""
from __future__ import annotations

import csv
import io
import json
import os
import time
from datetime import datetime, timedelta, timezone

import requests

from .db import connect, one, rows

INDIA_BBOX = (68.0, 6.0, 98.0, 38.0)
CMR = "https://cmr.earthdata.nasa.gov/search/granules.json"
UA = {"User-Agent": "GasGuardAI-research/1.0"}
SCHEMA = """
CREATE TABLE IF NOT EXISTS ground_truth_observation (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    pollutant TEXT,
    lat REAL,
    lon REAL,
    observed_at TEXT NOT NULL,
    value REAL,
    unit TEXT,
    uncertainty REAL,
    quality TEXT,
    raw_json TEXT,
    retrieved_at TEXT NOT NULL,
    run_id INTEGER,
    UNIQUE(source, source_id)
);
CREATE INDEX IF NOT EXISTS idx_gt_source_time ON ground_truth_observation(source, observed_at);
CREATE INDEX IF NOT EXISTS idx_gt_pollutant_loc ON ground_truth_observation(pollutant, lat, lon);
CREATE TABLE IF NOT EXISTS ground_truth_run (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    window_start TEXT,
    window_end TEXT,
    fetched INTEGER DEFAULT 0,
    inserted INTEGER DEFAULT 0,
    duplicates INTEGER DEFAULT 0,
    rejected INTEGER DEFAULT 0,
    attempts INTEGER DEFAULT 1,
    error TEXT
);
"""


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def _iso(d: datetime) -> str:
    return d.isoformat().replace("+00:00", "Z")


def init_ground_truth_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    if "skipped_out_of_scope" not in {r["name"] for r in rows(conn, "PRAGMA table_info(ground_truth_run)")}:
        conn.execute("ALTER TABLE ground_truth_run ADD COLUMN skipped_out_of_scope INTEGER DEFAULT 0")  # additive
    conn.commit()
    conn.close()


def _get(url: str, params=None, headers=None, timeout: int = 120, attempts: int = 3) -> tuple[requests.Response, int]:
    last = None
    for i in range(1, attempts + 1):
        try:
            r = requests.get(url, params=params, headers={**UA, **(headers or {})}, timeout=timeout)
            if r.status_code in (429, 500, 502, 503, 504) and i < attempts:
                time.sleep(2 ** i)
                continue
            return r, i
        except requests.RequestException as exc:
            last = exc
            if i < attempts:
                time.sleep(2 ** i)
    raise last or RuntimeError("request failed")


class Connector:
    source = ""
    kind = ""
    credential_env: str | None = None
    description = ""
    licence = ""
    default_days = 60

    def credential(self) -> str | None:
        return os.getenv(self.credential_env) if self.credential_env else None

    def fetch(self, start: datetime, end: datetime) -> tuple[list[dict], int]:  # -> (raw records, attempts)
        raise NotImplementedError

    def normalise(self, raw: dict) -> dict | None:  # -> normalised record or None (rejected)
        raise NotImplementedError

    # ---- shared pipeline
    def run(self, start: datetime | None = None, end: datetime | None = None) -> dict:
        init_ground_truth_schema()
        end = end or _now()
        conn = connect()
        last = one(conn, "SELECT MAX(observed_at) t FROM ground_truth_observation WHERE source=?", (self.source,))
        conn.close()
        if start is None:  # incremental: continue from the newest stored record (1-day overlap; duplicates are ignored)
            start = (datetime.fromisoformat(last["t"].replace("Z", "+00:00")) - timedelta(days=1)) if last and last["t"] else end - timedelta(days=self.default_days)
        conn = connect()
        cur = conn.execute("INSERT INTO ground_truth_run (source, started_at, status, window_start, window_end) VALUES (?,?,?,?,?)",
                           (self.source, _iso(_now()), "running", _iso(start), _iso(end)))
        conn.commit()
        run_id = cur.lastrowid
        conn.close()
        if self.credential_env and not self.credential():
            return self._finish(run_id, "CREDENTIAL_REQUIRED", error=f"set {self.credential_env} in backend/.env (never committed)")
        try:
            raw, attempts = self.fetch(start, end)
        except Exception as exc:  # noqa: BLE001
            return self._finish(run_id, "FAILED", error=f"{type(exc).__name__}: {str(exc)[:300]}", attempts=3)
        inserted = dup = rej = skip = 0
        conn = connect()
        retrieved = _iso(_now())
        for r in raw:
            n = self.normalise(r)
            if isinstance(n, dict) and n.get("_out_of_scope"):
                skip += 1  # a quantity this connector does not ingest (e.g. PM2.5 in the CPCB feed): not an error
                continue
            if n is None or not self._valid(n):
                rej += 1
                continue
            try:
                conn.execute("""INSERT INTO ground_truth_observation (source, source_id, kind, pollutant, lat, lon, observed_at, value, unit,
                                uncertainty, quality, raw_json, retrieved_at, run_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                             (self.source, n["source_id"], self.kind, n.get("pollutant"), n.get("lat"), n.get("lon"), n["observed_at"], n.get("value"),
                              n.get("unit"), n.get("uncertainty"), n.get("quality"), json.dumps(r, default=str)[:4000], retrieved, run_id))
                inserted += 1
            except Exception:  # noqa: BLE001 - UNIQUE(source, source_id): already stored
                dup += 1
        conn.commit()
        conn.close()
        if self.kind == "independent_remote_measurement":
            # re-derive cross-source provenance and acquisition groups (derived tables only; observations are untouched)
            try:
                from .provenance import rebuild
                rebuild()
            except Exception:  # noqa: BLE001 - provenance is re-derived on next use
                pass
        return self._finish(run_id, "COMPLETED", fetched=len(raw), inserted=inserted, duplicates=dup, rejected=rej, skipped_out_of_scope=skip,
                            attempts=attempts)

    @staticmethod
    def _valid(n: dict) -> bool:
        if not n.get("source_id") or not n.get("observed_at"):
            return False
        if n.get("lat") is not None and not (INDIA_BBOX[1] - 1 <= n["lat"] <= INDIA_BBOX[3] + 1 and INDIA_BBOX[0] - 1 <= n["lon"] <= INDIA_BBOX[2] + 1):
            return False
        return True

    def _finish(self, run_id: int, status: str, error: str | None = None, **counts) -> dict:
        conn = connect()
        conn.execute("""UPDATE ground_truth_run SET finished_at=?, status=?, error=?, fetched=?, inserted=?, duplicates=?, rejected=?, attempts=?,
                        skipped_out_of_scope=? WHERE id=?""", (_iso(_now()), status, error, counts.get("fetched", 0), counts.get("inserted", 0),
                                                              counts.get("duplicates", 0), counts.get("rejected", 0), counts.get("attempts", 1),
                                                              counts.get("skipped_out_of_scope", 0), run_id))
        conn.commit()
        conn.close()
        return {"source": self.source, "run_id": run_id, "status": status, "error": error, **counts}


class CarbonMapper(Connector):
    source, kind = "carbon_mapper", "independent_remote_measurement"
    description = "Carbon Mapper public plume catalogue (CH4), India bounding box"
    licence = "Carbon Mapper data policy (public catalogue, attribution required)"
    default_days = 400

    def fetch(self, start, end):
        out, offset, attempts = [], 0, 1
        while True:
            params = [("limit", 1000), ("offset", offset), ("plume_gas", "CH4"), ("bbox", INDIA_BBOX[0]), ("bbox", INDIA_BBOX[1]),
                      ("bbox", INDIA_BBOX[2]), ("bbox", INDIA_BBOX[3]), ("datetime", f"{_iso(start)}/{_iso(end)}")]
            r, attempts = _get("https://api.carbonmapper.org/api/v1/catalog/plume-csv", params=params, timeout=180)
            r.raise_for_status()
            batch = list(csv.DictReader(io.StringIO(r.text)))
            out += batch
            if len(batch) < 1000 or offset > 20000:
                return out, attempts
            offset += 1000

    def normalise(self, r):
        try:
            sid = r.get("plume_id") or r.get("id") or f"{r['plume_latitude']}:{r['plume_longitude']}:{r['datetime']}"
            em = r.get("emission_auto")
            un = r.get("emission_uncertainty_auto")
            return {"source_id": str(sid), "pollutant": "CH4", "lat": float(r["plume_latitude"]), "lon": float(r["plume_longitude"]),
                    "observed_at": r["datetime"][:19] + "Z" if not r["datetime"].endswith("Z") else r["datetime"],
                    "value": float(em) if em not in (None, "") else None, "unit": "kg/h (estimated emission rate)",
                    "uncertainty": float(un) if un not in (None, "") else None, "quality": r.get("instrument") or r.get("platform")}
        except (KeyError, TypeError, ValueError):
            return None


class EmitPlumes(Connector):
    source, kind = "nasa_emit_plm", "independent_remote_measurement"
    description = "NASA EMIT L2B CH4PLM v002 methane plume complexes (CMR granule metadata)"
    licence = "NASA open data"
    default_days = 400

    def fetch(self, start, end):
        out, headers, attempts = [], {}, 1
        while True:
            r, attempts = _get(CMR, params={"short_name": "EMITL2BCH4PLM", "version": "002", "bounding_box": ",".join(map(str, INDIA_BBOX)),
                                            "temporal": f"{_iso(start)},{_iso(end)}", "page_size": 2000, "sort_key": "start_date"}, headers=headers)
            r.raise_for_status()
            entries = r.json().get("feed", {}).get("entry", [])
            out += entries
            after = r.headers.get("CMR-Search-After")
            if not entries or not after:
                return out, attempts
            headers = {"CMR-Search-After": after}

    def normalise(self, e):
        try:
            ring = (e.get("polygons") or [[None]])[0][0]
            if ring:
                v = list(map(float, ring.split()))
                lats, lons = v[0::2], v[1::2]
                lat, lon = sum(lats) / len(lats), sum(lons) / len(lons)
            else:
                b = list(map(float, (e.get("boxes") or [""])[0].split()))
                lat, lon = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2
            return {"source_id": e["title"], "pollutant": "CH4", "lat": round(lat, 5), "lon": round(lon, 5), "observed_at": e["time_start"],
                    "value": None, "unit": None, "quality": "EMIT plume complex (polygon centroid)"}
        except (KeyError, TypeError, ValueError, ZeroDivisionError, IndexError):
            return None


class OpenAQ(Connector):
    source, kind, credential_env = "openaq", "surface_monitor", "OPENAQ_API_KEY"
    description = "OpenAQ v3 latest measurements (NO2, SO2, CO, O3) at monitors inside India, last 3 days"
    licence = "per data provider; OpenAQ terms of use"
    # v3 parameter ids (GET /v3/parameters): each gas exists in several units; all are kept with their own unit
    PARAMS = {3: "O3", 4: "CO", 5: "NO2", 6: "SO2", 7: "NO2", 8: "CO", 9: "SO2", 10: "O3", 15: "NO2", 32: "O3", 101: "SO2", 102: "CO"}
    MAX_AGE_DAYS = 3

    def fetch(self, start, end):
        """/v3/parameters/{id}/latest is global (the country filter is ignored), so pages are filtered to India by coordinates."""
        key = {"X-API-Key": self.credential()}
        units = {}
        r, attempts = _get("https://api.openaq.org/v3/parameters", params={"limit": 200}, headers=key)
        r.raise_for_status()
        for p in r.json().get("results", []):
            units[p["id"]] = p.get("units")
        cutoff = _iso(_now() - timedelta(days=self.MAX_AGE_DAYS))
        out = []
        for pid in self.PARAMS:
            page = 1
            while page <= 30:
                r, attempts = _get(f"https://api.openaq.org/v3/parameters/{pid}/latest", params={"limit": 1000, "page": page}, headers=key)
                if r.status_code == 404:
                    break
                r.raise_for_status()
                res = r.json().get("results", [])
                for m in res:
                    c = m.get("coordinates") or {}
                    la, lo = c.get("latitude"), c.get("longitude")
                    t = (m.get("datetime") or {}).get("utc")
                    if la is None or lo is None or not t or t < cutoff:
                        continue
                    if INDIA_BBOX[1] <= la <= INDIA_BBOX[3] and INDIA_BBOX[0] <= lo <= INDIA_BBOX[2]:
                        out.append({**m, "_parameter_id": pid, "_pollutant": self.PARAMS[pid], "_units": units.get(pid)})
                if len(res) < 1000:
                    break
                page += 1
                time.sleep(1.0)  # stay well inside the free-tier rate limit
        return out, attempts

    def normalise(self, m):
        t = (m.get("datetime") or {}).get("utc")
        c = m.get("coordinates") or {}
        if m.get("value") is None or not t or m.get("sensorsId") is None:
            return None
        try:
            val = float(m["value"])
        except (TypeError, ValueError):
            return None
        if val < 0:  # negative concentrations are instrument artefacts
            return None
        return {"source_id": f"{m['sensorsId']}:{t}", "pollutant": m["_pollutant"], "lat": c.get("latitude"), "lon": c.get("longitude"),
                "observed_at": t, "value": val, "unit": m.get("_units"), "quality": f"OpenAQ location {m.get('locationsId')} sensor {m['sensorsId']}"}


class CPCB(Connector):
    source, kind, credential_env = "cpcb", "surface_monitor", "DATA_GOV_IN_API_KEY"
    description = "CPCB real-time ambient air quality (data.gov.in resource 3b01bcb8-0b14-4abf-b6f2-c1bfd384ba69)"
    licence = "Government Open Data License - India"
    MAP = {"NO2": "NO2", "SO2": "SO2", "CO": "CO", "OZONE": "O3"}

    def fetch(self, start, end):
        out, offset, attempts = [], 0, 1
        while offset < 20000:
            r, attempts = _get("https://api.data.gov.in/resource/3b01bcb8-0b14-4abf-b6f2-c1bfd384ba69",
                               params={"api-key": self.credential(), "format": "json", "limit": 1000, "offset": offset})
            r.raise_for_status()
            recs = r.json().get("records", [])
            out += recs
            if len(recs) < 1000:
                break
            offset += 1000
        return out, attempts

    UNIT = "as published in the CPCB real-time AQI feed (per-record units not documented; compared only with other CPCB stations)"

    def normalise(self, r):
        p = self.MAP.get(str(r.get("pollutant_id", "")).upper())
        if not p:
            return {"_out_of_scope": True}
        try:
            val = float(r.get("avg_value") or r.get("pollutant_avg"))
            t = datetime.strptime(r["last_update"], "%d-%m-%Y %H:%M:%S").replace(tzinfo=timezone(timedelta(hours=5, minutes=30))).astimezone(timezone.utc)
            lat, lon = float(r["latitude"]), float(r["longitude"])
        except (KeyError, TypeError, ValueError):
            return None
        if not p:
            return None
        return {"source_id": f"{r.get('station')}:{p}:{_iso(t)}", "pollutant": p, "lat": lat, "lon": lon, "observed_at": _iso(t), "value": val,
                "unit": self.UNIT, "quality": r.get("station")}


class Ecostress(Connector):
    source, kind = "ecostress", "thermal_context"
    description = "NASA ECOSTRESS L2T LSTE v002 granules over India (discovery only; pixels need an Earthdata token)"
    licence = "NASA open data (Earthdata login for download)"
    default_days = 30

    def fetch(self, start, end):
        r, attempts = _get(CMR, params={"short_name": "ECO_L2T_LSTE", "version": "002", "bounding_box": ",".join(map(str, INDIA_BBOX)),
                                        "temporal": f"{_iso(start)},{_iso(end)}", "page_size": 2000, "sort_key": "-start_date"})
        r.raise_for_status()
        return r.json().get("feed", {}).get("entry", []), attempts

    def normalise(self, e):
        try:
            b = list(map(float, (e.get("boxes") or [""])[0].split()))
            return {"source_id": e["title"], "pollutant": None, "lat": round((b[0] + b[2]) / 2, 4), "lon": round((b[1] + b[3]) / 2, 4),
                    "observed_at": e["time_start"], "quality": "granule metadata only"}
        except (KeyError, TypeError, ValueError, IndexError):
            return None


CONNECTORS: dict[str, Connector] = {c.source: c for c in (CarbonMapper(), EmitPlumes(), OpenAQ(), CPCB(), Ecostress())}


def status() -> list[dict]:
    init_ground_truth_schema()
    conn = connect()
    out = []
    for src, c in CONNECTORS.items():
        stats = one(conn, """SELECT COUNT(*) n, MIN(observed_at) a, MAX(observed_at) b, COUNT(DISTINCT ROUND(lat,2)||':'||ROUND(lon,2)) locs,
                                    MIN(lat) s, MAX(lat) nn, MIN(lon) w, MAX(lon) e FROM ground_truth_observation WHERE source=?""", (src,))
        last = one(conn, "SELECT * FROM ground_truth_run WHERE source=? ORDER BY id DESC LIMIT 1", (src,))
        ok = one(conn, "SELECT * FROM ground_truth_run WHERE source=? AND status='COMPLETED' ORDER BY id DESC LIMIT 1", (src,))
        out.append({"source": src, "kind": c.kind, "description": c.description, "licence": c.licence,
                    "credential": None if not c.credential_env else {"env": c.credential_env, "configured": bool(c.credential())},
                    "records": stats["n"], "time_coverage": [stats["a"], stats["b"]], "distinct_locations": stats["locs"],
                    "bbox": [stats["w"], stats["s"], stats["e"], stats["nn"]] if stats["n"] else None, "last_run": last, "last_successful_run": ok})
    conn.close()
    return out


def plumes_near(lat: float, lon: float, start: str, end: str, km: float = 20) -> list[dict]:
    """Stored Carbon Mapper / EMIT plume records within km and the time window (for verification)."""
    init_ground_truth_schema()
    d = km / 111.0
    conn = connect()
    rs = rows(conn, """SELECT source, source_id, lat, lon, observed_at, value, unit FROM ground_truth_observation
                       WHERE kind='independent_remote_measurement' AND pollutant='CH4' AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
                       AND observed_at BETWEEN ? AND ?""", (lat - d, lat + d, lon - d * 1.2, lon + d * 1.2, start, end))
    conn.close()
    return rs


def stations_near(pollutant: str, lat: float, lon: float, start: str, end: str, km: float = 20) -> dict:
    """Surface-monitor readings near a point in a window, each compared with ALL Indian stations reporting the same gas
    and unit in that window (unit labels upstream are not always reliable, so only like-for-like ratios are used)."""
    import math
    init_ground_truth_schema()
    conn = connect()
    allr = rows(conn, """SELECT lat, lon, value, unit, observed_at, quality FROM ground_truth_observation
                         WHERE kind='surface_monitor' AND pollutant=? AND observed_at BETWEEN ? AND ?""", (pollutant, start, end))
    conn.close()
    if not allr:
        return {"available": False, "reason": "no surface-monitor readings stored for this window"}
    by_unit: dict[str, list[float]] = {}
    for r in allr:
        by_unit.setdefault(r["unit"] or "?", []).append(r["value"])
    med = {u: sorted(v)[len(v) // 2] for u, v in by_unit.items()}

    def km_(a, b, c, d):
        p1, p2 = math.radians(a), math.radians(c)
        h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(d - b) / 2) ** 2
        return 6371 * 2 * math.asin(math.sqrt(h))
    near = {}
    for r in allr:
        d = km_(lat, lon, r["lat"], r["lon"])
        if d <= km:
            k = (r["quality"], r["unit"])
            near.setdefault(k, {"station": r["quality"], "unit": r["unit"], "distance_km": round(d, 1), "values": []})["values"].append(r["value"])
    stations = []
    for s in near.values():
        mean = sum(s["values"]) / len(s["values"])
        ratio = mean / med[s["unit"]] if med.get(s["unit"]) else None
        stations.append({**{k: s[k] for k in ("station", "unit", "distance_km")}, "readings": len(s["values"]), "mean": round(mean, 3),
                         "india_median_same_unit": med.get(s["unit"]), "ratio_to_india_median": round(ratio, 2) if ratio else None})
    return {"available": True, "stations": sorted(stations, key=lambda x: x["distance_km"]), "window": [start, end],
            "india_readings": len(allr), "units": med}
