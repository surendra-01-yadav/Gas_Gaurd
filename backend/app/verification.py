"""Evidence-based verification of live anomalies ("is this a real emission event or a false detection?").

A satellite anomaly on its own is never a confirmed emission. Every finding is assessed against evidence that is
actually available at assessment time, and each evidence item says what kind of evidence it is:

  direct measurement     the Sentinel-5P observation itself (value, passes, coverage, age)
  independent measurement  a different instrument measuring the same thing near the same time (Carbon Mapper / EMIT
                         methane plumes); counted only when it is coincident (<= 30 days, same cell)
  contextual             independent but not a measurement of the gas: FIRMS fires, power plants (WRI GPPD),
                         OpenStreetMap infrastructure, nearby towns
  modelled               numerical weather (wind, cloud) at the overpass hour
  model-derived          GasGuard's own anomaly score / baseline (never counted as confirmation)

Classifications (documented rules, no invented probabilities):
  CONFIRMED_EMISSION            an authoritative confirmation record exists for this cell and period
                                (table emission_confirmation: ground measurement, inspection, operator or incident report)
  HIGH_CONFIDENCE_SUSPECTED     good-quality observation + persistent across distinct acquisitions + spatially supported
                                + an independent observation of a source process (coincident plume / fire)
  POSSIBLE_EMISSION             good or limited quality and at least two supporting evidence items
  UNVERIFIED_ANOMALY            anomalous, but the evidence does not decide either way
  LIKELY_FALSE_POSITIVE         at least two documented artefact indicators, nothing independent and no persistence
  INSUFFICIENT_DATA             the observation is too weak to assess (too few passes, no usable baseline, stale data)
"""
from __future__ import annotations

import json
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .db import connect, one, rows

ROOT = Path(__file__).resolve().parents[1]
GPPD_CSV = ROOT / "data/validation/refs/gppd_india.csv"
SCHEMA = """
CREATE TABLE IF NOT EXISTS emission_confirmation (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pollutant TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    radius_km REAL NOT NULL DEFAULT 15,
    valid_from TEXT NOT NULL,
    valid_to TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('ground_measurement','inspection_record','operator_report','incident_report','independent_measurement')),
    source TEXT NOT NULL,
    reference TEXT NOT NULL,
    added_by TEXT,
    added_at TEXT NOT NULL
);
"""
RULES_VERSION = "verify-v7"  # v7: measured signal separated from the model flag (signal-v1): below-baseline cells are labelled model anomalies, earlier model-only flags are not counted as persistence; v6: independent plume evidence counted per independent acquisition (cross-source duplicates collapsed; provenance.py), surface monitors validated (surface_validation.py); v5: surface monitors (OpenAQ/CPCB) as independent measurements; v4: coincident plumes also from ground-truth connectors; v3: summary separates assessed findings from flagged cells; v2: regional-pattern rule, weak-signal cap, window-overlap persistence, non-modelled support
LABELS = {
    "CONFIRMED_EMISSION": "Confirmed emission",
    "HIGH_CONFIDENCE_SUSPECTED": "High-confidence suspected emission",
    "POSSIBLE_EMISSION": "Possible emission",
    "UNVERIFIED_ANOMALY": "Unverified anomaly",
    "LIKELY_FALSE_POSITIVE": "Likely false positive",
    "INSUFFICIENT_DATA": "Insufficient data",
}
MEANING = {
    "CONFIRMED_EMISSION": "An authoritative, independent record confirms an emission at this place and time.",
    "HIGH_CONFIDENCE_SUSPECTED": "Several independent lines of evidence support a real emission event, but nothing confirms it.",
    "POSSIBLE_EMISSION": "The reading is unusual and some evidence supports a real source, but important evidence is missing.",
    "UNVERIFIED_ANOMALY": "The reading is unusual, but the available evidence cannot tell a real source from noise.",
    "LIKELY_FALSE_POSITIVE": "The evidence points to a measurement or processing artefact rather than a real emission.",
    "INSUFFICIENT_DATA": "There is not enough reliable data to assess this reading.",
}
# which independent context is physically relevant for which pollutant
FIRE_RELEVANT = {"CH4", "NO2", "CO", "HCHO", "AER_AI"}
PLANT_RELEVANT = {"NO2", "SO2"}
SURFACE_RELEVANT = {"NO2", "SO2", "CO", "O3"}  # gases measured by Indian surface monitors (OpenAQ / CPCB)
# Matching windows for coincident independent plume observations. Kept at the v4/v5 values after the sensitivity analysis
# (docs/VERIFICATION_SENSITIVITY.md): changing them is not justified by the available data.
PLUME_MATCH_KM = 20.0
PLUME_MATCH_DAYS = 30


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(d: datetime) -> str:
    return d.replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _parse(t: str | None) -> datetime | None:
    if not t:
        return None
    try:
        return datetime.fromisoformat(str(t).replace("Z", "+00:00"))
    except ValueError:
        return None


def init_verification_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    conn.commit()
    conn.close()


# ---------------------------------------------------------------- measured signal (separate from the model flag)
# A model flag says "this cell looks unusual to the model". Whether the gas itself is above its usual level is a separate,
# measured question. Rule (the verify-v2 "weak signal" criterion, now shared by the investigation status, persistence,
# events and the UI): a methane reading is an ENHANCEMENT only when its deviation from the same cell's same-month baseline is
# positive and at least ENHANCEMENT_UNCERTAINTY_FACTOR x the TROPOMI retrieval uncertainty. Non-methane findings are flagged
# only at a robust seasonal z >= the registered threshold above their own baseline, so a positive deviation is already
# beyond their noise criterion.
SIGNAL_RULES = "signal-v1"
ENHANCEMENT_UNCERTAINTY_FACTOR = 2.0
SIGNAL_LABELS = {
    "ENHANCED": "Above its usual level",
    "WITHIN_UNCERTAINTY": "Within measurement uncertainty of its usual level",
    "NOT_ELEVATED": "Not above its usual level",
    "NO_BASELINE": "No seasonal baseline to compare with",
}
INVESTIGATION_STATUS_LABELS = {
    "ENHANCEMENT_DETECTED": "Enhancement detected",
    "MODEL_ANOMALY_NO_ENHANCEMENT": "Model anomaly without enhancement",
    "NO_ENHANCEMENT_DETECTED": "No anomaly detected",
    "INSUFFICIENT_EVIDENCE": "Insufficient evidence",
    "LIVE_DATA_UNAVAILABLE": "Insufficient evidence (satellite data unavailable)",
}


