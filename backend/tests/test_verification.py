"""Evidence-based verification, live-only views, freshness, acquisition dedupe, measured-thermal context, reports.

Synthetic findings are assessed in memory; nothing fake is written to the investigation tables.
"""
import json
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest


def _iso(d):
    return d.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _finding(passes=20, z=6.0, le=1.0, prior=None, base=50.0, dev=10.0, cloud=0, pollutant="NO2", ref="PF-01", lat=23.0, lon=72.5, base_years=5):
    now = datetime.now(timezone.utc)
    fp = [[lon - 0.125, lat - 0.125], [lon + 0.125, lat - 0.125], [lon + 0.125, lat + 0.125], [lon - 0.125, lat + 0.125], [lon - 0.125, lat - 0.125]]
    return {"ref": ref, "grid_cell": f"{lat:.2f}:{lon:.2f}", "lat": lat, "lon": lon, "footprint": fp, "pollutant": pollutant, "severity": "high",
            "baseline_years": base_years, "evidence_notes": [],
            "observation": {"n_overpass": passes, "latest_overpass_utc": _iso(now - timedelta(hours=10)),
                            "window_start": _iso(now - timedelta(days=30)), "window_end": _iso(now)},
            "measured": {"value": base + dev, "unit": "µmol/m²"},
            "baselines": {"seasonal_ppb": base, "seasonal_deviation_ppb": dev, "recent_prior_windows_mean_ppb": prior},
            "model": {"kind": "baseline", "name": "s5p_no2_baseline", "version": "v1.1.0", "score": z, "inputs": {"local_enhancement": le}},
            "wind": {"available": True, "speed_ms": 2.0, "direction_from_deg": 90, "cloud_cover_pct": cloud, "source": "test", "valid_time_utc": _iso(now)},
            "source": {"kind": "inferred_region"}, "nearby_plumes": [], "infrastructure": {"queried": False}}


def _result(findings, pollutant="NO2", extra_cells=()):
    now = datetime.now(timezone.utc)
    cells = [{"grid_cell": f["grid_cell"], "lat": f["lat"], "lon": f["lon"], "flagged": True, "footprint": f["footprint"]} for f in findings] + list(extra_cells)
    cells += [{"grid_cell": f"x{i}", "lat": 10.0 + i, "lon": 80.0, "flagged": False, "footprint": []} for i in range(20)]
    return {"id": "LIVE-TEST-ONLY", "pollutant": pollutant, "status": "ENHANCEMENT_DETECTED", "findings": findings, "cells": cells,
            "coverage": {"coverage_fraction": 1.0}, "observation_time": _iso(now - timedelta(hours=10)),
            "observation_window_start": _iso(now - timedelta(days=30)), "observation_window_end": _iso(now)}


@pytest.fixture
def no_db_history(monkeypatch):
    """No earlier stored detections and no FIRMS network call: each test controls the evidence."""
    from app import verification
    monkeypatch.setattr(verification, "repeat_detections", lambda *a, **k: {"distinct_acquisitions": [], "same_acquisition_reprocessed": 0, "overlapping_windows": 0})
    monkeypatch.setattr(verification, "fires_in_footprints", lambda findings, s, e: {"available": True, "by_ref": {f["ref"]: 0 for f in findings}, "source": "test"})
    # real surface-monitor / plume records near the synthetic coordinates must not leak into these rule tests
    from app import ground_truth
    monkeypatch.setattr(ground_truth, "stations_near", lambda *a, **k: {"available": False, "reason": "stubbed in rule tests"})
    monkeypatch.setattr(ground_truth, "plumes_near", lambda *a, **k: [])
    # verify-v6 reads stations through surface_validation: stub it the same way
    from app import surface_validation
    monkeypatch.setattr(surface_validation, "assess", lambda *a, **k: {"classification": "PROVIDER_UNAVAILABLE", "reason": "stubbed in rule tests"})
    return verification


def test_satellite_anomaly_alone_is_never_confirmed(no_db_history):
    v = no_db_history
    f = _finding(z=9.0, prior=70.0)  # strong, persistent, good quality
    r = v.assess_result(_result([f]))
    assert r["findings"][0]["verification"]["classification"] != "CONFIRMED_EMISSION"
    assert r["verification"]["classification"] != "CONFIRMED_EMISSION"


