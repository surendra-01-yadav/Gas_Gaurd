"""Districts, scheduled live investigations, multi-year scoring rules, validation statistics, pollutant PDFs, compression."""
import numpy as np
import pandas as pd


# ---------------------------------------------------------------- geography
def test_districts_and_coverage(client):
    cov = client.get("/api/geo/coverage").json()
    assert cov["cities"] >= 7000 and cov["districts"] >= 700 and cov["population_threshold"] == 1000
    assert "smaller villages are not included" in cov["note"]
    d = client.get("/api/geo/districts", params={"state": "Gujarat"}).json()
    names = [x["name"] for x in d["districts"]]
    assert len(names) >= 25 and names == sorted(names)
    total = client.get("/api/geo/cities", params={"state": "Gujarat"}).json()["count"]
    assert sum(x["towns"] for x in d["districts"]) + d["towns_without_district"] == total
    one = d["districts"][0]
    sub = client.get("/api/geo/cities", params={"state": "Gujarat", "district": one["name"]}).json()
    assert sub["count"] == one["towns"] and all(c["district"] == one["name"] for c in sub["cities"])


# ---------------------------------------------------------------- scheduler
def test_watch_validation_and_lifecycle(client):
    loc = {"kind": "state", "state": "Goa"}
    assert client.post("/api/live/watches", json={"pollutant": "NO2", "location": loc, "interval_hours": 1}).status_code == 400  # < 6 h
    assert client.post("/api/live/watches", json={"pollutant": "XYZ", "location": loc}).status_code == 400
    assert client.post("/api/live/watches", json={"pollutant": "NO2", "location": {"kind": "state", "state": "Atlantis"}}).status_code == 400
    w = client.post("/api/live/watches", json={"pollutant": "NO2", "location": loc, "label": "Goa (test)", "interval_hours": 24}).json()
    try:
        assert w["enabled"] and w["interval_hours"] == 24 and w["runs"] == 0
        assert client.post("/api/live/watches", json={"pollutant": "NO2", "location": loc}).status_code == 400  # duplicate
        paused = client.patch(f"/api/live/watches/{w['id']}", json={"enabled": False}).json()
        assert paused["enabled"] is False
        assert client.patch(f"/api/live/watches/{w['id']}", json={"interval_hours": 2}).status_code == 400
        # a paused watch is never started
        started = client.post("/api/live/watches/run-due").json()["started"]
        assert all(s["watch_id"] != w["id"] for s in started)
    finally:
        r = client.delete(f"/api/live/watches/{w['id']}").json()
        assert r["investigations_kept"] is True
    assert client.delete(f"/api/live/watches/{w['id']}").status_code == 404


def test_run_due_starts_and_reschedules(monkeypatch):
    from datetime import datetime, timedelta, timezone

    from app import live_jobs, scheduler
    calls = []
    monkeypatch.setattr(live_jobs, "start_job", lambda payload: calls.append(payload) or {"job_id": "JOB-test", "status": "running"})
    monkeypatch.setattr(live_jobs, "get_job", lambda jid: {"status": "completed", "result_id": "LIVE-test"})
    w = scheduler.create_watch("SO2", {"kind": "state", "state": "Odisha"}, "Odisha SO2 (test)", 12)
    try:
        now = datetime.now(timezone.utc) + timedelta(seconds=5)
        started = scheduler.run_due(now)
        mine = [s for s in started if s["watch_id"] == w["id"]]
        assert mine and mine[0]["job_id"] == "JOB-test"
        assert calls[-1]["pollutant"] == "SO2"
        after = scheduler.get_watch(w["id"])
        assert after["runs"] == 1 and after["next_run_at"] > after["last_run_at"]
        assert not [s for s in scheduler.run_due(now) if s["watch_id"] == w["id"]]  # not due again until next_run_at
        assert scheduler.get_watch(w["id"])["last_status"] == "completed"  # outcome recorded on the next tick
    finally:
        scheduler.delete_watch(w["id"])


