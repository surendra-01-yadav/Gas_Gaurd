"""Indian cities and towns from GeoNames (cities1000: populated places with population >= 1000), CC BY 4.0.

The original zip is kept under data/external/geonames/ with its SHA-256 and retrieval time. Each place is assigned to a
state by point-in-polygon against the SAME state boundaries the app draws (data/geo/india_states.geojson), so the state
name always matches the map; places outside every polygon keep GeoNames' own admin1 name and are flagged.
Coordinates are GeoNames place points (town centres), not boundaries.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data/external/geonames"
OUT = ROOT / "data/geo/india_cities.json"
URL = "https://download.geonames.org/export/dump/cities1000.zip"
ADMIN1_URL = "https://download.geonames.org/export/dump/admin1CodesASCII.txt"
ADMIN2_URL = "https://download.geonames.org/export/dump/admin2Codes.txt"
COLS = ["geonameid", "name", "asciiname", "alternatenames", "latitude", "longitude", "feature_class", "feature_code",
        "country_code", "cc2", "admin1", "admin2", "admin3", "admin4", "population", "elevation", "dem", "timezone", "modified"]


def build(force: bool = False) -> dict:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    raw = RAW_DIR / "cities1000.zip"
    adm = RAW_DIR / "admin1CodesASCII.txt"
    if force or not raw.exists():
        r = requests.get(URL, timeout=180, headers={"User-Agent": "GasGuardAI-research/1.0"})
        r.raise_for_status()
        raw.write_bytes(r.content)
        (RAW_DIR / "cities1000.provenance.json").write_text(json.dumps({
            "url": URL, "retrieved_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "sha256": hashlib.sha256(r.content).hexdigest(), "bytes": len(r.content),
            "last_modified": r.headers.get("Last-Modified"), "licence": "CC BY 4.0, GeoNames (geonames.org)"}, indent=2), encoding="utf-8")
    if force or not adm.exists():
        r = requests.get(ADMIN1_URL, timeout=60, headers={"User-Agent": "GasGuardAI-research/1.0"})
        r.raise_for_status()
        adm.write_bytes(r.content)
    adm2 = RAW_DIR / "admin2Codes.txt"
    if force or not adm2.exists():
        r = requests.get(ADMIN2_URL, timeout=120, headers={"User-Agent": "GasGuardAI-research/1.0"})
        r.raise_for_status()
        adm2.write_bytes(r.content)
        (RAW_DIR / "admin2Codes.provenance.json").write_text(json.dumps({
            "url": ADMIN2_URL, "retrieved_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "sha256": hashlib.sha256(r.content).hexdigest(), "bytes": len(r.content), "licence": "CC BY 4.0, GeoNames (geonames.org)"}, indent=2), encoding="utf-8")
    admin2 = {}
    for line in adm2.read_text(encoding="utf-8").splitlines():
        parts = line.split("	")
        if parts and parts[0].startswith("IN."):
            admin2[parts[0][3:]] = parts[2] or parts[1]  # ASCII name, else the native name
    admin1 = {}
    for line in adm.read_text(encoding="utf-8").splitlines():
        parts = line.split("\t")
        if parts and parts[0].startswith("IN."):
            admin1[parts[0][3:]] = parts[1]
    from .reference_detections import india_state
    with zipfile.ZipFile(raw) as z:
        text = z.read("cities1000.txt").decode("utf-8")
    cities, rejected, outside = [], 0, 0
    for row in csv.reader(io.StringIO(text), delimiter="\t", quoting=csv.QUOTE_NONE):
        if len(row) < len(COLS) or row[8] != "IN" or row[6] != "P":
            continue
        try:
            lat, lon, pop = float(row[4]), float(row[5]), int(row[14] or 0)
        except ValueError:
            rejected += 1
            continue
        if not (6 <= lat <= 37.5 and 68 <= lon <= 97.5):
            rejected += 1
            continue
        state = india_state(lat, lon)
        if state is None:
            outside += 1
        cities.append({"id": int(row[0]), "name": row[1], "ascii": row[2], "lat": round(lat, 5), "lon": round(lon, 5),
                       "population": pop, "feature_code": row[7], "state": state or admin1.get(row[10]),
                       "district": admin2.get(f"{row[10]}.{row[11]}") if row[11] else None,
                       "state_source": "boundary" if state else "geonames_admin1"})
    cities.sort(key=lambda c: (c["state"] or "", -c["population"], c["name"]))
    by_state: dict[str, int] = {}
    for c in cities:
        by_state[c["state"] or "?"] = by_state.get(c["state"] or "?", 0) + 1
    payload = {"source": "GeoNames cities1000 (population >= 1000), CC BY 4.0", "built_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
               "count": len(cities), "rejected": rejected, "outside_state_polygons": outside, "by_state": by_state, "cities": cities}
    OUT.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return {k: v for k, v in payload.items() if k != "cities"}


_CACHE: dict | None = None


def _load() -> dict:
    global _CACHE
    if _CACHE is None:
        _CACHE = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {"cities": [], "count": 0, "by_state": {}}
    return _CACHE


def cities_for_state(state: str | None, min_population: int = 0, limit: int = 5000, district: str | None = None) -> dict:
    data = _load()
    items = [c for c in data["cities"] if (not state or (c["state"] or "").lower() == state.lower()) and c["population"] >= min_population
             and (not district or (c.get("district") or "").lower() == district.lower())]
    return {"source": data.get("source"), "state": state, "district": district, "count": len(items), "cities": items[:limit],
            "population_threshold": 1000, "coverage_note": "GeoNames cities1000: populated places with at least 1,000 inhabitants; smaller villages are not included."}


def districts_for_state(state: str) -> dict:
    """GeoNames district (admin2) names that have at least one listed town in the state, with town counts."""
    counts: dict[str, int] = {}
    unknown = 0
    for c in _load()["cities"]:
        if (c["state"] or "").lower() != state.lower():
            continue
        if c.get("district"):
            counts[c["district"]] = counts.get(c["district"], 0) + 1
        else:
            unknown += 1
    return {"state": state, "districts": [{"name": k, "towns": v} for k, v in sorted(counts.items())], "towns_without_district": unknown,
            "note": "District = GeoNames admin2 of each town (names follow GeoNames and may lag recent district splits); no district boundaries are drawn."}


def search_cities(q: str, limit: int = 20) -> list[dict]:
    ql = q.strip().lower()
    if len(ql) < 2:
        return []
    data = _load()["cities"]
    starts = [c for c in data if c["ascii"].lower().startswith(ql) or c["name"].lower().startswith(ql)]
    contains = [c for c in data if ql in c["ascii"].lower() and c not in starts]
    return sorted(starts, key=lambda c: -c["population"])[:limit] + sorted(contains, key=lambda c: -c["population"])[: max(0, limit - len(starts))]


def coverage() -> dict:
    data = _load()
    cs = data["cities"]
    states = {c["state"] for c in cs if c.get("state")}
    districts = {(c["state"], c["district"]) for c in cs if c.get("district")}
    return {"source": data.get("source"), "built_at": data.get("built_at"), "cities": len(cs), "states_and_uts_with_cities": len(states),
            "districts": len(districts), "cities_with_district": sum(1 for c in cs if c.get("district")), "population_threshold": 1000,
            "note": "GeoNames cities1000 lists populated places with at least 1,000 inhabitants; smaller villages are not included."}
