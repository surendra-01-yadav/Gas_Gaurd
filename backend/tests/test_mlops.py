"""ML lifecycle: governance (lifecycle, gated promotion, rollback), methane v3 study record, artifact reproducibility,
ground-truth connectors, drift monitoring, job audit trail, database mode, API input safety.

Test-only registry rows / connector records use the pipeline 'pytest_pipeline' and the source 'pytest_gt' and are removed
afterwards. Real models and observations are never modified.
"""
import json
import sqlite3
import time
from pathlib import Path

import numpy as np
import pytest

from app.db import DB_PATH


def _db():
    return sqlite3.connect(DB_PATH, timeout=30)


# ---------------------------------------------------------------- governance
def test_registry_lifecycle_and_single_active_per_pipeline(client):
    reg = client.get("/api/ml/registry").json()
    assert set(reg["statuses"]) == {"EXPERIMENTAL", "CANDIDATE", "ACTIVE", "RETIRED"}
    by = {}
    for m in reg["models"]:
        assert m["status"] in reg["statuses"]
        if m["status"] == "ACTIVE":
            by[m["pipeline"]] = by.get(m["pipeline"], 0) + 1
        assert (m["status"] == "ACTIVE") == bool(m["active"])
    assert all(n == 1 for n in by.values())
    v201 = next(m for m in reg["models"] if m["name"] == "s5p_ch4_plume_xgb" and m["version"] == "v2.0.1")
    assert v201["status"] == "ACTIVE"  # the new candidate did not displace it


def test_new_models_cannot_be_registered_active():
    from app.governance import register_model
    with pytest.raises(ValueError):
        register_model(name="x", version="v0", pipeline="pytest_pipeline", algorithm="a", dataset="d", train=("a", "b"), test=("c", "d"),
                       n_train=1, n_test=1, features=[], params={}, metrics={}, limitations="", artifact_path="", status="ACTIVE")


def test_gate_failing_candidate_is_refused(client):
    c = _db()
    cand = c.execute("SELECT id FROM model_registry WHERE name='s5p_ch4_plume_hgb' AND version='v3.0.0'").fetchone()
    c.close()
    assert cand, "methane v3 candidate missing"
    r = client.post(f"/api/ml/models/{cand[0]}/promote")
    assert r.status_code == 409 and "gate" in r.json()["detail"]
    reg = {m["id"]: m for m in client.get("/api/ml/registry").json()["models"]}
    assert reg[cand[0]]["status"] == "CANDIDATE" and not reg[cand[0]]["active"]


def test_promotion_and_rollback_on_a_test_pipeline(tmp_path):
    from app import governance as g
    ids = []
    try:
        for i in (1, 2):
            meta = tmp_path / f"m{i}.json"
            meta.write_text(json.dumps({"promotion_gate": {"eligible_for_promotion": True}}))
            ids.append(g.register_model(name="pytest_model", version=f"v0.0.{i}", pipeline="pytest_pipeline", algorithm="test", dataset="none",
                                        train=("a", "b"), test=("c", "d"), n_train=0, n_test=0, features=[], params={}, metrics={},
                                        limitations="test only", artifact_path=str(meta), status="CANDIDATE"))
        g.promote(ids[0])
        g.promote(ids[1])
        st = {m["id"]: m["status"] for m in g.registry() if m["pipeline"] == "pytest_pipeline"}
        assert st == {ids[0]: "RETIRED", ids[1]: "ACTIVE"}
        g.rollback("pytest_pipeline")
        st = {m["id"]: m["status"] for m in g.registry() if m["pipeline"] == "pytest_pipeline"}
        assert st == {ids[0]: "ACTIVE", ids[1]: "RETIRED"}
        with pytest.raises(FileExistsError):  # versions are never overwritten
            g.register_model(name="pytest_model", version="v0.0.1", pipeline="pytest_pipeline", algorithm="t", dataset="", train=("a", "b"),
                             test=("c", "d"), n_train=0, n_test=0, features=[], params={}, metrics={}, limitations="", artifact_path="")
    finally:
        c = _db()
        c.execute("DELETE FROM model_registry WHERE pipeline='pytest_pipeline'")
        c.execute("DELETE FROM model_promotion_log WHERE model_id IN (%s)" % ",".join(str(i) for i in ids or [0]))
        c.commit()
        c.close()


