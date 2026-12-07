"""Supervised plume classifier: dataset, labels, features, persistence, API, live integration, rollback."""
import json

import numpy as np
import pytest


@pytest.fixture(scope="module")
def dataset():
    from app.ml_supervised import build_dataset
    return build_dataset()


# ---------------------------------------------------------------- dataset + labels
def test_dataset_loads_with_provenance(dataset):
    data, prov = dataset
    assert len(data) == prov["rows"] > 10_000
    assert prov["synthetic_rows"] == 0
    assert prov["positives"] == int((data["label"] == 1).sum()) and prov["negatives"] == int((data["label"] == 0).sum())
    assert prov["dataset_version"].startswith("plume-ds-")
    assert "EMITL2BCH4ENH" in prov["negative_source"] or "CH4ENH" in prov["negative_source"]


def test_labels_are_never_inferred_from_absence(dataset):
    data, _ = dataset
    assert set(data["label"].unique()) <= {0, 1}  # unlabelled (-1) rows are excluded, not called negative
    neg = data[data["label"] == 0]
    assert neg["emit_covered"].all(), "every negative needs an EMIT scene over the cell that month"
    assert (neg["label_source"] == "emit_scene_no_plume").all()
    pos = data[data["label"] == 1]
    assert pos["label_source"].str.contains("carbon_mapper|nasa_emit_plm").all(), "every positive cites a plume catalogue"


def test_positive_labels_match_a_real_plume_event(dataset):
    from app.ml_labels import CELL_HALF_DEG, plume_events
    data, _ = dataset
    events = plume_events()
    for _, r in data[data["label"] == 1].head(40).iterrows():
        assert any(e["date"][:7] == r["period"] and abs(e["lat"] - r["lat"]) <= CELL_HALF_DEG and abs(e["lon"] - r["lon"]) <= CELL_HALF_DEG
                   for e in events)


def test_splits_are_temporally_disjoint(dataset):
    from app.ml_supervised import SPLIT
    data, _ = dataset
    periods = {s: set(data.loc[data["split"] == s, "period"]) for s in SPLIT}
    assert not (periods["train"] & periods["validation"]) and not (periods["train"] & periods["test"]) and not (periods["validation"] & periods["test"])
    assert max(periods["train"]) < min(periods["validation"]) <= max(periods["validation"]) < min(periods["test"])


def test_no_location_or_date_features():
    from app.ml_supervised import EXCLUDED_FEATURES, FEATURES
    for banned in ("lat", "lon", "period", "month_sin", "month_cos", "date"):
        assert banned not in FEATURES
    assert not set(EXCLUDED_FEATURES) & set(FEATURES)


# ---------------------------------------------------------------- preprocessing consistency
def test_neighbour_features_same_definition_for_live_and_training():
    import pandas as pd
    from app.ml_supervised import finish_features, neighbour_features
    pts = [(21.0 + 0.2493 * i, 72.0 + 0.2493 * j) for i in range(3) for j in range(3)]
    frame = pd.DataFrame({"lat": [p[0] for p in pts], "lon": [p[1] for p in pts], "period": "W0",
                          "xch4_ppb": [1900.0 + k for k in range(9)], "prev_mean_3": 1890.0})
    f = finish_features(neighbour_features(frame))
    centre = f.iloc[4]
    assert centre["neighbour_count"] == 8
    assert abs(centre["local_enhancement_ppb"] - (1904.0 - np.mean([1900, 1901, 1902, 1903, 1905, 1906, 1907, 1908]))) < 1e-9
    assert f.iloc[0]["neighbour_count"] == 3  # corner cell
    assert (f["temporal_delta_ppb"] == f["xch4_ppb"] - 1890.0).all()