def signal_for(f: dict, pollutant: str | None = None) -> dict:
    """Measured-signal class of one finding, from its stored deviation and uncertainty only."""
    pol = (pollutant or f.get("pollutant") or "CH4").upper()
    dev = (f.get("baselines") or {}).get("seasonal_deviation_ppb")
    unc = (f.get("measured") or {}).get("uncertainty_ppb") if pol == "CH4" else None
    if dev is None:
        code = "NO_BASELINE"
    elif dev <= 0:
        code = "NOT_ELEVATED"
    elif unc is not None and dev < ENHANCEMENT_UNCERTAINTY_FACTOR * unc:
        code = "WITHIN_UNCERTAINTY"
    else:
        code = "ENHANCED"
    if pol == "CH4":
        rule = (f"deviation from the cell's same-month baseline > 0 and ≥ {ENHANCEMENT_UNCERTAINTY_FACTOR:g} × the retrieval uncertainty"
                + ("" if unc is not None or dev is None else "; retrieval uncertainty unavailable, so only the sign was tested"))
    else:
        rule = "positive deviation from the cell's same-month baseline (flagged only at the registered robust-z threshold)"
    return {"code": code, "label": SIGNAL_LABELS[code], "enhanced": code == "ENHANCED", "deviation": dev, "uncertainty": unc,
            "rule": rule, "rules_version": SIGNAL_RULES}


def classify_result(result: dict) -> dict:
    """Attach the measured signal to every finding and derive the investigation status from it (in place).

    Findings are never removed: a model-flagged cell without a measured enhancement stays in the result as a
    MODEL_ANOMALY finding. Returns the classification block.
    """
    pol = (result.get("pollutant") or "CH4").upper()
    findings = result.get("findings") or []
    for f in findings:
        f["signal"] = signal_for(f, pol)
        f["finding_type"] = "ENHANCEMENT" if f["signal"]["enhanced"] else "MODEL_ANOMALY"
        vis = f.get("visual")
        if not f["signal"]["enhanced"] and isinstance(vis, dict) and vis.get("plume") not in (None, "NONE"):
            # an illustrative rising plume would show elevated gas that was not measured
            f["visual"] = {**vis, "plume": "NONE", "plume_suppressed": vis.get("plume"),
                           "drift": "no plume rendered: no measured enhancement",
                           "note": f"No plume is drawn: the measured column is {f['signal']['label'].lower()}. The model flagged this cell, "
                                   "but an illustrative plume would suggest elevated gas that was not measured."}
    status = result.get("status")
    if status not in ("LIVE_DATA_UNAVAILABLE", "INSUFFICIENT_EVIDENCE"):
        enhanced = sum(1 for f in findings if f["finding_type"] == "ENHANCEMENT")
        new = "ENHANCEMENT_DETECTED" if enhanced else "MODEL_ANOMALY_NO_ENHANCEMENT" if findings else "NO_ENHANCEMENT_DETECTED"
        if status and new != status and "status_as_stored" not in result:
            result["status_as_stored"] = status
        result["status"] = status = new
    block = {
        "status": status, "label": INVESTIGATION_STATUS_LABELS.get(status, status),
        "enhanced_findings": sum(1 for f in findings if f.get("finding_type") == "ENHANCEMENT"),
        "model_only_findings": sum(1 for f in findings if f.get("finding_type") == "MODEL_ANOMALY"),
        "signals": {c: sum(1 for f in findings if f["signal"]["code"] == c) for c in SIGNAL_LABELS},
        "rule": signal_for({"baselines": {"seasonal_deviation_ppb": 1.0}, "measured": {"uncertainty_ppb": 1.0}}, pol)["rule"],
        "rules_version": SIGNAL_RULES,
    }
    result["classification"] = block
    return block


def term(pollutant: str) -> dict:
    """Pollutant-appropriate wording (no leak language outside methane; aerosol index is never PM)."""
    if pollutant == "CH4":
        return {"event": "methane emission", "anomaly": "methane anomaly"}
    if pollutant == "AER_AI":
        return {"event": "aerosol event (smoke or dust; not PM2.5/PM10)", "anomaly": "absorbing-aerosol anomaly"}
    return {"event": f"{pollutant} emission event", "anomaly": f"{pollutant} enhancement"}


def label(code: str, pollutant: str) -> str:
    t = term(pollutant)["event"]
    return {"CONFIRMED_EMISSION": f"Confirmed {t}", "HIGH_CONFIDENCE_SUSPECTED": f"High-confidence suspected {t}",
            "POSSIBLE_EMISSION": f"Possible {t}", "UNVERIFIED_ANOMALY": f"Unverified {term(pollutant)['anomaly']}",
            "LIKELY_FALSE_POSITIVE": "Likely false positive", "INSUFFICIENT_DATA": "Insufficient data"}[code]


# ---------------------------------------------------------------- evidence sources
def _km(a_lat, a_lon, b_lat, b_lon) -> float:
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    d = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(b_lon - a_lon) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(d))


_PLANTS: list[dict] | None = None


