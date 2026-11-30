"""Surface-monitor validation (app.surface_validation): units, conversions, pollutant compatibility, coverage, baselines.

Readings are injected through `_load`; they exist only in these tests.
"""
from __future__ import annotations

import pytest

from app import surface_validation as S

W = ("2026-11-15T00:00:00Z", "2026-11-19T00:00:00Z")


def _r(source, pol, lat, lon, value, unit, name="st"):
    return {"source": source, "pollutant": pol, "lat": lat, "lon": lon, "value": value, "unit": unit, "observed_at": "2026-11-17T00:00:00Z", "quality": name}


def _region(pol, n, lat=23.0, lon=72.5, value=20.0, unit="ppb", source="openaq"):
    # n stations spread 40-250 km from (lat, lon), all with the same reading
    return [_r(source, pol, lat + 0.4 + i * 0.1, lon + 0.3, value, unit, f"far{i}") for i in range(n)]


@pytest.mark.parametrize("raw,canon", [("ppb", "ppb"), ("ppm", "ppm"), ("µg/m³", "ug/m3"), ("μg/m³", "ug/m3"), ("ug/m3", "ug/m3"),
                                       ("�g/m�", "ug/m3"), ("mg/m³", "mg/m3"),
                                       ("as published in the CPCB real-time AQI feed", None), (None, None), ("index", None)])
def test_unit_normalisation(raw, canon):
    assert S.normalise_unit(raw) == canon


def test_conversion_factors_at_25c():
    assert S.to_ugm3(1, "ppb", "NO2") == pytest.approx(1.8816, rel=1e-3)
    assert S.to_ugm3(1, "ppb", "SO2") == pytest.approx(2.6203, rel=1e-3)
    assert S.to_ugm3(1, "ppb", "O3") == pytest.approx(1.9631, rel=1e-3)
    assert S.to_ugm3(1, "ppm", "CO") == pytest.approx(1145.6, rel=1e-3)
    assert S.to_ugm3(2, "mg/m3", "CO") == 2000
    with pytest.raises(ValueError):
        S.to_ugm3(1, "ppb", "CH4")  # never converted into a methane quantity


def test_implausible_unit_label_is_rejected():
    g = S.validate_group("CO", "ppb", [0.4, 0.6, 0.9, 1.2])  # ambient CO is hundreds of ppb: the label cannot be right
    assert not g["valid"] and g["status"] == "INVALID_OR_UNKNOWN_UNIT"
    assert S.validate_group("NO2", "ppb", [10, 17, 30])["valid"]
    assert S.validate_group("NO2", "as published in the CPCB real-time AQI feed", [10, 20])["status"] == "INVALID_OR_UNKNOWN_UNIT"


def test_methane_and_other_column_quantities_are_incompatible(monkeypatch):
    monkeypatch.setattr(S, "_load", lambda *a: pytest.fail("no lookup for incompatible quantities"))
    for pol in ("CH4", "HCHO", "AER_AI"):
        assert S.assess(pol, 23, 72.5, *W)["classification"] == "INCOMPATIBLE_MEASUREMENT"


def test_provider_unavailable_when_nothing_stored(monkeypatch):
    monkeypatch.setattr(S, "_load", lambda *a: [])
    assert S.assess("NO2", 23, 72.5, *W)["classification"] == "PROVIDER_UNAVAILABLE"


def test_insufficient_coverage_when_no_station_nearby(monkeypatch):
    monkeypatch.setattr(S, "_load", lambda *a: _region("NO2", 8))
    r = S.assess("NO2", 23.0, 72.5, *W)
    assert r["classification"] == "INSUFFICIENT_STATION_COVERAGE"


def test_unknown_units_near_the_cell(monkeypatch):
    monkeypatch.setattr(S, "_load", lambda *a: [_r("cpcb", "NO2", 23.01, 72.51, 50, "as published in the CPCB real-time AQI feed")] + _region("NO2", 8))
    r = S.assess("NO2", 23.0, 72.5, *W)
    assert r["classification"] == "INVALID_OR_UNKNOWN_UNIT"
    assert "cpcb" in " ".join(r["rejected_groups"])


def test_regional_baseline_and_ratio(monkeypatch):
    near = _r("openaq", "NO2", 23.02, 72.51, 40.0, "ppb", "near")
    monkeypatch.setattr(S, "_load", lambda *a: [near] + _region("NO2", 8, value=20.0))
    r = S.assess("NO2", 23.0, 72.5, *W)
    assert r["classification"] == "COMPARABLE_SURFACE_CONTEXT"
    assert r["baseline"]["scope"].startswith("regional")
    assert r["top"]["ratio_to_baseline"] == pytest.approx(40 / 20, rel=0.05) and r["elevated"] is True
    assert r["top"]["mean_ugm3"] == pytest.approx(40 * 1.8816, rel=1e-3)


def test_national_fallback_and_insufficient_baseline(monkeypatch):
    near = _r("openaq", "NO2", 23.02, 72.51, 40.0, "ppb", "near")
    far = [_r("openaq", "NO2", 10 + i, 78, 20.0, "ppb", f"n{i}") for i in range(12)]  # none within 300 km
    monkeypatch.setattr(S, "_load", lambda *a: [near] + far)
    assert S.assess("NO2", 23.0, 72.5, *W)["baseline"]["scope"].startswith("national")
    monkeypatch.setattr(S, "_load", lambda *a: [near] + far[:3])
    assert S.assess("NO2", 23.0, 72.5, *W)["classification"] == "INSUFFICIENT_STATION_COVERAGE"


def test_openaq_and_cpcb_colocated_station_is_one_station(monkeypatch):
    a = _r("openaq", "NO2", 23.0200, 72.5100, 30.0, "ppb", "A")
    b = _r("openaq2", "NO2", 23.0201, 72.5101, 32.0, "ppb", "A (republished)")  # ~15 m apart, a second documented source
    monkeypatch.setattr(S, "_load", lambda *a_: [a, b] + _region("NO2", 8))
    r = S.assess("NO2", 23.0, 72.5, *W)
    assert len(r["stations"]) == 1 and r["stations"][0]["readings"] == 2
    assert r["family"].startswith("surface monitors")


def test_real_data_surface_classifications_are_honest():
    # stored readings: CO labels are rejected; NO2 context never mentions methane
    co = S.assess("CO", 28.61, 77.21, "2026-01-01T00:00:00Z", "2030-01-01T00:00:00Z")
    assert co["classification"] in ("INVALID_OR_UNKNOWN_UNIT", "PROVIDER_UNAVAILABLE", "INSUFFICIENT_STATION_COVERAGE")
    no2 = S.assess("NO2", 28.61, 77.21, "2026-01-01T00:00:00Z", "2030-01-01T00:00:00Z")
    assert "never methane" in no2["measurement"]
