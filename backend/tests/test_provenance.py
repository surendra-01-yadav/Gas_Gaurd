"""Cross-source provenance and acquisition independence (app.provenance).

Rule tests run on an in-memory database with records shaped like the stored Carbon Mapper / NASA EMIT rows (they exist
only inside these tests). Real-data tests check invariants on the project database without modifying observations.
"""
from __future__ import annotations

import json
import sqlite3

import pytest

from app import provenance as P
from app.db import DB_PATH

SCHEMA = """CREATE TABLE ground_truth_observation (id INTEGER PRIMARY KEY, source TEXT, source_id TEXT, kind TEXT, pollutant TEXT,
lat REAL, lon REAL, observed_at TEXT, value REAL, unit TEXT, uncertainty REAL, quality TEXT, raw_json TEXT, retrieved_at TEXT, run_id INTEGER)"""


def _db(records):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute(SCHEMA)
    for i, r in enumerate(records, 1):
        conn.execute("INSERT INTO ground_truth_observation (id, source, source_id, kind, pollutant, lat, lon, observed_at, raw_json, retrieved_at) "
                     "VALUES (?,?,?,?,?,?,?,?,?,?)", (i, r["source"], r["source_id"], "independent_remote_measurement", "CH4", r["lat"], r["lon"],
                                                       r["observed_at"], json.dumps(r.get("raw", {})), "2026-11-19T00:00:00Z"))
    return conn


def cm(pid, lat, lon, t, inst="emi", bounds=None):
    raw = {"plume_id": pid, "instrument": inst, "platform": "ISS" if inst == "emi" else "Tanager", "provider": "NASA-JPL EMIT" if inst == "emi" else "Planet"}
    if bounds:
        raw["plume_bounds"] = json.dumps(bounds)
    return {"source": "carbon_mapper", "source_id": pid, "lat": lat, "lon": lon, "observed_at": t, "raw": raw}


def emit(title, lat, lon, t):
    return {"source": "nasa_emit_plm", "source_id": title, "lat": lat, "lon": lon, "observed_at": t}


def _decisions(conn):
    return {(r["obs_a"], r["obs_b"]): r["decision"] for r in conn.execute("SELECT * FROM gt_crosssource_match")}


def _groups(conn):
    return {r["obs_id"]: r["group_id"] for r in conn.execute("SELECT * FROM gt_acquisition_group")}


def test_same_acquisition_across_two_providers_is_one_acquisition():
    conn = _db([cm("emi20240125t090838p06003-A", 25.796, 68.698, "2024-01-25T09:08:38Z", bounds=[68.68, 25.78, 68.72, 25.81]),
                emit("EMIT_L2B_CH4PLM_002_20240125T090838_002235", 25.786, 68.702, "2024-01-25T09:08:38.000Z")])
    s = P.rebuild(conn)
    assert _decisions(conn)[(1, 2)] == "CONFIRMED_DUPLICATE"
    assert s["independent_acquisitions"] == 1
    g = _groups(conn)
    assert g[1] == g[2] == "EMIT:20240125T090838"


def test_same_plume_from_different_platforms_counts_twice():
    # Tanager and EMIT over the same site four days apart: two acquisitions of possibly the same source
    conn = _db([cm("tan20240224t051000c00s1001-A", 27.967, 69.810, "2024-02-24T05:10:00Z", inst="tan"),
                emit("EMIT_L2B_CH4PLM_002_20240228T043521_002794", 27.962, 69.776, "2024-02-28T04:35:21Z")])
    s = P.rebuild(conn)
    assert _decisions(conn)[(1, 2)] == "INDEPENDENT_ACQUISITIONS"
    assert s["independent_acquisitions"] == 2


