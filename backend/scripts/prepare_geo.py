"""Normalise the geoBoundaries India ADM1 file into a compact app GeoJSON.

Source: geoBoundaries gbOpen IND ADM1 (boundaryID IND-ADM1-1811400),
licence CC BY 2.5 IN.  Boundaries are generalised for web display and are
NOT a survey-accurate representation of India's borders.
"""
from __future__ import annotations

import json
from pathlib import Path

from shapely.geometry import mapping, shape

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "data/geo/india_states_geoboundaries.geojson"
OUT = ROOT / "data/geo/india_states.geojson"

NAME_MAP = {
    "Andaman and Nicobar Islands": "Andaman and Nicobar Islands",
    "Arunāchal Pradesh": "Arunachal Pradesh",
    "Bihār": "Bihar",
    "Chandīgarh": "Chandigarh",
    "Chhattīsgarh": "Chhattisgarh",
    "Dādra and Nagar Haveli and Damān and Diu": "Dadra and Nagar Haveli and Daman and Diu",
    "Gujarāt": "Gujarat",
    "Haryāna": "Haryana",
    "Himāchal Pradesh": "Himachal Pradesh",
    "Jammu and Kashmīr": "Jammu and Kashmir",
    "Jhārkhand": "Jharkhand",
    "Karnātaka": "Karnataka",
    "Ladākh": "Ladakh",
    "Mahārāshtra": "Maharashtra",
    "Meghālaya": "Meghalaya",
    "Nāgāland": "Nagaland",
    "Rājasthān": "Rajasthan",
    "Tamil Nādu": "Tamil Nadu",
    "Telangāna": "Telangana",
    "Uttarākhand": "Uttarakhand",
}

STATE_CODES = {
    "Andaman and Nicobar Islands": "AN", "Andhra Pradesh": "AP", "Arunachal Pradesh": "AR",
    "Assam": "AS", "Bihar": "BR", "Chandigarh": "CH", "Chhattisgarh": "CG",
    "Dadra and Nagar Haveli and Daman and Diu": "DN", "Delhi": "DL", "Goa": "GA",
    "Gujarat": "GJ", "Haryana": "HR", "Himachal Pradesh": "HP", "Jammu and Kashmir": "JK",
    "Jharkhand": "JH", "Karnataka": "KA", "Kerala": "KL", "Ladakh": "LA",
    "Lakshadweep": "LD", "Madhya Pradesh": "MP", "Maharashtra": "MH", "Manipur": "MN",
    "Meghalaya": "ML", "Mizoram": "MZ", "Nagaland": "NL", "Odisha": "OD",
    "Puducherry": "PY", "Punjab": "PB", "Rajasthan": "RJ", "Sikkim": "SK",
    "Tamil Nadu": "TN", "Telangana": "TS", "Tripura": "TR", "Uttar Pradesh": "UP",
    "Uttarakhand": "UK", "West Bengal": "WB",
}


def round_coords(obj, ndigits: int = 4):
    if isinstance(obj, float):
        return round(obj, ndigits)
    if isinstance(obj, list):
        return [round_coords(v, ndigits) for v in obj]
    if isinstance(obj, tuple):
        return tuple(round_coords(v, ndigits) for v in obj)
    if isinstance(obj, dict):
        return {k: round_coords(v, ndigits) for k, v in obj.items()}
    return obj


def main() -> None:
    src = json.loads(SRC.read_text(encoding="utf-8"))
    features = []
    for feat in src["features"]:
        name = feat["properties"]["shapeName"]
        canonical = NAME_MAP.get(name, name)
        geom = shape(feat["geometry"])
        if not geom.is_valid:
            geom = geom.buffer(0)
        geom = geom.simplify(0.012, preserve_topology=True)
        features.append({
            "type": "Feature",
            "properties": {
                "state": canonical,
                "code": STATE_CODES.get(canonical, ""),
            },
            "geometry": round_coords(mapping(geom)),
        })
    features.sort(key=lambda f: f["properties"]["state"])
    out = {
        "type": "FeatureCollection",
        "metadata": {
            "source": "geoBoundaries gbOpen IND ADM1 (boundaryID IND-ADM1-1811400)",
            "licence": "CC BY 2.5 IN",
            "note": (
                "Generalised boundaries for web display. Not a survey-accurate "
                "depiction of India's borders; no underground asset geometry is "
                "represented."
            ),
        },
        "features": features,
    }
    OUT.write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"wrote {OUT} features={len(features)} bytes={OUT.stat().st_size:,}")


if __name__ == "__main__":
    main()