def plants_near(lat: float, lon: float, km: float = 40) -> list[dict] | None:
    global _PLANTS
    if _PLANTS is None:
        if not GPPD_CSV.exists():
            return None
        import csv
        with GPPD_CSV.open(encoding="utf-8") as fh:
            _PLANTS = [r for r in csv.DictReader(fh) if r.get("fuel1") in ("Coal", "Gas", "Oil")]
    out = []
    for p in _PLANTS:
        try:
            d = _km(lat, lon, float(p["latitude"]), float(p["longitude"]))
        except (TypeError, ValueError):
            continue
        if d <= km:
            out.append({"name": p["name"], "fuel": p["fuel1"], "capacity_mw": float(p["capacitymw"] or 0), "distance_km": round(d, 1)})
    return sorted(out, key=lambda x: x["distance_km"])


def nearest_towns(lat: float, lon: float, n: int = 3) -> list[dict]:
    from .cities import _load
    cs = _load()["cities"]
    best = sorted(cs, key=lambda c: (c["lat"] - lat) ** 2 + ((c["lon"] - lon) * math.cos(math.radians(lat))) ** 2)[:n]
    return [{"name": c["name"], "district": c.get("district"), "state": c.get("state"), "population": c["population"],
             "distance_km": round(_km(lat, lon, c["lat"], c["lon"]), 1)} for c in best]


def fires_in_footprints(findings: list[dict], start: str, end: str) -> dict:
    """FIRMS (MODIS) fire-pixel detections inside each finding footprint during the observation window (one Earth Engine call)."""
    try:
        from .live_providers import _ee
        ee = _ee()
        fc = ee.FeatureCollection([ee.Feature(ee.Geometry.Polygon([f["footprint"]]), {"ref": f["ref"]}) for f in findings])
        col = ee.ImageCollection("FIRMS").filterDate(start[:10], (_parse(end) + timedelta(days=1)).strftime("%Y-%m-%d")).select("confidence")
        n_img = col.size().getInfo()
        if not n_img:
            return {"available": False, "reason": "no FIRMS images for the window"}
        fire = col.map(lambda i: i.gte(50).selfMask()).count().rename("fire")
        res = fire.reduceRegions(collection=fc, reducer=ee.Reducer.sum(), scale=1000, tileScale=4).getInfo()
        return {"available": True, "images": n_img, "by_ref": {x["properties"]["ref"]: round(float(x["properties"].get("sum") or 0), 1) for x in res["features"]},
                "retrieved_at": _iso(_now()), "source": "FIRMS MODIS active fires (confidence >= 50) via Google Earth Engine"}
    except Exception as exc:  # noqa: BLE001 - context provider failure must not block the assessment
        return {"available": False, "reason": f"{type(exc).__name__}: {str(exc)[:160]}"}


def confirmations(pollutant: str, lat: float, lon: float, start: str, end: str) -> list[dict]:
    init_verification_schema()
    conn = connect()
    cand = rows(conn, "SELECT * FROM emission_confirmation WHERE pollutant=? AND valid_from <= ? AND valid_to >= ?", (pollutant, end[:10], start[:10]))
    conn.close()
    return [c for c in cand if _km(lat, lon, c["lat"], c["lon"]) <= c["radius_km"]]


def repeat_detections(pollutant: str, grid_cell: str, current_obs: str | None, exclude_id: str | None, days: int = 120,
                      window: tuple[str | None, str | None] = (None, None)) -> dict:
    """Earlier stored live investigations that flagged the same cell from INDEPENDENT acquisitions.

    Counted only when the earlier 30-day observation window overlaps the current one by less than half; re-running the
    same overpass, or a window that shares most of its passes, is not independent and is reported separately.
    """
    since = _iso(_now() - timedelta(days=days))
    ws, we = _parse(window[0]), _parse(window[1])
    conn = connect()
    rs = rows(conn, """SELECT id, observation_time, result_json FROM live_investigation
                       WHERE COALESCE(pollutant,'CH4')=? AND created_at >= ? AND status='ENHANCEMENT_DETECTED'""", (pollutant, since))
    conn.close()
    distinct, same, overlapping = set(), 0, 0
    for r in rs:
        if r["id"] == exclude_id:
            continue
        try:
            res = json.loads(r["result_json"])
        except (TypeError, ValueError):
            continue
        if not any(f.get("grid_cell") == grid_cell and signal_for(f, pollutant)["enhanced"] for f in res.get("findings", [])):
            continue  # an earlier model-only flag (no measured enhancement) is not an earlier detection
        if not r["observation_time"] or r["observation_time"] == current_obs:
            same += 1
            continue
        ps, pe = _parse(res.get("observation_window_start")), _parse(res.get("observation_window_end"))
        if ws and we and ps and pe:
            overlap = max(0.0, (min(we, pe) - max(ws, ps)).total_seconds())
            if overlap > 0.5 * (we - ws).total_seconds():
                overlapping += 1
                continue
        distinct.add(r["observation_time"])
    return {"distinct_acquisitions": sorted(distinct), "same_acquisition_reprocessed": same, "overlapping_windows": overlapping}


