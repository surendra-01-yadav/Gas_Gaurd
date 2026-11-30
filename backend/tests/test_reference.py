"""Phase 3: reference-detection ingestion, de-duplication, matching and benchmark outputs."""
import json
import sqlite3

import pytest

CSV_SRON = ",date,time_UTC,lat,lon,source_rate_t/h,uncertainty_t/h\n0,20240719,11:09:39,22.97,72.60,10,6\n1,20240720,04:02:31,26.42,80.23,31,12\n"
CSV_CAMS = ("id,date,time_UTC,lat,lon,source_rate_t/h,uncertainty_t/h,source_type,source_country\n"
            "35155_32_20_2704_160_S5P,20240719,11:09:39,22.97,72.60,10,6,Landfill,India\n")


@pytest.fixture()
def tmp_db(tmp_path, monkeypatch):
    """Isolated SQLite file so ingestion logic can be exercised without touching the project database."""
    import app.reference_detections as rd
    path = tmp_path / "ref.db"

    def connect():
        conn = sqlite3.connect(path)
        conn.row_factory = sqlite3.Row
        return conn
    monkeypatch.setattr(rd, "connect", connect)
    monkeypatch.setattr(rd, "REF_DIR", tmp_path / "files")
    monkeypatch.setattr(rd, "ROOT", tmp_path)
    rd.init_reference_schema()
    return connect


def test_parse_validates_and_normalises():
    from app.reference_detections import parse_rows
    good, bad = parse_rows(CSV_SRON + "2,notadate,xx,1,2,3,4\n3,20240721,10:00:00,95.0,10,5,1\n", "sron_weekly")
    assert len(good) == 2 and len(bad) == 2
    assert good[0]["detected_at_utc"] == "2024-07-19T11:09:39Z" and good[0]["record_key"] == "20240719T110939_22.97_72.60"
    assert {b["reason"].split(" ")[0] for b in bad} == {"unparseable", "invalid"}
    cams, _ = parse_rows(CSV_CAMS, "cams_hotspot")
    assert cams[0]["record_key"] == "35155_32_20_2704_160_S5P" and cams[0]["orbit"] == 35155 and cams[0]["source_type"] == "Landfill"


def test_ingestion_is_idempotent_and_tracks_versions(tmp_db):
    import app.reference_detections as rd
    conn = tmp_db()
    fid, new = rd._store_file(conn, "sron_weekly", "u", "f1.csv", CSV_SRON.encode(), None)
    assert new
    recs, bad = rd.parse_rows(CSV_SRON, "sron_weekly")
    first = rd._upsert(conn, "sron_weekly", fid, recs, bad)
    conn.commit()
    # same bytes again: the file is recognised and nothing is duplicated
    fid2, new2 = rd._store_file(conn, "sron_weekly", "u", "f1.csv", CSV_SRON.encode(), None)
    again = rd._upsert(conn, "sron_weekly", fid2, recs, bad)
    conn.commit()
    assert first["new"] == 2 and not new2 and fid2 == fid and again["new"] == 0 and again["unchanged"] == 2
    # a revised file with a changed rate creates a new version, history kept
    revised = CSV_SRON.replace(",10,6", ",12,6")
    fid3, _ = rd._store_file(conn, "sron_weekly", "u", "f1_v2.csv", revised.encode(), None)
    r3, b3 = rd.parse_rows(revised, "sron_weekly")
    upd = rd._upsert(conn, "sron_weekly", fid3, r3, b3)
    conn.commit()
    assert upd["updated"] == 1
    n = conn.execute("SELECT COUNT(*) FROM reference_detection").fetchone()[0]
    versions = conn.execute("SELECT rate_t_h FROM reference_detection_version ORDER BY id").fetchall()
    assert n == 2 and [v[0] for v in versions][-2:] != [None, None] and 10.0 in [v[0] for v in versions] and 12.0 in [v[0] for v in versions]
    conn.close()


def test_cross_source_duplicates_become_one_event(tmp_db, monkeypatch):
    import app.reference_detections as rd
    conn = tmp_db()
    f1, _ = rd._store_file(conn, "sron_weekly", "u", "s.csv", CSV_SRON.encode(), None)
    rd._upsert(conn, "sron_weekly", f1, *rd.parse_rows(CSV_SRON, "sron_weekly"))
    f2, _ = rd._store_file(conn, "cams_hotspot", "u", "c.csv", CSV_CAMS.encode(), None)
    rd._upsert(conn, "cams_hotspot", f2, *rd.parse_rows(CSV_CAMS, "cams_hotspot"))
    conn.commit()
    conn.close()
    res = rd.assign_events()
    assert res["records"] == 3 and res["events"] == 2 and res["cross_source_events"] == 1
    assert rd.assign_events()["events"] == 2  # deterministic re-run


