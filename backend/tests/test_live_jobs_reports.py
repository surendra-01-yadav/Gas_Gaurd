"""Real-progress jobs, live PDF reports, severity bands and boundaries (Pipeline B)."""
from __future__ import annotations

import time


def _wait(client, job_id, timeout=240):
    end = time.time() + timeout
    states = []
    while time.time() < end:
        job = client.get(f"/api/live/jobs/{job_id}").json()
        sig = [s["state"] for s in job["stages"]]
        if not states or states[-1] != sig:
            states.append(sig)
        if job["status"] != "running":
            return job, states
        time.sleep(0.5)
    raise AssertionError("job did not finish")


def test_job_reports_real_stage_progress_and_dedupes(client, fingerprint_before):
    payload = {"location": {"kind": "state", "state": "West Bengal"}, "refresh": True}
    first = client.post("/api/live/jobs", json=payload).json()
    again = client.post("/api/live/jobs", json=payload).json()
    assert again["job_id"] == first["job_id"] and again["deduplicated"] is True
    job, states = _wait(client, first["job_id"])
    assert job["status"] == "completed", job
    assert [s["name"] for s in job["stages"]] == [
        "Acquiring satellite observations", "Validating geographical coverage", "Preprocessing atmospheric data",
        "Running ML inference", "Validating supporting evidence", "Preparing geographical results"]
    # progress was observed advancing, not jumping straight to done
    assert len(states) >= 3 and states[0][0] in {"running", "done"}
    assert all(s["finished_at"] for s in job["stages"] if s["state"] == "done")
    r = client.get(f"/api/live/investigations/{job['result_id']}").json()
    assert r["status"] in {"ENHANCEMENT_DETECTED", "NO_ENHANCEMENT_DETECTED"}
    # acquisition and processing are separate, ordered timestamps
    assert r["acquisition_time"] and r["processing_time"]
    assert r["acquisition_time"] <= r["processing_time"] <= r["retrieval_at"]


def test_job_cancel_and_validation(client):
    bad = client.post("/api/live/jobs", json={"location": {"kind": "state", "state": "Atlantis"}})
    assert bad.status_code == 400
    j = client.post("/api/live/jobs", json={"location": {"kind": "point", "lat": 21.2, "lon": 72.8, "radius_km": 25}, "refresh": True}).json()
    client.post(f"/api/live/jobs/{j['job_id']}/cancel")
    job, _ = _wait(client, j["job_id"])
    assert job["status"] in {"cancelled", "completed"}  # completes only if it finished before the next stage boundary
    if job["status"] == "cancelled":
        assert job["result_id"] is None
    assert client.get("/api/live/jobs/JOB-none").status_code == 404


def test_blocked_provider_job_reports_failed_stage(client, monkeypatch):
    monkeypatch.setenv("GASGUARD_BLOCK_PROVIDERS", "s5p_tropomi")
    j = client.post("/api/live/jobs", json={"location": {"kind": "state", "state": "Delhi"}}).json()
    job, _ = _wait(client, j["job_id"], 60)
    assert job["status"] == "completed"
    assert job["stages"][0]["state"] == "failed"
    assert all(s["state"] == "skipped" for s in job["stages"][1:])
    assert client.get(f"/api/live/investigations/{job['result_id']}").json()["status"] == "LIVE_DATA_UNAVAILABLE"


def test_severity_bands():
    from app.live_pipeline import severity_for_percentile

    assert [severity_for_percentile(p) for p in (0.2, 0.9, 3, 7)] == ["critical", "high", "moderate", "low"]


def test_live_pdf_report(client):
    from app.live_pipeline import list_live

    inv = next(i for i in list_live(100) if i["status"] == "ENHANCEMENT_DETECTED")
    r = client.get(f"/api/live/investigations/{inv['id']}/report", params={"regenerate": True})
    assert r.status_code == 200 and r.headers["content-type"] == "application/pdf"
    assert r.content[:5] == b"%PDF-" and len(r.content) > 5000
    import fitz  # PyMuPDF (already a dependency)

    text = "".join(page.get_text() for page in fitz.open(stream=r.content, filetype="pdf"))
    for needle in ("LIVE INVESTIGATION", inv["id"], "Satellite L2 processing date", "Observation acquisition",
                   "Scientific limitations", "Geographical representation", "Primary model", "Supplementary model"):
        assert needle in text, needle
    stored = client.get(f"/api/live/investigations/{inv['id']}").json()
    if (stored.get("model") or {}).get("kind") == "supervised":
        # supervised primary: class + calibrated probability per finding; Isolation Forest reported as supplementary
        for needle in ("Model output class", "a model pattern, not", "Model plume score (experimental)", "not a leak", "Supplementary anomaly score"):
            assert needle in text, needle
        if not stored["model"].get("meets_promotion_criteria"):
            assert "EXPERIMENTAL" in text
    else:
        assert "Model anomaly score" in text or "Supplementary anomaly score" in text
    assert "HISTORICAL INVESTIGATION" not in text
    assert any(x["investigation_id"] == inv["id"] for x in client.get("/api/live/reports").json()["reports"])


def test_geocode_returns_city_boundary(client):
    places = client.get("/api/live/geocode", params={"q": "Ahmedabad"}).json()["places"]
    assert any(p.get("boundary") and p["boundary"]["type"] in {"Polygon", "MultiPolygon"} for p in places)
    boundary = next(p["boundary"] for p in places if p.get("boundary"))
    r = client.post("/api/live/investigations", json={"location": {"kind": "polygon", "geojson": boundary, "label": "Ahmedabad (OSM)"}}).json()
    assert r["location"]["kind"] == "polygon" and r["location"]["state"] == "Gujarat"
    assert r["status"] in {"ENHANCEMENT_DETECTED", "NO_ENHANCEMENT_DETECTED", "INSUFFICIENT_EVIDENCE"}
