"""Scheduled live investigations ("watches").

A watch re-runs one live investigation (pollutant + area) at a fixed interval through the normal job runner
(live_jobs.start_job), so every run uses the same pipeline, deduplication, cache and storage as a manual run and
is tagged origin='scheduled'. Nothing is ever deleted by the scheduler; a failing provider just records the error.

Sentinel-5P passes once a day, so intervals shorter than 6 hours are refused: they could not return newer data.
The scheduler thread starts with the API unless GASGUARD_SCHEDULER=0; in test mode it is off unless GASGUARD_SCHEDULER=1.
"""
from __future__ import annotations

import json
import os
import threading
import time
from datetime import datetime, timedelta, timezone

from .db import connect, one, rows

MIN_INTERVAL_H = 6
TICK_S = 60
SCHEMA = """
CREATE TABLE IF NOT EXISTS live_watch (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pollutant TEXT NOT NULL,
    location_json TEXT NOT NULL,
    label TEXT NOT NULL,
    interval_hours REAL NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    next_run_at TEXT NOT NULL,
    last_run_at TEXT,
    last_job_id TEXT,
    last_result_id TEXT,
    last_status TEXT,
    last_error TEXT,
    runs INTEGER NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0
);
"""
_started = False
_lock = threading.Lock()


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def _iso(d: datetime) -> str:
    return d.isoformat().replace("+00:00", "Z")


def init_scheduler_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    cols = {r["name"] for r in rows(conn, "PRAGMA table_info(live_watch)")}
    for col, kind in (("last_observation_time", "TEXT"), ("last_run_new_data", "INTEGER"), ("runs_without_new_data", "INTEGER NOT NULL DEFAULT 0")):
        if col not in cols:  # additive migration
            conn.execute(f"ALTER TABLE live_watch ADD COLUMN {col} {kind}")
    conn.commit()
    conn.close()


def _row(r: dict) -> dict:
    r = dict(r)
    r["location"] = json.loads(r.pop("location_json"))
    r["enabled"] = bool(r["enabled"])
    if r.get("last_run_new_data") is not None:
        r["last_run_new_data"] = bool(r["last_run_new_data"])
    return r


def list_watches() -> list[dict]:
    conn = connect()
    out = [_row(r) for r in rows(conn, "SELECT * FROM live_watch ORDER BY id")]
    conn.close()
    return out


def create_watch(pollutant: str, location: dict, label: str, interval_hours: float = 24) -> dict:
    from .live_pipeline import resolve_location
    from .pollutants import POLLUTANTS
    code = (pollutant or "CH4").upper()
    if code not in POLLUTANTS:
        raise ValueError(f"Unknown pollutant {pollutant!r}.")
    if not (MIN_INTERVAL_H <= float(interval_hours) <= 24 * 30):
        raise ValueError(f"interval_hours must be between {MIN_INTERVAL_H} and 720 (Sentinel-5P passes once a day).")
    resolve_location(location)  # validates the area exactly like a manual run
    label = (label or "").strip()[:120] or "Scheduled area"
    conn = connect()
    dup = one(conn, "SELECT id FROM live_watch WHERE pollutant=? AND location_json=? AND enabled=1", (code, json.dumps(location, sort_keys=True)))
    if dup:
        conn.close()
        raise ValueError(f"An enabled watch for this pollutant and area already exists (#{dup['id']}).")
    now = _now()
    cur = conn.execute("""INSERT INTO live_watch (pollutant, location_json, label, interval_hours, enabled, created_at, next_run_at)
                          VALUES (?,?,?,?,1,?,?)""", (code, json.dumps(location, sort_keys=True), label, float(interval_hours), _iso(now), _iso(now)))
    conn.commit()
    wid = cur.lastrowid
    conn.close()
    return get_watch(wid)


def get_watch(wid: int) -> dict | None:
    conn = connect()
    r = one(conn, "SELECT * FROM live_watch WHERE id=?", (wid,))
    conn.close()
    return _row(r) if r else None


def update_watch(wid: int, enabled: bool | None = None, interval_hours: float | None = None) -> dict:
    w = get_watch(wid)
    if not w:
        raise KeyError(wid)
    sets, args = [], []
    if enabled is not None:
        sets.append("enabled=?")
        args.append(1 if enabled else 0)
    if interval_hours is not None:
        if not (MIN_INTERVAL_H <= float(interval_hours) <= 24 * 30):
            raise ValueError(f"interval_hours must be between {MIN_INTERVAL_H} and 720.")
        sets.append("interval_hours=?")
        args.append(float(interval_hours))
    if sets:
        conn = connect()
        conn.execute(f"UPDATE live_watch SET {', '.join(sets)} WHERE id=?", (*args, wid))
        conn.commit()
        conn.close()
    return get_watch(wid)


