"""Regression tests for the methane v4 study: label categories, leakage guards, metrics, and the promotion decision.

Pure-logic tests run everywhere. Tests marked `data` need the v4 files built by `scripts/methane_v4_study.py build/run`
and skip cleanly when they are absent (for example on the hosted app).
"""
import hashlib
import json

import numpy as np
import pandas as pd
import pytest

from app import ml_methane_v4 as v4
from app import ml_v4_data as d4

IDENTIFIERS = {"lat", "lon", "latitude", "longitude", "grid_cell", "period", "month", "year", "block", "date", "surface_pressure_pa",
               "_lat", "_lon"}


# --------------------------------------------------------------------------- labels (pure logic)
def _cells():
    return pd.DataFrame({"grid_cell": ["a", "b", "c", "d", "e"], "period": ["2026-03"] * 5,
                         "lat": [20.0, 20.25, 25.0, 30.0, 12.0], "lon": [80.0, 80.0, 85.0, 75.0, 77.0]})


def test_three_label_categories_and_missing_is_never_negative():
    cells = _cells()
    events = [{"source": "carbon_mapper", "id": "p1", "date": "2026-03-10", "lat": 20.01, "lon": 80.02, "instrument": "tan",
               "sector": None, "emission_kg_h": 900.0},
              {"source": "carbon_mapper", "id": "p2", "date": "2026-02-10", "lat": 12.0, "lon": 77.0, "instrument": "tan",
               "sector": None, "emission_kg_h": None}]
    cov = np.array([0.0, 0.9, 0.8, 0.2, 1.0])
    out = d4.label_cells(cells, events, cov).set_index("grid_cell")
    assert out.loc["a", "label_v4"] == 1 and "carbon_mapper:tan" in out.loc["a", "label_v4_source"] and out.loc["a", "plume_ids"] == "p1"
    assert not out.loc["a", "positive_in_emit_survey"]          # targeted acquisition, no EMIT coverage
    assert out.loc["b", "label_v4"] == -1                        # covered, but a plume in the neighbouring cell that month
    assert out.loc["c", "label_v4"] == 0                         # adequately covered, nothing nearby
    assert out.loc["d", "label_v4"] == -1                        # only 20% observed -> unknown, not negative
    assert out.loc["e", "label_v4"] == -1                        # plume in the same cell the month before
    assert set(out["label_v4"]) <= {-1, 0, 1}


def test_survey_matched_policy_drops_targeted_positives_without_flipping():
    d = pd.DataFrame({"label": [1, 1, 0, 0], "label_v4": [1, 1, 0, -1], "positive_in_emit_survey": [True, False, False, False]})
    assert list(v4.policy_labels(d, "v4_survey_matched")) == [1, -1, 0, -1]
    assert list(v4.policy_labels(d, "v4_adequate")) == [1, 1, 0, -1]
    assert list(v4.policy_labels(d, "v2_original")) == [1, 1, 0, 0]


def test_relative_humidity_physics():
    assert d4.relative_humidity(300.0, 300.0) == pytest.approx(100.0)
    assert 20 < float(d4.relative_humidity(303.15, 283.15)) < 35


# --------------------------------------------------------------------------- metrics (pure logic)
def test_full_metrics_definitions():
    y = np.array([1, 1, 1, 0, 0, 0, 0, 0, 0, 0])
    p = np.array([.9, .8, .1, .7, .1, .1, .1, .1, .1, .1])
    m = v4.full_metrics(y, p, 0.5)
    assert m["confusion_matrix"] == {"tn": 6, "fp": 1, "fn": 1, "tp": 2}
    assert m["precision"] == pytest.approx(2 / 3, abs=1e-4) and m["recall"] == pytest.approx(2 / 3, abs=1e-4)
    assert m["specificity"] == pytest.approx(6 / 7, abs=1e-4)
    assert m["balanced_accuracy"] == pytest.approx((2 / 3 + 6 / 7) / 2, abs=1e-4)
    assert m["accuracy"] == 0.8 and m["false_positive_rate"] == pytest.approx(1 / 7, abs=1e-4)
    assert -1 <= m["mcc"] <= 1 and m["mcc"] > 0