# ---------------------------------------------------------------- methane v3 study
def _latest_study():
    p = sorted(Path("data/processed/supervised/experiments").glob("methane_v3_2*.json"))
    assert p, "methane v3 study record missing"
    return json.loads(p[-1].read_text(encoding="utf-8"))


def test_methane_study_protocol_and_leakage_audit():
    r = _latest_study()
    assert "spatially blocked CV" in r["protocol"] and "independent test" in r["protocol"]
    la = r["leakage_audit"]
    assert la["duplicate_cell_months"] == 0 and la["features_contain_location_or_time"] is False
    assert not any(f in r["features"] for f in ("lat", "lon", "period", "month", "state", "grid_cell", "block"))
    for algo in ("logistic", "xgboost", "hist_gb", "random_forest", "extra_trees"):
        cv = r["spatial_cv_dev"][algo]
        assert cv["folds"] == 15 and 0 <= cv["ap_mean"] <= 1
    t = r["test"]["candidate"]
    assert t["pr_auc_ci95"][0] <= t["ap"] <= t["pr_auc_ci95"][1] and t["resamples"] >= 900
    assert r["sizes"]["test"]["positives"] == 86  # the independent temporal test set is unchanged


def test_candidate_artifact_reproducible_and_consistent():
    import joblib

    from app.ml_methane_v3 import _X, _build
    from app.ml_supervised import apply_label_policy, load_dataset
    b = joblib.load("data/models/s5p_ch4_plume_hgb_v3.0.0.joblib")
    data = apply_label_policy(load_dataset(), "v2_original")
    test = data[(data["split"] == "test") & data["label"].isin([0, 1])].head(300)
    X = _X(test, b["medians"], b["features"])
    p1, p2 = b["model"].predict_proba(X)[:, 1], b["model"].predict_proba(X)[:, 1]
    assert np.array_equal(p1, p2)  # inference consistency
    dev = data[data["split"].isin(["train", "validation"]) & data["label"].isin([0, 1])].copy()
    dev["label"] = dev["label"].astype(int)
    sub = dev.sample(3000, random_state=0)
    med = sub[b["features"]].median().to_dict()
    pw = float((sub["label"] == 0).sum() / max(1, (sub["label"] == 1).sum()))
    a = _build("hist_gb", pw, 42).fit(_X(sub, med, b["features"]), sub["label"]).predict_proba(X)[:, 1]
    c = _build("hist_gb", pw, 42).fit(_X(sub, med, b["features"]), sub["label"]).predict_proba(X)[:, 1]
    assert np.allclose(a, c)  # same data + seed -> same model


def test_candidate_metadata_records_gate_and_head_to_head():
    m = json.loads(Path("data/models/s5p_ch4_plume_hgb_v3.0.0.json").read_text(encoding="utf-8"))
    assert m["promotion_gate"]["eligible_for_promotion"] is False
    assert m["head_to_head_vs_active"]["active"]["model"] == "s5p_ch4_plume_xgb v2.0.1"
    assert "Not a pipeline-leak label" in m["label_definition"]


# ---------------------------------------------------------------- ground truth
def test_connectors_without_credentials_store_nothing(monkeypatch):
    from app.ground_truth import CONNECTORS
    for src in ("openaq", "cpcb"):
        monkeypatch.delenv(CONNECTORS[src].credential_env, raising=False)
        c = _db()
        before = c.execute("SELECT COUNT(*) FROM ground_truth_observation WHERE source=?", (src,)).fetchone()[0]
        c.close()
        r = CONNECTORS[src].run()
        assert r["status"] == "CREDENTIAL_REQUIRED"
        c = _db()
        assert c.execute("SELECT COUNT(*) FROM ground_truth_observation WHERE source=?", (src,)).fetchone()[0] == before
        c.execute("DELETE FROM ground_truth_run WHERE id=?", (r["run_id"],))  # test-created run: removed so status shows real runs
        c.commit()
        c.close()


