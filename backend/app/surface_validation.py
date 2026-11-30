"""Validation of surface-monitor readings (OpenAQ, CPCB) before they are used as verification context.

Surface monitors measure near-ground concentrations of NO2, SO2, CO and O3. They never measure methane and are never
converted into methane evidence. Their readings are compared only within one pollutant, after unit validation and
conversion to a common unit (µg/m³ at 25 °C, 1 atm), against a regional baseline.

Classifications (one per finding):
  COMPARABLE_SURFACE_CONTEXT    validated readings near the cell and a regional baseline exist
  INSUFFICIENT_STATION_COVERAGE no validated station within the radius, or too few stations for a regional baseline
  INCOMPATIBLE_MEASUREMENT      the satellite quantity is not measured by surface monitors (CH4, HCHO, aerosol index)
  INVALID_OR_UNKNOWN_UNIT       readings exist near the cell but their units are undocumented or implausible
  PROVIDER_UNAVAILABLE          no surface-monitor data stored for the window (connector not configured or failed)

OpenAQ republishes CPCB stations for India: both are one evidence family ("surface monitors"), and co-located stations
(≤ 0.5 km) from the two sources are merged into one station.
"""
from __future__ import annotations

import math
import re
import statistics as st

from .db import connect, rows

SURFACE_GASES = {"NO2", "SO2", "CO", "O3"}
MW = {"NO2": 46.0055, "SO2": 64.066, "CO": 28.010, "O3": 47.997}  # g/mol
MOLAR_VOLUME = 24.45  # L/mol at 25 °C and 1 atm (US EPA / WHO reporting convention)
# Screening ranges for ambient air in µg/m³ (instrument or labelling errors outside these). Not air-quality standards.
PLAUSIBLE_UGM3 = {"NO2": (0.1, 2000.0), "SO2": (0.1, 2600.0), "O3": (1.0, 1000.0), "CO": (25.0, 60000.0)}
STATION_MERGE_KM = 0.5
REGION_KM = 300.0
MIN_REGIONAL = 5
MIN_NATIONAL = 10
ELEVATED_RATIO = 1.5  # kept from verify-v5; evaluated in docs/VERIFICATION_SENSITIVITY.md


def km(a, b, c, d) -> float:
    p1, p2 = math.radians(a), math.radians(c)
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(d - b) / 2) ** 2
    return 2 * 6371.0088 * math.asin(math.sqrt(min(1.0, h)))


def normalise_unit(unit: str | None) -> str | None:
    """Canonical unit or None when undocumented. Recovers µg/m³ / mg/m³ labels whose non-ASCII characters were mangled."""
    if not unit:
        return None
    u = unit.strip().lower()
    if u in ("ppb", "ppbv"):
        return "ppb"
    if u in ("ppm", "ppmv"):
        return "ppm"
    if re.fullmatch(r"(µ|μ|u|�|\?)g/m(3|³|�|\?)", u) or u in ("ug/m3", "µg/m³", "μg/m³"):
        return "ug/m3"
    if re.fullmatch(r"mg/m(3|³|�|\?)", u):
        return "mg/m3"
    return None  # e.g. CPCB "as published …": not documented per record


def to_ugm3(value: float, unit: str, pollutant: str) -> float:
    """Convert a documented unit to µg/m³ at 25 °C, 1 atm. Raises ValueError for unsupported combinations."""
    if pollutant not in MW:
        raise ValueError(f"{pollutant} is not a surface-monitor gas")
    if unit == "ug/m3":
        return value
    if unit == "mg/m3":
        return value * 1000.0
    if unit == "ppb":
        return value * MW[pollutant] / MOLAR_VOLUME
    if unit == "ppm":
        return value * 1000.0 * MW[pollutant] / MOLAR_VOLUME
    raise ValueError(f"unknown unit {unit!r}")


def validate_group(pollutant: str, unit: str | None, values: list[float]) -> dict:
    """Whether a (source, pollutant, unit label) group of readings can be trusted.

    A group is rejected when its unit is undocumented, or when its median converted to µg/m³ falls outside the screening
    range (the label is then inconsistent with the numbers, e.g. CO labelled ppb with values 0–4).
    """
    cu = normalise_unit(unit)
    if cu is None:
        return {"valid": False, "status": "INVALID_OR_UNKNOWN_UNIT", "reason": f"unit not documented ({(unit or 'none')[:40]})"}
    if not values:
        return {"valid": False, "status": "INSUFFICIENT_STATION_COVERAGE", "reason": "no readings"}
    med = st.median(values)
    lo, hi = PLAUSIBLE_UGM3[pollutant]
    m = to_ugm3(med, cu, pollutant)
    if not (lo <= m <= hi):
        return {"valid": False, "status": "INVALID_OR_UNKNOWN_UNIT", "unit": cu,
                "reason": f"median {med:g} {cu} = {m:.3g} µg/m³ is implausible for ambient {pollutant}; the unit label is not reliable"}
    return {"valid": True, "status": "OK", "unit": cu, "median_ugm3": round(m, 3)}


def _load(pollutant: str, start: str, end: str) -> list[dict]:
    conn = connect()
    rs = rows(conn, """SELECT source, lat, lon, value, unit, observed_at, quality FROM ground_truth_observation
                       WHERE kind='surface_monitor' AND pollutant=? AND observed_at BETWEEN ? AND ?""", (pollutant, start, end))
    conn.close()
    return rs