def test_thresholds_are_ordered_and_meet_their_recall_floor():
    rng = np.random.default_rng(0)
    y = (rng.random(4000) < 0.03).astype(int)
    p = np.clip(0.02 + 0.05 * y + rng.normal(0, 0.03, len(y)), 0, 1)
    t = v4.thresholds_from_oof(y, p)
    assert t["high_sensitivity"] <= t["balanced_max_f1"] <= t["high_confidence"] + 1e-12
    assert (p[y == 1] >= t["high_sensitivity"]).mean() >= 0.70


def test_no_location_or_time_feature_can_enter_a_candidate_set():
    every = set(v4.F_ALL) | {f for fs in v4.FEATURE_GROUPS.values() for f in fs}
    assert not (every & IDENTIFIERS)
    assert "quality_limited" not in v4.F_ALL  # constant 0 in every labelled row (audit finding)


def test_gate_declares_every_required_criterion():
    assert set(v4.GATES) == {"external_pr_auc_gain_ci_above_zero", "external_roc_auc_ge_0.65", "external_precision_and_recall_improved",
                             "spatial_cv_meets_v2_criteria", "temporal_generalisation_improved", "calibration_reliable",
                             "sufficient_independent_positives", "features_computable_live"}


# --------------------------------------------------------------------------- built data (skip if absent)
def _need(path):
    if not path.exists():
        pytest.skip(f"{path.name} not built")


@pytest.mark.data
def test_original_snapshot_and_its_test_split_are_untouched():
    _need(d4.V4_DIR / "development_v4.provenance.json")
    prov = json.loads((d4.V4_DIR / "development_v4.provenance.json").read_text(encoding="utf-8"))
    assert hashlib.sha256(d4.BASE_DATASET.read_bytes()).hexdigest() == prov["base_sha256"]
    base = pd.read_csv(d4.BASE_DATASET)
    dev = pd.read_csv(d4.V4_DIR / "development_v4.csv")
    cols = ["grid_cell", "period", "split", "label"] + v4.F_V2
    a = base[base["split"] == "test"][cols].sort_values(["period", "grid_cell"]).reset_index(drop=True)
    b = dev[dev["split"] == "test"][cols].sort_values(["period", "grid_cell"]).reset_index(drop=True)
    pd.testing.assert_frame_equal(a, b, check_dtype=False)


@pytest.mark.data
def test_v4_labels_only_remove_negatives_never_add_or_flip():
    _need(d4.V4_DIR / "development_v4.csv")
    dev = pd.read_csv(d4.V4_DIR / "development_v4.csv")
    assert ((dev["label"] == 1) == (dev["label_v4"] == 1)).all()          # positives unchanged
    assert not ((dev["label"] == 1) & (dev["label_v4"] == 0)).any()        # no positive turned negative
    neg = dev[dev["label_v4"] == 0]
    assert (neg["emit_coverage_fraction"] >= d4.ADEQUATE_COVERAGE).all()
    assert not neg["plume_nearby_same_month"].any() and not neg["plume_same_cell_adjacent_month"].any()


@pytest.mark.data
def test_no_feature_missingness_acts_as_a_time_or_place_proxy():
    _need(d4.V4_DIR / "development_v4.csv")
    dev = pd.read_csv(d4.V4_DIR / "development_v4.csv")
    dev = dev[dev["split"].isin(["train", "validation"])].reset_index(drop=True)
    audit = v4.missingness_audit(dev, dev["label_v4"].to_numpy(int))
    assert not [f for f, r in audit.items() if r["blocked"]], audit


def test_missingness_guard_catches_a_time_proxy():
    rng = np.random.default_rng(1)
    n = 3000
    early = np.arange(n) < n // 3
    y = np.where(early, rng.random(n) < 0.002, rng.random(n) < 0.03).astype(int)
    frame = pd.DataFrame({f: rng.normal(size=n) for f in v4.F_ALL})
    frame.loc[early, "hist12_deviation_ppb"] = np.nan  # missing exactly in the low-prevalence early period
    assert v4.missingness_audit(frame, y)["hist12_deviation_ppb"]["blocked"]


