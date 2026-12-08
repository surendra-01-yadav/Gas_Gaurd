"""Plumes photographed by high-resolution methane satellites inside an investigated area, explained in plain English.

Why this exists: Sentinel-5P (the live screening satellite) sees methane in 28 km squares and cannot reliably pick out
individual plumes. Instruments built to photograph plumes - Carbon Mapper's Tanager (~30 m pixels) and NASA EMIT
(60 m pixels) - can. When an area is investigated, GasGuard therefore leads with every plume those instruments recorded
there, then says honestly which part of the area was (and was not) photographed.

Sources (all already stored, nothing invented):
  plumes    ground_truth_observation: Carbon Mapper catalogue (Tanager + EMIT) and NASA EMIT CH4PLM plume complexes;
            plus the NASA EMIT CH4PLM granule files under data/external/labels/
  coverage  NASA EMIT CH4ENH scene footprints (NASA CMR) under data/external/labels/. Tanager publishes no scene
            footprints, so its coverage is reported as unknown - never as "clear".
Duplicates: Carbon Mapper republishes EMIT plumes; a NASA EMIT record within 2 km and 1 day of a Carbon Mapper
            EMIT record is the same plume and is counted once.
"""
from __future__ import annotations

import json
import math
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .db import connect, rows

ROOT = Path(__file__).resolve().parents[1]
LABEL_DIR = ROOT / "data/external/labels"
RULES = "plume-catalogue-v1"
LOOKBACK_DAYS = 365
SITE_KM = 2.0       # plumes this close together are reported as one site
DEDUPE_KM = 2.0
DEDUPE_DAYS = 1
INSTRUMENT = {
    "tan": "Tanager (Carbon Mapper satellite, about 30 m detail)",
    "emi": "NASA EMIT (instrument on the International Space Station, 60 m detail)",
    "av3": "AVIRIS-3 (aircraft)",
}
SECTOR = [  # (substring in the catalogue's IPCC sector, plain-English source type)
    ("Oil & Gas", "an oil and gas facility"), ("Solid Waste", "a landfill or waste site"), ("Coal", "a coal mine"),
    ("Wastewater", "a wastewater treatment site"), ("Energy Industries", "a power or energy plant"), ("Agricult", "farming"),
]


def _km(a_lat, a_lon, b_lat, b_lon) -> float:
    x = math.radians(b_lon - a_lon) * math.cos(math.radians((a_lat + b_lat) / 2))
    return 6371.0 * math.hypot(x, math.radians(b_lat - a_lat))


def _date(s: str) -> date:
    return datetime.fromisoformat(s[:10]).date()


def sector_text(raw: str | None) -> str:
    for key, text in SECTOR:
        if raw and key.lower() in raw.lower():
            return text
    return "a source of unknown type"


def rate_text(kg_h: float | None) -> str:
    if kg_h is None:
        return "emission rate not published"
    if kg_h >= 1000:
        return f"about {kg_h / 1000:.1f} tonnes of methane per hour"
    return f"about {round(kg_h, -1):,.0f} kg of methane per hour"


def _poly(s: str):
    from shapely.geometry import Polygon
    v = [float(x) for x in s.split()]
    p = Polygon([(v[i + 1], v[i]) for i in range(0, len(v) - 1, 2)])
    return p if p.is_valid else p.buffer(0)


_FILES: dict[str, Any] = {}


def _granules(prefixes: tuple[str, ...]) -> list[dict]:
    out = []
    for f in sorted(LABEL_DIR.glob("*.json")) if LABEL_DIR.exists() else []:
        if not f.name.startswith(prefixes):
            continue
        key = f"{f}:{f.stat().st_mtime}"
        if key not in _FILES:
            _FILES[key] = json.loads(f.read_text(encoding="utf-8")).get("granules") or []
        out += _FILES[key]
    seen, uniq = set(), []
    for g in out:  # the old and new coverage files overlap
        if g.get("title") not in seen:
            seen.add(g.get("title"))
            uniq.append(g)
    return uniq


