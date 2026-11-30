"""Labelled dataset preparation for the supervised plume classifier.

Task definition (deliberately narrow, see docs/SUPERVISED_ML.md):

    unit   = one Sentinel-5P 27.75 km grid cell x one calendar month (India, 2024-2025)
    label  = PLUME_DETECTED      if a verified high-resolution methane plume
                                 (Carbon Mapper catalogue: EMIT or Tanager; NASA EMIT
                                 L2B CH4PLM) lies inside the cell during that month
             NO_VERIFIED_PLUME   if a NASA EMIT CH4 enhancement scene (EMITL2BCH4ENH)
                                 covered the cell centre during that month and no
                                 plume from any catalogue was reported there
             (unlabelled)        otherwise -> excluded. Absence of an observation is
                                 never treated as "no plume".

Labels say nothing about pipeline leaks: a plume may come from a landfill, coal
mine, oil & gas facility, wastewater plant or agriculture.
"""
from __future__ import annotations

import hashlib
import json
import math
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import requests

from .db import connect, rows

LABEL_DIR = Path(__file__).resolve().parents[1] / "data/external/labels"
LABEL_DIR.mkdir(parents=True, exist_ok=True)
EMIT_COVERAGE_PATH = LABEL_DIR / "emit_ch4enh_coverage_india_2024_2025.json"
EMIT_PLM_PATH = LABEL_DIR / "emit_ch4plm_india_2024_2025.json"
INDIA_BBOX = (68.0, 6.0, 98.0, 37.0)
PERIOD = ("2024-01-01T00:00:00Z", "2025-12-31T23:59:59Z")
CELL_HALF_DEG = 0.25 / 2  # 27.75 km grid ~ 0.25 deg
CMR = "https://cmr.earthdata.nasa.gov/search/granules.json"


def _utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _cmr_all(short_name: str) -> list[dict]:
    """Page through every CMR granule (search-after) for India 2024-2025."""
    out, headers = [], {}
    while True:
        r = requests.get(CMR, params={"short_name": short_name, "bounding_box": ",".join(map(str, INDIA_BBOX)),
                                      "temporal": f"{PERIOD[0]},{PERIOD[1]}", "page_size": 2000, "sort_key": "start_date"},
                         headers=headers, timeout=120)
        r.raise_for_status()
        entries = r.json().get("feed", {}).get("entry", [])
        out += [{"title": e.get("title"), "time_start": e.get("time_start"), "polygons": e.get("polygons")} for e in entries]
        after = r.headers.get("CMR-Search-After")
        if not entries or not after:
            break
        headers = {"CMR-Search-After": after}
    return out


def fetch_label_sources(force: bool = False) -> dict:
    """Download (once) the NASA EMIT coverage and plume granule footprints. Raw files are kept for provenance."""
    summary = {}
    for path, short in ((EMIT_COVERAGE_PATH, "EMITL2BCH4ENH"), (EMIT_PLM_PATH, "EMITL2BCH4PLM")):
        if path.exists() and not force:
            data = json.loads(path.read_text(encoding="utf-8"))
        else:
            granules = _cmr_all(short)
            data = {"collection": short, "provider": "NASA LP DAAC via CMR", "query_bbox": INDIA_BBOX,
                    "query_period": PERIOD, "retrieved_at": _utc_now(), "granules": granules}
            path.write_text(json.dumps(data), encoding="utf-8")
        summary[short] = {"granules": len(data["granules"]), "retrieved_at": data["retrieved_at"], "file": path.name}
    return summary


def _polygon(poly_str: str):
    from shapely.geometry import Polygon
    vals = [float(v) for v in poly_str.split()]
    pts = [(vals[i + 1], vals[i]) for i in range(0, len(vals), 2)]  # CMR order is lat lon
    p = Polygon(pts)
    return p if p.is_valid else p.buffer(0)


