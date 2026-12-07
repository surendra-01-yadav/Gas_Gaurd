"""Reproducible CPU / memory benchmarks of the methane ML hot paths.

    python scripts/benchmark_ml.py <label>     -> docs/ml_v4/benchmarks/<label>.json

Each step is timed (median of REPEATS runs, wall clock) and its peak Python allocation measured with tracemalloc.
Inputs are real archive data (no synthetic rows). The GPU is not used: the models are small tree ensembles on
<20k rows, where CPU training is faster than host-device transfer.
"""
from __future__ import annotations

import json
import os
import platform
import statistics
import sys
import time
import tracemalloc
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
REPEATS = 5


def bench(fn, repeats=REPEATS):
    times = []
    out = None
    for _ in range(repeats):
        t0 = time.perf_counter()
        out = fn()
        times.append(time.perf_counter() - t0)
    tracemalloc.start()
    fn()
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    return {"median_s": round(statistics.median(times), 5), "min_s": round(min(times), 5), "peak_python_mb": round(peak / 1e6, 2)}, out


def main(label: str) -> dict:
    import numpy as np
    import pandas as pd

    from app.ml_satellite import _engineer_features, _load_history
    from app.ml_supervised import FEATURES, finish_features, neighbour_features, predict_frame
    res: dict = {"label": label, "machine": {"cpu_count": os.cpu_count(), "python": platform.python_version(), "platform": platform.platform()}}
    r, hist = bench(_load_history, 3)
    res["db_load_history (72k S5P rows)"] = r | {"rows": int(len(hist))}
    r, feats = bench(lambda: _engineer_features(hist), 3)
    res["engineer_features (temporal + spatial deviation, 72k rows)"] = r
    month = feats[feats["period"] == "2025-12"][["grid_cell", "period", "lat", "lon", "xch4_ppb"]].reset_index(drop=True)
    r, nb = bench(lambda: neighbour_features(month))
    res["neighbour_features (one month, 4k cells)"] = r | {"rows": int(len(month))}
    full = feats[(feats["xch4_ppb"] >= 1500) & (feats["xch4_ppb"] <= 2500)]
    r, _ = bench(lambda: neighbour_features(full), 2)
    res["neighbour_features (24 months, 72k cells)"] = r
    d = pd.read_csv(ROOT / "data/processed/supervised/plume-ds-fa8c817322e1.csv")
    frame = d[FEATURES].head(2000).copy()
    frame["prev_mean_3"] = d["xch4_ppb"].head(2000) - d["temporal_delta_ppb"].head(2000)
    predict_frame(frame.head(5))  # warm the artifact cache
    r, _ = bench(lambda: predict_frame(frame))
    res["predict_frame (2,000 cells, guard + calibrated model + TreeSHAP)"] = r | {"ms_per_cell": round(r["median_s"] / 2000 * 1000, 4)}
    from app.inference_guard import guard_frame
    X = frame[FEATURES].astype(float)
    r, _ = bench(lambda: guard_frame(X, FEATURES, "plume-ds-fa8c817322e1"))
    res["inference_guard only (2,000 cells)"] = r
    from fastapi.testclient import TestClient

    from app.main import app
    c = TestClient(app, headers={"X-GasGuard-Origin": "qa"})
    payload = {"observations": [{k: (None if not np.isfinite(v) else float(v)) for k, v in row.items() if k in FEATURES}
                                for row in frame.head(200).to_dict("records")]}
    c.post("/api/ml/supervised/predict", json=payload)
    r, _ = bench(lambda: c.post("/api/ml/supervised/predict", json=payload))
    res["API POST /api/ml/supervised/predict (200 observations)"] = r
    r, _ = bench(lambda: c.get("/api/ml/supervised"))
    res["API GET /api/ml/supervised"] = r
    try:
        import psutil
        res["process_rss_mb_after"] = round(psutil.Process().memory_info().rss / 1e6, 1)
    except Exception:  # noqa: BLE001
        pass
    out = ROOT.parent / "docs/ml_v4/benchmarks"
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{label}.json").write_text(json.dumps(res, indent=1), encoding="utf-8")
    return res


if __name__ == "__main__":
    print(json.dumps(main(sys.argv[1] if len(sys.argv) > 1 else "run"), indent=1))
