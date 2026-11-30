"""Evidence-layer catalog: honest availability states, data-kind classification, on-demand external layers.

Provider failures are simulated by replacing the provider call; no data is fabricated by these tests.
"""
from __future__ import annotations

import pytest

from app import layers as L
from app import raster_layers as R

STATES = set(L.LAYER_STATES)


@pytest.fixture(autouse=True)
def _keep_provider_status():
    """Provider-failure tests write layer_provider_status; restore the real rows afterwards."""
    from app.db import connect
    c = connect()
    c.execute(R.STATUS_SCHEMA)
    saved = [tuple(r) for r in c.execute("SELECT code, last_success, last_error, last_error_at, detail FROM layer_provider_status")]
    c.close()
    yield
    c = connect()
    c.execute("DELETE FROM layer_provider_status")
    c.executemany("INSERT INTO layer_provider_status (code, last_success, last_error, last_error_at, detail) VALUES (?,?,?,?,?)", saved)
    c.commit()
    c.close()


def _cat():
    return {l["code"]: l for l in L.layer_catalog()["layers"]}


def test_every_layer_has_state_kind_and_metadata():
    for code, l in _cat().items():
        assert l["status"] in STATES, (code, l["status"])
        assert l.get("data_kind"), code
        assert l.get("provider") and l.get("description") and l.get("limitations"), code
        assert "geographic_coverage" in l and "last_success" in l, code


def test_no_layer_is_available_without_usable_data():
    for code, l in _cat().items():
        if l["available"] and not l.get("on_demand"):
            assert l["observation_count"] > 0, code
        if l["status"] == "unavailable":
            assert not l["available"] and not l["renderable"], code


def test_cams_is_available_model_estimate_not_limited():
    cams = _cat()["cams_ch4_context"]
    assert cams["status"] in ("available", "stale", "partially_available")
    assert "model estimate" in cams["data_kind"]


def test_previously_missing_layers_are_real_datasets():
    c = _cat()
    assert "Landsat" in c["thermal_infrared"]["provider"] and "measurement" in c["thermal_infrared"]["data_kind"]
    assert "not a methane" in c["thermal_infrared"]["limitations"].lower() or "not a methane measurement" in c["thermal_infrared"]["limitations"]
    assert "model data" in c["wind_fields"]["data_kind"]
    assert "WorldCover" in c["land_cover"]["dataset"]
    for code in ("thermal_infrared", "wind_fields", "land_cover"):
        assert c[code]["on_demand"] is True and c[code]["render_kind"] in ("imagery", "vectors")


def test_provider_error_is_reported_not_hidden(monkeypatch):
    import app.live_providers as LP

    def boom():
        raise ConnectionError("Earth Engine unreachable")

    monkeypatch.setattr(LP, "_ee", boom)
    R._CACHE.clear()
    lc = R.land_cover()
    assert lc["status"] == "PROVIDER_ERROR" and "tile_url" not in lc
    th = R.thermal()
    assert th["status"] == "PROVIDER_ERROR" and "tile_url" not in th
    c = _cat()
    assert c["land_cover"]["status"] == "provider_error" and c["land_cover"]["last_error"]
    R._CACHE.clear()


def test_wind_provider_error_returns_no_vectors(monkeypatch):
    def fail(*a, **k):
        raise TimeoutError("slow")

    monkeypatch.setattr(R.requests, "get", fail)
    R._CACHE.clear()
    w = R.wind((72, 22, 73, 23), 9)
    assert w["status"] == "PROVIDER_ERROR" and w["features"] == []
    R._CACHE.clear()


def test_wind_values_come_from_the_provider(monkeypatch):
    class Resp:
        def raise_for_status(self):
            pass

        def json(self):
            return [{"current": {"time": "2026-11-20T07:00", "wind_speed_10m": 3.5, "wind_direction_10m": 270}}] * 4

    monkeypatch.setattr(R.requests, "get", lambda *a, **k: Resp())
    R._CACHE.clear()
    w = R.wind((72, 22, 73, 23), 4)
    assert w["features"] and all(f["properties"]["speed_ms"] == 3.5 and f["properties"]["direction_from_deg"] == 270 for f in w["features"])
    assert "model data" in w["metadata"]["classification"]
    R._CACHE.clear()


def test_plume_layers_include_connector_records_once():
    f = L.layer_features("carbon_mapper_plumes")
    ids = [x["properties"]["external_id"] for x in f["features"]]
    assert len(ids) == len(set(ids))
    stores = {x["properties"]["record_store"] for x in f["features"]}
    assert stores <= {"archive ingest", "ground-truth connector"}


def test_layer_endpoint_routes_external_layers(client, monkeypatch):
    monkeypatch.setattr(R, "land_cover", lambda: {"type": "raster", "status": "PROVIDER_ERROR", "error": "test"})
    r = client.get("/api/layers/land_cover").json()
    assert r["type"] == "raster" and r["status"] == "PROVIDER_ERROR"