# ---------------------------------------------------------------- assessment
def plume_evidence(f: dict, acq: datetime | None, km: float | None = None, days: float | None = None) -> dict:
    """Independent methane-plume observations coincident with a finding, grouped into independent acquisitions.

    Combines stored connector records (Carbon Mapper, NASA EMIT) with the finding's live Carbon Mapper lookup; the same
    stored record reached twice is counted once and cross-source duplicates of one acquisition collapse to one.
    """
    from .provenance import group_records
    km = PLUME_MATCH_KM if km is None else km
    days = PLUME_MATCH_DAYS if days is None else days
    recs: list[dict] = []
    if acq:
        try:
            from .ground_truth import plumes_near
            for gp in plumes_near(f["lat"], f["lon"], _iso(acq - timedelta(days=days)), _iso(acq + timedelta(days=days)), km=km):
                d = _km(f["lat"], f["lon"], gp["lat"], gp["lon"])
                if d <= km:
                    t = _parse(gp["observed_at"])
                    recs.append({"source": gp["source"], "source_id": gp["source_id"], "observed_at": gp["observed_at"], "distance_km": round(d, 1),
                                 "dt_days": round((t - acq).total_seconds() / 86400, 1) if t else None, "lat": gp["lat"], "lon": gp["lon"]})
        except Exception:  # noqa: BLE001
            pass
        for p in f.get("nearby_plumes") or []:
            t = _parse(p.get("observed_at"))
            if t and abs((t - acq).total_seconds()) <= days * 86400 and (p.get("distance_km") or 99) <= km:
                recs.append({"source": "carbon_mapper", "source_id": p.get("plume_id") or p.get("id"), "observed_at": p.get("observed_at"),
                             "distance_km": p.get("distance_km"), "dt_days": round((t - acq).total_seconds() / 86400, 1), "lat": p.get("lat"), "lon": p.get("lon")})
    if not recs:
        return {"records": [], "independent_acquisitions": 0, "same_acquisition_records": 0, "instruments": [], "uncertain_grouping": False}
    return group_records(recs)


def _item(name: str, kind: str, finding: str, effect: str, detail: str = "", **extra) -> dict:
    """effect: supports | contradicts | neutral | missing"""
    return {**extra, "name": name, "kind": kind, "finding": finding, "effect": effect, "detail": detail}


