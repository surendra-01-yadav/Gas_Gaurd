"""Live investigation jobs survive an API restart as an honest 'interrupted' state (2026-11-27).

The pipeline is replaced by a stub that blocks inside a stage, so no satellite request is made. The "restart" is
simulated exactly as a new process sees it: the in-memory job table is empty and recover_interrupted_jobs() runs.
Only the job rows created by this test are removed afterwards.
"""
import threading

from app import live_jobs
from app.db import connect


def _cleanup(*ids):
    conn = connect()
    conn.executemany("DELETE FROM live_job WHERE job_id = ?", [(i,) for i in ids if i])
    conn.commit()
    conn.close()


def test_running_job_is_interrupted_after_restart_and_can_be_retried(client, monkeypatch):
    live_jobs.init_live_job_schema()
    release = threading.Event()
    entered = threading.Event()

    def stub(payload, progress, cancelled):
        progress(0, "done", "stub acquisition")
        progress(1, "running", "stub coverage check")
        entered.set()
        release.wait(10)
        raise live_jobs.InvestigationCancelled("stub released")

    monkeypatch.setattr(live_jobs, "run_live_investigation", stub)
    payload = {"location": {"kind": "state", "state": "Gujarat"}, "pollutant": "CH4", "qa_persistence_test": True}
    job = live_jobs.start_job(payload)
    jid = job["job_id"]
    new_id = None
    try:
        assert entered.wait(5)
        # persisted while running, with the real stage state
        row = live_jobs._from_db(jid)
        assert row["status"] == "running"
        assert row["stages"][0]["state"] == "done" and row["stages"][1]["state"] == "running"

        # --- simulated restart: the new process has no in-memory jobs; start-up recovery runs ---
        with live_jobs._lock:
            mem = live_jobs._jobs.pop(jid)
        n = live_jobs.recover_interrupted_jobs()
        assert n >= 1
        r = client.get(f"/api/live/jobs/{jid}")
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["status"] == "interrupted"
        assert body["result_id"] is None  # never a result, never 'completed'
        assert "No result was stored" in body["error"] and live_jobs.STAGES[1] in body["error"]
        assert body["stages"][0]["state"] == "done" and body["stages"][1]["state"] == "interrupted"

        # a running/completed job cannot be "retried"; an interrupted one re-runs the stored request as a new job
        r = client.post(f"/api/live/jobs/{jid}/retry")
        assert r.status_code == 200, r.text
        new = r.json()
        new_id = new["job_id"]
        assert new_id != jid and new["retry_of"] == jid and new["status"] == "running"
        assert client.post(f"/api/live/jobs/{new_id}/retry").status_code == 409
        assert client.post("/api/live/jobs/JOB-doesnotexist/retry").status_code == 404
    finally:
        release.set()
        mem_thread = [t for t in threading.enumerate() if t.name in {jid, new_id}]
        for t in mem_thread:
            t.join(5)
        _cleanup(jid, new_id)


def test_finished_job_is_readable_after_restart(monkeypatch):
    live_jobs.init_live_job_schema()

    def stub(payload, progress, cancelled):
        progress(0, "done", "stub")
        return {"id": "LIVE-STUB-NOT-STORED", "status": "INSUFFICIENT_EVIDENCE", "message": "stub"}

    monkeypatch.setattr(live_jobs, "run_live_investigation", stub)
    job = live_jobs.start_job({"location": {"kind": "state", "state": "Kerala"}, "qa_persistence_test": 2})
    jid = job["job_id"]
    try:
        for t in [t for t in threading.enumerate() if t.name == jid]:
            t.join(5)
        with live_jobs._lock:
            live_jobs._jobs.pop(jid, None)
        live_jobs.recover_interrupted_jobs()  # must not touch finished jobs
        got = live_jobs.get_job(jid)
        assert got["status"] == "completed" and got["result_status"] == "INSUFFICIENT_EVIDENCE"
        assert got["persisted"] is True
    finally:
        _cleanup(jid)