# ---------------------------------------------------------------- multi-year scoring rules
def _toy(n_years: int):
    rng = np.random.default_rng(1)
    cells = [(20 + i * 0.25, 75 + j * 0.25) for i in range(5) for j in range(5)]
    hist = pd.DataFrame([{"grid_cell": f"{a}:{b}", "lat": a, "lon": b, "period": f"{2019 + y}-{m:02d}", "month": m, "value": 50 + 5 * np.sin(m) + rng.normal(0, 2)}
                         for a, b in cells for y in range(n_years) for m in range(1, 13)])
    from app.pollutants import baselines
    return hist, baselines("NO2", df=hist)


def test_min_baseline_years_blocks_flags():
    from app.pollutants import score
    hist, base = _toy(2)
    new = hist[hist["period"] == "2019-03"].copy()
    new["period"] = "2026-03"
    new.loc[new.index[12], "value"] += 80
    sc = score(new, base, {}, z_thr=3.0, min_n=3)
    assert not sc["flagged"].any() and set(sc["baseline_confidence"]) == {"insufficient"}
    sc2 = score(new, base, {}, z_thr=3.0, min_n=1)
    assert sc2["flagged"].sum() == 1


def test_calibrated_threshold_and_severity_bands():
    from app.pollutants import score
    hist, base = _toy(5)
    new = hist[hist["period"] == "2019-03"].copy()
    new["period"] = "2026-03"
    new.loc[new.index[12], "value"] += 25
    z = float(score(new, base, {}, z_thr=3.0, min_n=3)["seasonal_z"].max())
    assert z > 4
    assert score(new, base, {}, z_thr=z + 0.1, min_n=3)["flagged"].sum() == 0  # a higher calibrated threshold suppresses it
    sc = score(new, base, {}, z_thr=z - 3.2, min_n=3)
    assert sc.loc[sc["flagged"], "severity"].tolist() == ["critical"]  # bands are relative to the threshold


# ---------------------------------------------------------------- validation statistics
def test_mantel_haenszel_odds_ratio():
    from app.validation import _enrichment, _mh_odds_ratio
    flag = np.array([True] * 20 + [False] * 80)
    expo = np.array([True] * 15 + [False] * 5 + [True] * 20 + [False] * 60)
    strata = np.array(["A"] * 100)
    assert abs(_mh_odds_ratio(flag, expo, strata) - (15 * 60) / (5 * 20)) < 1e-9
    df = pd.DataFrame({"flagged": flag, "period": strata, "grid_cell": [f"c{i}" for i in range(100)]})
    e = _enrichment(df, "flagged", expo, n_boot=200)
    assert e["odds_ratio_mh"] == 9.0 and e["ci95"][0] > 1


def test_validation_endpoint_shape(client):
    v = client.get("/api/pollutants/NO2/validation").json()
    assert v["pollutant"] == "NO2" and "status" in v
    for c in v.get("checks", []):
        assert c["independence"] and c["verdict"] and c["caveat"]
        assert "accuracy" not in c["verdict"].lower()
    assert client.post("/api/pollutants/CH4/validate").status_code == 400  # methane uses the reference benchmark


# ---------------------------------------------------------------- reports + transport
def test_pdf_for_non_methane_result(client):
    items = client.get("/api/live/investigations", params={"limit": 200}).json()["investigations"]
    target = next((i for i in items if i.get("pollutant") not in (None, "CH4") and i["status"] in ("ENHANCEMENT_DETECTED", "NO_ENHANCEMENT_DETECTED")), None)
    assert target, "needs a stored non-methane live investigation"
    r = client.get(f"/api/live/investigations/{target['id']}/report", params={"regenerate": True})
    assert r.status_code == 200 and r.headers["content-type"] == "application/pdf" and r.content[:4] == b"%PDF"


