"""Measured signal vs model flag (signal-v1): below-baseline methane is never classified or described as an enhancement."""
import copy
import json

import pytest

from app import verification as V


def _f(ref, dev, unc=1.8, plume="ILLUSTRATIVE", pollutant=None):
    f = {"ref": ref, "grid_cell": ref, "lat": 26.8, "lon": 81.1, "baselines": {"seasonal_deviation_ppb": dev},
         "measured": {"uncertainty_ppb": unc}, "visual": {"plume": plume, "intensity": 0.6, "note": "x"}}
    if pollutant:
        f["pollutant"] = pollutant
    return f


@pytest.mark.parametrize("dev,unc,code", [
    (None, 1.8, "NO_BASELINE"),
    (-2.637, 1.819, "NOT_ELEVATED"),      # Lucknow LF-01 (stored real values)
    (-0.223, 1.875, "NOT_ELEVATED"),      # Lucknow LF-02
    (0.0, 1.5, "NOT_ELEVATED"),
    (2.483, 1.952, "WITHIN_UNCERTAINTY"),  # Gujarat LF-05: above, but inside 2 x uncertainty
    (5.845, 1.645, "ENHANCED"),            # Gujarat LF-01
    (3.0, None, "ENHANCED"),               # uncertainty unavailable: sign only, and the rule text says so
])
def test_signal_codes(dev, unc, code):
    s = V.signal_for(_f("X", dev, unc), "CH4")
    assert s["code"] == code
    assert s["enhanced"] is (code == "ENHANCED")
    if unc is None and dev is not None:
        assert "uncertainty unavailable" in s["rule"]


def test_rule_is_the_existing_verification_criterion():
    # signal-v1 reuses the verify-v2 weak-signal factor; no new threshold was introduced
    assert V.ENHANCEMENT_UNCERTAINTY_FACTOR == 2.0


def test_non_methane_uses_sign_only():
    assert V.signal_for(_f("P", 0.4, None, pollutant="NO2"), "NO2")["code"] == "ENHANCED"
    assert V.signal_for(_f("P", -0.4, None, pollutant="NO2"), "NO2")["code"] == "NOT_ELEVATED"


def test_all_model_only_is_not_an_enhancement_and_findings_are_kept():
    r = {"status": "ENHANCEMENT_DETECTED", "findings": [_f("LF-01", -2.637, 1.819), _f("LF-02", -0.223, 1.875)]}
    block = V.classify_result(r)
    assert r["status"] == "MODEL_ANOMALY_NO_ENHANCEMENT" == block["status"]
    assert r["status_as_stored"] == "ENHANCEMENT_DETECTED"
    assert len(r["findings"]) == 2  # preserved, not removed
    assert all(f["finding_type"] == "MODEL_ANOMALY" for f in r["findings"])
    assert block["enhanced_findings"] == 0 and block["model_only_findings"] == 2
    for f in r["findings"]:  # no illustrative plume suggesting elevated methane
        assert f["visual"]["plume"] == "NONE" and f["visual"]["plume_suppressed"] == "ILLUSTRATIVE"


def test_mixed_result_counts_enhancements():
    r = {"status": None, "findings": [_f("LF-01", 5.845, 1.645), _f("LF-05", 2.483, 1.952), _f("LF-06", 0.288, 1.532)]}
    block = V.classify_result(r)
    assert r["status"] == "ENHANCEMENT_DETECTED"
    assert (block["enhanced_findings"], block["model_only_findings"]) == (1, 2)
    assert r["findings"][0]["visual"]["plume"] == "ILLUSTRATIVE"  # a measured enhancement keeps its plume
    assert "status_as_stored" not in r


def test_no_findings_and_insufficient_statuses():
    r = {"status": "NO_ENHANCEMENT_DETECTED", "findings": []}
    assert V.classify_result(r)["status"] == "NO_ENHANCEMENT_DETECTED"
    for st in ("INSUFFICIENT_EVIDENCE", "LIVE_DATA_UNAVAILABLE"):
        r = {"status": st, "findings": []}
        V.classify_result(r)
        assert r["status"] == st