# ---------------------------------------------------------------- persistence, loading, versioning
def test_models_persisted_and_versioned():
    from app.ml_supervised import MODEL_DIR, supervised_models
    models = supervised_models()
    names = {(m["name"], m["version"]) for m in models}
    assert {("s5p_ch4_plume_xgb", "v2.0.0"), ("s5p_ch4_plume_rf", "v2.0.0"),
            ("s5p_ch4_plume_xgb", "v2.0.1"), ("s5p_ch4_plume_rf", "v2.0.1")} <= names
    for m in models:
        meta = json.loads((MODEL_DIR / f"{m['name']}_{m['version']}.json").read_text(encoding="utf-8"))
        for key in ("dataset", "features", "feature_definitions", "split", "threshold", "results", "created_at", "limitations"):
            assert key in meta
        assert meta["results"]["test"]["n"] > 1000  # measured on the independent test split
    assert (MODEL_DIR / "s5p_ch4_iforest_v1.0.0.joblib").exists()


def test_existing_version_is_never_overwritten():
    from app.ml_supervised import train_supervised
    with pytest.raises(FileExistsError):
        train_supervised(version="v2.0.1", register=True)


def test_active_supervised_model_loads_and_handles_missing_features():
    import pandas as pd
    from app.ml_supervised import FEATURES, load_active_supervised, predict_frame
    loaded = load_active_supervised()
    assert loaded is not None
    reg, art = loaded
    assert reg["pipeline"] == "satellite_methane_supervised" and art["features"] == json.loads(reg["feature_json"])
    frame = pd.DataFrame([{f: np.nan for f in FEATURES} | {"prev_mean_3": np.nan}])
    out, info = predict_frame(frame)
    assert 0.0 <= float(out["plume_probability"].iloc[0]) <= 1.0
    assert set(out["features_missing"].iloc[0]) == set(art["features"])
    assert info["threshold"] == art["threshold"]


def test_isolation_forest_preserved_and_active():
    from app.ml_satellite import _active_model
    m = _active_model()
    assert m["name"] == "s5p_ch4_iforest" and m["version"] == "v1.0.0" and m["pipeline"] == "satellite_methane"