def assess_finding(f: dict, result: dict, ctx: dict) -> dict:
    pol = (result.get("pollutant") or "CH4").upper()
    methane = pol == "CH4"
    items: list[dict] = []
    obs = f.get("observation") or {}
    passes = int(obs.get("n_overpass") or 0)
    acq = _parse(obs.get("latest_overpass_utc") or result.get("observation_time"))
    age_days = (_now() - acq).total_seconds() / 86400 if acq else None
    fresh = freshness_state(pol, acq)

    # A. observation quality (direct measurement)
    q_issues = []
    if passes < 3:
        q_issues.append(f"only {passes} valid overpass(es) in the 30-day window")
    cov = (result.get("coverage") or {}).get("coverage_fraction")
    if cov is not None and cov < 0.3:
        q_issues.append(f"only {cov:.0%} of the area has valid retrievals")
    base_years = f.get("baseline_years")
    if base_years is None and not methane:
        for note in f.get("evidence_notes") or []:
            if "archive" in note:
                try:
                    base_years = int(note.split("baseline from ")[1].split(" ")[0])
                except (IndexError, ValueError):
                    pass
    if not methane and base_years is not None and base_years < 3:
        q_issues.append(f"baseline built from {base_years} archive year(s)")
    if fresh["state"] == "STALE":
        q_issues.append(f"observation is {age_days:.1f} days old (stale for {pol})")
    quality = "poor" if (passes < 3 or (not methane and base_years is not None and base_years < 3) or fresh["state"] == "STALE") else \
              "limited" if (passes < 5 or (cov is not None and cov < 0.5)) else "good"
    items.append(_item("Satellite observation quality", "direct measurement", quality.upper(),
                       "contradicts" if quality == "poor" else "neutral",
                       (f"{passes} valid passes; newest {obs.get('latest_overpass_utc') or '—'}; area coverage {cov:.0%}" if cov is not None else f"{passes} valid passes")
                       + (f"; issues: {'; '.join(q_issues)}" if q_issues else "")))

    artefacts: list[str] = []
    weak_signal = False
    if passes < 5:
        artefacts.append("few valid passes behind the 30-day median")
    cloud = (f.get("wind") or {}).get("cloud_cover_pct")
    if cloud is not None and cloud >= 60:
        artefacts.append(f"modelled cloud cover {cloud}% at the overpass hour")
    if methane:
        aod = (f.get("measured") or {}).get("aerosol_optical_depth")
        unc = (f.get("measured") or {}).get("uncertainty_ppb")
        dev = (f.get("baselines") or {}).get("seasonal_deviation_ppb")
        if aod is not None and aod > 0.5:
            artefacts.append(f"high aerosol optical depth ({aod}) — a known XCH4 retrieval bias")
        if not signal_for(f, pol)["enhanced"]:  # shared measured-signal rule (signal-v1 = the verify-v2 criterion)
            weak_signal = True
            artefacts.append(f"not above its seasonal baseline beyond the retrieval uncertainty (deviation {dev} ppb, uncertainty {unc} ppb)")

    # B. temporal persistence (distinct acquisitions only)
    rep = repeat_detections(pol, f.get("grid_cell"), obs.get("latest_overpass_utc") or result.get("observation_time"), result.get("id"),
                            window=(obs.get("window_start") or result.get("observation_window_start"), obs.get("window_end") or result.get("observation_window_end")))
    b = f.get("baselines") or {}
    prior, seas, devv = b.get("recent_prior_windows_mean_ppb"), b.get("seasonal_ppb"), b.get("seasonal_deviation_ppb")
    prior_elevated = None
    if prior is not None and seas is not None and devv is not None and devv > 0:  # persistence of an enhancement needs one now
        prior_elevated = (prior - seas) >= 0.5 * devv and (prior - seas) > 0
    persistent = bool(rep["distinct_acquisitions"]) or bool(prior_elevated)
    pdetail = (f"prior three 30-day windows (earlier, separate acquisitions) mean {prior:.4g} vs baseline {seas:.4g}: "
               f"{'also elevated' if prior_elevated else 'not elevated'}" if prior_elevated is not None else
               "current reading is not above its baseline, so there is no enhancement whose persistence could be tested"
               if devv is not None and devv <= 0 else "prior windows not available")
    pdetail += f"; earlier live detections of this cell from distinct overpasses: {len(rep['distinct_acquisitions'])}"
    if rep["same_acquisition_reprocessed"] or rep["overlapping_windows"]:
        pdetail += (f" (not counted: {rep['same_acquisition_reprocessed']} re-run(s) of the same overpass, "
                    f"{rep['overlapping_windows']} with an overlapping window that shares most passes)")
    items.append(_item("Temporal persistence", "direct measurement", "PERSISTENT" if persistent else "NOT SHOWN",
                       "supports" if persistent else "neutral", pdetail))

    # C. spatial consistency
    cells_all = result.get("cells", [])
    near = [c for c in cells_all if c.get("flagged") and c.get("grid_cell") != f.get("grid_cell")
            and abs(c["lat"] - f["lat"]) <= 0.4 and abs(c["lon"] - f["lon"]) <= 0.4]
    inputs = (f.get("model") or {}).get("inputs", {}) or {}
    le = inputs.get("local_enhancement", inputs.get("local_enhancement_ppb"))
    frac = (sum(1 for c in cells_all if c.get("flagged")) / len(cells_all)) if cells_all else 0.0
    regional = frac > 0.25  # a quarter of the area flagged = a regional/background pattern, not a localised source
    spatial = bool(near) and not regional and (le is None or le > 0)
    z = (f.get("model") or {}).get("score") if not methane else None
    thr = ctx.get("z_threshold") or 3.0
    if not spatial and z is not None and z < thr + 1:
        artefacts.append("isolated single cell only marginally above the threshold")
    items.append(_item("Spatial consistency", "direct measurement", "REGIONAL PATTERN" if regional else "SUPPORTED" if spatial else "ISOLATED",
                       "supports" if spatial else "neutral",
                       (f"{frac:.0%} of the area's cells are flagged — a regional pattern, not a localised enhancement; " if regional else "")
                       + f"{len(near)} neighbouring flagged cell(s) within ~40 km" + (f"; {'above' if le > 0 else 'not above'} neighbouring cells ({le:+.4g})" if isinstance(le, (int, float)) else "")
                       + "; footprint 27.75 km — the source location inside it is unknown"))

    # D. meteorology (modelled)
    w = f.get("wind") or {}
    if w.get("available"):
        spd = w.get("speed_ms")
        eff = "supports" if spd is not None and spd < 3 else "contradicts" if spd is not None and spd > 8 else "neutral"
        items.append(_item("Meteorological consistency", "modelled", f"wind {spd} m/s from {w.get('direction_from_deg')}°", eff,
                           f"{w.get('source')} at {w.get('valid_time_utc')}; light wind favours local accumulation, strong wind disperses a local "
                           "enhancement. Wind does not prove an emission."))
    else:
        items.append(_item("Meteorological consistency", "modelled", "UNAVAILABLE", "missing", "no wind for the overpass hour"))

    # E. independent / contextual evidence
    independent = False
    if methane:
        pe = plume_evidence(f, acq)
        if f.get("source", {}).get("kind") == "independent_detection" or pe["independent_acquisitions"]:
            independent = True
            n_acq = pe["independent_acquisitions"] or 1
            items.append(_item("Independent plume measurement", "independent measurement", "COINCIDENT PLUME", "supports",
                               f"{n_acq} independent acquisition(s) from {len(pe['records']) or 1} plume record(s) within {PLUME_MATCH_KM:g} km and "
                               f"{PLUME_MATCH_DAYS} days ({', '.join(pe['instruments']) or 'Carbon Mapper'})"
                               + (f"; {pe['same_acquisition_records']} record(s) are the same acquisition listed by another source and are counted once"
                                  if pe["same_acquisition_records"] else "")
                               + ("; some records may come from adjacent scenes of one overpass and are counted once" if pe["uncertain_grouping"] else "")
                               + ". An independent plume is atmospheric evidence; it does not attribute the source.",
                               records=pe["records"], family="independent methane-plume observation"))
        else:
            items.append(_item("Independent plume measurement", "independent measurement", "NONE COINCIDENT", "missing",
                               f"no Carbon Mapper / EMIT plume within {PLUME_MATCH_KM:g} km and {PLUME_MATCH_DAYS} days of the overpass "
                               "(absence is not evidence of no emission: airborne and EMIT coverage is sparse)", family="independent methane-plume observation"))
        inf = f.get("infrastructure") or {}
        if inf.get("available"):
            n = len(inf.get("features") or [])
            items.append(_item("Gas infrastructure nearby", "contextual", f"{n} OSM feature(s)", "supports" if n else "neutral",
                               "OpenStreetMap; proximity does not show that any facility is leaking"))
        else:
            items.append(_item("Gas infrastructure nearby", "contextual", "UNAVAILABLE", "missing", "OpenStreetMap Overpass query unavailable"))
    if pol in FIRE_RELEVANT:
        fr = ctx.get("fires") or {}
        if fr.get("available"):
            n = fr["by_ref"].get(f["ref"], 0)
            if n > 0:
                independent = independent or pol != "CH4"
                items.append(_item("Active fires in the footprint", "contextual (independent sensor)", f"{n:g} fire-pixel-day(s)", "supports",
                                   f"{fr['source']}; a fire is a plausible source process, not a measurement of {pol}"))
            else:
                items.append(_item("Active fires in the footprint", "contextual (independent sensor)", "NONE", "neutral", fr["source"]))
        else:
            items.append(_item("Active fires in the footprint", "contextual (independent sensor)", "NOT CHECKED", "missing", fr.get("reason") or "not queried"))
    # surface monitors (OpenAQ / CPCB, one evidence family): validated, unit-converted, against a regional baseline.
    # Near-ground concentration is context: it can support, but never makes the evidence independent (the satellite
    # column and the surface concentration agree weakly or not at all, and ~26-30 % of stations exceed 1.5x their
    # regional baseline in any window; docs/VERIFICATION_SENSITIVITY.md). Surface readings are never methane evidence.
    try:
        from .surface_validation import assess as surface_assess
        we = _parse(obs.get("window_end") or result.get("observation_window_end")) or acq
        sv = (surface_assess(pol, f["lat"], f["lon"], _iso(we - timedelta(days=3)), _iso(we + timedelta(days=1))) if we
              else {"classification": "PROVIDER_UNAVAILABLE", "reason": "no observation window"})
    except Exception as exc:  # noqa: BLE001
        sv = {"classification": "PROVIDER_UNAVAILABLE", "reason": f"{type(exc).__name__}"}
    sfam = "surface-pollutant context (OpenAQ and CPCB are one family)"
    scls = sv["classification"]
    if scls == "COMPARABLE_SURFACE_CONTEXT":
        top = sv["top"]
        items.append(_item("Surface monitors near the cell", "surface context", f"{len(sv['stations'])} station(s); highest {top['ratio_to_baseline']}x the {sv['baseline']['scope'].split(' ')[0]} baseline",
                           "supports" if sv["elevated"] else "neutral",
                           "; ".join(f"{x['station']} {x['distance_km']} km: {x['mean_ugm3']} µg/m³ ({x['ratio_to_baseline']}x baseline, {x['readings']} readings)"
                                     for x in sv["stations"][:3])
                           + f". Baseline: {sv['baseline']['scope']}, {sv['baseline']['stations']} stations, median {sv['baseline']['median_ugm3']} µg/m³. "
                             "Near-ground concentration, not the satellite column and not an emission; a weak, non-specific indicator.",
                           status=scls, family=sfam))
    elif scls == "INCOMPATIBLE_MEASUREMENT":
        items.append(_item("Surface monitors", "surface context", "INCOMPATIBLE MEASUREMENT", "neutral", sv["reason"], status=scls, family=sfam))
    else:
        items.append(_item("Surface monitors near the cell", "surface context", scls.replace("_", " "), "missing",
                           sv.get("reason") or "", status=scls, family=sfam))
    # actual thermal surface-temperature observation (ECOSTRESS), only when pixels were processed and passed screening.
    # Context only: land-surface temperature is not a methane or emission measurement and never supports a finding.
    try:
        from .ecostress import latest as eco_latest
        eco = eco_latest(f["lat"], f["lon"], tol_deg=0.15)
    except Exception:  # noqa: BLE001
        eco = None
    if eco and eco.get("stage") == "VALID_OBSERVATION":
        er = eco["result"]
        items.append(_item("Thermal surface temperature (ECOSTRESS)", "thermal context", f"{er['lst_c_mean']} °C land surface", "neutral",
                           f"{er['valid_pixels']} cloud-free, QC-passed 70 m pixel(s) from {er['granule_id']} acquired {er['acquired_at']}. "
                           "Measured land-surface temperature; it is not a methane measurement and does not indicate a leak.",
                           status="VALID_OBSERVATION", family="thermal surface-temperature observation"))
    else:
        items.append(_item("Thermal surface temperature (ECOSTRESS)", "thermal context", (eco or {}).get("stage", "NOT PROCESSED").replace("_", " "), "missing",
                           (eco or {}).get("detail") or "no ECOSTRESS granule processed for this point (a discovered granule is not a measurement)",
                           status=(eco or {}).get("stage", "NOT_PROCESSED"), family="thermal surface-temperature observation"))
    if pol in PLANT_RELEVANT:
        pl = plants_near(f["lat"], f["lon"])
        if pl is None:
            items.append(_item("Power plants within 40 km", "contextual", "UNAVAILABLE", "missing", "WRI GPPD not cached"))
        else:
            big = [p for p in pl if p["capacity_mw"] >= 500]
            items.append(_item("Power plants within 40 km", "contextual", f"{len(pl)} plant(s), {sum(p['capacity_mw'] for p in pl):.0f} MW",
                               "supports" if big else "neutral",
                               ("; ".join(f"{p['name']} ({p['fuel']}, {p['capacity_mw']:.0f} MW, {p['distance_km']} km)" for p in pl[:3]) or "none")
                               + ". A nearby plant does not show that it caused this anomaly (static inventory, c. 2019–2021)."))
    conf = confirmations(pol, f["lat"], f["lon"], obs.get("window_start") or result.get("observation_window_start") or "", obs.get("window_end") or result.get("observation_window_end") or "")
    items.append(_item("Authoritative confirmation", "independent confirmation", f"{len(conf)} record(s)" if conf else "NONE ON RECORD",
                       "supports" if conf else "missing",
                       "; ".join(f"{c['kind']}: {c['source']} ({c['reference']})" for c in conf) or
                       "no ground measurement, inspection, operator or incident record is registered for this place and period"))
    items.append(_item("Anomaly score", "model-derived", (f"robust z {z}" if z is not None else
                       f"plume score {(f.get('model') or {}).get('plume_probability')}"), "neutral",
                       "GasGuard's own statistic; it defines the anomaly and is never counted as confirmation"))

    supports = [i for i in items if i["effect"] == "supports" and i["kind"] != "model-derived"]
    # classification
    if conf:
        code = "CONFIRMED_EMISSION"
    elif quality == "poor":
        code = "INSUFFICIENT_DATA"
    elif len(artefacts) >= 2 and not independent and not persistent:
        code = "LIKELY_FALSE_POSITIVE"
    elif quality == "good" and independent and persistent and spatial:
        code = "HIGH_CONFIDENCE_SUSPECTED"
    elif len(supports) >= 2 and any(i["kind"] != "modelled" for i in supports):
        code = "POSSIBLE_EMISSION"
    else:
        code = "UNVERIFIED_ANOMALY"
    capped = False
    if weak_signal and code in ("POSSIBLE_EMISSION", "HIGH_CONFIDENCE_SUSPECTED") and not independent:
        code, capped = "UNVERIFIED_ANOMALY", True  # the model flagged it, but it is not above its own baseline beyond noise
    if artefacts:
        items.append(_item("Artefact indicators", "direct measurement", f"{len(artefacts)} found", "contradicts", "; ".join(artefacts)))
    why = {
        "CONFIRMED_EMISSION": "an authoritative confirmation record covers this place and period",
        "INSUFFICIENT_DATA": "the observation fails the quality requirements: " + "; ".join(q_issues),
        "LIKELY_FALSE_POSITIVE": "two or more artefact indicators and no persistence or independent evidence: " + "; ".join(artefacts),
        "HIGH_CONFIDENCE_SUSPECTED": "good-quality, persistent, spatially supported and backed by an independent observation of a source process",
        "POSSIBLE_EMISSION": f"{len(supports)} supporting evidence items, but no confirmation" + ("" if independent else " and no independent observation"),
        "UNVERIFIED_ANOMALY": ("flagged by the model, but the reading is not above its own seasonal baseline beyond the retrieval uncertainty"
                               if capped else "the reading is unusual but fewer than two evidence items support a real source"
                               + ("; it is also not above its own seasonal baseline beyond the retrieval uncertainty" if weak_signal else "")),
    }[code]
    lab, meaning = label(code, pol), MEANING[code]
    if methane and weak_signal and code == "UNVERIFIED_ANOMALY":
        # the model flagged it, but methane itself is not above its usual level: never call it a methane anomaly
        lab = "Unverified model anomaly (no methane enhancement)"
        meaning = ("The model flagged this cell, but the measured methane is not above its usual level beyond the measurement "
                   "uncertainty. It is a model anomaly, not evidence of elevated methane.")
    return {"classification": code, "label": lab, "meaning": meaning, "why": why, "quality": quality,
            "signal": signal_for(f, pol),
            "freshness": fresh, "evidence": items, "artefact_indicators": artefacts,
            "supporting": [i["name"] for i in supports], "contradicting": [i["name"] for i in items if i["effect"] == "contradicts"],
            "missing": [i["name"] for i in items if i["effect"] == "missing"],
            "confidence_note": "Qualitative evidence levels only: no calibrated leak or emission probability exists, so none is shown.",
            "geographic_uncertainty": "27.75 km analysis cell (Sentinel-5P pixels 3.5–7 km); the emission source, if any, can be anywhere in it or upwind",
            "context": {"nearest_towns": nearest_towns(f["lat"], f["lon"])},
            "assessed_at": _iso(_now()), "rules_version": RULES_VERSION}


