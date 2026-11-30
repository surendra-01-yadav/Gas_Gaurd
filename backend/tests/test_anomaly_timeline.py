"""Playback timeline + visual calibration of the 3D anomaly view.

Only stored, measured Sentinel-5P frames; the coloured quantity is the pipeline's own seasonal deviation; "at site" is the
footprint's own cell or null; the colour scale is derived from the validated archive and cached.
"""
from __future__ import annotations

import pytest

from app.anomaly_timeline import CH4_LIVE_DATASET, MONTHLY_SOURCE, SITE_KM, _dist_km, anomaly_timeline
from app.db import connect
from app.visual_calibration import METHOD_VERSION, calibration


@pytest.fixture(scope="module")
def site():
    """A location with stored monthly cells (the most frequently observed archive cell)."""
    c = connect()
    r = c.execute(
        f"""SELECT lat, lon, COUNT(*) n FROM external_observation WHERE source_code='{MONTHLY_SOURCE}' AND COALESCE(is_demo,0)=0
            GROUP BY lat, lon ORDER BY n DESC LIMIT 1"""
    ).fetchone()
    c.close()
    if not r:
        pytest.skip("no stored Sentinel-5P monthly archive in this database")
    return r["lat"], r["lon"]


def test_frames_are_stored_measurements(site):
    lat, lon = site
    res = anomaly_timeline(lat, lon)
    assert res["frames"], "a location with stored cells must have frames"
    c = connect()
    for f in res["frames"]:
        assert f["kind"] in ("monthly", "live")
        for cell in f["cells"]:
            if f["kind"] == "monthly":
                vals = [r["value"] for r in c.execute(
                    f"SELECT value FROM external_observation WHERE source_code='{MONTHLY_SOURCE}' AND COALESCE(is_demo,0)=0 "
                    "AND period=? AND grid_cell=?", (f["key"][2:], cell["grid_cell"]))]
                assert vals, f"cell {cell} of {f['key']} has no stored observation"
                assert abs(sum(vals) / len(vals) - cell["value_ppb"]) < 1e-3  # duplicates averaged
            else:
                row = c.execute("SELECT value FROM live_observation WHERE dataset=? AND window_end=? AND grid_cell=?",
                                (CH4_LIVE_DATASET, f["window_end"], cell["grid_cell"])).fetchone()
                assert row is not None
    c.close()


def test_seasonal_deviation_uses_the_pipeline_baseline(site):
    """Monthly cells: baseline = mean of the cell's same-calendar-month archive values (the pipeline rule)."""
    lat, lon = site
    c = connect()
    for f in anomaly_timeline(lat, lon)["frames"]:
        if f["kind"] != "monthly":
            continue
        month = int(f["key"][7:9])
        for cell in f["cells"][:5]:
            per_period: dict[str, list[float]] = {}
            for r in c.execute(f"SELECT period, value FROM external_observation WHERE source_code='{MONTHLY_SOURCE}' "
                               "AND COALESCE(is_demo,0)=0 AND grid_cell=?", (cell["grid_cell"],)):
                if int(r["period"][5:7]) == month and r["value"] is not None:
                    per_period.setdefault(r["period"], []).append(r["value"])
            base = sum(sum(v) / len(v) for v in per_period.values()) / len(per_period)
            assert abs(cell["seasonal_baseline_ppb"] - base) < 2e-3
            assert abs(cell["seasonal_deviation_ppb"] - (cell["value_ppb"] - base)) < 2e-3
        break
    c.close()


def test_live_frame_deviation_equals_the_finding(client):
    """For an investigation's own window, the at-site deviation is the finding's seasonal deviation (no contradiction)."""
    inv = next((i for i in client.get("/api/live/investigations?limit=200").json()["investigations"]
                if i["status"] == "ENHANCEMENT_DETECTED" and (i.get("pollutant") or "CH4") == "CH4"), None)
    if not inv:
        pytest.skip("no live CH4 investigation with findings stored")
    det = client.get(f"/api/live/investigations/{inv['id']}").json()
    f = det["findings"][0]
    tl = anomaly_timeline(f["lat"], f["lon"])
    fr = next((x for x in tl["frames"] if x["kind"] == "live" and x["window_end"] == f["observation"]["window_end"]), None)
    assert fr is not None and fr["at_location"] is not None
    assert abs(fr["at_location"]["value_ppb"] - f["measured"]["xch4_30d_median_ppb"]) < 0.01
    assert abs(fr["at_location"]["seasonal_deviation_ppb"] - f["baselines"]["seasonal_deviation_ppb"]) < 0.01


def test_at_location_is_own_cell_or_null(site):
    lat, lon = site
    for f in anomaly_timeline(lat, lon)["frames"]:
        if f["at_location"] is not None:
            assert f["at_location"]["distance_km"] <= SITE_KM
    # a point between cell centres (~14 km from any centre) has no own cell: null, never a neighbour's value or 0
    off = anomaly_timeline(lat + 0.125, lon + 0.125)
    assert all(f["at_location"] is None for f in off["frames"])


def test_no_month_is_invented(site):
    lat, lon = site
    res = anomaly_timeline(lat, lon)
    c = connect()
    stored = {r[0] for r in c.execute(f"SELECT DISTINCT period FROM external_observation WHERE source_code='{MONTHLY_SOURCE}'")}
    c.close()
    months = [f["key"][2:] for f in res["frames"] if f["kind"] == "monthly"]
    assert set(months) <= stored and len(months) == len(set(months))
    lives = [f["window_end"] for f in res["frames"] if f["kind"] == "live"]
    assert len(lives) == len(set(lives))
    assert [f["date"] for f in res["frames"]] == sorted(f["date"] for f in res["frames"])


def test_cells_within_radius(site):
    lat, lon = site
    for f in anomaly_timeline(lat, lon, radius_km=40, context_km=120)["frames"]:
        assert all(_dist_km(lat, lon, c["lat"], c["lon"]) <= 40 + 1e-6 for c in f["cells"])


def test_calibration_is_archive_derived_and_cached():
    cal = calibration()
    assert cal["method"] == METHOD_VERSION and cal["unit"] == "ppb"
    s = cal["scale"]["max"]
    assert s == -cal["scale"]["min"] and s > 0
    # S is the 99th percentile of |deviation| (rounded up to 1 ppb) of the reported population
    assert cal["combined_abs"]["p99"] <= s < cal["combined_abs"]["p99"] + 1
    assert cal["population"]["archive_cell_months"] > 0 and cal["combined_abs"]["clipped_pct"] <= 1.5
    again = calibration()
    assert again["cached"] is True and again["scale"] == cal["scale"]


def test_endpoints(client):
    assert client.get("/api/live/anomaly-timeline?lat=23&lon=72&radius_km=5").status_code == 422
    assert client.get("/api/live/anomaly-timeline?lat=99&lon=72").status_code in (400, 422)
    r = client.get("/api/live/anomaly-timeline?lat=-60&lon=-150")
    assert r.status_code == 200 and r.json()["frames"] == []
    cal = client.get("/api/live/visual-calibration")
    assert cal.status_code == 200 and cal.json()["scale"]["kind"] == "diverging"
