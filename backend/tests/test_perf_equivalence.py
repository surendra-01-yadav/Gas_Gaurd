"""The vectorised feature code must reproduce the original per-cell / per-group implementations exactly.

The reference implementations below are verbatim copies of the code that trained v2.0.1 (replaced 2026-12-08 for speed).
"""
import numpy as np
import pandas as pd
import pytest
from scipy.spatial import cKDTree

from app.ml_supervised import NEIGHBOUR_RADIUS_DEG, neighbour_features


def _reference_neighbours(frame):
    frame = frame.copy()
    for col in ("nbr_mean", "neighbour_std_ppb", "neighbour_count"):
        frame[col] = np.nan
    for _, idx in frame.groupby("period").groups.items():
        sub = frame.loc[idx]
        pts, vals = sub[["lat", "lon"]].to_numpy(float), sub["xch4_ppb"].to_numpy(float)
        means, stds, counts = [], [], []
        for i, nb in enumerate(cKDTree(pts).query_ball_point(pts, NEIGHBOUR_RADIUS_DEG)):
            nb = [j for j in nb if j != i and np.isfinite(vals[j])]
            counts.append(len(nb))
            means.append(float(np.mean(vals[nb])) if nb else np.nan)
            stds.append(float(np.std(vals[nb])) if len(nb) >= 2 else np.nan)
        frame.loc[idx, "nbr_mean"], frame.loc[idx, "neighbour_std_ppb"], frame.loc[idx, "neighbour_count"] = means, stds, counts
    frame["local_enhancement_ppb"] = frame["xch4_ppb"] - frame["nbr_mean"]
    return frame


def _grid(seed=0):
    rng = np.random.default_rng(seed)
    lat, lon = np.meshgrid(np.arange(20, 23, 0.25), np.arange(75, 78, 0.25))
    rows = []
    for per in ("2025-01", "2025-02"):
        v = 1930 + rng.normal(0, 10, lat.size)
        v[rng.random(lat.size) < 0.1] = np.nan
        rows.append(pd.DataFrame({"period": per, "lat": lat.ravel(), "lon": lon.ravel(), "xch4_ppb": v,
                                  "grid_cell": [f"{a:.2f}:{b:.2f}" for a, b in zip(lat.ravel(), lon.ravel())]}))
    return pd.concat(rows, ignore_index=True)


def test_neighbour_features_match_reference():
    g = _grid()
    a, b = _reference_neighbours(g), neighbour_features(g)
    for c in ("nbr_mean", "neighbour_std_ppb", "neighbour_count", "local_enhancement_ppb"):
        np.testing.assert_allclose(a[c].astype(float), b[c].astype(float), atol=1e-9, rtol=0, equal_nan=True)


def test_temporal_rolling_matches_reference():
    from app.ml_satellite import _engineer_features
    rng = np.random.default_rng(3)
    rows = []
    for cell in ("a", "b", "c"):
        for m in range(1, 10):
            if rng.random() < 0.2:
                continue
            rows.append({"grid_cell": cell, "period": f"2025-{m:02d}", "date": pd.Timestamp(f"2025-{m:02d}-15"), "value": 1930 + rng.normal(0, 8),
                         "uncertainty": 2.0, "aod": 0.05, "aerosol_height": 3000.0, "quality_flag": "good"})
    h = pd.DataFrame(rows).sort_values(["grid_cell", "date"]).reset_index(drop=True)
    out = _engineer_features(h)
    grp = h.assign(xch4_ppb=h["value"]).groupby("grid_cell", sort=False)["xch4_ppb"]
    ref_mean = grp.transform(lambda s: s.shift(1).rolling(3, min_periods=1).mean())
    ref_std = grp.transform(lambda s: s.shift(1).rolling(3, min_periods=2).std())
    np.testing.assert_allclose(out["prev_mean_3"], ref_mean, atol=1e-9, equal_nan=True)
    np.testing.assert_allclose(out["prev_std_3"], ref_std, atol=1e-9, equal_nan=True)


@pytest.mark.data
def test_vectorised_features_reproduce_the_stored_training_snapshot():
    """Recompute the v2 snapshot's neighbourhood features from the archive: same values as stored."""
    from pathlib import Path
    snap = Path(__file__).resolve().parents[1] / "data/processed/supervised/plume-ds-fa8c817322e1.csv"
    if not snap.exists():
        pytest.skip("snapshot not present")
    from app.ml_satellite import _engineer_features, _load_history
    h = _load_history()
    if h.empty:
        pytest.skip("no archive")
    f = _engineer_features(h)
    f = neighbour_features(f[(f["xch4_ppb"] >= 1500) & (f["xch4_ppb"] <= 2500)])
    d = pd.read_csv(snap)
    m = d.merge(f[["grid_cell", "period", "local_enhancement_ppb", "neighbour_std_ppb", "temporal_z"]], on=["grid_cell", "period"], suffixes=("", "_new"))
    assert len(m) == len(d)
    for c in ("local_enhancement_ppb", "neighbour_std_ppb", "temporal_z"):
        np.testing.assert_allclose(m[c], m[f"{c}_new"], atol=1e-6, equal_nan=True)