SCREENING_RULES = "screening-v1"
SCREENING_LABELS = {
    "INDEPENDENTLY_CORROBORATED_PLUME": "Independently corroborated methane plume",
    "POTENTIAL_PLUME": "Potential methane plume",
    "ATMOSPHERIC_ANOMALY": "Atmospheric methane anomaly",
    "INSUFFICIENT_EVIDENCE": "Insufficient evidence",
}
SCREENING_MEANING = {
    "INDEPENDENTLY_CORROBORATED_PLUME": "Measured methane enhancement, model plume class, and an independent instrument (Carbon Mapper / "
                                        "NASA EMIT) or an authoritative record saw a plume here. Still not a leak: the source is unknown.",
    "POTENTIAL_PLUME": "Measured methane enhancement and model plume class, but no independent instrument has confirmed a plume.",
    "ATMOSPHERIC_ANOMALY": "Methane is measurably above its usual level, but the evidence does not support a plume (model below its "
                           "threshold, or artefact indicators). Not a source detection.",
    "INSUFFICIENT_EVIDENCE": "The inputs or the observation are not adequate to call a plume either way. This is not a negative result.",
}


def screening_outcome(f: dict) -> dict:
    """Four-state methane screening outcome of one finding, from evidence already on the finding (no new data, no score).

    The model score never decides alone: a plume class needs a measured enhancement (signal_for), adequate inputs
    (inference guard) and adequate observation quality (verification); corroboration needs an independent instrument.
    """
    v = f.get("verification") or {}
    sig = f.get("signal") or signal_for(f)
    m = f.get("model") or {}
    model_pos = (m.get("predicted_class") == "METHANE PLUME DETECTED") if m.get("kind") == "supervised" else bool(f)
    indep = any(i.get("kind") in ("independent measurement", "independent confirmation") and i.get("effect") == "supports"
                for i in v.get("evidence") or [])
    reasons = []
    if m.get("predicted_class") == "INSUFFICIENT EVIDENCE":
        code = "INSUFFICIENT_EVIDENCE"
        reasons.append("model inputs failed validation: " + "; ".join((m.get("input_validation") or {}).get("insufficient_reasons") or []))
    elif v.get("classification") == "INSUFFICIENT_DATA":
        code = "INSUFFICIENT_EVIDENCE"
        reasons.append(v.get("why") or "observation quality is inadequate")
    elif not sig.get("enhanced"):
        code = "INSUFFICIENT_EVIDENCE"
        reasons.append(f"no measured methane enhancement ({sig.get('label', '').lower()}); a model flag alone is not evidence of a plume")
    elif v.get("classification") == "CONFIRMED_EMISSION" or (model_pos and indep and v.get("classification") != "LIKELY_FALSE_POSITIVE"):
        code = "INDEPENDENTLY_CORROBORATED_PLUME"
        reasons.append("measured enhancement + model plume class + independent observation of a plume")
    elif model_pos and v.get("classification") != "LIKELY_FALSE_POSITIVE":
        code = "POTENTIAL_PLUME"
        reasons.append("measured enhancement + model plume class; no independent instrument confirms it")
    else:
        code = "ATMOSPHERIC_ANOMALY"
        reasons.append("measured enhancement, but " + ("artefact indicators outweigh it" if v.get("classification") == "LIKELY_FALSE_POSITIVE"
                                                       else "the model does not place it in the plume class"))
    ood = (m.get("input_validation") or {}).get("outside_validated_conditions") or []
    return {"code": code, "label": SCREENING_LABELS[code], "meaning": SCREENING_MEANING[code], "why": reasons,
            "outside_validated_conditions": ood,
            "never": "This outcome never identifies a pipeline leak or a specific emitter.", "rules_version": SCREENING_RULES}


