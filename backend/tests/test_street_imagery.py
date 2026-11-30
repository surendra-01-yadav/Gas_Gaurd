"""Street-level imagery provider (Mapillary): honest unavailable state, server-side token, geodesic ordering.

The provider HTTP call is mocked; no token or network is needed. The fixture records are shaped like Mapillary
Graph API responses and exist only inside this test.
"""
from __future__ import annotations

import app.context as context


class _Resp:
    def __init__(self, data):
        self._data = data

    def raise_for_status(self):
        return None

    def json(self):
        return {"data": self._data}


def test_unavailable_without_token(monkeypatch):
    monkeypatch.delenv("MAPILLARY_TOKEN", raising=False)
    res = context.street_imagery(23.02, 72.57)
    assert res["available"] is False
    assert res["configured"] is False
    assert "MAPILLARY_TOKEN" in res["reason"]
    assert "images" not in res  # nothing is invented


def test_images_sorted_by_distance_and_token_not_leaked(monkeypatch):
    monkeypatch.setenv("MAPILLARY_TOKEN", "test-token-not-real")
    context._STREET_CACHE.clear()
    seen = {}

    def fake_get(url, timeout, params):
        seen.update(params)
        return _Resp([
            {"id": 2, "captured_at": 1_700_000_000_000, "thumb_1024_url": "https://cdn.example/2.jpg", "computed_geometry": {"coordinates": [72.578, 23.02]}, "compass_angle": 90},
            {"id": 1, "captured_at": 1_700_000_000_000, "thumb_1024_url": "https://cdn.example/1.jpg", "computed_geometry": {"coordinates": [72.571, 23.02]}, "compass_angle": 10},
            {"id": 3, "captured_at": None, "thumb_1024_url": "https://cdn.example/3.jpg", "computed_geometry": {"coordinates": [72.70, 23.02]}},  # ~13 km: outside radius
            {"id": 4, "thumb_1024_url": None, "computed_geometry": {"coordinates": [72.57, 23.02]}},  # no image: skipped
        ])

    monkeypatch.setattr(context.requests, "get", fake_get)
    res = context.street_imagery(23.02, 72.57, radius_km=1.0, limit=5)
    assert res["available"] is True
    ids = [im["id"] for im in res["images"]]
    assert ids == ["1", "2"]
    d = [im["distance_km"] for im in res["images"]]
    assert d == sorted(d) and all(x <= 1.0 for x in d)
    assert abs(res["images"][1]["bearing_from_point_deg"] - 90) < 1  # due east
    assert res["images"][0]["page_url"].endswith("pKey=1")
    assert "test-token-not-real" not in repr(res)
    assert seen["access_token"] == "test-token-not-real"  # token used server-side only
    assert "CC BY-SA" in res["attribution"]


def test_provider_error_is_reported_not_hidden(monkeypatch):
    monkeypatch.setenv("MAPILLARY_TOKEN", "test-token-not-real")
    context._STREET_CACHE.clear()

    def boom(*a, **k):
        raise TimeoutError("slow")

    monkeypatch.setattr(context.requests, "get", boom)
    res = context.street_imagery(21.0, 78.0)
    assert res["available"] is False and "provider error" in res["reason"]
