"""Phase-1 intelligence: explanations, evidence fusion and methane events, on stored real findings (no provider calls)."""
import json
from datetime import datetime, timedelta, timezone

import pytest

from app import intelligence as I
from app.db import connect

FUSION = {"MULTIPLE SOURCES SUPPORTING", "SINGLE SOURCE SUPPORTING", "CONFLICTING EVIDENCE", "NO INDEPENDENT EVIDENCE", "INSUFFICIENT COVERAGE"}
EVENT = {"NEW OBSERVATION", "RECURRING PATTERN", "PERSISTENT PATTERN", "INSUFFICIENT EVIDENCE"}


@pytest.fixture(scope="module")
def supervised_finding():
    """A stored live CH4 finding scored by the supervised classifier after the input-rounding fix (2026-11-22+)."""
    conn = connect()
    for inv_id, res in conn.execute("""SELECT id, result_json FROM live_investigation WHERE status='ENHANCEMENT_DETECTED'
                                       AND COALESCE(pollutant,'CH4')='CH4' AND created_at >= '2026-11-22' ORDER BY created_at"""):
        for f in json.loads(res).get("findings") or []:
            if (f.get("model") or {}).get("kind") == "supervised":
                conn.close()
                return inv_id, f
    conn.close()
    pytest.skip("no stored supervised live finding")


def test_explanation_is_exact_treeshap_and_reproduces_stored_score(client, supervised_finding):
    inv_id, f = supervised_finding
    r = client.get(f"/api/intelligence/findings/{inv_id}/{f['ref']}/explanation")
    assert r.status_code == 200, r.text
    x = r.json()
    assert x["available"] is True
    assert x["model"]["version"] == f["model"]["version"]  # the model that produced the finding, not "whatever is active"
    shap = x["shap"]
    total = shap["base_value_log_odds"] + sum(c["contribution_log_odds"] for c in shap["contributions"])
    assert abs(total - shap["output_log_odds"]) < 1e-3  # TreeSHAP local accuracy
    mags = [abs(c["contribution_log_odds"]) for c in shap["contributions"]]
    assert mags == sorted(mags, reverse=True)
    assert abs(shap["waterfall"][-1]["end"] - shap["output_log_odds"]) < 1e-3
    assert x["model_probability"]["reproduced"] is True
    assert x["model_probability"]["value"] == pytest.approx(f["model"]["plume_probability"], abs=0.002)
    # the four quantities are reported separately and the score is never called a leak probability
    for key in ("model_probability", "evidence_strength", "data_quality", "scientific_uncertainty"):
        assert key in x
    assert "not the probability" in x["model_probability"]["meaning"] or "ranking" in x["model_probability"]["meaning"]
    assert x["validation"]["spatial_cv"]["roc_auc_mean"] is not None


def test_unknown_finding_is_404(client):
    assert client.get("/api/intelligence/findings/LIVE-NOPE/LF-01/explanation").status_code == 404
    assert client.get("/api/intelligence/findings/LIVE-NOPE/LF-01/evidence").status_code == 404
    assert client.get("/api/intelligence/events/EVT-NOPE").status_code == 404


def test_evidence_fusion_rules(client, supervised_finding):
    inv_id, f = supervised_finding
    r = client.get(f"/api/intelligence/findings/{inv_id}/{f['ref']}/evidence")
    assert r.status_code == 200, r.text
    e = r.json()
    assert e["classification"] in FUSION
    by = {s["source"]: s for s in e["sources"]}
    assert by["Sentinel-5P TROPOMI"]["independent"] is False
    tro = next(s for s in e["sources"] if s["source"].startswith("SRON"))
    assert tro["independent"] is False  # same satellite, never counted as independent support
    assert next(s for s in e["sources"] if s["source"] == "Meteorology")["supports"] is None
    if e["classification"] in ("MULTIPLE SOURCES SUPPORTING", "SINGLE SOURCE SUPPORTING"):
        assert e["independent_acquisitions"] >= 1
    else:
        assert e["independent_acquisitions"] == 0
    assert "confirmed" not in e["why"].lower()


def test_emit_coverage_and_window_rules():
    ring = [[70.0, 20.0], [71.0, 20.0], [71.0, 21.0], [70.0, 21.0], [70.0, 20.0]]
    assert I._point_in_ring(20.5, 70.5, ring) and not I._point_in_ring(21.5, 70.5, ring)
    t = datetime(2026, 1, 1, tzinfo=timezone.utc)
    w = lambda s: (t + timedelta(days=s), t + timedelta(days=s + 30))  # noqa: E731
    # 10-day shift shares 2/3 of the window (not independent); 20 and 35 days share < 1/2 (independent)
    assert len(I._independent_windows([w(0), w(10)])) == 1
    assert len(I._independent_windows([w(0), w(20), w(35)])) == 2
    cov = I.emit_coverage_for(20.0, 79.0, None, datetime(2030, 1, 1, tzinfo=timezone.utc), 30)
    assert cov["known"] is False  # outside the recorded coverage period: unknown, never "not covered"


def test_events_are_idempotent_and_derived_only(client):
    conn = connect()
    before = conn.execute("SELECT COUNT(*) FROM live_investigation").fetchone()[0]
    conn.close()
    a = I.build_events(force=True)
    ids_a = {r["id"] for r in client.get("/api/intelligence/events", params={"limit": 2000}).json()["events"]}
    b = client.post("/api/intelligence/events/rebuild").json()
    body = client.get("/api/intelligence/events", params={"limit": 2000}).json()
    ids_b = {r["id"] for r in body["events"]}
    assert a["n_events"] == b["n_events"] == len(ids_a) and ids_a == ids_b  # no duplicate events on rebuild
    conn = connect()
    assert conn.execute("SELECT COUNT(*) FROM live_investigation").fetchone()[0] == before
    conn.close()
    assert body["events"], "real stored findings should form at least one event"
    for ev in body["events"]:
        assert ev["classification"] in EVENT
        assert ev["first_observed"] <= ev["last_observed"]
        if ev["classification"] == "NEW OBSERVATION":
            assert ev["n_independent_acquisitions"] == 1
        if ev["classification"] in ("RECURRING PATTERN", "PERSISTENT PATTERN"):
            assert ev["n_independent_acquisitions"] >= 2
    d = client.get(f"/api/intelligence/events/{body['events'][0]['id']}").json()
    assert d["observations"] and d["detail"]["rules"]["version"] == I.EVENT_RULES
    assert "not a confirmed leak" in body["disclaimer"]