def test_connector_validation_and_dedup():
    from datetime import datetime, timezone

    from app.ground_truth import Connector

    class T(Connector):
        source, kind = "pytest_gt", "independent_remote_measurement"

        def fetch(self, start, end):
            return [{"id": "a", "lat": 22.0, "lon": 72.0, "t": "2026-01-01T00:00:00Z"},
                    {"id": "b", "lat": 60.0, "lon": 10.0, "t": "2026-01-01T00:00:00Z"},  # outside India -> rejected
                    {"id": None, "lat": 22.0, "lon": 72.0, "t": "2026-01-01T00:00:00Z"}], 1  # no id -> rejected

        def normalise(self, r):
            return {"source_id": r["id"], "pollutant": "CH4", "lat": r["lat"], "lon": r["lon"], "observed_at": r["t"]}
    try:
        s = datetime(2025, 12, 1, tzinfo=timezone.utc)
        r1, r2 = T().run(start=s), T().run(start=s)
        assert (r1["inserted"], r1["rejected"]) == (1, 2) and (r2["inserted"], r2["duplicates"]) == (0, 1)
    finally:
        c = _db()
        c.execute("DELETE FROM ground_truth_observation WHERE source='pytest_gt'")
        c.execute("DELETE FROM ground_truth_run WHERE source='pytest_gt'")
        c.commit()
        c.close()


def test_ground_truth_status_reports_real_coverage(client):
    st = {c["source"]: c for c in client.get("/api/ground-truth/status").json()["connectors"]}
    assert set(st) >= {"carbon_mapper", "nasa_emit_plm", "openaq", "cpcb", "ecostress"}
    assert st["carbon_mapper"]["records"] > 1000 and st["carbon_mapper"]["kind"] == "independent_remote_measurement"
    assert st["openaq"]["credential"]["env"] == "OPENAQ_API_KEY" and st["cpcb"]["kind"] == "surface_monitor"


# ---------------------------------------------------------------- monitoring
def test_psi_behaves():
    from app.monitoring import psi
    rng = np.random.default_rng(0)
    a = rng.normal(0, 1, 5000)
    assert psi(a, rng.normal(0, 1, 5000)) < 0.05
    assert psi(a, rng.normal(1.5, 1, 5000)) > 0.25
    assert psi(a[:10], a[:10]) is None  # too few values -> no verdict


def test_drift_report_never_claims_degradation(client):
    d = client.get("/api/monitoring/drift").json()
    assert "not proof of model degradation" in d["principle"]
    assert "seasonally matched" in d["methane"]["reference"]


# ---------------------------------------------------------------- jobs, database, API safety
def test_failed_job_is_recorded_as_failed(client, monkeypatch):
    monkeypatch.delenv("OPENAQ_API_KEY", raising=False)
    r = client.post("/api/ground-truth/openaq/run")
    assert r.status_code == 200
    for _ in range(30):
        jobs = client.get("/api/jobs", params={"limit": 20}).json()["jobs"]
        j = next((x for x in jobs if x["job_key"] == "ground_truth:openaq"), None)
        if j and j["status"] != "running":
            break
        time.sleep(0.5)
    assert j and j["status"] == "failed" and j["finished_at"]
    c = _db()  # remove the test-created rows (job record and the CREDENTIAL_REQUIRED run)
    c.execute("DELETE FROM job_run WHERE id=?", (j["id"],))
    c.execute("DELETE FROM ground_truth_run WHERE source='openaq' AND status='CREDENTIAL_REQUIRED' AND started_at >= ?", (j["started_at"],))
    c.commit()
    c.close()


def test_database_mode_and_integrity():
    c = _db()
    assert c.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    assert c.execute("PRAGMA quick_check").fetchone()[0] == "ok"
    assert c.execute("SELECT COUNT(*) FROM external_observation").fetchone()[0] == 96278
    c.close()


def test_api_input_safety(client):
    assert client.post("/api/ml/pipelines/x;drop table/rollback").status_code in (400, 404)
    assert client.get("/api/ml/experiments/999999").status_code == 404
    assert client.get("/api/pollutants/NO2' OR '1'='1/report").status_code in (400, 404)
    assert client.get("/api/context/thermal", params={"lat": "abc", "lon": 1}).status_code == 422
    assert client.post("/api/ground-truth/..%2F..%2Fetc/run").status_code == 404