def test_only_an_authoritative_record_confirms(no_db_history):
    v = no_db_history
    v.init_verification_schema()
    from app.db import DB_PATH
    c = sqlite3.connect(DB_PATH)
    now = datetime.now(timezone.utc)
    cur = c.execute("""INSERT INTO emission_confirmation (pollutant,lat,lon,radius_km,valid_from,valid_to,kind,source,reference,added_by,added_at)
                       VALUES ('NO2',23.0,72.5,15,?,?,'inspection_record','TEST ONLY','pytest-ref','pytest',?)""",
                    ((now - timedelta(days=40)).date().isoformat(), (now + timedelta(days=1)).date().isoformat(), _iso(now)))
    c.commit()
    rid = cur.lastrowid
    try:
        r = v.assess_result(_result([_finding()]))
        fv = r["findings"][0]["verification"]
        assert fv["classification"] == "CONFIRMED_EMISSION"
        assert any(e["kind"] == "independent confirmation" and e["effect"] == "supports" for e in fv["evidence"])
    finally:
        c.execute("DELETE FROM emission_confirmation WHERE id=?", (rid,))  # remove the test-only record
        c.commit()
        c.close()


def test_poor_quality_is_insufficient_data(no_db_history):
    r = no_db_history.assess_result(_result([_finding(passes=2)]))
    assert r["findings"][0]["verification"]["classification"] == "INSUFFICIENT_DATA"
    r2 = no_db_history.assess_result(_result([_finding(base_years=2)]))
    assert r2["findings"][0]["verification"]["classification"] == "INSUFFICIENT_DATA"


def test_artefacts_without_support_are_likely_false_positive(no_db_history):
    # few passes + heavy cloud + isolated and marginal, no persistence, no independent evidence
    f = _finding(passes=4, z=3.2, cloud=80, prior=40.0)
    fv = no_db_history.assess_result(_result([f]))["findings"][0]["verification"]
    assert fv["classification"] == "LIKELY_FALSE_POSITIVE"
    assert len(fv["artefact_indicators"]) >= 2 and fv["why"]


def test_unsupported_anomaly_is_unverified(no_db_history):
    f = _finding(z=6.0, prior=None)
    f["wind"] = {"available": False}
    fv = no_db_history.assess_result(_result([f]))["findings"][0]["verification"]
    assert fv["classification"] == "UNVERIFIED_ANOMALY"


def test_regional_pattern_is_not_spatial_support(no_db_history):
    a, b = _finding(ref="PF-01", lat=23.0, lon=72.5), _finding(ref="PF-02", lat=23.25, lon=72.5)
    res = _result([a, b])
    res["cells"] = [c for c in res["cells"] if c["flagged"]][:2] + [{"grid_cell": "y", "lat": 30, "lon": 80, "flagged": True, "footprint": []}]  # >25 % flagged
    fv = no_db_history.assess_result(res)["findings"][0]["verification"]
    sp = next(e for e in fv["evidence"] if e["name"] == "Spatial consistency")
    assert sp["finding"] == "REGIONAL PATTERN" and sp["effect"] == "neutral"


def test_reprocessed_acquisition_does_not_count_as_persistence(monkeypatch):
    from app import verification as v
    now = datetime.now(timezone.utc)
    win = (_iso(now - timedelta(days=30)), _iso(now))
    obs = _iso(now - timedelta(hours=10))
    stored = [  # same overpass re-run, an overlapping window, and one genuinely independent earlier window
        {"id": "A", "observation_time": obs, "result_json": json.dumps({"findings": [{"grid_cell": "23.00:72.50"}]})},
        {"id": "B", "observation_time": _iso(now - timedelta(days=3)), "result_json": json.dumps({"findings": [{"grid_cell": "23.00:72.50"}],
         "observation_window_start": _iso(now - timedelta(days=33)), "observation_window_end": _iso(now - timedelta(days=3))})},
        {"id": "C", "observation_time": _iso(now - timedelta(days=40)), "result_json": json.dumps({"findings": [{"grid_cell": "23.00:72.50"}],
         "observation_window_start": _iso(now - timedelta(days=70)), "observation_window_end": _iso(now - timedelta(days=40))})},
        # independent earlier window, but the earlier flag was below its baseline: a model anomaly, not an earlier enhancement
        {"id": "D", "observation_time": _iso(now - timedelta(days=80)), "result_json": json.dumps({"findings": [{"grid_cell": "23.00:72.50",
         "baselines": {"seasonal_deviation_ppb": -1.2}}],
         "observation_window_start": _iso(now - timedelta(days=110)), "observation_window_end": _iso(now - timedelta(days=80))})},
    ]
    for s in stored[:3]:  # earlier flags with a measured enhancement
        d = json.loads(s["result_json"])
        d["findings"][0]["baselines"] = {"seasonal_deviation_ppb": 2.5}
        s["result_json"] = json.dumps(d)
    monkeypatch.setattr(v, "rows", lambda conn, sql, params=(): stored)
    rep = v.repeat_detections("NO2", "23.00:72.50", obs, "LIVE-NEW", window=win)
    assert rep["same_acquisition_reprocessed"] == 1 and rep["overlapping_windows"] == 1 and len(rep["distinct_acquisitions"]) == 1