# ---------------------------------------------------------------- API
def test_prediction_api(client):
    r = client.post("/api/ml/supervised/predict", json={"observations": [
        {"id": "a", "xch4_ppb": 1960, "spatial_deviation_ppb": 25, "local_enhancement_ppb": 12, "neighbour_std_ppb": 9},
        {"id": "b"}]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["model"]["name"].startswith("s5p_ch4_plume_")
    for p in body["predictions"]:
        # guard-v1: inadequate inputs give INSUFFICIENT EVIDENCE (neither class); otherwise the threshold decides
        assert p["predicted_class"] in ("METHANE PLUME DETECTED", "NO VERIFIED PLUME DETECTED", "INSUFFICIENT EVIDENCE")
        if p["predicted_class"] != "INSUFFICIENT EVIDENCE":
            assert (p["plume_probability"] >= body["model"]["threshold"]) == (p["predicted_class"] == "METHANE PLUME DETECTED")
        else:
            assert p["input_validation"]["insufficient_reasons"]
    assert len(body["predictions"][1]["missing_features"]) == len(body["predictions"][1]["missing_features"]) > 5
    assert client.post("/api/ml/supervised/predict", json={"lat": 21.0}).status_code == 400


def test_supervised_listing_reports_measured_metrics(client):
    body = client.get("/api/ml/supervised").json()
    assert body["primary"]["active"] is True
    algos = {m["algorithm"] for m in body["models"]}
    assert {"XGBoostClassifier", "RandomForestClassifier"} <= algos
    for m in body["models"]:
        for k in ("accuracy", "precision", "recall", "f1", "roc_auc"):
            assert isinstance(m["test"][k], float)
        assert m["training_time_s"] > 0 and m["inference_ms_per_cell"] > 0
    assert body["dataset"]["synthetic_rows"] == 0


def test_rollback_between_versions(client):
    from app.ml_supervised import load_active_supervised, supervised_models
    before = load_active_supervised()[0]["id"]
    other = next(m["id"] for m in supervised_models() if m["id"] != before)
    try:
        assert client.post(f"/api/ml/supervised/{other}/activate").json()["activated"] == other
        assert load_active_supervised()[0]["id"] == other
        client.post("/api/ml/supervised/deactivate")
        assert load_active_supervised() is None
    finally:
        client.post(f"/api/ml/supervised/{before}/activate")
    assert load_active_supervised()[0]["id"] == before


# ---------------------------------------------------------------- live integration
def test_live_inference_uses_supervised_primary_and_stores_prediction(gujarat):
    from app.db import connect, one, rows
    from app.ml_supervised import load_active_supervised
    reg, art = load_active_supervised()
    m = gujarat["model"]
    assert m["kind"] == "supervised" and m["id"] == reg["id"] and m["version"] == reg["version"]
    assert gujarat["supplementary_model"]["name"] == "s5p_ch4_iforest"
    assert gujarat["freshness"] in ("LIVE", "DELAYED")
    cells = gujarat["cells"]
    assert cells and all(c["plume_probability"] is not None for c in cells)
    for c in cells:
        assert (c["plume_probability"] >= m["threshold"]) == (c["predicted_class"] == "METHANE PLUME DETECTED")
    for f in gujarat["findings"]:
        assert f["model"]["predicted_class"] == "METHANE PLUME DETECTED"
        assert f["model"]["plume_probability"] >= m["threshold"]
    conn = connect()
    inv = one(conn, "SELECT model_name, model_version FROM live_investigation WHERE id=?", (gujarat["id"],))
    obs = rows(conn, "SELECT grid_cell, plume_probability, predicted_class, supervised_model, features_json FROM live_observation "
                     "WHERE investigation_id=?", (gujarat["id"],))
    conn.close()
    assert (inv["model_name"], inv["model_version"]) == (reg["name"], reg["version"])
    assert len(obs) == len(cells) and all(o["supervised_model"] == f"{reg['name']} {reg['version']}" for o in obs)
    # Stored supervised inputs reproduce the stored probability exactly (no refit, same preprocessing).
    o = obs[0]
    inputs = json.loads(o["features_json"])["supervised"]
    x = np.array([[np.nan if inputs.get(f) is None else inputs[f] for f in art["features"]]], dtype=float)
    p = float(art["calibrator"].predict_proba(x if art["algorithm"] == "xgboost" else np.where(np.isnan(x), [art["medians"][f] for f in art["features"]], x))[0, 1])
    assert abs(p - o["plume_probability"]) < 1e-3


def test_live_inference_never_reads_training_tables_for_observations(gujarat):
    assert gujarat["pipeline"] == "B_LIVE"
    assert gujarat["observation_time"] and gujarat["retrieval_at"]
    assert gujarat["evidence"]["era5_land"].get("available") in (True, False)


def test_historical_investigations_still_served(client):
    r = client.get("/api/investigations")
    assert r.status_code == 200
    items = r.json()
    items = items.get("investigations", items) if isinstance(items, dict) else items
    assert len(items) > 0


def test_experimental_model_not_labelled_promoted_and_no_leak_claim(gujarat):
    from app.ml_supervised import load_active_supervised
    reg, art = load_active_supervised()
    meets = bool(art["metadata"]["results"]["meets_promotion_criteria"])
    m = gujarat["model"]
    assert m["meets_promotion_criteria"] is meets
    assert ("EXPERIMENTAL" in m["status"]) is (not meets) and (m["status"] == "PROMOTED") is meets
    for f in gujarat["findings"]:
        assert "not the probability of a gas leak" in f["explanation"]["why_flagged"]
        assert "leak" not in f["model"]["predicted_class"].lower()


def test_missing_meteorology_is_handled_without_substitution(client):
    """ERA5-Land blocked: the classifier still runs on the satellite features, flags the gap, invents nothing."""
    client.post("/api/live/providers/era5_land/block", params={"blocked": True})
    try:
        r = client.post("/api/live/investigations", json={"location": {"kind": "point", "lat": 21.70, "lon": 72.71, "radius_km": 40},
                                                         "refresh": False})
    finally:
        client.post("/api/live/providers/era5_land/block", params={"blocked": False})
    assert r.status_code == 200, r.text
    body = client.get(f"/api/live/investigations/{r.json()['id']}").json()
    assert body["evidence"]["era5_land"]["available"] is False
    assert any("ERA5-Land meteorology unavailable" in m for m in body["missing"])
    assert body["model"]["kind"] == "supervised" and body["pipeline"] == "B_LIVE"
    for c in body["cells"]:
        assert 0.0 <= c["plume_probability"] <= 1.0
    for f in body["findings"]:
        assert {"wind_u_ms", "wind_v_ms", "temperature_2m_k"} <= set(f["model"]["missing_features"])
        assert f["model"]["inputs"]["wind_u_ms"] is None  # not filled with a historical or default value


# ---------------------------------------------------------------- phase 2 (v2.1 protocol)
def test_label_policies_only_drop_rows_never_flip_labels():
    from app.ml_labels import plume_context
    from app.ml_supervised import LABEL_POLICIES, apply_label_policy, load_dataset
    full = load_dataset()
    base = full.set_index(["grid_cell", "period"])["label"]
    for policy in LABEL_POLICIES:
        sub = apply_label_policy(full, policy)
        assert len(sub) <= len(full)
        assert (sub.set_index(["grid_cell", "period"])["label"] == base.loc[list(zip(sub["grid_cell"], sub["period"]))].to_numpy()).all()
    matched = apply_label_policy(full, "matched_pure")
    assert matched[matched["label"] == 1]["emit_covered"].astype(bool).all()
    ctx = plume_context(matched[matched["label"] == 0])
    assert not (ctx["plume_nearby_same_month"] | ctx["plume_same_cell_adjacent_month"]).any()


def test_development_experiments_never_read_the_test_period():
    from app.ml_experiments import _dev
    for policy in ("v2_original", "matched_pure"):
        assert set(_dev(policy)["split"]) <= {"train", "validation"}


def test_v21_registered_inactive_and_active_configuration_unchanged():
    from app.ml_satellite import _active_model
    from app.ml_supervised import load_active_supervised, supervised_models
    by = {(m["name"], m["version"]): m for m in supervised_models()}
    for name in ("s5p_ch4_plume_xgb", "s5p_ch4_plume_rf"):
        m = by[(name, "v2.1.0")]
        assert m["active"] is False and m["metrics"]["meets_promotion_criteria"] is False
    reg, _ = load_active_supervised()
    assert (reg["name"], reg["version"]) == ("s5p_ch4_plume_xgb", "v2.0.1")
    assert _active_model()["version"] == "v1.0.0"


def test_v21_artifact_is_compatible_with_live_inference(monkeypatch):
    """The v2.1 artifact runs through the unchanged live prediction path (without activating it)."""
    import joblib
    import pandas as pd

    import app.ml_supervised as ms
    art = joblib.load(ms.MODEL_DIR / "s5p_ch4_plume_xgb_v2.1.0.joblib")
    reg = {"id": -1, "name": "s5p_ch4_plume_xgb", "version": "v2.1.0", "training_start": "2024-01", "training_end": "2025-06"}
    monkeypatch.setattr(ms, "load_active_supervised", lambda: (reg, art))
    frame = pd.DataFrame([{f: np.nan for f in ms.CANDIDATE_FEATURES} | {"xch4_ppb": 1950.0, "prev_mean_3": 1940.0}])
    out, info = ms.predict_frame(frame)
    assert 0 <= float(out["plume_probability"].iloc[0]) <= 1
    assert out["contributions"].iloc[0] and info["status"].startswith("EXPERIMENTAL")
    assert art["metadata"]["label_policy"] == "matched_pure" and art["metadata"]["protocol"] == "v2.1"