def plume_events() -> list[dict]:
    """All verified plume detections over India 2024-2025, from every catalogue, with provenance."""
    events = []
    conn = connect()
    for r in rows(conn, "SELECT external_id, observation_date, lat, lon, raw_json FROM external_observation "
                        "WHERE source_code='carbon_mapper' AND is_demo=0"):
        raw = json.loads(r["raw_json"] or "{}")
        events.append({"source": "carbon_mapper", "id": r["external_id"], "date": (raw.get("datetime") or r["observation_date"])[:10],
                       "lat": float(r["lat"]), "lon": float(r["lon"]), "instrument": raw.get("instrument"),
                       "sector": raw.get("ipcc_sector") or None, "emission_kg_h": _num(raw.get("emission_auto"))})
    conn.close()
    if EMIT_PLM_PATH.exists():
        for g in json.loads(EMIT_PLM_PATH.read_text(encoding="utf-8"))["granules"]:
            if not g.get("polygons"):
                continue
            c = _polygon(g["polygons"][0][0]).centroid
            events.append({"source": "nasa_emit_plm", "id": g["title"], "date": g["time_start"][:10],
                           "lat": c.y, "lon": c.x, "instrument": "emi", "sector": None, "emission_kg_h": None})
    return events


def _coverage_index():
    from shapely.strtree import STRtree
    data = json.loads(EMIT_COVERAGE_PATH.read_text(encoding="utf-8"))
    polys, months = [], []
    for g in data["granules"]:
        if not g.get("polygons"):
            continue
        for ring in g["polygons"]:
            polys.append(_polygon(ring[0]))
            months.append(g["time_start"][:7])
    return STRtree(polys), polys, np.array(months)


def build_labels(cells: Any) -> tuple[Any, dict]:
    """Attach labels to a frame of S5P cell-months (columns grid_cell, period, lat, lon).

    Returns the labelled subset (column `label` 0/1, plus `label_source`, `emit_only_label`)
    and a provenance dictionary.
    """
    import pandas as pd
    from shapely.geometry import Point

    cells = cells[["grid_cell", "period", "lat", "lon"]].drop_duplicates(["grid_cell", "period"]).copy()
    # Positive: plume inside the cell box during the month.
    lat_c = cells["lat"].to_numpy()
    lon_c = cells["lon"].to_numpy()
    per_c = cells["period"].to_numpy()
    by_period: dict[str, np.ndarray] = {p: np.where(per_c == p)[0] for p in np.unique(per_c)}
    pos_any = np.zeros(len(cells), dtype=bool)
    pos_emit = np.zeros(len(cells), dtype=bool)
    sources = [set() for _ in range(len(cells))]
    events = plume_events()
    matched = 0
    for ev in events:
        idx = by_period.get(ev["date"][:7])
        if idx is None:
            continue
        hit = idx[(np.abs(lat_c[idx] - ev["lat"]) <= CELL_HALF_DEG) & (np.abs(lon_c[idx] - ev["lon"]) <= CELL_HALF_DEG)]
        if len(hit):
            matched += 1
        for i in hit:
            pos_any[i] = True
            sources[i].add(f"{ev['source']}:{ev['instrument']}")
            if ev["instrument"] == "emi":
                pos_emit[i] = True
    # Negative evidence: EMIT scene covering the cell centre that month.
    tree, polys, months = _coverage_index()
    covered = np.zeros(len(cells), dtype=bool)
    for i, (la, lo, p) in enumerate(zip(lat_c, lon_c, per_c)):
        pt = Point(lo, la)
        for j in tree.query(pt):
            if months[j] == p and polys[j].covers(pt):
                covered[i] = True
                break
    cells["emit_covered"] = covered
    cells["label"] = np.where(pos_any, 1, np.where(covered, 0, -1))
    cells["emit_only_label"] = np.where(pos_emit, 1, np.where(covered & ~pos_any, 0, -1))
    cells["label_source"] = [",".join(sorted(s)) if s else ("emit_scene_no_plume" if c else "") for s, c in zip(sources, covered)]
    labelled = cells[cells["label"] >= 0].reset_index(drop=True)
    cov = json.loads(EMIT_COVERAGE_PATH.read_text(encoding="utf-8"))
    prov = {
        "task": "PLUME_DETECTED vs NO_VERIFIED_PLUME per S5P 27.75 km cell-month (not a pipeline-leak label)",
        "positive_sources": {
            "carbon_mapper": "Carbon Mapper public plume catalogue (EMIT + Tanager), stored in external_observation",
            "nasa_emit_plm": "NASA EMIT L2B CH4PLM v002 plume complexes (CMR)",
        },
        "negative_source": f"NASA EMIT L2B CH4ENH v002 scene footprints (CMR, {len(cov['granules'])} granules, retrieved {cov['retrieved_at']})",
        "plume_events_total": len(events),
        "plume_events_matched_to_cells": matched,
        "cell_months_total": int(len(cells)),
        "cell_months_emit_covered": int(covered.sum()),
        "positives": int((cells["label"] == 1).sum()),
        "negatives": int((cells["label"] == 0).sum()),
        "unlabelled_excluded": int((cells["label"] < 0).sum()),
        "positives_emit_only": int((cells["emit_only_label"] == 1).sum()),
        "positives_without_emit_coverage": int(((cells["label"] == 1) & ~cells["emit_covered"]).sum()),
    }
    prov["dataset_hash"] = hashlib.sha256(
        pd.util.hash_pandas_object(labelled[["grid_cell", "period", "label"]], index=False).values.tobytes()).hexdigest()[:16]
    return labelled, prov


