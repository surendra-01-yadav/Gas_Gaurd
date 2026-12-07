"""Live investigation workflow tests (Pipeline B).

These tests call the real providers (Earth Engine, Carbon Mapper, NASA CMR,
Open-Meteo, METAR, Overpass). They assert behaviour, not particular methane
values, because the newest observations change every day.
"""
from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone

import pytest

UTC = timezone.utc
HISTORICAL_ARCHIVE_END = "2025-12-31"


def ts(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


# ---------------------------------------------------------------- TEST A
def test_A_gujarat_retrieves_new_observations(gujarat):
    r = gujarat
    assert r["pipeline"] == "B_LIVE"
    assert r["id"].startswith("LIVE-")
    assert r["status"] in {"ENHANCEMENT_DETECTED", "NO_ENHANCEMENT_DETECTED"}
    assert r["freshness"] in {"LIVE", "DELAYED"}
    # genuinely newer than anything in the historical archive
    assert r["observation_time"] > HISTORICAL_ARCHIVE_END
    # refresh=True bypasses the cache: the S5P call must be a real provider request
    s5p = [q for q in r["provider_requests"] if q["provider_code"] == "s5p_tropomi"]
    assert s5p and all(q["status"] == "ok" for q in s5p), s5p
    assert r["cache_hit"] is False
    assert r["coverage"]["cells_with_valid_retrieval"] > 50
    assert r["stored_observations"] == len(r["cells"]) > 0
    assert r["location"]["state"] == "Gujarat"


# ---------------------------------------------------------------- TEST B
def test_B_himachal_coverage_and_freshness(client):
    r = client.post("/api/live/investigations", json={"location": {"kind": "state", "state": "Himachal Pradesh"}}).json()
    assert r["status"] in {"ENHANCEMENT_DETECTED", "MODEL_ANOMALY_NO_ENHANCEMENT", "NO_ENHANCEMENT_DETECTED", "INSUFFICIENT_EVIDENCE"}
    cov = r["coverage"]
    assert cov["cells_sampled"] >= cov["cells_with_valid_retrieval"] >= 0
    assert 0 <= cov["coverage_fraction"] <= 1
    assert cov["observation_age_days"] is not None and cov["observation_age_days"] >= 0
    assert r["freshness"] == ("LIVE" if cov["observation_age_days"] <= cov["live_threshold_days"] else "DELAYED")
    if cov["coverage_fraction"] < 0.5:
        assert any("valid retrieval" in m for m in r["missing"]), r["missing"]


# ---------------------------------------------------------------- TEST C
def test_C_area_without_observations_is_insufficient_evidence(client):
    # 86°N in November: polar night, so TROPOMI SWIR methane retrievals are impossible.
    r = client.post("/api/live/investigations", json={"location": {"kind": "point", "lat": 86.0, "lon": 10.0, "radius_km": 60}}).json()
    assert r["status"] == "INSUFFICIENT_EVIDENCE", r["status"]
    assert r["findings"] == [] and r["cells"] == []
    assert r["status"] != "NO_ENHANCEMENT_DETECTED"  # absence of data is never a negative detection
    assert any("not a negative detection" in m for m in r["missing"])


# ---------------------------------------------------------------- TEST D
def test_D_blocked_provider_never_substitutes_historical(client, monkeypatch):
    monkeypatch.setenv("GASGUARD_BLOCK_PROVIDERS", "s5p_tropomi")
    r = client.post("/api/live/investigations", json={"location": {"kind": "state", "state": "Gujarat"}}).json()
    assert r["status"] == "LIVE_DATA_UNAVAILABLE"
    assert r["freshness"] == "UNAVAILABLE"
    assert r["headline"] == "LIVE DATA UNAVAILABLE"
    assert r["observation_time"] is None and r["cells"] == [] and r["findings"] == []
    assert r["latest_known"]["latest_historical_archive_observation"] <= HISTORICAL_ARCHIVE_END
    assert "not substituted" in r["latest_known"]["note"].lower() or "neither is substituted" in r["latest_known"]["note"].lower()
    detail = client.get(f"/api/live/investigations/{r['id']}").json()
    assert detail["stored_observations"] == 0
    assert [q["status"] for q in detail["provider_requests"] if q["provider_code"] == "s5p_tropomi"] == ["blocked"]


def test_D_runtime_block_endpoint(client):
    assert client.post("/api/live/providers/s5p_tropomi/block", params={"blocked": True}).status_code == 200
    try:
        r = client.post("/api/live/investigations", json={"location": {"kind": "point", "lat": 22.3, "lon": 70.8}}).json()
        assert r["status"] == "LIVE_DATA_UNAVAILABLE"
        providers = client.get("/api/live/providers").json()["providers"]
        assert next(p for p in providers if p["code"] == "s5p_tropomi")["blocked"] is True
    finally:
        client.post("/api/live/providers/s5p_tropomi/block", params={"blocked": False})


# ---------------------------------------------------------------- TEST E
def test_E_live_observations_scored_by_persisted_model(gujarat):
    import numpy as np

    from app.live_pipeline import load_active_artifact
    from app.ml_satellite import FEATURES, _active_model

    registry = _active_model()
    # The Isolation Forest is the primary model only when no supervised model is active; otherwise supplementary.
    iforest = gujarat["supplementary_model"] if gujarat["model"].get("kind") == "supervised" else gujarat["model"]
    assert iforest["id"] == registry["id"]
    assert iforest["version"] == registry["version"]
    assert iforest["applied_without_refit"] is True
    _, artifact = load_active_artifact()
    # Re-score the most anomalous cell's stored model inputs with the artifact: identical score.
    from app.live_pipeline import get_live
    from app.db import connect, one

    conn = connect()
    row = one(conn, """SELECT features_json, score FROM live_observation WHERE investigation_id=? AND features_json IS NOT NULL
                       AND features_json != 'null' LIMIT 1""", (gujarat["id"],))
    conn.close()
    if row is None:
        # no flagged finding today: verify via a fresh featurisation of the stored cells instead
        pytest.skip("No flagged cell stored with model inputs in this run (see test_E_preprocessing_identity).")
    import json

    inputs = json.loads(row["features_json"])
    x = np.array([[inputs[f] for f in FEATURES]])
    score = float(artifact["model"].decision_function(artifact["scaler"].transform(x))[0])
    assert abs(score - row["score"]) < 1e-3


def test_E_preprocessing_identity_with_training():
    """Live featurisation reproduces the training temporal features for the same values."""
    import pandas as pd

    from app.live_pipeline import live_feature_frame
    from app.ml_satellite import _engineer_features, _load_history

    history = _load_history()
    counts = history.groupby("grid_cell")["period"].nunique()
    cell = counts[counts >= 12].index[0]
    seq = history[history["grid_cell"] == cell].sort_values("date").tail(4)
    assert len(seq) == 4
    featured = _engineer_features(history[history["grid_cell"] == cell])
    target = featured[featured["period"] == seq.iloc[-1]["period"]].iloc[0]
    prev = list(seq["value"].iloc[:3][::-1])  # most recent first, like the live adapter
    last = seq.iloc[-1]
    cells = [{"lat": float(last["lat"]), "lon": float(last["lon"]), "value": float(last["value"]),
              "uncertainty": float(last["uncertainty"]) if pd.notna(last["uncertainty"]) else None,
              "aod": float(last["aod"]) if pd.notna(last["aod"]) else None,
              "aerosol_height": float(last["aerosol_height"]) if pd.notna(last["aerosol_height"]) else None,
              "prev": prev + [None, None, None]}]
    live = live_feature_frame(cells, india_median=None, window_end=f"{last['period']}-28T00:00:00Z").iloc[0]
    assert abs(live["prev_mean_3"] - target["prev_mean_3"]) < 1e-6
    assert abs(live["temporal_z"] - target["temporal_z"]) < 1e-6
    assert live["xch4_ppb"] == target["xch4_ppb"]


def test_E_retraining_is_versioned_and_never_overwrites():
    from app.ml_satellite import MODEL_NAME, next_version, train_model
    from app.db import connect, rows

    conn = connect()
    versions = [r["version"] for r in rows(conn, "SELECT version FROM model_registry WHERE name=?", (MODEL_NAME,))]
    conn.close()
    with pytest.raises(RuntimeError, match="already exists"):
        train_model(version=versions[0])
    assert next_version() not in versions


# ---------------------------------------------------------------- TEST F (backend side)
def test_F_finding_geometry_uses_real_coordinates(client):
    from app.live_pipeline import list_live, get_live

    with_findings = next((i for i in list_live(200) if i["status"] == "ENHANCEMENT_DETECTED"), None)
    if with_findings is None:
        r = client.post("/api/live/investigations", json={"location": {"kind": "state", "state": "Odisha"}}).json()
    else:
        r = get_live(with_findings["id"])
    if r["status"] != "ENHANCEMENT_DETECTED":
        pytest.skip("No live enhancement available today to check geometry.")
    cells = {c["grid_cell"]: c for c in r["cells"]}
    for f in r["findings"]:
        fp = f["footprint"]
        assert fp[0][0] < f["lon"] < fp[2][0] and fp[0][1] < f["lat"] < fp[2][1]
        assert cells[f["grid_cell"]]["lat"] == f["lat"] and cells[f["grid_cell"]]["lon"] == f["lon"]
        if f["source"]["kind"] == "inferred_region":
            assert (f["source"]["lat"], f["source"]["lon"]) == (f["lat"], f["lon"])
        else:
            assert fp[0][0] <= f["source"]["lon"] <= fp[2][0] and fp[0][1] <= f["source"]["lat"] <= fp[2][1]
        if f["finding_type"] == "ENHANCEMENT":
            assert f["visual"]["plume"] == "ILLUSTRATIVE"
        else:  # a model flag without a measured enhancement gets no plume (it would show gas that was not measured)
            assert f["visual"]["plume"] == "NONE" and f["visual"]["plume_suppressed"] == "ILLUSTRATIVE"
            continue
        if not f["wind"]["available"]:
            assert f["visual"]["drift"].startswith("none")


# ---------------------------------------------------------------- TEST I
def test_I_timestamps_and_provider(gujarat, client):
    r = gujarat
    now = datetime.now(UTC)
    obs, ret, created = ts(r["observation_time"]), ts(r["retrieval_at"]), ts(r["created_at"])
    assert obs <= ret <= now + timedelta(seconds=5)
    assert ret - created < timedelta(minutes=5) and created - ret < timedelta(minutes=5)
    assert ts(r["observation_window_start"]) <= obs <= ts(r["observation_window_end"])
    assert r["provider"].startswith("Sentinel-5P TROPOMI")
    assert r["dataset"] == "COPERNICUS/S5P/OFFL/L3_CH4"
    for f in r["findings"]:
        o = f["observation"]
        assert ts(o["window_start"]) <= ts(o["latest_overpass_utc"]) <= ts(o["window_end"])
        assert o["first_overpass_utc"] <= o["latest_overpass_utc"]
        if f["wind"]["available"]:
            assert abs(ts(f["wind"]["valid_time_utc"]) - ts(o["latest_overpass_utc"])) <= timedelta(minutes=60)
    # A cached repeat keeps the ORIGINAL retrieval timestamp and says so.
    again = client.post("/api/live/investigations", json={"location": {"kind": "state", "state": "Gujarat"}}).json()
    assert again["id"] != r["id"]
    assert again["cache_hit"] is True
    assert again["retrieval_at"] == r["retrieval_at"]
    assert again["observation_time"] == r["observation_time"]


# ---------------------------------------------------------------- API
def test_api_provider_audit_fields(client):
    body = client.get("/api/live/providers").json()
    required = {"api", "auth", "coverage", "temporal_resolution", "latency", "spatial_resolution", "rate_limits", "licence",
                "realtime_class", "queried_live"}
    codes = {p["code"] for p in body["providers"]}
    assert {"s5p_tropomi", "carbon_mapper", "nasa_emit", "open_meteo", "metar", "osm_overpass", "cams"} <= codes
    for p in body["providers"]:
        assert required <= set(p), p["code"]
    cams = next(p for p in body["providers"] if p["code"] == "cams")
    assert cams["queried_live"] is False
    assert set(body["classification"]) == {"LIVE", "DELAYED", "HISTORICAL", "UNAVAILABLE"}


def test_api_validation_errors(client):
    assert client.post("/api/live/investigations", json={"location": {"kind": "state", "state": "Atlantis"}}).status_code == 400
    assert client.post("/api/live/investigations", json={"location": {"kind": "point", "lat": 120, "lon": 0}}).status_code == 400
    assert client.post("/api/live/investigations", json={"location": {"kind": "bbox", "bbox": [60, 0, 100, 40]}}).status_code == 400
    assert client.get("/api/live/investigations/LIVE-NOPE").status_code == 404


def test_api_existing_endpoints_still_work(client):
    for path in ("/api/health", "/api/meta", "/api/overview", "/api/investigations?limit=3", "/api/ml/status",
                 "/api/providers", "/api/sources", "/api/layers"):
        assert client.get(path).status_code == 200, path
    hist = client.get("/api/investigations?limit=200").json()
    assert hist["counts"]["total"] >= 94  # pre-existing investigations preserved


def test_api_refresh_creates_new_linked_investigation(client, gujarat):
    r = client.post(f"/api/live/investigations/{gujarat['id']}/refresh").json()
    assert r["id"] != gujarat["id"] and r["parent_id"] == gujarat["id"] and r["force_refresh"] is True
    assert r["cache_hit"] is False
    assert client.get(f"/api/live/investigations/{gujarat['id']}").status_code == 200  # original kept


# ---------------------------------------------------------------- TEST H (keep last)
def test_zz_H_historical_training_dataset_unchanged(fingerprint_before):
    from app.live_pipeline import historical_fingerprint

    after = historical_fingerprint()
    assert after["historical_rows"] == fingerprint_before["historical_rows"]
    assert after["sha256"] == fingerprint_before["sha256"]
    assert after["models"] == fingerprint_before["models"]
    for table in ("investigation", "anomaly_finding", "evidence_observation"):
        assert after["table_counts"][table] == fingerprint_before["table_counts"][table], table
    assert after["table_counts"]["live_investigation"] > fingerprint_before["table_counts"]["live_investigation"]