def delete_watch(wid: int) -> bool:
    """Removes the schedule definition only; investigations it produced are kept."""
    conn = connect()
    n = conn.execute("DELETE FROM live_watch WHERE id=?", (wid,)).rowcount
    conn.commit()
    conn.close()
    return bool(n)


def run_due(now: datetime | None = None) -> list[dict]:
    """Start a job for every enabled watch whose next_run_at has passed. Returns what was started."""
    from .live_jobs import get_job, start_job
    from .workspace import request_origin
    now = now or _now()
    started = []
    conn = connect()
    due = rows(conn, "SELECT * FROM live_watch WHERE enabled=1 AND next_run_at <= ?", (_iso(now),))
    # record the outcome of earlier runs (job finished since the last tick)
    pending = rows(conn, "SELECT id, last_job_id FROM live_watch WHERE last_job_id IS NOT NULL AND (last_status IS NULL OR last_status='running')")
    for p in pending:
        job = get_job(p["last_job_id"])
        if job is None:
            conn.execute("UPDATE live_watch SET last_status='lost', last_error='job not found (API restarted?)', failures=failures+1 WHERE id=?", (p["id"],))
        elif job["status"] != "running":
            ok = job["status"] == "completed"
            conn.execute("UPDATE live_watch SET last_status=?, last_result_id=?, last_error=?, failures=failures+? WHERE id=?",
                         (job["status"], job.get("result_id"), job.get("error"), 0 if ok else 1, p["id"]))
            if ok and job.get("result_id"):
                _record_observation(conn, p["id"], job["result_id"])
            elif ok and job.get("result_status") == "NO_NEW_ACQUISITION":  # same overpass as last time: nothing stored
                conn.execute("""UPDATE live_watch SET last_status='no new acquisition', last_run_new_data=0,
                                runs_without_new_data=runs_without_new_data+1 WHERE id=?""", (p["id"],))
    conn.commit()
    for w in due:
        token = request_origin.set("scheduled")
        try:
            job = start_job({"location": json.loads(w["location_json"]), "pollutant": w["pollutant"],
                             "dedupe_previous_observation_time": w.get("last_observation_time")})
            err = None
        except Exception as exc:  # noqa: BLE001 - a bad watch must not stop the others
            job, err = None, str(exc)[:300]
        finally:
            request_origin.reset(token)
        nxt = now + timedelta(hours=float(w["interval_hours"]))
        conn.execute("""UPDATE live_watch SET last_run_at=?, next_run_at=?, last_job_id=?, last_status=?, last_error=?, runs=runs+1,
                        failures=failures+? WHERE id=?""",
                     (_iso(now), _iso(nxt), job["job_id"] if job else None, "running" if job else "failed", err, 0 if job else 1, w["id"]))
        started.append({"watch_id": w["id"], "job_id": job["job_id"] if job else None, "error": err})
    conn.commit()
    conn.close()
    return started


def _record_observation(conn, wid: int, result_id: str) -> None:
    """Note whether this run saw a newer satellite overpass than the previous run of the same watch.

    A scheduled run never creates observations: it stores what the provider returned. When the newest overpass is the
    same as last time the run is recorded as 'no new data' (the investigation itself keeps its true observation time).
    """
    from .live_pipeline import get_live
    try:
        res = get_live(result_id) or {}
    except Exception:  # noqa: BLE001
        return
    obs = res.get("observation_time")
    prev = one(conn, "SELECT last_observation_time FROM live_watch WHERE id=?", (wid,))
    prev_obs = prev["last_observation_time"] if prev else None
    new = bool(obs) and (prev_obs is None or obs > prev_obs)
    conn.execute("""UPDATE live_watch SET last_observation_time=COALESCE(?, last_observation_time), last_run_new_data=?,
                    runs_without_new_data=runs_without_new_data+? WHERE id=?""", (obs, 1 if new else 0, 0 if new else 1, wid))


def _loop() -> None:
    while True:
        try:
            run_due()
        except Exception:  # noqa: BLE001 - keep the scheduler alive; errors are recorded per watch
            pass
        time.sleep(TICK_S)


def scheduler_enabled() -> bool:
    flag = os.environ.get("GASGUARD_SCHEDULER")
    if flag is not None:
        return flag == "1"
    return os.environ.get("GASGUARD_TEST_MODE") != "1"


def start_scheduler() -> bool:
    global _started
    with _lock:
        if _started or not scheduler_enabled():
            return _started
        threading.Thread(target=_loop, daemon=True, name="gasguard-scheduler").start()
        _started = True
    return True


def status() -> dict:
    return {"running": _started, "enabled_by_config": scheduler_enabled(), "tick_seconds": TICK_S, "min_interval_hours": MIN_INTERVAL_H,
            "note": "Each run is a normal live investigation (same pipeline, cache and storage), tagged origin=scheduled."}