# ---------------------------------------------------------------- surface monitors (OpenAQ / CPCB), when keys are configured
def _has(source):
    c = _db()
    n = c.execute("SELECT COUNT(*) FROM ground_truth_observation WHERE source=?", (source,)).fetchone()[0]
    c.close()
    return n


@pytest.mark.skipif(not _has("openaq") and not _has("cpcb"), reason="no surface-monitor data stored (keys not configured)")
def test_surface_monitor_data_is_real_and_scoped():
    c = _db()
    for src in ("openaq", "cpcb"):
        rows_ = c.execute("SELECT pollutant, lat, lon, value, unit FROM ground_truth_observation WHERE source=?", (src,)).fetchall()
        if not rows_:
            continue
        assert {r[0] for r in rows_} <= {"NO2", "SO2", "CO", "O3"}
        assert all(6 <= r[1] <= 38 and 68 <= r[2] <= 98 and r[3] >= 0 for r in rows_)
        assert all(r[4] for r in rows_)
    run = c.execute("SELECT fetched, inserted, duplicates, rejected, skipped_out_of_scope FROM ground_truth_run WHERE source='cpcb' AND status='COMPLETED' "
                    "ORDER BY id DESC LIMIT 1").fetchone()
    c.close()
    if run:
        assert run[0] == run[1] + run[2] + run[3] + (run[4] or 0)  # every fetched record is accounted for


@pytest.mark.skipif(not _has("openaq"), reason="no OpenAQ data stored")
def test_stations_near_compares_like_with_like():
    from app.ground_truth import stations_near
    c = _db()
    lat, lon, t = c.execute("SELECT lat, lon, observed_at FROM ground_truth_observation WHERE source='openaq' AND pollutant='NO2' LIMIT 1").fetchone()
    c.close()
    sn = stations_near("NO2", lat, lon, "2026-01-01T00:00:00Z", "2030-01-01T00:00:00Z")
    assert sn["available"] and sn["stations"]
    for s in sn["stations"]:
        assert s["distance_km"] <= 20 and s["india_median_same_unit"] == sn["units"][s["unit"]]


@pytest.mark.skipif(not _has("openaq"), reason="no OpenAQ data stored")
def test_surface_evidence_in_verification_is_independent_not_confirmation(monkeypatch):
    from app import verification as v
    c = _db()
    lat, lon, t = c.execute("SELECT lat, lon, observed_at FROM ground_truth_observation WHERE source='openaq' AND pollutant='NO2' LIMIT 1").fetchone()
    c.close()
    from tests.test_verification import _finding, _result
    monkeypatch.setattr(v, "repeat_detections", lambda *a, **k: {"distinct_acquisitions": [], "same_acquisition_reprocessed": 0, "overlapping_windows": 0})
    monkeypatch.setattr(v, "fires_in_footprints", lambda findings, s, e: {"available": False, "reason": "test"})
    f = _finding(lat=lat, lon=lon)
    res = _result([f])
    res["observation_window_end"] = t
    f["observation"]["window_end"] = t
    fv = v.assess_result(res)["findings"][0]["verification"]
    item = next(e for e in fv["evidence"] if e["name"] == "Surface monitors near the cell")
    # verify-v6 (2026-11-19): surface monitors are validated surface *context*, one evidence family, never independent
    # corroboration (weak satellite-surface agreement; ~26-30 % of stations exceed 1.5x their regional baseline).
    assert item["kind"] == "surface context" and item["effect"] in ("supports", "neutral", "missing")
    assert item["status"] in ("COMPARABLE_SURFACE_CONTEXT", "INSUFFICIENT_STATION_COVERAGE", "INVALID_OR_UNKNOWN_UNIT", "PROVIDER_UNAVAILABLE")
    assert "one family" in item["family"]
    assert fv["classification"] not in ("CONFIRMED_EMISSION", "HIGH_CONFIDENCE_SUSPECTED") or any(
        e["name"] == "Active fires in the footprint" and e["effect"] == "supports" for e in fv["evidence"])
    if item["status"] == "COMPARABLE_SURFACE_CONTEXT":
        assert "not an emission" in item["detail"] and "µg/m³" in item["detail"]