def test_nearby_but_independent_acquisitions_are_not_merged():
    # same instrument, same site, different overpasses (3.9 days)
    conn = _db([cm("emi20240224t060941p04008-A", 27.967, 69.81, "2024-02-24T06:09:41Z"),
                cm("emi20240228t043521p03003-A", 27.969, 69.81, "2024-02-28T04:35:21Z")])
    P.rebuild(conn)
    assert _decisions(conn)[(1, 2)] == "INDEPENDENT_ACQUISITIONS"
    assert len(set(_groups(conn).values())) == 2


def test_missing_acquisition_identifier_gives_at_most_probable():
    # an EMIT record without a parseable title, same instrument, same second, 1 km apart
    conn = _db([cm("emi20240125t090838p06003-A", 25.796, 68.698, "2024-01-25T09:08:38Z"),
                emit("EMIT plume (unnamed granule)", 25.787, 68.700, "2024-01-25T09:08:38Z")])
    P.rebuild(conn)
    assert _decisions(conn)[(1, 2)] == "PROBABLE_DUPLICATE"


def test_slight_coordinate_difference_within_plume_bounds_is_confirmed():
    conn = _db([cm("emi20240228t043521p03003-A", 27.969, 69.810, "2024-02-28T04:35:21Z", bounds=[69.74, 27.93, 69.83, 27.99]),
                emit("EMIT_L2B_CH4PLM_002_20240228T043521_002794", 27.962, 69.776, "2024-02-28T04:35:21Z")])
    P.rebuild(conn)
    assert _decisions(conn)[(1, 2)] == "CONFIRMED_DUPLICATE"


def test_different_scene_timestamps_are_not_duplicates():
    # same orbit pass, 11 s and 120 km apart: different scenes and plumes
    conn = _db([cm("emi20240418t084020p06016-A", 27.97, 69.81, "2024-04-18T08:40:20Z"),
                emit("EMIT_L2B_CH4PLM_002_20240418T084009_003521", 28.922, 69.117, "2024-04-18T08:40:09Z")])
    s = P.rebuild(conn)
    assert (1, 2) not in _decisions(conn)
    assert s["independent_acquisitions"] == 2


def test_ambiguous_two_by_two_is_assigned_one_to_one():
    # one scene with two plumes in each source: each record is the duplicate of at most one other
    conn = _db([cm("emi20240224t060941p04008-A", 27.967, 69.810, "2024-02-24T06:09:41Z"),
                cm("emi20240224t060941p04008-B", 27.968, 69.725, "2024-02-24T06:09:41Z"),
                emit("EMIT_L2B_CH4PLM_002_20240224T060941_002818", 27.968, 69.819, "2024-02-24T06:09:41Z"),
                emit("EMIT_L2B_CH4PLM_002_20240224T060941_002820", 27.976, 69.670, "2024-02-24T06:09:41Z")])
    s = P.rebuild(conn)
    d = _decisions(conn)
    assert d[(1, 3)] == "CONFIRMED_DUPLICATE"
    assert d[(2, 4)] == "PROBABLE_DUPLICATE"
    assert d[(2, 3)] == d[(1, 4)] == "SAME_ACQUISITION_DISTINCT_PLUME"
    assert d[(1, 2)] == "SAME_ACQUISITION_DISTINCT_PLUME"  # same provider, separately listed plumes
    assert s["independent_acquisitions"] == 1  # one scene = one acquisition, whatever the number of plumes


def test_reprocessing_is_idempotent_and_preserves_originals():
    recs = [cm("emi20240125t090838p06003-A", 25.796, 68.698, "2024-01-25T09:08:38Z"),
            emit("EMIT_L2B_CH4PLM_002_20240125T090838_002235", 25.786, 68.702, "2024-01-25T09:08:38.000Z")]
    conn = _db(recs)
    before = [tuple(r) for r in conn.execute("SELECT * FROM ground_truth_observation ORDER BY id")]
    a = P.rebuild(conn)
    b = P.rebuild(conn)
    assert a == b
    assert conn.execute("SELECT COUNT(*) FROM gt_crosssource_match").fetchone()[0] == 1
    assert [tuple(r) for r in conn.execute("SELECT * FROM ground_truth_observation ORDER BY id")] == before
    prov = {r["source_id"]: dict(r) for r in conn.execute("SELECT * FROM gt_observation_provenance")}
    assert prov["emi20240125t090838p06003-A"]["instrument"] == "EMIT" and prov["emi20240125t090838p06003-A"]["platform"] == "ISS"
    assert prov["EMIT_L2B_CH4PLM_002_20240125T090838_002235"]["acquisition_id"] == "EMIT:20240125T090838"