def test_evidence_kinds_are_distinguished(no_db_history):
    fv = no_db_history.assess_result(_result([_finding()]))["findings"][0]["verification"]
    kinds = {e["kind"] for e in fv["evidence"]}
    assert {"direct measurement", "modelled", "model-derived", "independent confirmation"} <= kinds
    assert any(k.startswith("contextual") for k in kinds)
    # the model's own score is never counted as support
    assert all(e["effect"] == "neutral" for e in fv["evidence"] if e["kind"] == "model-derived")


def test_pollutant_specific_wording_and_no_fake_confidence(no_db_history):
    v = no_db_history
    ai = v.assess_result(_result([_finding(pollutant="AER_AI")], pollutant="AER_AI"))
    no2 = v.assess_result(_result([_finding()]))
    for r in (ai, no2):
        blob = json.dumps(r["verification"]) + json.dumps(r["findings"][0]["verification"])
        assert "leak" not in r["findings"][0]["verification"]["label"].lower()
        assert "probability" not in json.dumps(list(r["findings"][0]["verification"].keys()))
        assert "methane" not in r["findings"][0]["verification"]["label"].lower()
    assert "not PM2.5/PM10" in v.label("POSSIBLE_EMISSION", "AER_AI")
    assert "Qualitative" in no2["findings"][0]["verification"]["confidence_note"]


def test_freshness_rules_are_pollutant_specific():
    from app.verification import freshness_state
    now = datetime.now(timezone.utc)
    assert freshness_state("NO2", now - timedelta(hours=20))["state"] == "LIVE"
    assert freshness_state("NO2", now - timedelta(days=2))["state"] == "RECENT"
    assert freshness_state("NO2", now - timedelta(days=10))["state"] == "STALE"
    assert freshness_state("CH4", now - timedelta(days=5))["state"] == "LIVE"  # OFFL methane is never near-real-time
    assert freshness_state("CH4", now - timedelta(days=20))["state"] == "STALE"
    assert freshness_state("SO2", None)["state"] == "UNAVAILABLE"


def test_duplicate_acquisition_is_not_stored():
    from app.db import DB_PATH
    from app.live_pipeline import _store
    c = sqlite3.connect(DB_PATH)
    before = c.execute("SELECT COUNT(*) FROM live_investigation").fetchone()[0]
    out = _store({"id": "LIVE-DUP-TEST", "observation_time": "2026-11-13T08:29:29Z", "pollutant": "NO2",
                  "_dedupe_previous_observation_time": "2026-11-13T08:29:29Z", "cells": []}, {}, [], 0.0)
    after = c.execute("SELECT COUNT(*) FROM live_investigation").fetchone()[0]
    c.close()
    assert out["status"] == "NO_NEW_ACQUISITION" and out["id"] is None and after == before


def test_live_current_excludes_old_and_stale_and_keeps_records(client):
    from app.db import DB_PATH
    c = sqlite3.connect(DB_PATH)
    total = c.execute("SELECT COUNT(*) FROM live_investigation").fetchone()[0]
    c.close()
    cur = client.get("/api/live/current", params={"hours": 24}).json()
    since = _iso(datetime.now(timezone.utc) - timedelta(hours=24))
    assert all(i["created_at"] >= since and i["freshness_now"]["state"] != "STALE" for i in cur["investigations"])
    assert client.get("/api/live/investigations", params={"limit": 200}).status_code == 200
    c = sqlite3.connect(DB_PATH)
    assert c.execute("SELECT COUNT(*) FROM live_investigation").fetchone()[0] >= total  # nothing deleted
    c.close()


