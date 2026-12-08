"""Plumes photographed in an investigated area (plume_catalogue.py): plain-English text and honest coverage wording."""
from datetime import date

import pytest
from shapely.geometry import Point, box

from app import plume_catalogue as P


def test_plain_english_units_and_source_types():
    assert P.rate_text(2900) == "about 2.9 tonnes of methane per hour"
    assert P.rate_text(484.9) == "about 480 kg of methane per hour"
    assert P.rate_text(None) == "emission rate not published"
    assert P.sector_text("Solid Waste (6A)") == "a landfill or waste site"
    assert P.sector_text("Oil & Gas (1B2)") == "an oil and gas facility"
    assert P.sector_text("") == "a source of unknown type"


def test_empty_area_never_claims_clear():
    r = P.area_plume_report(box(60.0, 10.0, 60.3, 10.3), "open sea test box", date(2026, 6, 1))  # Arabian Sea
    assert r["counts"]["plumes"] == 0 and r["headline"].startswith("No methane plume was photographed")
    text = " ".join(r["points"]) + " " + r["absence_note"]
    assert "not been shown to be free of leaks" in text and "unknown, not clear" in text


def _gujarat():
    from app.investigations import state_boundary
    g = state_boundary("Gujarat")
    if g is None:
        pytest.skip("state boundaries not available")
    return g


@pytest.mark.data
def test_every_listed_plume_is_inside_the_area_and_counted_once():
    g = _gujarat()
    r = P.area_plume_report(g, "Gujarat", date(2026, 10, 31))
    if r["counts"]["plumes"] == 0:
        pytest.skip("no plume records stored")
    plumes = [p for s in r["sites"] for p in s["plumes"]]
    assert len(plumes) == r["counts"]["plumes"] == sum(s["times_seen"] for s in r["sites"])
    assert len({p["id"] for p in plumes}) == len(plumes)
    assert all(g.covers(Point(p["lon"], p["lat"])) for p in plumes)
    assert all(r["period"]["start"] <= p["date"] <= r["period"]["end"] for p in plumes)
    assert str(r["counts"]["plumes"]) in r["headline"] and "Gujarat" in r["headline"]
    # plain English, no jargon or leak claim
    joined = r["headline"] + " ".join(r["points"]) + " ".join(s["sentence"] for s in r["sites"])
    for word in ("ppb", "XCH4", "IPCC", "1B2", "6A)"):
        assert word not in joined
    assert "do not prove the source is a gas pipeline" in joined


@pytest.mark.data
def test_stored_methane_investigation_shows_plumes_first(client):
    from app.db import connect
    conn = connect()
    row = conn.execute("SELECT id FROM live_investigation WHERE pollutant IS NULL OR pollutant='CH4' ORDER BY created_at DESC LIMIT 1").fetchone()
    conn.close()
    if not row:
        pytest.skip("no stored methane investigation")
    body = client.get(f"/api/live/investigations/{row[0]}").json()
    dp = body.get("detected_plumes")
    assert dp and dp.get("headline") and isinstance(dp.get("points"), list)