def assess_result(result: dict, live_queries: bool = True) -> dict:
    """Add verification to every finding and an overall assessment to the result (in place)."""
    pol = (result.get("pollutant") or "CH4").upper()
    findings = result.get("findings") or []
    status = result.get("status")
    ctx: dict = {}
    if not result.get("pollutant") or pol == "CH4":
        ctx["z_threshold"] = None
    else:
        conn = connect()
        reg = one(conn, "SELECT params_json FROM model_registry WHERE pipeline=? AND active=1", (f"pollutant_{pol}",))
        conn.close()
        ctx["z_threshold"] = json.loads(reg["params_json"] or "{}").get("z_threshold") if reg else None
    prev_fires = (result.get("verification") or {}).get("fires") or {}
    if findings and pol in FIRE_RELEVANT:
        if not live_queries and prev_fires.get("available") and prev_fires.get("by_ref"):
            ctx["fires"] = prev_fires  # reuse the FIRMS result stored with this investigation
        elif live_queries and result.get("observation_window_start") and result.get("observation_window_end"):
            ctx["fires"] = fires_in_footprints(findings, result["observation_window_start"], result["observation_window_end"])
        else:
            ctx["fires"] = {"available": False, "reason": "not queried for this stored investigation (assessed when opened)"}
    for f in findings:
        f["verification"] = assess_finding(f, result, ctx)
        f["screening"] = screening_outcome(f)
    if findings and pol == "CH4":
        result["screening_summary"] = {k: sum(1 for f in findings if f["screening"]["code"] == k) for k in SCREENING_LABELS} | {
            "rules_version": SCREENING_RULES}
    counts: dict[str, int] = {}
    for f in findings:
        counts[f["verification"]["classification"]] = counts.get(f["verification"]["classification"], 0) + 1
    order = list(LABELS)
    top = min(counts, key=order.index) if counts else None
    if status in ("LIVE_DATA_UNAVAILABLE", "INSUFFICIENT_EVIDENCE"):
        overall = {"classification": "INSUFFICIENT_DATA", "label": "Insufficient data", "meaning": MEANING["INSUFFICIENT_DATA"],
                   "summary": result.get("unavailable_reason") or result.get("insufficient_reason") or "No assessable observation."}
    elif not findings:
        overall = {"classification": None, "label": "No anomaly to verify", "meaning": "No cell was flagged in the newest observations.",
                   "summary": "Nothing was flagged in the newest observations. This is not a clearance: emissions below the detection limit or under cloud are not visible."}
    else:
        flagged = sum(1 for c in result.get("cells", []) if c.get("flagged")) or len(findings)
        by_label: dict[str, int] = {}
        for f in sorted(findings, key=lambda f: order.index(f["verification"]["classification"])):
            by_label[f["verification"]["label"]] = by_label.get(f["verification"]["label"], 0) + 1
        breakdown = ", ".join(f"{k} ({n})" for k, n in by_label.items())
        rest = flagged - len(findings)
        tops = [f["verification"] for f in findings if f["verification"]["classification"] == top]
        lead = next((v for v in tops if v["signal"]["enhanced"]), tops[0])  # a measured enhancement names the class when present
        overall = {"classification": top, "label": lead["label"], "meaning": lead["meaning"], "counts": counts,
                   "assessed_findings": len(findings), "flagged_cells": flagged,
                   "summary": (f"{len(findings)} assessed finding(s) of {flagged} flagged cell(s): {breakdown}"
                               + (f"; the other {rest} flagged cell(s) were not individually verified" if rest > 0 else ""))}
    overall["fires"] = ctx.get("fires")
    overall["rules_version"] = RULES_VERSION
    overall["disclaimer"] = DISCLAIMER
    result["verification"] = overall
    return result


