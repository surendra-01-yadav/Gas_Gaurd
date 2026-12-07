"""Finding place names come only from OpenStreetMap; nothing is invented when it is unavailable."""
from app import live_pipeline
from app import live_providers as lp


def _result():
    return {
        "location": {},
        "missing": [],
        "findings": [
            {"ref": "LF-01", "lat": 22.06, "lon": 69.42, "source": {"kind": "inferred_region", "lat": 22.06, "lon": 69.42}},
            {"ref": "LF-02", "lat": 23.05, "lon": 72.41, "source": {"kind": "independent_detection", "lat": 23.071, "lon": 72.433}},
        ],
    }


def test_places_use_cell_centre_or_plume_coordinate(monkeypatch):
    calls = []

    def fake(lat, lon, force=False):
        calls.append((lat, lon))
        return {"data": {"found": True, "lat": lat, "lon": lon, "name": f"Place {lat},{lon}"}, "retrieved_at": "t", "cache_hit": False}

    monkeypatch.setattr(lp, "reverse_geocode", fake)
    result = _result()
    live_pipeline.name_places(result, {"centroid": {"lat": 22.5, "lon": 71.0}})
    assert result["location"]["place"]["name"] == "Place 22.5,71.0"
    assert (23.071, 72.433) in calls  # independent detection named at its own coordinate
    assert "Carbon Mapper" in result["findings"][1]["place"]["basis"]
    assert "grid cell" in result["findings"][0]["place"]["basis"]
    assert result["missing"] == []


def test_unavailable_geocoder_is_reported_not_invented(monkeypatch):
    def down(lat, lon, force=False):
        raise lp.ProviderUnavailable("Nominatim reverse geocoding unavailable: Timeout")

    monkeypatch.setattr(lp, "reverse_geocode", down)
    result = _result()
    live_pipeline.name_places(result, {"centroid": {"lat": 22.5, "lon": 71.0}})
    for f in result["findings"]:
        assert f["place"]["found"] is False
        assert "name" not in f["place"]
    assert len([m for m in result["missing"] if "place name unavailable" in m]) == 2


# ------------------------------------------------------------------ OSM unavailable / error / concurrency
import pytest


@pytest.fixture(autouse=True)
def _no_cache_writes(monkeypatch):
    """Mocked Nominatim answers must never reach the real provider cache (they would show invented names later)."""
    monkeypatch.setitem(lp.CATALOG_BY_CODE["nominatim"], "cache_ttl_s", 0)

class _Resp:
    def __init__(self, payload):
        self._p = payload

    def json(self):
        return self._p


def _payload(lat, lon):
    return {"display_name": f"Area {lat},{lon}", "osm_type": "node", "osm_id": 1,
            "address": {"village": f"V{lat}", "state_district": "D", "state": "S", "country": "India"}}


def test_osm_connection_error_raises_provider_unavailable(monkeypatch):
    import requests

    def boom(*a, **k):
        raise requests.ConnectionError("network down")

    monkeypatch.setattr(lp, "_http_get", boom)
    import pytest
    with pytest.raises(lp.ProviderUnavailable):
        lp.reverse_geocode(10.123, 20.456, force=True)


def test_osm_error_payload_returns_not_found(monkeypatch):
    monkeypatch.setattr(lp, "_http_get", lambda *a, **k: _Resp({"error": "Unable to geocode"}))
    got = lp.reverse_geocode(10.0, 70.0, force=True)["data"]
    assert got["found"] is False and got.get("name") is None and "Unable to geocode" in got["reason"]


def test_blocked_provider_gives_explicit_unavailable_place(monkeypatch):
    monkeypatch.setenv("GASGUARD_BLOCK_PROVIDERS", "nominatim")
    place = live_pipeline._place_for(26.8, 81.1, "test")
    assert place["found"] is False and "blocked" in place["reason"] and "name" not in place


def test_place_endpoint_returns_503_when_osm_down(client, monkeypatch):
    def down(lat, lon, force=False):
        raise lp.ProviderUnavailable("Nominatim reverse geocoding unavailable: ConnectionError")

    monkeypatch.setattr(lp, "reverse_geocode", down)
    r = client.get("/api/live/place?lat=26.8&lon=81.1")
    assert r.status_code == 503 and "unavailable" in r.json()["detail"]


def test_place_endpoint_validates_coordinates(client):
    assert client.get("/api/live/place?lat=95&lon=10").status_code == 422


def test_concurrent_reverse_geocoding_is_rate_limited_and_correct(monkeypatch):
    import threading
    import time
    from concurrent.futures import ThreadPoolExecutor

    calls: list[float] = []
    lock = threading.Lock()

    def fake_get(url, params=None, **k):
        with lock:
            calls.append(time.time())
        return _Resp(_payload(params["lat"], params["lon"]))

    monkeypatch.setattr(lp, "_http_get", fake_get)
    coords = [(11.111 + i, 71.111 + i) for i in range(4)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        out = list(pool.map(lambda c: lp.reverse_geocode(*c, force=True)["data"], coords))
    # every caller gets the name for its own coordinate
    for (lat, lon), d in zip(coords, out):
        assert d["found"] and d["area"] == f"V{round(lat, 3)}" and d["lat"] == round(lat, 3)
    # Nominatim policy: at most one request per second, even under concurrency
    calls.sort()
    assert len(calls) == 4
    assert all(b - a >= 1.0 for a, b in zip(calls, calls[1:]))
