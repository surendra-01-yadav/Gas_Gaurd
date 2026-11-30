"""Multi-pollutant pipelines and the GeoNames city index.

Read-only against the stored archive except one live NO2 investigation (tagged as QA origin by the test client).
"""
import numpy as np
import pandas as pd
import pytest


# ---------------------------------------------------------------- cities
def test_every_state_has_many_cities(client):
    for state, at_least in (("Gujarat", 300), ("Uttar Pradesh", 400), ("Tamil Nadu", 900), ("Delhi", 5)):
        r = client.get("/api/geo/cities", params={"state": state})
        assert r.status_code == 200
        body = r.json()
        assert body["count"] >= at_least, (state, body["count"])
        assert all(c["state"] == state for c in body["cities"])
        pops = [c["population"] for c in body["cities"]]
        assert pops == sorted(pops, reverse=True)  # largest first
    assert "CC BY" in body["source"]


def test_city_search_finds_cities_with_their_state(client):
    hits = client.get("/api/geo/cities/search", params={"q": "coimbat"}).json()["cities"]
    assert hits and hits[0]["name"] == "Coimbatore" and hits[0]["state"] == "Tamil Nadu"
    assert client.get("/api/geo/cities/search", params={"q": "x"}).status_code == 422  # too short


# ---------------------------------------------------------------- registry / status
def test_pollutant_registry_is_honest(client):
    ps = {p["code"]: p for p in client.get("/api/pollutants").json()["pollutants"]}
    assert set(ps) == {"CH4", "NO2", "SO2", "CO", "HCHO", "O3", "AER_AI"}
    assert ps["CH4"]["supervised_labels"]  # description of the label source (Carbon Mapper / EMIT)
    for code, p in ps.items():
        if code == "CH4":
            continue
        assert not p["supervised_labels"]
        assert p["supervised_training"].startswith("not justified")
        # live investigation is offered only when a baseline is registered
        assert p["live_investigation_available"] == p["readiness"].startswith("OPERATIONAL")
        if p["model"]:
            assert "statistical baseline" in p["model"]
    assert client.get("/api/pollutants/XYZ/report").status_code == 400


def test_no2_preprocessing_report(client):
    r = client.get("/api/pollutants/NO2/report").json()
    assert r["months_ingested"] == r["months_expected"] >= 94  # 2019-01 .. 2026-10, no month missing
    assert r["valid_rows"] > 50000 and r["grid_cells"] > 4000
    assert r["dataset_version"].startswith("no2-hist-")
    lo, hi = r["physical_range_raw"]
    assert r["value_distribution"]["p1"] >= lo * 1e6 and r["value_distribution"]["p99"] <= hi * 1e6


def test_no2_model_registry_keeps_versions(client):
    models = client.get("/api/pollutants/NO2/model").json()["models"]
    assert len(models) >= 1
    assert sum(m["active"] for m in models) == 1  # exactly one active, older versions kept
    active = next(m for m in models if m["active"])
    md = active["metadata"]
    assert md["supervised_training"].startswith("NOT JUSTIFIED")
    ev = md["evaluation"]
    # a calibrated robust-z detector flags a small fraction of a held-out year, not a quarter of it
    assert ev["holdout_cells_scored"] > 10000 and ev["holdout_flag_rate"] < 0.05


# ---------------------------------------------------------------- scoring maths
def test_score_spread_is_never_zero_with_one_year_baseline():
    from app.pollutants import score
    rng = np.random.default_rng(0)
    cells = [(20 + i * 0.25, 75 + j * 0.25) for i in range(6) for j in range(6)]
    hist = pd.DataFrame([{"grid_cell": f"{a}:{b}", "lat": a, "lon": b, "period": f"2024-{m:02d}", "month": m,
                          "value": 50 + 10 * np.sin(m) + rng.normal(0, 2)} for a, b in cells for m in range(1, 13)])
    med = hist.groupby("period")["value"].transform("median")
    resid = (hist["value"] - med).groupby(hist["grid_cell"]).agg(lambda r: 1.4826 * np.median(np.abs(r - r.median())))
    base = hist.groupby(["grid_cell", "month"])["value"].agg(base_median="median", base_n="size").reset_index()
    base["base_mad"] = 0.0
    base = base.merge(resid.rename("cell_spread").reset_index(), on="grid_cell")
    new = hist[hist["month"] == 3].copy()
    new["period"] = "2025-03"
    new["value"] = new["value"] + rng.normal(0, 2, len(new))
    sc = score(new, base, {})
    assert np.isfinite(sc["seasonal_z"]).all()
    assert sc["seasonal_z"].abs().max() < 6  # pure noise must not produce extreme z-scores
    spike = new.copy()
    target = spike.iloc[14]["grid_cell"]
    spike.loc[spike.index[14], "value"] += 60
    sc2 = score(spike, base, {})
    assert sc2.loc[sc2["flagged"], "grid_cell"].tolist() == [target]


def test_layer_endpoint_returns_ramp_positions(client):
    cat = {l["code"]: l for l in client.get("/api/layers").json()["layers"]}
    assert cat["pollutant_NO2"]["available"] and cat["pollutant_NO2"]["ramp"] == "no2"
    fc = client.get("/api/layers/pollutant_NO2", params={"state": "Delhi", "period_start": "2025-01-01"}).json()
    assert fc["metadata"]["period"] == "2025-01" and fc["features"]
    assert all(0 <= f["properties"]["ramp_t"] <= 1 for f in fc["features"])
    assert client.get("/api/layers/pollutant/CH4").status_code == 400  # methane has its own layer


# ---------------------------------------------------------------- live pipeline B for NO2
@pytest.fixture(scope="module")
def no2_live(client):
    r = client.post("/api/live/investigations", json={"location": {"kind": "state", "state": "Delhi"}, "pollutant": "NO2"})
    assert r.status_code == 200, r.text
    return client.get(f"/api/live/investigations/{r.json()['id']}").json()


def test_no2_live_investigation_uses_its_own_pipeline(no2_live):
    r = no2_live
    assert r["pollutant"] == "NO2" and r["dataset"].startswith("COPERNICUS/S5P/NRTI/L3_NO2")
    assert r["status"] in {"ENHANCEMENT_DETECTED", "NO_ENHANCEMENT_DETECTED", "INSUFFICIENT_EVIDENCE", "LIVE_DATA_UNAVAILABLE"}
    if r["status"] in {"ENHANCEMENT_DETECTED", "NO_ENHANCEMENT_DETECTED"}:
        assert r["model"]["kind"] == "baseline" and r["model"]["name"] == "s5p_no2_baseline"
        assert r["observation_time"] and r["freshness"] in {"LIVE", "DELAYED"}
        assert r["summary"]["unit"] == "µmol/m²"
        assert not any("METHANE" in s["step"] for s in r["steps"])
    for f in r["findings"]:
        assert f["visual"]["plume"] == "NONE" and f["measured"]["unit"] == "µmol/m²"
        assert f["model"]["percentile"] is None


def test_no2_investigation_is_listed_with_pollutant(client, no2_live):
    items = client.get("/api/live/investigations", params={"limit": 20}).json()["investigations"]
    row = next(i for i in items if i["id"] == no2_live["id"])
    assert row["pollutant"] == "NO2"