@pytest.mark.data
def test_external_2026_is_disjoint_in_time_and_fully_provenanced():
    _need(d4.V4_DIR / "external_2026.csv")
    ext = pd.read_csv(d4.V4_DIR / "external_2026.csv")
    ext["period"] = ext["period"].astype(str)
    assert ext["period"].min() >= "2026-01" and ext["period"].max() <= "2026-10"
    assert set(ext["label"]) <= {0, 1} and (ext["label"] == ext["label_v4"]).all()
    assert ext.duplicated(["grid_cell", "period"]).sum() == 0
    assert ext["label_v4_source"].notna().all()
    assert ext.loc[ext["label"] == 1, "plume_ids"].fillna("").str.len().gt(0).all()
    assert (ext.loc[ext["label"] == 0, "emit_coverage_fraction"] >= d4.ADEQUATE_COVERAGE).all()


def _latest_record():
    files = sorted(v4.EXP_DIR.glob("methane_v4_2*Z.json"))
    if not files:
        pytest.skip("no methane_v4 record")
    return json.loads(files[-1].read_text(encoding="utf-8"))


@pytest.mark.data
def test_record_external_read_happens_after_freeze_and_gate_declaration():
    rec = _latest_record()
    if not rec.get("frozen"):
        pytest.skip("study froze no candidate")
    assert rec["gates_declared"]["declared_before_external_read_at"] >= rec["frozen"]["frozen_at"]
    assert not (set(rec["frozen"]["features"]) & IDENTIFIERS)
    assert set(rec["promotion"]["checks"]) == set(v4.GATES)


@pytest.mark.data
def test_registry_status_follows_the_gate_and_nothing_was_auto_promoted():
    rec = _latest_record()
    if not rec.get("registry"):
        pytest.skip("not registered")
    from app.db import connect
    conn = connect()
    row = conn.execute("SELECT status, active FROM model_registry WHERE id=?", (rec["registry"]["id"],)).fetchone()
    act = conn.execute("SELECT name, version FROM model_registry WHERE pipeline='satellite_methane_supervised' AND active=1").fetchall()
    conn.close()
    assert row[1] == 0                                            # never activated by the study
    assert row[0] == ("CANDIDATE" if rec["promotion"]["all_passed"] else "EXPERIMENTAL")
    if not rec["promotion"]["all_passed"]:
        assert [tuple(r) for r in act] == [("s5p_ch4_plume_xgb", "v2.0.1")]


@pytest.mark.data
def test_figures_exist_for_the_record():
    rec = _latest_record()
    from pathlib import Path
    root = Path(v4.ROOT).parent
    for f in rec.get("figures", []):
        assert (root / f).exists(), f


# --------------------------------------------------------------------------- threshold system
def test_threshold_rules_are_consistent():
    from app import ml_v4_thresholds as T
    rng = np.random.default_rng(5)
    y = (rng.random(6000) < 0.03).astype(int)
    p = np.clip(0.02 + 0.06 * y + rng.normal(0, 0.03, len(y)), 0, 1)
    r = T.threshold_rules(y, p)
    assert r["f2_optimal (recall-weighted)"] <= r["f1_optimal"] <= r["f0.5_optimal (precision-weighted)"]
    assert (p[y == 1] >= r["recall_constrained (recall >= 0.60)"]).mean() >= 0.60
    pc = next(v for k, v in r.items() if k.startswith("precision_constrained"))
    if pc is not None:
        sel = p >= pc
        assert y[sel].mean() >= 3 * y.mean() - 1e-9 and y[sel].sum() >= 5


def test_precision_constraint_reports_none_when_unreachable():
    from app import ml_v4_thresholds as T
    y = np.array([0, 1] * 50)
    assert T.precision_constrained(y, np.full(100, 0.3), 0.9) is None


@pytest.mark.data
def test_threshold_record_never_selects_on_external():
    files = sorted(v4.EXP_DIR.glob("methane_v4_thresholds_*.json"))
    if not files:
        pytest.skip("no threshold record")
    rec = json.loads(files[-1].read_text(encoding="utf-8"))
    for name, b in rec["models"].items():
        assert "2026" not in b["selection_data"]
        for r in b["rules"].values():
            if r.get("threshold") is not None:
                # every rule's threshold is reproduced from the SELECTION metrics, not from external ones
                assert abs(r["selection"]["threshold"] - r["threshold"]) < 1e-4