DISCLAIMER = ("Satellite-detected atmospheric anomalies indicate unusual observations and do not independently establish the presence, "
              "exact location or cause of a gas leak. Confirmation requires appropriate independent measurement or authoritative verification.")


# ---------------------------------------------------------------- freshness
# expected availability per product (Sentinel-5P: one overpass per day; NRTI ~3 h latency, OFFL CH4 ~2-6 days)
FRESHNESS_RULES = {
    "CH4": {"product": "OFFL L3 CH4 (no near-real-time methane product)", "live_days": 6, "recent_days": 9, "delayed_days": 14},
    "_default": {"product": "NRTI L3 (~3 h latency, daily overpass)", "live_days": 1.5, "recent_days": 3, "delayed_days": 7},
}


def freshness_state(pollutant: str, acquisition: datetime | None, now: datetime | None = None) -> dict:
    rule = FRESHNESS_RULES.get(pollutant.upper(), FRESHNESS_RULES["_default"])
    if acquisition is None:
        return {"state": "UNAVAILABLE", "age_days": None, "rule": rule}
    age = ((now or _now()) - acquisition).total_seconds() / 86400
    state = "LIVE" if age <= rule["live_days"] else "RECENT" if age <= rule["recent_days"] else "DELAYED" if age <= rule["delayed_days"] else "STALE"
    return {"state": state, "age_days": round(age, 2), "rule": rule}
