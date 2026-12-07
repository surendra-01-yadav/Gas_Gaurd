"""Inference guard (guard-v1): schema, physical ranges, completeness, validated conditions, operating modes."""
import json

import numpy as np
import pandas as pd
import pytest

from app import inference_guard as G

FEATS = ["xch4_ppb", "uncertainty_ppb", "aod", "spatial_deviation_ppb", "local_enhancement_ppb", "neighbour_std_ppb"]


def _frame(rows):
    return pd.DataFrame([{f: r.get(f, np.nan) for f in FEATS} for r in rows], dtype=float)


GOOD = {"xch4_ppb": 1950, "uncertainty_ppb": 2, "aod": 0.05, "spatial_deviation_ppb": 10, "local_enhancement_ppb": 5, "neighbour_std_ppb": 6}


def test_valid_row_passes():
    _, g = G.guard_frame(_frame([GOOD]), FEATS, None)
    assert g[0]["input_status"] == "VALID" and not g[0]["insufficient_reasons"]


def test_missing_methane_is_insufficient_not_negative():
    _, g = G.guard_frame(_frame([{**GOOD, "xch4_ppb": np.nan}]), FEATS, None)
    assert g[0]["input_status"] == G.INSUFFICIENT
    assert G.mode_decision(0.9, g[0], {"balanced_max_f1": 0.05}) == {"balanced_max_f1": G.INSUFFICIENT}
    assert G.mode_decision(0.0, g[0], {"balanced_max_f1": 0.05}) == {"balanced_max_f1": G.INSUFFICIENT}


def test_no_spatial_contrast_is_insufficient():
    _, g = G.guard_frame(_frame([{**GOOD, "spatial_deviation_ppb": np.nan, "local_enhancement_ppb": np.nan}]), FEATS, None)
    assert g[0]["input_status"] == G.INSUFFICIENT


def test_physically_impossible_values_become_missing_not_clipped():
    X, g = G.guard_frame(_frame([{**GOOD, "xch4_ppb": 3900, "aod": -1}]), FEATS, None)
    assert np.isnan(X.loc[0, "xch4_ppb"]) and np.isnan(X.loc[0, "aod"])
    assert set(g[0]["physically_invalid"]) == {"xch4_ppb", "aod"} and g[0]["input_status"] == G.INSUFFICIENT


def test_too_many_missing_inputs_is_insufficient():
    _, g = G.guard_frame(_frame([{"xch4_ppb": 1950, "local_enhancement_ppb": 5}]), FEATS, None)
    assert any("inputs missing" in r for r in g[0]["insufficient_reasons"])


def test_outside_validated_conditions_blocks_only_high_confidence_positive(tmp_path, monkeypatch):
    monkeypatch.setattr(G, "RANGES_DIR", tmp_path)
    (tmp_path / "validated_ranges_ds-x.json").write_text(json.dumps(
        {"features": {"xch4_ppb": [1880, 2010], "uncertainty_ppb": [1, 5], "aod": [0.01, 0.2]}}), encoding="utf-8")
    _, g = G.guard_frame(_frame([{**GOOD, "xch4_ppb": 2100, "uncertainty_ppb": 9}]), FEATS, "ds-x")
    assert g[0]["input_status"] == "VALID" and set(g[0]["outside_validated_conditions"]) == {"xch4_ppb", "uncertainty_ppb"}
    d = G.mode_decision(0.5, g[0], {"high_confidence": 0.2, "high_sensitivity": 0.01})
    assert d["high_confidence"].startswith("NOT ASSESSED") and d["high_sensitivity"] == "METHANE PLUME DETECTED"


def test_schema_mismatch_is_refused():
    with pytest.raises(G.SchemaMismatch):
        G.check_schema({"features": ["a", "b"]}, {"feature_json": json.dumps(["b", "a"])})
    G.check_schema({"features": ["a", "b"]}, {"feature_json": json.dumps(["a", "b"])})


def test_active_model_never_flags_an_insufficient_cell():
    from app.ml_supervised import FEATURES, predict_frame
    frame = pd.DataFrame([{f: np.nan for f in FEATURES} | {"prev_mean_3": np.nan},
                          {"xch4_ppb": 3900, "spatial_deviation_ppb": 300, "local_enhancement_ppb": 200, "prev_mean_3": 1950}])
    res = predict_frame(frame)
    if res is None:
        pytest.skip("no active supervised model")
    out, info = res
    assert not out["plume_predicted"].any()
    assert (out["predicted_class_guarded"] == G.INSUFFICIENT).all()
    assert info["input_guard"]["insufficient_evidence"] == 2


def test_prediction_api_reports_validation(client):
    r = client.post("/api/ml/supervised/predict", json={"observations": [{"id": "empty"}]})
    assert r.status_code == 200, r.text
    p = r.json()["predictions"][0]
    assert p["predicted_class"] == G.INSUFFICIENT and p["input_validation"]["input_status"] == G.INSUFFICIENT


# --------------------------------------------------------------------------- four-state screening outcome
def _finding(pred="METHANE PLUME DETECTED", dev=20.0, unc=2.0, cls="POSSIBLE_EMISSION", indep=False, guard=None):
    ev = [{"kind": "independent measurement", "effect": "supports" if indep else "missing"}]
    return {"pollutant": "CH4", "baselines": {"seasonal_deviation_ppb": dev}, "measured": {"uncertainty_ppb": unc},
            "model": {"kind": "supervised", "predicted_class": pred, "input_validation": guard or {}},
            "verification": {"classification": cls, "evidence": ev, "why": "x"}}


def test_screening_states():
    from app.verification import screening_outcome as s
    assert s(_finding(indep=True))["code"] == "INDEPENDENTLY_CORROBORATED_PLUME"
    assert s(_finding())["code"] == "POTENTIAL_PLUME"
    assert s(_finding(pred="NO VERIFIED PLUME DETECTED"))["code"] == "ATMOSPHERIC_ANOMALY"
    assert s(_finding(cls="LIKELY_FALSE_POSITIVE"))["code"] == "ATMOSPHERIC_ANOMALY"
    # never positive without a measured enhancement, adequate inputs or adequate observation quality
    assert s(_finding(dev=1.0))["code"] == "INSUFFICIENT_EVIDENCE"
    assert s(_finding(dev=-5.0, indep=True))["code"] == "INSUFFICIENT_EVIDENCE"
    assert s(_finding(cls="INSUFFICIENT_DATA", indep=True))["code"] == "INSUFFICIENT_EVIDENCE"
    assert s(_finding(pred="INSUFFICIENT EVIDENCE", guard={"insufficient_reasons": ["xch4_ppb missing"]}))["code"] == "INSUFFICIENT_EVIDENCE"
    assert "leak" in s(_finding())["never"]
