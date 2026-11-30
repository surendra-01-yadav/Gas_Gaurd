"""Background runner for live investigations with real stage progress.

The frontend polls ``GET /api/live/jobs/{id}`` (every ~1.5 s while running).
Each stage state is set by the pipeline itself as the corresponding backend
work starts and finishes; nothing here is a timed animation.

Persistence (2026-11-27): every job is written through to the ``live_job``
table (request, status, per-stage state, result id, error). A job that was
running when the API process stopped can never finish: at the next start-up it
is recorded as ``interrupted`` with the stage it had reached — never as a
success, and no partial result is stored or shown. ``retry_job`` re-runs the
stored request from the beginning (newest available data), as a new job linked
to the interrupted one. Nothing is re-run automatically.
"""
from __future__ import annotations

import hashlib
import json
import contextvars
import threading
import time
import uuid
from typing import Any

from .db import connect
from .live_pipeline import STAGES, InvestigationCancelled, run_live_investigation
from .live_providers import iso, utc_now

JOB_TIMEOUT_S = 300
_jobs: dict[str, dict[str, Any]] = {}
_lock = threading.Lock()

_PUBLIC_COLS = ("job_id", "status", "created_at", "finished_at", "result_id", "result_status", "message", "error", "retry_of", "stages")


def init_live_job_schema() -> None:
    conn = connect()
    conn.execute(
        """CREATE TABLE IF NOT EXISTS live_job (
            job_id TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            status TEXT NOT NULL,
            stages TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            finished_at TEXT,
            result_id TEXT,
            result_status TEXT,
            message TEXT,
            error TEXT,
            retry_of TEXT
        )"""
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_live_job_status ON live_job(status)")
    conn.commit()
    conn.close()


def recover_interrupted_jobs() -> int:
    """At start-up: jobs still 'running' belong to a stopped process -> 'interrupted' (never silently successful)."""
    init_live_job_schema()
    conn = connect()
    n = 0
    for row in conn.execute("SELECT job_id, stages FROM live_job WHERE status = 'running'").fetchall():
        stages = json.loads(row["stages"])
        reached = next((s["name"] for s in stages if s["state"] == "running"), None) or next(
            (s["name"] for s in reversed(stages) if s["state"] in {"done", "no_data"}), "before the first stage")
        for s in stages:
            if s["state"] in {"pending", "running"}:
                s["state"] = "interrupted"
        now = iso(utc_now())
        conn.execute(
            "UPDATE live_job SET status='interrupted', stages=?, updated_at=?, finished_at=?, error=? WHERE job_id=?",
            (json.dumps(stages), now, now,
             f"The API stopped while this investigation was running (stage reached: {reached}). No result was stored. "
             "Retry runs it again from the beginning with the newest available data.", row["job_id"]),
        )
        n += 1
    conn.commit()
    conn.close()
    return n


def _persist(job: dict) -> None:
    """Write-through of one job (called with _lock held; a short own connection, WAL keeps readers unblocked)."""
    try:
        conn = connect()
        conn.execute(
            """INSERT INTO live_job (job_id, payload, status, stages, created_at, updated_at, finished_at, result_id,
                                     result_status, message, error, retry_of)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(job_id) DO UPDATE SET status=excluded.status, stages=excluded.stages,
                 updated_at=excluded.updated_at, finished_at=excluded.finished_at, result_id=excluded.result_id,
                 result_status=excluded.result_status, message=excluded.message, error=excluded.error""",
            (job["job_id"], json.dumps(job["_payload"], default=str), job["status"], json.dumps(job["stages"]),
             job["created_at"], iso(utc_now()), job.get("finished_at"), job.get("result_id"), job.get("result_status"),
             job.get("message"), job.get("error"), job.get("retry_of")),
        )
        conn.commit()
        conn.close()
    except Exception:  # noqa: BLE001  (progress persistence must never break the investigation itself)
        pass


def _key(payload: dict) -> str:
    return hashlib.sha256(json.dumps({"location": payload.get("location") or payload, "refresh": bool(payload.get("refresh")),
                                      "parent": payload.get("parent_id"),
                                      "pollutant": (payload.get("pollutant") or "CH4").upper()}, sort_keys=True, default=str).encode()).hexdigest()[:20]


def _public(job: dict) -> dict:
    out = {k: v for k, v in job.items() if not k.startswith("_")}
    if out["status"] == "running" and time.time() - job["_started"] > JOB_TIMEOUT_S:
        out["status"] = "timed_out"
        out["error"] = f"No result after {JOB_TIMEOUT_S} s; a provider is not responding. No result was stored."
    return out


def start_job(payload: dict, retry_of: str | None = None) -> dict:
    key = _key(payload)
    with _lock:
        for job in _jobs.values():  # duplicate request while one is running -> reuse it
            if job["_key"] == key and job["status"] == "running" and time.time() - job["_started"] < JOB_TIMEOUT_S:
                return {**_public(job), "deduplicated": True}
        job_id = f"JOB-{uuid.uuid4().hex[:10]}"
        job = {
            "job_id": job_id, "status": "running", "created_at": iso(utc_now()), "result_id": None, "error": None,
            "stages": [{"name": n, "state": "pending", "detail": "", "started_at": None, "finished_at": None} for n in STAGES],
            "retry_of": retry_of,
            "_key": key, "_started": time.time(), "_cancel": False, "_payload": payload,
        }
        _jobs[job_id] = job
        _persist(job)
        if len(_jobs) > 200:  # bounded memory (finished jobs stay readable from the database)
            for old in sorted(_jobs, key=lambda k: _jobs[k]["_started"])[:50]:
                if _jobs[old]["status"] != "running":
                    _jobs.pop(old, None)

    def progress(stage: int, state: str, detail: str = "") -> None:
        with _lock:
            st = job["stages"][stage]
            if state == "running" and st["state"] == "pending":
                st.update(state="running", started_at=iso(utc_now()), detail=detail or st["detail"])
            elif state != "running":
                for earlier in job["stages"][:stage]:  # a stage can complete in the same call as its predecessor
                    if earlier["state"] in {"pending", "running"}:
                        earlier.update(state="done", finished_at=iso(utc_now()))
                st.update(state=state, detail=detail, finished_at=iso(utc_now()), started_at=st["started_at"] or iso(utc_now()))
            _persist(job)

    def run() -> None:
        try:
            result = run_live_investigation(payload, progress=progress, cancelled=lambda: job["_cancel"])
            with _lock:
                job.update(status="completed", result_id=result["id"], result_status=result["status"], message=result.get("message"))
                for st in job["stages"]:
                    if st["state"] in {"pending", "running"}:
                        st["state"] = "skipped" if result["status"] in {"LIVE_DATA_UNAVAILABLE", "INSUFFICIENT_EVIDENCE"} else "done"
        except InvestigationCancelled as exc:
            with _lock:
                job.update(status="cancelled", error=str(exc))
        except ValueError as exc:
            with _lock:
                job.update(status="failed", error=str(exc))
        except Exception as exc:  # noqa: BLE001
            with _lock:
                job.update(status="failed", error=f"{type(exc).__name__}: {str(exc)[:300]}")
        finally:
            with _lock:
                job["finished_at"] = iso(utc_now())
                _persist(job)

    ctx = contextvars.copy_context()  # carries the request origin (QA tagging) into the worker
    threading.Thread(target=ctx.run, args=(run,), daemon=True, name=job_id).start()
    return _public(job)


def _from_db(job_id: str) -> dict | None:
    conn = connect()
    row = conn.execute("SELECT * FROM live_job WHERE job_id = ?", (job_id,)).fetchone()
    conn.close()
    if not row:
        return None
    out = {c: row[c] for c in _PUBLIC_COLS}
    out["stages"] = json.loads(out["stages"])
    out["persisted"] = True
    return out


def get_job(job_id: str) -> dict | None:
    with _lock:
        job = _jobs.get(job_id)
        if job:
            return _public(job)
    return _from_db(job_id)


def cancel_job(job_id: str) -> dict | None:
    with _lock:
        job = _jobs.get(job_id)
        if not job:
            return _from_db(job_id)
        if job["status"] == "running":
            job["_cancel"] = True
        return _public(job)


def retry_job(job_id: str) -> dict | None:
    """Re-run an interrupted / failed / timed-out job's stored request from the beginning (a new job)."""
    old = get_job(job_id)
    if not old:
        return None
    if old["status"] in {"running", "completed"}:
        raise ValueError(f"Job {job_id} is {old['status']}; only an interrupted, failed, cancelled or timed-out job can be retried.")
    conn = connect()
    row = conn.execute("SELECT payload FROM live_job WHERE job_id = ?", (job_id,)).fetchone()
    conn.close()
    if not row:
        with _lock:
            mem = _jobs.get(job_id)
            payload = mem["_payload"] if mem else None
    else:
        payload = json.loads(row["payload"])
    if payload is None:
        return None
    return start_job(payload, retry_of=job_id)