def test_classification_is_idempotent():
    r = {"status": "ENHANCEMENT_DETECTED", "findings": [_f("LF-01", -1.0)]}
    V.classify_result(r)
    once = copy.deepcopy(r)
    V.classify_result(r)
    assert r == once


def test_headline_never_calls_below_baseline_elevated():
    from app.live_pipeline import methane_headline
    r = {"status": None, "findings": [_f("LF-01", -2.637, 1.819), _f("LF-02", -0.223, 1.875)]}
    V.classify_result(r)
    h = methane_headline(r).lower()
    assert "in none of them is methane clearly higher than normal" in h and "computer flags only" in h
    r = {"status": None, "findings": [_f("LF-01", 5.8, 1.6), _f("LF-02", -0.2, 1.9)]}
    V.classify_result(r)
    assert methane_headline(r).startswith("More methane than normal found in 1 of the 2")


# ------------------------------------------------------------------ stored data (skipped when the DB has no such rows)

def _db_rows(sql, args=()):
    from app.db import connect, rows
    conn = connect()
    try:
        return rows(conn, sql, args)
    finally:
        conn.close()


def test_stored_status_migration_is_audited_and_consistent():
    from app.live_pipeline import reclassify_stored_statuses
    assert reclassify_stored_statuses()["changed"] == 0  # already applied at startup; idempotent
    bad = _db_rows("""SELECT r.investigation_id FROM live_status_revision r JOIN live_investigation i ON i.id = r.investigation_id
                      WHERE i.status != r.new_status""")
    assert bad == []


def test_old_model_only_investigation_reads_consistently(client):
    rs = _db_rows("SELECT id FROM live_investigation WHERE status='MODEL_ANOMALY_NO_ENHANCEMENT' ORDER BY created_at DESC LIMIT 3")
    if not rs:
        pytest.skip("no stored model-only investigation in this database")
    for r in rs:
        d = client.get(f"/api/live/investigations/{r['id']}").json()
        assert d["status"] == "MODEL_ANOMALY_NO_ENHANCEMENT"
        assert d["findings"], "findings must be preserved"
        assert all(not f["signal"]["enhanced"] for f in d["findings"])
        assert "enhancement detected" not in d["headline"].lower() and "more methane than normal found" not in d["headline"].lower()
        assert all("methane anomaly" not in f["verification"]["label"].lower() or "model anomaly" in f["verification"]["label"].lower()
                   for f in d["findings"])


def test_pdf_report_for_model_only_investigation(client, tmp_path):
    rs = _db_rows("SELECT id FROM live_investigation WHERE status='MODEL_ANOMALY_NO_ENHANCEMENT' ORDER BY created_at DESC LIMIT 1")
    if not rs:
        pytest.skip("no stored model-only investigation in this database")
    r = client.get(f"/api/live/investigations/{rs[0]['id']}/report")
    assert r.status_code == 200 and r.content[:4] == b"%PDF"
    from pdftext import pdf_text
    out = tmp_path / "r.pdf"
    out.write_bytes(r.content)
    text = pdf_text(out).replace(" ", "")
    assert "MODELANOMALYWITHOUTMETHANEENHANCEMENT" in text
    assert "Modelanomalywithoutenhancement" in text
    assert "ANOMALYDETECTED(atmosphericmethaneenhancement" not in text


def test_events_only_from_measured_enhancements():
    from app.intelligence import build_events
    build_events(force=True)
    obs = _db_rows("SELECT investigation_id, finding_ref FROM methane_event_observation")
    if not obs:
        pytest.skip("no events built")
    by_inv: dict[str, set] = {}
    for o in obs:
        by_inv.setdefault(o["investigation_id"], set()).add(o["finding_ref"])
    for inv_id, refs in list(by_inv.items())[:40]:
        res = json.loads(_db_rows("SELECT result_json FROM live_investigation WHERE id=?", (inv_id,))[0]["result_json"])
        for f in res["findings"]:
            if f["ref"] in refs:
                assert V.signal_for(f, "CH4")["enhanced"], f"{inv_id} {f['ref']} is in an event without an enhancement"