def test_project_reference_tables_are_populated_and_isolated():
    from app.db import connect
    conn = connect()
    n_ref = conn.execute("SELECT COUNT(*) FROM reference_detection").fetchone()[0]
    files = conn.execute("SELECT COUNT(*), SUM(size_bytes > 0) FROM reference_source_file").fetchone()
    leaked = conn.execute("SELECT COUNT(*) FROM external_observation WHERE source_code IN ('sron_weekly','cams_hotspot')").fetchone()[0]
    dup = conn.execute("SELECT COUNT(*) FROM (SELECT source_code, record_key, COUNT(*) c FROM reference_detection GROUP BY 1,2 HAVING c>1)").fetchone()[0]
    conn.close()
    assert n_ref > 10_000 and files[0] >= 200 and files[0] == files[1]
    assert leaked == 0 and dup == 0  # never merged into the training tables; unique per source record


def test_incremental_sron_run_downloads_nothing_new_when_up_to_date():
    from app.reference_detections import ingest_sron
    rep = ingest_sron()
    assert rep["status"] in ("ok", "partial")
    # Known files are skipped; new rows may only come from newly published weekly files. (The former cap of 30 rows
    # was a data-volume assumption: on 2026-11-17 one real new SRON week held 69 detections.)
    assert rep["files_skipped_known"] >= 200
    assert rep["files_downloaded"] <= 5  # only weeks published since the previous run
    if rep["files_downloaded"] == 0:
        assert rep["records"]["new"] == 0 and rep["records"]["updated"] == 0


def test_benchmark_outputs_are_honest_and_complete():
    from app.reference_benchmark import BENCH_DIR
    bench = json.loads((BENCH_DIR / "benchmark.json").read_text(encoding="utf-8"))
    ready = json.loads((BENCH_DIR / "training_readiness.json").read_text(encoding="utf-8"))
    cov = json.loads((BENCH_DIR / "india_coverage.json").read_text(encoding="utf-8"))
    assert "not independent validation" in bench["independence_statement"]
    assert set(bench["categories"]) <= {"matched", "unmatched_reference", "uncertain_match (neighbouring cell flagged, source near cell edge)",
                                        "uncertain_match (neighbouring cell flagged)", "insufficient_coverage (outside archive grid)",
                                        "insufficient_coverage (no valid retrieval that month)"}
    assert "false_positive" not in json.dumps(bench["gasguard_only_flags"]).replace("false positives", "")
    assert ready["criteria"]["labels_independent_of_feature_sensor"] is False
    assert "No model is trained" in ready["proposed_protocol"]["not_done_now"]
    assert cov["india"]["duplicates"]["cross_source_events"] > 0


def test_benchmark_left_active_models_unchanged():
    from app.ml_satellite import _active_model
    from app.ml_supervised import load_active_supervised
    reg, _ = load_active_supervised()
    assert (reg["name"], reg["version"]) == ("s5p_ch4_plume_xgb", "v2.0.1")
    assert _active_model()["version"] == "v1.0.0"


def test_reference_layer_api(client):
    r = client.get("/api/layers/tropomi_reference_plumes", params={"state": "Gujarat", "period_start": "2025-01-01", "period_end": "2025-12-31"})
    assert r.status_code == 200
    body = r.json()
    assert body["metadata"]["matched"] > 0
    p = body["features"][0]["properties"]
    assert p["kind"] == "reference_detection" and "Not a confirmed leak" in p["independence"] and "Not a facility" in p["location_note"]
    assert all(f["properties"]["detected_at_utc"][:4] == "2025" for f in body["features"])
    cams = client.get("/api/layers/tropomi_reference_plumes", params={"state": "Gujarat", "source": "cams_hotspot"}).json()
    assert all("cams_hotspot" in f["properties"]["sources"] for f in cams["features"])
    assert client.get("/api/layers/tropomi_reference_plumes", params={"state": "Gujarat", "source": "x"}).status_code == 400
    assert client.get("/api/reference/benchmark").status_code == 200
    assert client.get("/api/reference/summary").json()["independence_levels"]["TROPOMI_DERIVED"]["rank"] == 3