def plumes_in(geometry, start: date, end: date) -> list[dict]:
    """Every catalogued plume inside `geometry` between start and end (inclusive), duplicates removed."""
    from shapely.geometry import Point
    w, s, e, n = geometry.bounds
    conn = connect()
    recs = rows(conn, """SELECT source, source_id, observed_at, lat, lon, value, uncertainty, raw_json FROM ground_truth_observation
                         WHERE source IN ('carbon_mapper','nasa_emit_plm') AND lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?
                           AND substr(observed_at,1,10) BETWEEN ? AND ?""", (s, n, w, e, start.isoformat(), end.isoformat()))
    conn.close()
    out = []
    for r in recs:
        if not geometry.covers(Point(r["lon"], r["lat"])):
            continue
        raw = json.loads(r["raw_json"] or "{}")
        inst = raw.get("instrument") or ("emi" if r["source"] == "nasa_emit_plm" else None)
        rate = r["value"] if r["source"] == "carbon_mapper" else None
        out.append({"source": r["source"], "id": r["source_id"], "date": r["observed_at"][:10], "time_utc": r["observed_at"],
                    "lat": round(float(r["lat"]), 5), "lon": round(float(r["lon"]), 5), "instrument": inst,
                    "emission_kg_h": round(float(rate), 1) if rate is not None else None,
                    "emission_uncertainty_kg_h": round(float(r["uncertainty"]), 1) if r["uncertainty"] is not None else None,
                    "sector_raw": raw.get("ipcc_sector") or None})
    have = {o["id"] for o in out}
    for g in _granules(("emit_ch4plm", "emitl2bch4plm")):  # NASA EMIT plume complexes not in the database
        if g.get("title") in have or not g.get("polygons"):
            continue
        d = (g.get("time_start") or "")[:10]
        if not d or not (start.isoformat() <= d <= end.isoformat()):
            continue
        c = _poly(g["polygons"][0][0]).centroid
        if geometry.covers(c):
            out.append({"source": "nasa_emit_plm", "id": g["title"], "date": d, "time_utc": g["time_start"], "lat": round(c.y, 5),
                        "lon": round(c.x, 5), "instrument": "emi", "emission_kg_h": None, "emission_uncertainty_kg_h": None, "sector_raw": None})
    # Carbon Mapper republishes EMIT plumes: keep the Carbon Mapper record (it carries the emission rate)
    cm_emit = [o for o in out if o["source"] == "carbon_mapper" and o["instrument"] == "emi"]
    keep = []
    for o in out:
        if o["source"] == "nasa_emit_plm" and any(abs((_date(o["date"]) - _date(c["date"])).days) <= DEDUPE_DAYS
                                                  and _km(o["lat"], o["lon"], c["lat"], c["lon"]) <= DEDUPE_KM for c in cm_emit):
            continue
        keep.append(o)
    return sorted(keep, key=lambda o: o["time_utc"])


def emit_coverage(geometry, start: date, end: date) -> dict:
    """Share of the area that NASA EMIT photographed at least once in the period (scene footprints from NASA CMR)."""
    from shapely.ops import unary_union
    grans = _granules(("emit_ch4enh_coverage", "emitl2bch4enh"))
    if not grans:
        return {"known": False, "reason": "EMIT scene records are not available on this server."}
    dates = sorted(g["time_start"][:10] for g in grans if g.get("time_start"))
    rec_start, rec_end = dates[0], dates[-1]
    polys, n = [], 0
    w, s, e, nn = geometry.bounds
    for g in grans:
        d = (g.get("time_start") or "")[:10]
        if not d or not (start.isoformat() <= d <= end.isoformat()):
            continue
        for ring in g.get("polygons") or []:
            p = _poly(ring[0])
            pw, ps, pe, pn = p.bounds
            if pe < w or pw > e or pn < s or ps > nn:
                continue
            if p.intersects(geometry):
                polys.append(p)
                n += 1
    frac = (unary_union(polys).intersection(geometry).area / geometry.area) if polys else 0.0
    return {"known": True, "fraction": round(float(min(1.0, frac)), 4), "scenes": n, "records_cover": [rec_start, rec_end],
            "period_fully_recorded": rec_start <= start.isoformat() and end.isoformat() <= rec_end}


