"""Input validation for supervised methane inference (runs before every prediction; added 2026-12-08).

Steps applied to every cell, in order:
  1. schema        the artifact's feature list must equal the registry's feature_json (same names, same order)
  2. range         physically impossible values are treated as MISSING (never clipped, never replaced by a guess)
  3. completeness  the methane signal itself (XCH4 and at least one spatial contrast) must be present, and no more than
                   MAX_MISSING_SHARE of the model inputs may be missing; otherwise the cell is INSUFFICIENT EVIDENCE:
                   it gets no plume class at all - it is neither positive nor negative
  4. validated     every input is compared with the development-data range (0.5-99.5 percentile) the model was
     conditions    validated on; values outside are reported as OUTSIDE VALIDATED CONDITIONS (the score is still shown,
                   but a cell with OOD_MAX_FEATURES or more such inputs cannot be called a plume in high-confidence mode)

Nothing here changes a model, a threshold or a stored observation.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
RANGES_DIR = ROOT / "data/models"
GUARD_VERSION = "guard-v1"
MAX_MISSING_SHARE = 0.4
OOD_MAX_FEATURES = 2
REQUIRED_ALL = ("xch4_ppb",)
REQUIRED_ANY = ("local_enhancement_ppb", "spatial_deviation_ppb")
# hard physical limits (units as in ml_supervised.FEATURE_DEFINITIONS); outside = not a valid observation
PHYSICAL_RANGE = {
    "xch4_ppb": (1500.0, 2500.0), "uncertainty_ppb": (0.0, 60.0), "aod": (0.0, 5.0), "quality_limited": (0.0, 1.0),
    "spatial_deviation_ppb": (-500.0, 500.0), "local_enhancement_ppb": (-500.0, 500.0), "neighbour_std_ppb": (0.0, 300.0),
    "neighbour_count": (0.0, 8.0), "temporal_z": (-1e4, 1e4), "temporal_delta_ppb": (-500.0, 500.0),
    "wind_speed_ms": (0.0, 60.0), "wind_u_ms": (-60.0, 60.0), "wind_v_ms": (-60.0, 60.0), "temperature_2m_k": (180.0, 340.0),
    "precipitation_m": (0.0, 0.5), "n_valid_retrievals": (0.0, 1000.0), "solar_zenith_deg": (0.0, 90.0),
    "relative_humidity_pct": (0.0, 105.0), "pressure_anomaly_pa": (-5000.0, 5000.0), "hist12_deviation_ppb": (-500.0, 500.0),
    "wind_dir_sin": (-1.0, 1.0), "wind_dir_cos": (-1.0, 1.0),
}
INSUFFICIENT = "INSUFFICIENT EVIDENCE"


class SchemaMismatch(RuntimeError):
    """The artifact and its registry entry disagree about the model inputs: the model must not be used."""


def check_schema(art: dict, reg: dict | None) -> None:
    feats = list(art.get("features") or [])
    if not feats or len(set(feats)) != len(feats):
        raise SchemaMismatch("artifact has no or duplicated feature names")
    if reg and reg.get("feature_json"):
        stored = json.loads(reg["feature_json"])
        if list(stored) != feats:
            raise SchemaMismatch(f"registry features {stored} != artifact features {feats} (names or order)")


def _ranges_path(dataset_version: str) -> Path:
    return RANGES_DIR / f"validated_ranges_{dataset_version.split('+')[0]}.json"


def validated_ranges(dataset_version: str) -> dict | None:
    """Development-data (train + validation periods) 0.5 / 99.5 percentiles of every feature; built once, then read."""
    path = _ranges_path(dataset_version)
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    src = ROOT / "data/processed/supervised/v4/development_v4.csv"
    if not src.exists():
        src = ROOT / f"data/processed/supervised/{dataset_version.split('+')[0]}.csv"
    if not src.exists():
        return None
    import pandas as pd
    d = pd.read_csv(src)
    d = d[d["split"].isin(["train", "validation"])]
    out = {"dataset_version": dataset_version.split("+")[0], "source": src.name, "rows": int(len(d)), "quantiles": [0.005, 0.995], "features": {}}
    for f in PHYSICAL_RANGE:
        if f in d.columns and d[f].notna().any():
            v = d[f].astype(float)
            out["features"][f] = [round(float(v.quantile(0.005)), 6), round(float(v.quantile(0.995)), 6)]
    path.write_text(json.dumps(out, indent=1), encoding="utf-8")
    return out


def guard_frame(X: Any, features: list[str], dataset_version: str | None) -> tuple[Any, list[dict]]:
    """Return (X with physically invalid values set to NaN, one guard record per row)."""
    X = X.copy()
    vals = np.array(X.to_numpy(dtype=float), dtype=float, copy=True)
    n, k = vals.shape
    invalid = np.zeros_like(vals, dtype=bool)
    for j, f in enumerate(features):
        lo, hi = PHYSICAL_RANGE.get(f, (-np.inf, np.inf))
        col = vals[:, j]
        bad = np.isfinite(col) & ((col < lo) | (col > hi))
        invalid[:, j] = bad
        col[bad] = np.nan
    X.loc[:, :] = vals
    rng = validated_ranges(dataset_version) if dataset_version else None
    lo_hi = np.array([(rng or {}).get("features", {}).get(f, [-np.inf, np.inf]) for f in features], dtype=float) if rng else None
    idx = {f: j for j, f in enumerate(features)}
    out = []
    for i in range(n):
        row = vals[i]
        missing = [features[j] for j in range(k) if not np.isfinite(row[j])]
        reasons = []
        for f in REQUIRED_ALL:
            if f in idx and not np.isfinite(row[idx[f]]):
                reasons.append(f"{f} missing or physically invalid")
        req_any = [f for f in REQUIRED_ANY if f in idx]
        if req_any and not any(np.isfinite(row[idx[f]]) for f in req_any):
            reasons.append("no spatial methane contrast (" + " / ".join(req_any) + ") available")
        if k and len(missing) / k > MAX_MISSING_SHARE:
            reasons.append(f"{len(missing)} of {k} model inputs missing (limit {int(MAX_MISSING_SHARE * 100)}%)")
        ood = []
        if lo_hi is not None:
            fin = np.isfinite(row)
            ood = [features[j] for j in range(k) if fin[j] and (row[j] < lo_hi[j, 0] or row[j] > lo_hi[j, 1])]
        out.append({
            "guard_version": GUARD_VERSION,
            "input_status": INSUFFICIENT if reasons else "VALID",
            "insufficient_reasons": reasons,
            "physically_invalid": [features[j] for j in range(k) if invalid[i, j]],
            "missing": missing,
            "outside_validated_conditions": ood,
            "validated_conditions": ("WITHIN" if not ood else "OUTSIDE") if lo_hi is not None else "UNKNOWN (validated ranges unavailable)",
        })
    return X, out


def mode_decision(p: float, guard: dict, thresholds: dict) -> dict:
    """Plume class per operating mode. INSUFFICIENT EVIDENCE is returned, never a negative, when inputs are inadequate."""
    if guard["input_status"] != "VALID":
        return {m: INSUFFICIENT for m in thresholds}
    out = {}
    for m, thr in thresholds.items():
        positive = p >= thr
        if positive and m == "high_confidence" and len(guard["outside_validated_conditions"]) >= OOD_MAX_FEATURES:
            out[m] = "NOT ASSESSED (outside validated conditions)"
        else:
            out[m] = "METHANE PLUME DETECTED" if positive else "NO VERIFIED PLUME DETECTED"
    return out
