"""Independent-reference validation of the non-methane pollutant pipelines.

There are no labelled event datasets for NO2 / SO2 / CO / HCHO / O3 / aerosol index over India, so these checks test
*consistency* with observations from other instruments or inventories, never "accuracy":

  measurement agreement   O3 total column vs OMI/Aura (TOMS/MERGED_V4)             independent instrument, same quantity
                          aerosol index vs MODIS Terra AOD (MOD08_M3)              independent instrument, related quantity
  spatial consistency     NO2 / SO2 column vs coal power-plant capacity (WRI GPPD)  independent static inventory
  anomaly enrichment      flagged cell-months vs MODIS active fires (FIRMS)         independent sensor; month-stratified
                          Mantel-Haenszel odds ratio with a cell-bootstrap 95 % CI

Inputs are the stored holdout scores of the active registered method (data/models/*.holdout.csv), so the validation
always refers to a specific model version. Reference extracts are cached in data/validation/refs/ with provenance.
Ground monitors (CPCB / OpenAQ) need API keys that are not configured, so surface validation is not performed.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from .db import connect, one, rows

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "data/validation"
REF_DIR = OUT_DIR / "refs"
SCALE_M = 27750
REFERENCES = {
    "firms": {"dataset": "FIRMS (MODIS Collection 6 active fires, NASA LANCE)", "asset": "FIRMS", "independence": "independent sensor (MODIS Terra/Aqua thermal)",
              "quantity": "fire-pixel-days per 27.75 km cell and month (confidence >= 50)"},
    "omi_o3": {"dataset": "TOMS/OMI merged total ozone v4 (NASA)", "asset": "TOMS/MERGED_V4", "independence": "independent instrument (OMI on Aura)",
               "quantity": "monthly mean total ozone column, DU"},
    "modis_aod": {"dataset": "MODIS Terra monthly atmosphere L3 (MOD08_M3, C6.1)", "asset": "MODIS/061/MOD08_M3",
                  "independence": "independent instrument (MODIS Terra); different quantity (AOD, not absorbing index)",
                  "quantity": "Aerosol_Optical_Depth_Land_Ocean_Mean_Mean x 0.001"},
    "gppd": {"dataset": "WRI Global Power Plant Database v1.3", "asset": "WRI/GPPD/power_plants", "independence": "independent inventory (static, c. 2019-2021)",
             "quantity": "coal capacity (MW) within the cell and its 8 neighbours (~40 km)"},
}
SCHEMA = """
CREATE TABLE IF NOT EXISTS pollutant_validation (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pollutant TEXT NOT NULL,
    model_name TEXT NOT NULL,
    model_version TEXT NOT NULL,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL,
    summary TEXT NOT NULL,
    result_path TEXT NOT NULL
);
"""


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def init_validation_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    conn.commit()
    conn.close()


# ---------------------------------------------------------------- reference extraction (Earth Engine)
def _cells():
    import pandas as pd
    conn = connect()
    d = pd.DataFrame(rows(conn, "SELECT grid_cell, AVG(lat) lat, AVG(lon) lon FROM pollutant_observation GROUP BY grid_cell"))
    conn.close()
    return d


def extract_month(period: str, force: bool = False):
    """FIRMS fire-days, OMI ozone and MODIS AOD sampled at every analysis-cell centre for one month (cached CSV)."""
    import pandas as pd
    REF_DIR.mkdir(parents=True, exist_ok=True)
    path = REF_DIR / f"refs_{period}.csv"
    if path.exists() and not force:
        return pd.read_csv(path)
    from .live_providers import _ee
    ee = _ee()
    y, m = int(period[:4]), int(period[5:7])
    start = f"{y}-{m:02d}-01"
    end = f"{y + (m == 12)}-{(m % 12) + 1:02d}-01"
    cells = _cells()
    # each analysis cell as its 0.25 deg box, so fire pixels are summed over the whole cell (not sampled at one point)
    fc = ee.FeatureCollection([ee.Feature(ee.Geometry.Rectangle([float(r.lon) - 0.125, float(r.lat) - 0.125, float(r.lon) + 0.125, float(r.lat) + 0.125]),
                                          {"grid_cell": r.grid_cell}) for r in cells.itertuples()])
    firms = ee.ImageCollection("FIRMS").filterDate(start, end).select("confidence")
    n_firms = firms.size().getInfo()
    fire_days = firms.map(lambda i: i.gte(50).selfMask()).count().rename("fire_px_days")  # days with a fire per 1 km pixel
    fires = fire_days.reduceRegions(collection=fc, reducer=ee.Reducer.sum(), scale=1000, tileScale=8).getInfo()
    out = pd.DataFrame([{"grid_cell": f["properties"]["grid_cell"], "fire_px_days": f["properties"].get("sum") or 0.0} for f in fires["features"]])
    o3 = ee.ImageCollection("TOMS/MERGED_V4").filterDate(start, end).select("ozone")
    aod = ee.ImageCollection("MODIS/061/MOD08_M3").filterDate(start, end).select("Aerosol_Optical_Depth_Land_Ocean_Mean_Mean")
    n_o3, n_aod = o3.size().getInfo(), aod.size().getInfo()
    for coll, n, name, mult, scale in ((o3, n_o3, "omi_o3_du", 1.0, 100000), (aod, n_aod, "modis_aod", 0.001, 100000)):
        if not n:
            out[name] = np.nan
            continue
        red = coll.mean().multiply(mult).rename(name).reduceRegions(collection=fc, reducer=ee.Reducer.mean(), scale=scale, tileScale=4).getInfo()
        out = out.merge(pd.DataFrame([{"grid_cell": f["properties"]["grid_cell"], name: f["properties"].get("mean")} for f in red["features"]]),
                        on="grid_cell", how="left")
    out["period"] = period
    out.to_csv(path, index=False)
    prov = {"period": period, "retrieved_at": _now(), "cells": int(len(out)), "firms_images": n_firms, "omi_images": n_o3, "modis_images": n_aod,
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "references": {k: REFERENCES[k] for k in ("firms", "omi_o3", "modis_aod")}}
    (REF_DIR / f"refs_{period}.provenance.json").write_text(json.dumps(prov, indent=2), encoding="utf-8")
    return out


def coal_capacity():
    """Coal capacity (MW) per analysis cell and within the 3x3 cell neighbourhood, from the WRI GPPD (cached)."""
    import pandas as pd
    REF_DIR.mkdir(parents=True, exist_ok=True)
    path = REF_DIR / "gppd_india.csv"
    if not path.exists():
        from .live_providers import _ee
        ee = _ee()
        info = ee.FeatureCollection("WRI/GPPD/power_plants").filter(ee.Filter.eq("country", "IND")).getInfo()
        recs = [{k: f["properties"].get(k) for k in ("name", "fuel1", "capacitymw", "latitude", "longitude", "commissio")} for f in info["features"]]
        pd.DataFrame(recs).to_csv(path, index=False)
        (REF_DIR / "gppd_india.provenance.json").write_text(json.dumps({"retrieved_at": _now(), "plants": len(recs), **REFERENCES["gppd"]}, indent=2), encoding="utf-8")
    p = pd.read_csv(path)
    p = p[p["fuel1"] == "Coal"]
    lat_i = np.round(p["latitude"] * 4).astype(int)
    lon_i = np.round(p["longitude"] * 4).astype(int)
    cap: dict[tuple[int, int], float] = {}
    for a, b, c in zip(lat_i, lon_i, p["capacitymw"].fillna(0)):
        for da in (-1, 0, 1):
            for db in (-1, 0, 1):
                cap[(a + da, b + db)] = cap.get((a + da, b + db), 0.0) + float(c)
    return cap, int(len(p)), float(p["capacitymw"].sum())


# ---------------------------------------------------------------- statistics
def _mh_odds_ratio(flag, expo, strata):
    """Cochran-Mantel-Haenszel common odds ratio of exposure among flagged vs unflagged, stratified by month."""
    num = den = 0.0
    for s in np.unique(strata):
        k = strata == s
        f, e = flag[k], expo[k]
        a = np.sum(f & e)
        b = np.sum(f & ~e)
        c = np.sum(~f & e)
        d = np.sum(~f & ~e)
        n = a + b + c + d
        if n:
            num += a * d / n
            den += b * c / n
    return num / den if den > 0 else np.nan


def _enrichment(df, flag_col: str, expo, strata_col: str = "period", n_boot: int = 400, seed: int = 0) -> dict:
    flag = df[flag_col].to_numpy(bool)
    strata = df[strata_col].to_numpy()
    expo = np.asarray(expo, bool)
    orr = _mh_odds_ratio(flag, expo, strata)
    rng = np.random.default_rng(seed)
    cells = df["grid_cell"].to_numpy()
    uniq = np.unique(cells)
    idx_by_cell = {c: np.flatnonzero(cells == c) for c in uniq}
    boots = []
    for _ in range(n_boot):  # cluster bootstrap over grid cells (cell-months of one cell are not independent)
        pick = rng.choice(uniq, size=len(uniq), replace=True)
        ix = np.concatenate([idx_by_cell[c] for c in pick])
        boots.append(_mh_odds_ratio(flag[ix], expo[ix], strata[ix]))
    boots = np.array([b for b in boots if np.isfinite(b)])
    ci = [float(np.quantile(boots, 0.025)), float(np.quantile(boots, 0.975))] if len(boots) > 20 else [None, None]
    return {"n_cell_months": int(len(df)), "n_flagged": int(flag.sum()), "p_exposed_given_flagged": round(float(expo[flag].mean()), 4) if flag.any() else None,
            "p_exposed_given_unflagged": round(float(expo[~flag].mean()), 4) if (~flag).any() else None,
            "odds_ratio_mh": round(float(orr), 3) if np.isfinite(orr) else None, "ci95": [round(x, 3) if x is not None else None for x in ci],
            "bootstrap": f"{len(boots)} cluster (grid-cell) resamples"}


def _verdict_enrichment(e: dict) -> str:
    lo = e["ci95"][0]
    if e["n_flagged"] < 30 or lo is None:
        return "inconclusive (too few flagged cell-months)"
    if lo > 1:
        return "consistent: flagged cell-months are significantly more often co-located with the independent signal"
    if e["ci95"][1] is not None and e["ci95"][1] < 1:
        return "inconsistent: flagged cell-months are less often co-located with the independent signal"
    return "inconclusive: no significant association"


def _corr(x, y) -> dict:
    from scipy.stats import pearsonr, spearmanr
    k = np.isfinite(x) & np.isfinite(y)
    x, y = x[k], y[k]
    if len(x) < 30:
        return {"n": int(len(x))}
    return {"n": int(len(x)), "pearson_r": round(float(pearsonr(x, y)[0]), 3), "spearman_rho": round(float(spearmanr(x, y)[0]), 3)}


# ---------------------------------------------------------------- per-pollutant validation
def validate(code: str) -> dict:
    import pandas as pd
    from .pollutants import POLLUTANTS
    code = code.upper()
    cfg = POLLUTANTS[code]
    if cfg["pipeline"] == "methane":
        raise ValueError("Methane validation is the Phase 3 reference benchmark (/api/reference/benchmark).")
    init_validation_schema()
    conn = connect()
    reg = one(conn, "SELECT * FROM model_registry WHERE pipeline=? AND active=1 ORDER BY id DESC LIMIT 1", (f"pollutant_{code}",))
    conn.close()
    if not reg:
        raise RuntimeError(f"No active {code} method registered.")
    hold_path = Path(str(reg["artifact_path"]).replace(".json", ".holdout.csv"))
    if not hold_path.exists():
        raise RuntimeError(f"{reg['name']} {reg['version']} has no stored holdout scores; register a v1.1+ version first.")
    h = pd.read_csv(hold_path)
    params = json.loads(reg.get("params_json") or "{}")
    min_n = int(params.get("min_baseline_years", 1))
    h = h[h["base_median"].notna() & (h["base_n"].fillna(0) >= min_n)].copy()
    refs = pd.concat([extract_month(p) for p in sorted(h["period"].unique())], ignore_index=True)
    d = h.merge(refs, on=["grid_cell", "period"], how="left")
    checks = []

    # anomaly enrichment against independent fires (every pollutant; fires are a primary driver for CO / HCHO / aerosol)
    fire = d["fire_px_days"].fillna(0).to_numpy() > 0
    e = _enrichment(d, "flagged", fire)
    checks.append({"reference": "firms", **REFERENCES["firms"], "test": "flagged vs unflagged cell-months: odds of >= 1 fire detection, stratified by month",
                   "result": e, "verdict": _verdict_enrichment(e),
                   "caveat": "Stratifying by month removes the national fire season, not each cell's own fire regime; fires are one of several "
                             "possible drivers, so association supports plausibility, not attribution."})

    if code in ("NO2", "SO2"):
        cap, n_plants, total_mw = coal_capacity()
        lat_i = np.round(d["lat"] * 4).astype(int)
        lon_i = np.round(d["lon"] * 4).astype(int)
        d["coal_mw"] = [cap.get((a, b), 0.0) for a, b in zip(lat_i, lon_i)]
        per_cell = d.groupby("grid_cell").agg(mean_value=("value", "mean"), coal_mw=("coal_mw", "first"))
        big = per_cell["coal_mw"] >= 1000
        none = per_cell["coal_mw"] == 0
        from scipy.stats import mannwhitneyu
        mw = mannwhitneyu(per_cell.loc[big, "mean_value"], per_cell.loc[none, "mean_value"], alternative="greater") if big.sum() > 5 else None
        ratio = float(per_cell.loc[big, "mean_value"].median() / per_cell.loc[none, "mean_value"].median()) if big.sum() > 5 else None
        sc = {"coal_plants": n_plants, "coal_capacity_mw": round(total_mw), "cells_with_>=1000MW_nearby": int(big.sum()), "cells_without_coal": int(none.sum()),
              "median_column_ratio_near_vs_none": round(ratio, 3) if ratio else None, "mann_whitney_p_greater": float(f"{mw.pvalue:.3g}") if mw else None,
              **_corr(np.log1p(per_cell["coal_mw"].to_numpy()), per_cell["mean_value"].to_numpy())}
        checks.append({"reference": "gppd", **REFERENCES["gppd"], "test": "mean holdout column near >= 1000 MW coal capacity vs cells with no coal plant",
                       "result": sc, "verdict": ("consistent: columns are higher near coal power plants" if ratio and ratio > 1 and mw and mw.pvalue < 0.01
                                                  else "inconclusive"),
                       "caveat": "Checks that the retrieved field shows known point sources; it does not validate the anomaly detector."})
        e2 = _enrichment(d, "flagged", d["coal_mw"].to_numpy() >= 1000)
        checks.append({"reference": "gppd", **REFERENCES["gppd"], "test": "flagged vs unflagged cell-months: odds of >= 1000 MW coal nearby, stratified by month",
                       "result": e2, "verdict": _verdict_enrichment(e2),
                       "caveat": "A static inventory cannot show when a plant's output changed; enrichment is plausibility only."})

    if code == "O3":
        x, y = d["value"].to_numpy(float), d["omi_o3_du"].to_numpy(float)
        k = np.isfinite(x) & np.isfinite(y)
        bias = float(np.mean(x[k] - y[k])) if k.any() else None
        rmse = float(np.sqrt(np.mean((x[k] - y[k]) ** 2))) if k.any() else None
        r = {**_corr(x, y), "mean_bias_du_s5p_minus_omi": round(bias, 2) if bias is not None else None, "rmse_du": round(rmse, 2) if rmse is not None else None,
             "relative_bias_pct": round(100 * bias / float(np.mean(y[k])), 2) if k.any() else None, "months": sorted(d.loc[np.isfinite(d["omi_o3_du"]), "period"].unique().tolist())}
        ok = r.get("pearson_r", 0) >= 0.8 and abs(r.get("relative_bias_pct") or 99) <= 3
        checks.append({"reference": "omi_o3", **REFERENCES["omi_o3"], "test": "monthly total ozone per cell: Sentinel-5P vs OMI (OMI on a 1 x 1.25 deg grid)",
                       "result": r, "verdict": "consistent: strong agreement with an independent instrument" if ok else "partial agreement",
                       "caveat": "Validates the measurement and units, not the anomaly detector; OMI's coarser grid smooths spatial detail."})
    if code == "AER_AI":
        r = _corr(d["value"].to_numpy(float), d["modis_aod"].to_numpy(float))
        checks.append({"reference": "modis_aod", **REFERENCES["modis_aod"], "test": "monthly aerosol index vs MODIS AOD per cell",
                       "result": r, "verdict": ("consistent: positive association" if r.get("spearman_rho", 0) > 0.2 else
                                                 "inconclusive: no monthly association between the absorbing index and total AOD (different quantities; not a contradiction)"),
                       "caveat": "The absorbing aerosol index responds to absorbing aerosol (smoke, dust) and aerosol height; AOD counts all aerosol. "
                                 "Only a partial correlation is expected."})
        aod = d["modis_aod"].to_numpy(float)
        hi = np.isfinite(aod) & (aod > np.nanquantile(aod, 0.9))
        e3 = _enrichment(d[np.isfinite(aod)], "flagged", hi[np.isfinite(aod)])
        checks.append({"reference": "modis_aod", **REFERENCES["modis_aod"], "test": "flagged vs unflagged: odds of MODIS AOD in the top decile, stratified by month",
                       "result": e3, "verdict": _verdict_enrichment(e3), "caveat": "Different quantities; plausibility only."})

    for c in checks:
        c["kind"] = "detector" if c["test"].startswith("flagged vs unflagged") else "measurement"
    status = status_from_checks(checks)
    out = {"pollutant": code, "model": {"name": reg["name"], "version": reg["version"]}, "created_at": _now(),
           "holdout": {"path": hold_path.name, "cell_months": int(len(d)), "periods": [str(d["period"].min()), str(d["period"].max())], "min_baseline_years": min_n},
           "checks": checks, "status": status,
           "what_this_is_not": "Not an accuracy, precision or recall estimate: there are no labelled events. Ground monitors (CPCB/OpenAQ) are "
                               "not used because no API key is configured; satellite columns would also not be directly comparable to surface concentrations.",
           "not_available": {"surface_monitors": "CPCB / OpenAQ need API keys (not configured)",
                             "independent_columns": "no independent NO2 / SO2 / HCHO / CO column product is available in the configured Earth Engine catalogue"}}
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    path = OUT_DIR / f"{code}_{reg['version']}_{out['created_at'].replace(':', '').replace('-', '')}.json"
    path.write_text(json.dumps(out, indent=2, default=str), encoding="utf-8")
    summary = "; ".join(f"{c['reference']}: {c['verdict'].split(':')[0]}" for c in checks)
    conn = connect()
    conn.execute("INSERT INTO pollutant_validation (pollutant, model_name, model_version, created_at, status, summary, result_path) VALUES (?,?,?,?,?,?,?)",
                 (code, reg["name"], reg["version"], out["created_at"], status, summary, str(path)))
    conn.commit()
    conn.close()
    return out


def status_from_checks(checks: list[dict]) -> str:
    """Separate what was checked: the retrieved field ('measurement') vs the anomaly detector ('detector').

    Only a significantly positive anomaly-enrichment check supports the detector; agreement of the measurement with an
    independent instrument says nothing about whether the flags are meaningful. Nothing is ever called 'validated'.
    """
    def has(kind, prefix):
        return any(c.get("kind") == kind and c["verdict"].startswith(prefix) for c in checks)
    if has("detector", "inconsistent"):
        det = "detector contradicted by an independent reference"
    elif has("detector", "consistent"):
        det = "detector consistent with independent evidence"
    else:
        det = "detector not validated (inconclusive)"
    if has("measurement", "inconsistent"):
        mea = "measurement disagrees with an independent reference"
    elif has("measurement", "consistent"):
        mea = "measurement consistent with an independent reference"
    else:
        mea = None
    return det + (f"; {mea}" if mea else "")


def reclassify_latest(code: str) -> dict | None:
    """Re-derive check kinds and status for the latest stored result with the current rules; stored as a NEW record."""
    cur = latest(code)
    if not cur or not cur.get("checks"):
        return None
    for c in cur["checks"]:
        c["kind"] = "detector" if c["test"].startswith("flagged vs unflagged") else "measurement"
        if c["reference"] == "modis_aod" and c["kind"] == "measurement" and c["verdict"].startswith("weak association"):
            c["verdict"] = "inconclusive: no monthly association between the absorbing index and total AOD (different quantities; not a contradiction)"
    cur["status"] = status_from_checks(cur["checks"])
    cur["reclassified_at"] = _now()
    cur["reclassification_note"] = "Status rule revised: measurement checks and detector checks are reported separately."
    path = OUT_DIR / f"{code.upper()}_{cur['model']['version']}_{cur['reclassified_at'].replace(':', '').replace('-', '')}_reclassified.json"
    path.write_text(json.dumps(cur, indent=2, default=str), encoding="utf-8")
    conn = connect()
    conn.execute("INSERT INTO pollutant_validation (pollutant, model_name, model_version, created_at, status, summary, result_path) VALUES (?,?,?,?,?,?,?)",
                 (code.upper(), cur["model"]["name"], cur["model"]["version"], cur["reclassified_at"], cur["status"],
                  "; ".join(f"{c['reference']}({c['kind']}): {c['verdict'].split(':')[0]}" for c in cur["checks"]), str(path)))
    conn.commit()
    conn.close()
    return cur


def latest(code: str) -> dict | None:
    init_validation_schema()
    conn = connect()
    r = one(conn, "SELECT * FROM pollutant_validation WHERE pollutant=? ORDER BY id DESC LIMIT 1", (code.upper(),))
    conn.close()
    if not r:
        return None
    p = Path(r["result_path"])
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {**r, "missing_file": True}


def surface_check(code: str, source: str = "openaq") -> dict:
    """Measurement check: Sentinel-5P NRTI column (mean over the stations' window, 10 km around each station) vs independent
    surface monitors (OpenAQ/CPCB, mean per station), dominant unit only. Stored as a NEW validation record."""
    from scipy.stats import spearmanr

    from .live_providers import _ee
    from .pollutants import POLLUTANTS, _masked
    code = code.upper()
    cfg = POLLUTANTS[code]
    conn = connect()
    st = rows(conn, """SELECT quality station, unit, lat, lon, AVG(value) v, COUNT(*) n, MIN(observed_at) a, MAX(observed_at) b
                       FROM ground_truth_observation WHERE kind='surface_monitor' AND pollutant=? AND source=? GROUP BY quality, unit""", (code, source))
    conn.close()
    if not st:
        raise RuntimeError(f"no surface-monitor data stored for {code}")
    units: dict[str, int] = {}
    for s in st:
        units[s["unit"]] = units.get(s["unit"], 0) + 1
    unit = max(units, key=units.get)
    st = [s for s in st if s["unit"] == unit]
    start, end = min(s["a"] for s in st), max(s["b"] for s in st)
    ee = _ee()
    t0 = datetime.fromisoformat(start.replace("Z", "+00:00")) - __import__("datetime").timedelta(days=1)
    t1 = datetime.fromisoformat(end.replace("Z", "+00:00")) + __import__("datetime").timedelta(hours=12)
    col = _masked(ee, ee.ImageCollection(cfg["nrti"]).filterDate(t0.strftime("%Y-%m-%dT%H:%M:%S"), t1.strftime("%Y-%m-%dT%H:%M:%S")), cfg)
    n_img = col.size().getInfo()
    if not n_img:
        raise RuntimeError(f"no {cfg['nrti']} images cover the station window {start}..{end}: the newest NRTI data predates the station readings, "
                           "so a same-days comparison is not possible yet")
    img = col.select(cfg["band"]).mean().multiply(cfg["factor"]).rename("col")
    fc = ee.FeatureCollection([ee.Feature(ee.Geometry.Point([float(s["lon"]), float(s["lat"])]).buffer(10000), {"i": i}) for i, s in enumerate(st)])
    res = img.reduceRegions(collection=fc, reducer=ee.Reducer.mean(), scale=5000, tileScale=4).getInfo()["features"]
    colv = {int(f["properties"]["i"]): f["properties"].get("mean") for f in res}
    pairs = [(s["v"], colv.get(i)) for i, s in enumerate(st) if colv.get(i) is not None]
    x = np.array([p[0] for p in pairs], float)
    y = np.array([p[1] for p in pairs], float)
    rho, pval = spearmanr(x, y) if len(pairs) >= 20 else (None, None)
    verdict = ("insufficient pairs" if rho is None else "consistent: satellite column and independent surface monitors rank stations alike"
               if rho > 0.3 and pval < 0.01 else "inconsistent: negative association" if rho < -0.3 and pval < 0.01
               else "inconclusive: weak but statistically significant positive association (rho <= 0.3, below the declared 0.3 bar)"
               if rho > 0 and pval < 0.01 else "inconclusive: no significant positive association")
    check = {"reference": f"surface_monitors_{source}", "dataset": {"openaq": "OpenAQ v3 surface monitors, India (largely republished CPCB data)",
                                                                      "cpcb": "CPCB real-time feed (data.gov.in)"}.get(source, source), "kind": "measurement",
             "independence": "independent instruments at the surface", "quantity": f"station mean, {unit}",
             "test": f"Spearman rank correlation, station mean vs Sentinel-5P NRTI {code} column mean (10 km around the station, same days)",
             "result": {"n": len(pairs), "spearman_rho": None if rho is None else round(float(rho), 3), "p_value": None if pval is None else float(f"{pval:.3g}"),
                        "window": [start, end], "satellite_images": n_img, "unit": unit},
             "verdict": verdict,
             "caveat": "A column integrates the whole atmosphere and a station samples the surface at one point, so only a positive association is "
                       "expected, not equality. Upstream unit labels can be wrong; only same-unit stations are used. For O3 the column is mostly "
                       "stratospheric, so little association is expected."}
    cur = latest(code) or {"pollutant": code, "checks": []}
    # OpenAQ's India data is largely CPCB's: one evidence family, never counted twice (only the source being run is replaced)
    cur["checks"] = [c for c in cur.get("checks", []) if c.get("reference") not in ("surface_monitors", check["reference"])] + [check]
    for c in cur["checks"]:
        c.setdefault("kind", "detector" if c["test"].startswith("flagged vs unflagged") else "measurement")
    cur["status"] = status_from_checks(cur["checks"])
    cur["created_at"] = _now()
    cur.setdefault("model", {"name": "", "version": ""})
    path = OUT_DIR / f"{code}_{cur['model'].get('version', '')}_{cur['created_at'].replace(':', '').replace('-', '')}_surface.json"
    path.write_text(json.dumps(cur, indent=2, default=str), encoding="utf-8")
    conn = connect()
    conn.execute("INSERT INTO pollutant_validation (pollutant, model_name, model_version, created_at, status, summary, result_path) VALUES (?,?,?,?,?,?,?)",
                 (code, cur["model"].get("name", ""), cur["model"].get("version", ""), cur["created_at"], cur["status"],
                  "; ".join(f"{c['reference']}({c.get('kind')}): {c['verdict'].split(':')[0]}" for c in cur["checks"]), str(path)))
    conn.commit()
    conn.close()
    return check