def _num(v) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


NEIGHBOUR_PLUME_DEG = 0.40  # same 8-neighbourhood as the model's neighbourhood features


def plume_context(cells: Any) -> Any:
    """Per cell-month evidence used to keep uncertain rows out of the binary label.

    Columns: max_emission_kg_h (largest catalogued rate inside the cell that month; NaN if none/unknown),
    plume_nearby_same_month (a verified plume in a neighbouring cell, same month),
    plume_same_cell_adjacent_month (a verified plume in this cell in the previous or next month).
    """
    import pandas as pd

    ev = pd.DataFrame(plume_events())
    ev["period"] = ev["date"].str[:7]
    out = cells[["grid_cell", "period", "lat", "lon"]].copy()
    per = pd.PeriodIndex(out["period"], freq="M")
    max_em = np.full(len(out), np.nan)
    nearby = np.zeros(len(out), dtype=bool)
    adjacent = np.zeros(len(out), dtype=bool)
    lat, lon = out["lat"].to_numpy(), out["lon"].to_numpy()
    by_period = {k: g for k, g in ev.groupby("period")}
    for i in range(len(out)):
        cur = by_period.get(out["period"].iat[i])
        if cur is not None:
            dlat, dlon = np.abs(cur["lat"].to_numpy() - lat[i]), np.abs(cur["lon"].to_numpy() - lon[i])
            inside = (dlat <= CELL_HALF_DEG) & (dlon <= CELL_HALF_DEG)
            if inside.any():
                vals = cur["emission_kg_h"].to_numpy(dtype=float)[inside]
                if np.isfinite(vals).any():
                    max_em[i] = np.nanmax(vals)
            nearby[i] = bool(((dlat <= NEIGHBOUR_PLUME_DEG) & (dlon <= NEIGHBOUR_PLUME_DEG) & ~inside).any())
        for k in (-1, 1):
            adj = by_period.get(str(per[i] + k))
            if adj is not None and ((np.abs(adj["lat"].to_numpy() - lat[i]) <= CELL_HALF_DEG)
                                    & (np.abs(adj["lon"].to_numpy() - lon[i]) <= CELL_HALF_DEG)).any():
                adjacent[i] = True
    out["max_emission_kg_h"] = max_em
    out["plume_nearby_same_month"] = nearby
    out["plume_same_cell_adjacent_month"] = adjacent
    return out