def _sites(plumes: list[dict]) -> list[dict]:
    from .verification import nearest_towns
    sites: list[dict] = []
    for p in sorted(plumes, key=lambda o: -(o["emission_kg_h"] or 0)):
        for s in sites:
            if _km(p["lat"], p["lon"], s["lat"], s["lon"]) <= SITE_KM:
                s["plumes"].append(p)
                break
        else:
            sites.append({"lat": p["lat"], "lon": p["lon"], "plumes": [p]})
    out = []
    for s in sites:
        ps = sorted(s["plumes"], key=lambda o: o["time_utc"])
        rates = [o["emission_kg_h"] for o in ps if o["emission_kg_h"] is not None]
        sectors = [o["sector_raw"] for o in ps if o["sector_raw"]]
        town = (nearest_towns(s["lat"], s["lon"], 1) or [{}])[0]
        place = f"{town.get('distance_km', '?')} km from {town.get('name')}" + (f", {town['district']}" if town.get("district") else "") if town.get("name") else "location not named"
        kind = sector_text(max(set(sectors), key=sectors.count) if sectors else None)
        largest = max(rates) if rates else None
        times = len(ps)
        first, last = ps[0]["date"], ps[-1]["date"]
        sentence = (f"{kind[0].upper() + kind[1:]} {place}: methane plume photographed "
                    + (f"{times} times between {_nice(first)} and {_nice(last)}" if times > 1 else f"on {_nice(first)}")
                    + (f"; largest {rate_text(largest)}." if largest is not None else "; emission rate not published."))
        out.append({"lat": s["lat"], "lon": s["lon"], "place": place, "source_type": kind, "times_seen": times,
                    "first_seen": first, "last_seen": last, "largest_emission_kg_h": largest, "sentence": sentence,
                    "instruments": sorted({INSTRUMENT.get(o["instrument"] or "", o["instrument"] or "unknown") for o in ps}),
                    "plumes": [{k: v for k, v in o.items() if k != "sector_raw"} | {"source_type": sector_text(o["sector_raw"]),
                                                                                     "emission_text": rate_text(o["emission_kg_h"])} for o in ps]})
    return sorted(out, key=lambda s: (-s["times_seen"], -(s["largest_emission_kg_h"] or 0)))


def _nice(d: str) -> str:
    x = _date(d)
    return f"{x.day} {x:%b %Y}"


def _pct(f: float) -> str:
    p = f * 100
    return "less than 1%" if 0 < p < 1 else f"{p:.0f}%"


