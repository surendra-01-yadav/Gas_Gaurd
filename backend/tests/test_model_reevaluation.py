"""The active supervised model is reproducible from its artifact and free of identifier leakage (2026-11-27).

Read-only: loads the registered artifact and its dataset snapshot; nothing is trained or registered.
"""
import json

import numpy as np
import pytest

from app.db import connect
from app.ml_supervised import SPLIT, _metrics, load_active_supervised, load_dataset

IDENTIFIERS = {"lat", "lon", "latitude", "longitude", "grid_cell", "period", "month", "year", "block", "date", "surface_pressure_pa"}


@pytest.fixture(scope="module")
def active():
    loaded = load_active_supervised()
    if not loaded:
        pytest.skip("no active supervised model")
    reg, art = loaded
    return reg, art, load_dataset(reg["training_dataset"].split("+")[0])


def test_primary_model_is_supervised_xgboost(active):
    reg, art, _ = active
    assert reg["algorithm"] == "XGBoostClassifier" and art["algorithm"] == "xgboost"


def test_no_identifier_or_location_proxy_features(active):
    _, art, _ = active
    assert not (set(art["features"]) & IDENTIFIERS)


def test_split_is_forward_in_time_without_duplicates(active):
    _, _, data = active
    assert data.duplicated(["grid_cell", "period"]).sum() == 0
    tr, va, te = (data[data["split"] == s]["period"] for s in ("train", "validation", "test"))
    assert tr.max() < va.min() and va.max() < te.min()
    assert (te.min(), te.max()) == SPLIT["test"]
    # negatives only from observed (EMIT-covered) scenes; unobserved locations are never negatives
    assert int((~data.loc[data["label"] == 0, "emit_covered"].astype(bool)).sum()) == 0


def test_test_metrics_reproduce_the_registry(active):
    reg, art, data = active
    test = data[data["split"] == "test"]
    p = art["calibrator"].predict_proba(test[art["features"]].astype(float).replace([np.inf, -np.inf], np.nan))[:, 1]
    m = _metrics(test["label"].to_numpy(), p, float(art["threshold"]))
    conn = connect()
    stored = json.loads(conn.execute("SELECT metrics_json FROM model_registry WHERE id=?", (reg["id"],)).fetchone()[0])["test"]
    conn.close()
    for k in ("precision", "recall", "f1", "roc_auc", "average_precision"):
        assert m[k] == stored[k], k
    assert m["confusion_matrix"] == stored["confusion_matrix"]