def test_stored_results_expose_verification_and_current_freshness(client):
    items = client.get("/api/live/investigations", params={"limit": 30}).json()["investigations"]
    r = client.get(f"/api/live/investigations/{items[0]['id']}").json()
    assert "verification" in r and r["freshness_now"]["state"] in {"LIVE", "RECENT", "DELAYED", "STALE", "UNAVAILABLE"}
    for f in r.get("findings", []):
        fv = f["verification"]
        assert fv["classification"] in {"CONFIRMED_EMISSION", "HIGH_CONFIDENCE_SUSPECTED", "POSSIBLE_EMISSION", "UNVERIFIED_ANOMALY", "LIKELY_FALSE_POSITIVE", "INSUFFICIENT_DATA"}
        cell = next(c for c in r["cells"] if c["grid_cell"] == f["grid_cell"])  # the real footprint is preserved
        assert cell["footprint"] == f["footprint"]
        xs, ys = [p[0] for p in f["footprint"]], [p[1] for p in f["footprint"]]
        assert min(xs) <= f["lon"] <= max(xs) and min(ys) <= f["lat"] <= max(ys)


def test_measured_thermal_is_real_or_unavailable(client):
    t = client.get("/api/context/thermal", params={"lat": 23.557, "lon": 70.173}).json()
    if t["available"]:
        assert t["kind"] == "measured land surface temperature" and t["unit"] == "°C" and t["scene_id"]
        assert t["tile_url"].startswith("/api/context/thermal/tiles/")
        assert "earthengine.googleapis" not in json.dumps(t) and "projects/" not in json.dumps(t)  # no server ids leak
        assert client.get(t["tile_url"].replace("{z}", "8").replace("{x}", "177").replace("{y}", "110")).status_code in (200, 404)
    else:
        assert t["reason"]
    assert client.get("/api/context/thermal", params={"lat": 51.5, "lon": 0.0}).status_code == 400
    assert client.get("/api/context/thermal/tiles/bad!token/1/1/1").status_code == 400


def test_street_imagery_is_never_fabricated(client, monkeypatch):
    monkeypatch.delenv("MAPILLARY_TOKEN", raising=False)
    s = client.get("/api/context/street", params={"lat": 23.0, "lon": 72.5}).json()
    assert s["available"] is False and "MAPILLARY_TOKEN" in s["reason"] and not s.get("images")


def test_confirmation_api_requires_source_and_reference(client):
    assert client.post("/api/verification/confirmations", json={"pollutant": "CH4", "lat": 23, "lon": 72, "kind": "rumour", "source": "x", "reference": "y",
                                                               "valid_from": "2026-01-01", "valid_to": "2026-01-02"}).status_code == 400
    assert client.post("/api/verification/confirmations", json={"pollutant": "CH4", "lat": 23, "lon": 72}).status_code == 400


def test_reports_carry_verification_and_disclaimer(client):
    import re

    from reportlab import rl_config

    from app.live_report import generate_live_report
    from app.verification import DISCLAIMER
    from app.db import DB_PATH
    c = sqlite3.connect(DB_PATH)
    ids = [r[0] for r in c.execute("""SELECT id FROM live_investigation WHERE status='ENHANCEMENT_DETECTED' ORDER BY created_at DESC LIMIT 3""")]
    c.close()
    rl_config.pageCompression = 0
    try:
        for i in ids:
            txt = " ".join(re.findall(r"\((.*?)\) Tj", generate_live_report(i, force=True).read_bytes().decode("latin-1"))).replace("\\(", "(").replace("\\)", ")")
            assert "Verification" in txt and "Satellite-detected atmospheric anomalies indicate unusual observations" in txt
            assert "confirmed leak" not in txt.lower().replace("not a confirmed leak", "")
            assert DISCLAIMER[:40] in txt
    finally:
        rl_config.pageCompression = 1
        for i in ids:
            generate_live_report(i, force=True)


def test_summary_separates_flagged_from_assessed(no_db_history):
    a, b = _finding(ref="PF-01"), _finding(ref="PF-02", lat=26.0, lon=80.0)
    res = _result([a, b])
    res["cells"] += [{"grid_cell": f"z{i}", "lat": 20 + i * 0.1, "lon": 85.0, "flagged": True, "footprint": []} for i in range(3)]  # 5 flagged, 2 assessed
    ov = no_db_history.assess_result(res)["verification"]
    assert ov["assessed_findings"] == 2 and ov["flagged_cells"] == 5
    assert ov["summary"].startswith("2 of 5 flagged area(s) checked in detail") and "other 3 flagged area(s) were not checked one by one" in ov["summary"]