def area_plume_report(geometry, area_label: str, end: date | None = None, lookback_days: int = LOOKBACK_DAYS) -> dict:
    """The full block attached to an investigation: plumes, sites, coverage, and plain-English text."""
    end = end or datetime.now(timezone.utc).date()
    start = end - timedelta(days=lookback_days)
    plumes = plumes_in(geometry, start, end)
    sites = _sites(plumes)
    cov = emit_coverage(geometry, start, end)
    conn = connect()
    latest = rows(conn, "SELECT MAX(substr(observed_at,1,10)) d FROM ground_truth_observation WHERE source='carbon_mapper'")[0]["d"]
    conn.close()
    period = f"{_nice(start.isoformat())} and {_nice(end.isoformat())}"
    n_sites = len(sites)
    if plumes:
        headline = (f"{len(plumes)} methane plume{'s' if len(plumes) != 1 else ''} at {n_sites} site{'s' if n_sites != 1 else ''} "
                    f"in {area_label} were photographed by high-resolution satellites between {period}.")
    else:
        headline = f"No methane plume was photographed by high-resolution satellites in {area_label} between {period}."
    points = []
    if plumes:
        big = max((p for p in plumes if p["emission_kg_h"] is not None), key=lambda p: p["emission_kg_h"], default=None)
        if big:
            s = next(s for s in sites if any(p["id"] == big["id"] for p in s["plumes"]))
            points.append(f"The largest was {rate_text(big['emission_kg_h'])} from {s['source_type']} {s['place']}, on {_nice(big['date'])}.")
        repeat = [s for s in sites if s["times_seen"] > 1]
        if repeat:
            points.append(f"{len(repeat)} of the {n_sites} sites were seen releasing methane more than once, so they are likely ongoing sources.")
        points.append("These are direct pictures of methane plumes, so they are reliable detections. They show that methane was escaping "
                      "when the satellite passed over. They do not prove the source is a gas pipeline, and they do not show whether it is still leaking today.")
    if cov.get("known"):
        f = cov["fraction"]
        points.append(f"NASA EMIT photographed {_pct(f)} of this area at least once in this period."
                      + (" The rest was never photographed by EMIT, so a plume there would not appear here." if f < 0.999 else "")
                      + ("" if cov["period_fully_recorded"] else f" (EMIT scene records stored here run up to {_nice(cov['records_cover'][1])}.)"))
    else:
        points.append("We could not check how much of this area NASA EMIT photographed.")
    points.append("Tanager does not publish where it looked, so places without a Tanager plume are unknown, not clear.")
    if latest and latest < end.isoformat():
        points.append(f"The plume records stored in GasGuard run up to {_nice(latest)}; anything photographed after that is not included yet.")
    not_clear = ("A place with no plume listed here has not been shown to be free of leaks; it may simply not have been photographed.")
    return {"rules_version": RULES, "area": area_label, "period": {"start": start.isoformat(), "end": end.isoformat(), "days": lookback_days},
            "headline": headline, "points": points, "absence_note": not_clear,
            "counts": {"plumes": len(plumes), "sites": n_sites, "sites_seen_more_than_once": sum(1 for s in sites if s["times_seen"] > 1)},
            "sites": sites, "coverage": {"emit": cov, "tanager": {"known": False, "reason": "Tanager scene footprints are not published."}},
            "catalogue_latest": latest,
            "sources": ["Carbon Mapper public plume catalogue (Tanager and EMIT)", "NASA EMIT L2B methane plume complexes (NASA CMR)",
                        "NASA EMIT L2B methane enhancement scene footprints (NASA CMR) for coverage"],
            "how_to_read": ("High-resolution satellites photograph individual methane plumes, so each listed plume is a real detection. "
                            "The coarse Sentinel-5P screening below covers the whole area every day but cannot pick out single plumes; "
                            "use it only to decide where to look next.")}


_REPORT_CACHE: dict[str, dict] = {}


def report_for_location(location: dict, end: date | None = None) -> dict | None:
    """From a stored investigation's location block (GeoJSON); None if it has no usable geometry.

    Cached in memory per (area, end date, newest stored plume record), so reopening an investigation is instant and a
    newly ingested plume still invalidates the cache."""
    import hashlib

    from shapely.geometry import shape
    try:
        geom = shape(location["geojson"])
    except Exception:  # noqa: BLE001
        return None
    if geom.is_empty:
        return None
    conn = connect()
    latest = rows(conn, "SELECT MAX(observed_at) d, COUNT(*) n FROM ground_truth_observation WHERE source IN ('carbon_mapper','nasa_emit_plm')")[0]
    conn.close()
    key = hashlib.sha1(json.dumps([location.get("geojson"), location.get("label"), str(end), latest["d"], latest["n"]],
                                  sort_keys=True, default=str).encode()).hexdigest()
    if key not in _REPORT_CACHE:
        if len(_REPORT_CACHE) > 128:
            _REPORT_CACHE.clear()
        _REPORT_CACHE[key] = area_plume_report(geom, location.get("label") or "this area", end)
    return json.loads(json.dumps(_REPORT_CACHE[key]))  # a copy: callers may add fields