def test_layer_responses_are_compressed(client):
    r = client.get("/api/layers/pollutant_NO2", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200 and r.headers.get("content-encoding") == "gzip"


def test_pollutant_registry_reports_new_fields(client):
    for p in client.get("/api/pollutants").json()["pollutants"]:
        for k in ("historical_period", "temporal_resolution", "detection_method", "validation_status", "latest_live_observation"):
            assert k in p, (p["code"], k)


def test_no_variability_estimate_means_no_flag():
    from app.pollutants import score
    rows_ = [{"grid_cell": f"c{i}", "lat": 20 + i * 0.25, "lon": 75.0, "period": "2024-03", "month": 3, "value": 50.0 + i} for i in range(6)]
    hist = pd.DataFrame(rows_)
    from app.pollutants import baselines
    base = baselines("NO2", df=hist)  # one month per cell -> no cell has the 6 months a spread needs
    new = hist.copy()
    new["period"] = "2025-03"
    new.loc[3, "value"] += 100
    sc = score(new, base, {}, z_thr=3.0, min_n=1)
    assert not sc["flagged"].any()


def test_scheduler_recovery_errors_and_stale_data(monkeypatch):
    from datetime import datetime, timedelta, timezone

    from app import live_jobs, live_pipeline, scheduler
    w = scheduler.create_watch("CO", {"kind": "state", "state": "Punjab"}, "Punjab CO (test)", 6)
    try:
        now = datetime.now(timezone.utc) + timedelta(seconds=5)
        # 1) dispatch error is recorded, not raised, and the watch is rescheduled
        monkeypatch.setattr(live_jobs, "start_job", lambda payload: (_ for _ in ()).throw(RuntimeError("provider down")))
        scheduler.run_due(now)
        g = scheduler.get_watch(w["id"])
        assert g["last_status"] == "failed" and "provider down" in g["last_error"] and g["failures"] == 1 and g["next_run_at"] > g["last_run_at"]
        # 2) a job that vanished (API restart) is marked lost on the next tick
        monkeypatch.setattr(live_jobs, "start_job", lambda payload: {"job_id": "JOB-gone", "status": "running"})
        monkeypatch.setattr(live_jobs, "get_job", lambda jid: None)
        scheduler.run_due(now + timedelta(hours=7))
        scheduler.run_due(now + timedelta(hours=7, minutes=1))
        assert scheduler.get_watch(w["id"])["last_status"] == "lost"
        # 3) two completed runs that saw the same newest overpass: the second is recorded as "no new data"
        obs = {"LIVE-a": "2026-11-13T08:29:29Z", "LIVE-b": "2026-11-13T08:29:29Z"}
        ids = iter(["LIVE-a", "LIVE-b"])
        monkeypatch.setattr(live_jobs, "start_job", lambda payload: {"job_id": "JOB-x", "status": "running"})
        current = {}
        monkeypatch.setattr(live_jobs, "get_job", lambda jid: {"status": "completed", "result_id": current["id"]})
        monkeypatch.setattr(live_pipeline, "get_live", lambda rid: {"observation_time": obs[rid]})
        for k, hours in ((0, 14), (1, 21)):
            current["id"] = next(ids)
            scheduler.run_due(now + timedelta(hours=hours))          # starts the run
            scheduler.run_due(now + timedelta(hours=hours, minutes=1))  # records its outcome
            g = scheduler.get_watch(w["id"])
            assert g["last_status"] == "completed" and g["last_observation_time"] == "2026-11-13T08:29:29Z"
            assert g["last_run_new_data"] is (k == 0)
        assert scheduler.get_watch(w["id"])["runs_without_new_data"] == 1
        # 4) definitions persist in the database (read back through a fresh query)
        assert any(x["id"] == w["id"] and x["pollutant"] == "CO" for x in scheduler.list_watches())
    finally:
        scheduler.delete_watch(w["id"])