def test_real_data_duplicates_collapse_and_observations_untouched():
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    n_before = conn.execute("SELECT COUNT(*) FROM ground_truth_observation").fetchone()[0]
    s1 = P.rebuild(conn)
    s2 = P.rebuild(conn)
    assert s1 == s2
    assert conn.execute("SELECT COUNT(*) FROM ground_truth_observation").fetchone()[0] == n_before
    if s1["by_source"].get("nasa_emit_plm"):
        # every EMIT plume complex that Carbon Mapper republished is recognised as the same acquisition
        x = conn.execute("""SELECT COUNT(*) FROM gt_crosssource_match m JOIN ground_truth_observation a ON a.id=m.obs_a JOIN ground_truth_observation b ON b.id=m.obs_b
                            WHERE m.rules_version=? AND a.source<>b.source AND m.decision IN ('CONFIRMED_DUPLICATE','PROBABLE_DUPLICATE')""", (P.RULES,)).fetchone()[0]
        assert x >= 1
    assert s1["independent_acquisitions"] < s1["records_examined"]
    conn.close()


def test_group_records_counts_acquisitions_not_records():
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    P.rebuild(conn)
    pair = conn.execute("""SELECT a.source sa, a.source_id ia, b.source sb, b.source_id ib FROM gt_crosssource_match m
                           JOIN ground_truth_observation a ON a.id=m.obs_a JOIN ground_truth_observation b ON b.id=m.obs_b
                           WHERE m.rules_version=? AND m.decision='CONFIRMED_DUPLICATE' LIMIT 1""", (P.RULES,)).fetchone()
    conn.close()
    if not pair:
        pytest.skip("no confirmed cross-source duplicate in the stored data")
    g = P.group_records([{"source": pair["sa"], "source_id": pair["ia"], "distance_km": 3.0},
                         {"source": pair["sb"], "source_id": pair["ib"], "distance_km": 4.0},
                         {"source": pair["sa"], "source_id": pair["ia"], "distance_km": 3.0}])  # same record reached twice
    assert len(g["records"]) == 2
    assert g["independent_acquisitions"] == 1 and g["same_acquisition_records"] == 1
    assert {r["duplicate_status"] for r in g["records"]} == {"PRIMARY", "SAME_ACQUISITION"}


def test_verification_counts_independent_acquisitions(monkeypatch):
    from datetime import datetime, timezone
    from app import verification as V
    import app.ground_truth as GT
    acq = datetime(2024, 1, 25, 9, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(GT, "plumes_near", lambda *a, **k: [
        {"source": "carbon_mapper", "source_id": "emi20240125t090838p06003-A", "lat": 25.796, "lon": 68.698, "observed_at": "2024-01-25T09:08:38Z"},
        {"source": "nasa_emit_plm", "source_id": "EMIT_L2B_CH4PLM_002_20240125T090838_002235", "lat": 25.786, "lon": 68.702, "observed_at": "2024-01-25T09:08:38.000Z"}])
    f = {"lat": 25.79, "lon": 68.70, "nearby_plumes": [{"plume_id": "emi20240125t090838p06003-A", "observed_at": "2024-01-25T09:08:38Z", "distance_km": 0.8}]}
    pe = V.plume_evidence(f, acq)
    assert len(pe["records"]) == 2  # the live lookup of the same Carbon Mapper plume is not a third record
    assert pe["independent_acquisitions"] == 1