def _stations(readings: list[dict], groups: dict) -> list[dict]:
    """Validated readings -> stations (OpenAQ and CPCB co-located stations merged)."""
    st_list: list[dict] = []
    for r in readings:
        g = groups[(r["source"], r["unit"])]
        if not g["valid"] or r["value"] is None or r["value"] < 0:
            continue
        v = to_ugm3(r["value"], g["unit"], r["pollutant"])
        lo, hi = PLAUSIBLE_UGM3[r["pollutant"]]
        if not (lo / 10 <= v <= hi):
            continue  # single implausible reading
        for s in st_list:
            if km(s["lat"], s["lon"], r["lat"], r["lon"]) <= STATION_MERGE_KM:
                s["values"].append(v)
                s["sources"].add(r["source"])
                break
        else:
            st_list.append({"lat": r["lat"], "lon": r["lon"], "name": r["quality"], "values": [v], "sources": {r["source"]}})
    for s in st_list:
        s["mean_ugm3"] = sum(s["values"]) / len(s["values"])
    return st_list


def assess(pollutant: str, lat: float, lon: float, start: str, end: str, radius_km: float = 20.0) -> dict:
    pol = (pollutant or "").upper()
    base = {"family": "surface monitors (OpenAQ and CPCB are one family)", "window": [start, end], "radius_km": radius_km,
            "measurement": "near-ground concentration (not the satellite column, not an emission rate, never methane)"}
    if pol not in SURFACE_GASES:
        return {**base, "classification": "INCOMPATIBLE_MEASUREMENT",
                "reason": f"surface monitors in India do not measure {pol}; no surface reading is used as evidence for it"}
    rs = _load(pol, start, end)
    if not rs:
        return {**base, "classification": "PROVIDER_UNAVAILABLE", "reason": "no surface-monitor readings are stored for this window"}
    for r in rs:
        r["pollutant"] = pol
    by: dict[tuple, list[float]] = {}
    for r in rs:
        by.setdefault((r["source"], r["unit"]), []).append(r["value"])
    groups = {k: validate_group(pol, k[1], v) for k, v in by.items()}
    near_all = [r for r in rs if r["lat"] is not None and km(lat, lon, r["lat"], r["lon"]) <= radius_km]
    stations = _stations(rs, groups)
    near = [s for s in stations if km(lat, lon, s["lat"], s["lon"]) <= radius_km]
    rejected = {f"{k[0]} · {(k[1] or 'no unit')[:24]}": g["reason"] for k, g in groups.items() if not g["valid"]}
    if not near:
        if near_all:
            return {**base, "classification": "INVALID_OR_UNKNOWN_UNIT", "near_readings": len(near_all), "rejected_groups": rejected,
                    "reason": f"{len(near_all)} reading(s) within {radius_km:g} km, none with a documented, plausible unit"}
        return {**base, "classification": "INSUFFICIENT_STATION_COVERAGE", "rejected_groups": rejected,
                "reason": f"no validated station within {radius_km:g} km ({len(stations)} validated stations in India in the window)"}
    regional = [s for s in stations if km(lat, lon, s["lat"], s["lon"]) <= REGION_KM]
    if len(regional) >= MIN_REGIONAL:
        ref, scope = regional, f"regional (stations within {REGION_KM:g} km)"
    elif len(stations) >= MIN_NATIONAL:
        ref, scope = stations, "national (too few regional stations)"
    else:
        return {**base, "classification": "INSUFFICIENT_STATION_COVERAGE", "rejected_groups": rejected,
                "reason": f"only {len(stations)} validated station(s) in India: no baseline"}
    vals = [s["mean_ugm3"] for s in ref]
    med = st.median(vals)
    mad = st.median([abs(v - med) for v in vals]) or None
    out_st = []
    for s in sorted(near, key=lambda x: km(lat, lon, x["lat"], x["lon"])):
        ratio = s["mean_ugm3"] / med if med else None
        z = (s["mean_ugm3"] - med) / (1.4826 * mad) if mad else None
        out_st.append({"station": s["name"], "distance_km": round(km(lat, lon, s["lat"], s["lon"]), 1), "mean_ugm3": round(s["mean_ugm3"], 2),
                       "readings": len(s["values"]), "sources": sorted(s["sources"]), "ratio_to_baseline": round(ratio, 2) if ratio else None,
                       "robust_z": round(z, 2) if z is not None else None})
    top = max(out_st, key=lambda x: x["ratio_to_baseline"] or 0)
    elevated = (top["ratio_to_baseline"] or 0) >= ELEVATED_RATIO
    return {**base, "classification": "COMPARABLE_SURFACE_CONTEXT", "stations": out_st, "baseline": {"scope": scope, "stations": len(ref),
            "median_ugm3": round(med, 2)}, "elevated": elevated, "top": top, "rejected_groups": rejected,
            "unit_basis": "converted to µg/m³ at 25 °C and 1 atm", "seasonal_baseline": "not available (stored station history covers days, not seasons)",
            "averaging_note": "station readings span the last days of the satellite window; the satellite value is a 30-day column median"}
