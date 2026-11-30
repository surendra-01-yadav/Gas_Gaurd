"""Evidence-layer registry and geometry-aware layer queries.

Every available layer is backed by records in external_observation or by the
PNGRB fact tables. Layers whose datasets are not integrated are reported as
unavailable and cannot be queried or rendered.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .db import connect, one, rows, scalar
from .investigations import aoi_bounds, resolve_area_geometry, state_boundary
from .providers import now_ist

ROOT = Path(__file__).resolve().parents[1]
GEO_PATH = ROOT / "data/geo/india_states.geojson"
INDIA_BBOX = [68.0, 6.0, 98.0, 38.0]

LAYER_DEFS: list[dict] = [
    {
        "code": "tropomi_reference_plumes",
        "data_kind": "reference detection catalogue (external, same sensor as GasGuard)",
        "render_kind": "points",
        "name": "TROPOMI reference plumes (SRON / CAMS)",
        "short": "SRON / CAMS",
        "category": "Reference detections",
        "source_code": None,
        "provider": "SRON weekly plume maps · CAMS Methane Hotspot Explorer",
        "dataset": "Schuit et al. (2023) TROPOMI plume detections, de-duplicated across SRON and CAMS",
        "geometry_type": "point_estimated_source",
        "unit": "t/h (estimated source rate)",
        "resolution": "TROPOMI 5.5 x 7 km pixels; source location ~0.01 deg, uncertain by several km",
        "description": "External detections of large methane plumes (typically > 5 t/h) on single Sentinel-5P overpasses, 2023 onward.",
        "limitations": "Derived from the same Sentinel-5P data GasGuard uses, so agreement is not independent validation. Locations are "
                       "estimated plume-origin pixels, not facilities. Only clear-sky plumes above the detection limit are reported; "
                       "absence of a detection is not evidence of no emission. Not a confirmed leak.",
        "renderable": True,
    },
    {
        "code": "s5p_ch4",
        "data_kind": "satellite measurement (column-averaged CH₄)",
        "render_kind": "points",
        "name": "Sentinel-5P methane",
        "short": "S5P CH4",
        "category": "Hazard evidence",
        "source_code": "satellite_methane",
        "provider": "Google Earth Engine · Copernicus Sentinel-5P",
        "dataset": "COPERNICUS/S5P/OFFL/L3_CH4 monthly 0.25° composite",
        "geometry_type": "point_grid_0_25_degree",
        "unit": "ppb",
        "resolution": "0.25° monthly composite",
        "description": "Monthly atmospheric column methane (XCH4) grid cells over India.",
        "limitations": "Atmospheric column methane, not an underground measurement or leak detection. A 0.25° monthly cell cannot identify a specific buried pipeline. Wetlands, agriculture, waste, industry and transport also influence the value.",
        "renderable": True,
    },
    {
        "code": "carbon_mapper_plumes",
        "data_kind": "independent measurement (high-resolution plume detections)",
        "render_kind": "points",
        "name": "Carbon Mapper methane plumes",
        "short": "Carbon Mapper",
        "category": "Hazard evidence",
        "source_code": "carbon_mapper",
        "provider": "Carbon Mapper public plume catalogue",
        "dataset": "Carbon Mapper plume catalogue",
        "geometry_type": "point_with_plume_bbox",
        "unit": "kg/h where available",
        "resolution": "Targeted airborne plume detections",
        "description": "Public methane plume detections in the India bounding box, 2024–2025.",
        "limitations": "Sparse targeted coverage; absence of a plume is not evidence of no leak. Emission estimates are unavailable for some records. A plume is not pipeline ground truth.",
        "renderable": True,
    },
    {
        "code": "nasa_emit_plumes",
        "data_kind": "independent measurement (imaging-spectrometer plume detections)",
        "render_kind": "points",
        "name": "NASA EMIT methane plumes",
        "short": "NASA EMIT",
        "category": "Hazard evidence",
        "source_code": "nasa_emit",
        "provider": "NASA Earthdata · EMIT L2B CH4 plume",
        "dataset": "EMITL2BCH4PLM",
        "geometry_type": "point_or_observed_footprint",
        "unit": "ppm m",
        "resolution": "Targeted 60 m imaging-spectrometer plume complexes",
        "description": "Five real EMIT plume complexes inside India with observed footprint geometry where available.",
        "limitations": "Targeted sparse overpasses. Only five plume complexes are stored. Enhancement rasters are not downloaded, so no raster overlay is shown. A plume is not pipeline ground truth.",
        "renderable": True,
    },
    {
        "code": "cams_ch4_context",
        "data_kind": "model estimate (inversion first-guess field)",
        "render_kind": "points",
        "name": "CAMS methane context",
        "short": "CAMS",
        "category": "Supporting evidence",
        "source_code": "cams_context",
        "provider": "CAMS / ADS greenhouse-gas inversion",
        "dataset": "cams-global-greenhouse-gas-inversion",
        "geometry_type": "point_grid_1_degree",
        "unit": "ppb",
        "resolution": "1° model grid, monthly mean",
        "description": "First-guess methane column fields used as model context only.",
        "limitations": "Model first-guess fields, not observations, labels or leak evidence. They are not used as a training feature or a finding source.",
        "renderable": True,
    },
    {
        "code": "pngrb_context",
        "data_kind": "infrastructure records (regulator reports)",
        "render_kind": "choropleth",
        "name": "PNGRB infrastructure context",
        "short": "PNGRB",
        "category": "Infrastructure context",
        "source_code": None,
        "provider": "PNGRB published monthly and NGPL documents",
        "dataset": "PNGRB CGD progress and NGPL MIS",
        "geometry_type": "state_choropleth",
        "unit": "reported PNG/CNG/inch-km and pipeline km",
        "resolution": "State boundary context; no GA or route geometry",
        "description": "State-level CGD delivery and NGPL attribution from retained PNGRB records.",
        "limitations": "GA polygons are not stored and pipeline routes are not stored. State values are context only, not hazard evidence. Multi-state GAs appear in more than one state; pipeline lengths are not apportioned between states.",
        "renderable": True,
    },
    {
        "code": "thermal_infrared",
        "name": "Thermal / infrared (land-surface temperature)",
        "short": "Thermal",
        "category": "Environmental context",
        "source_code": None,
        "provider": "USGS Landsat 8/9 via Earth Engine",
        "dataset": "Landsat Collection 2 Level-2 ST_B10 (TIRS)",
        "geometry_type": "raster",
        "render_kind": "imagery",
        "data_kind": "satellite measurement (land-surface temperature)",
        "unit": "°C",
        "resolution": "100 m native (30 m product grid); clear-sky median of the last 32 days",
        "description": "Measured land-surface temperature from Landsat thermal infrared, cloud and shadow masked.",
        "limitations": "Not air temperature and not a methane measurement: methane is not visible thermally. Not coincident with Sentinel-5P "
                       "overpasses. Gaps are clouds or no overpass. Hot surfaces are usually bare soil, built-up land, industry, flares or fires.",
        "renderable": True,
    },
    {
        "code": "wind_fields",
        "name": "Wind fields (10 m, current hour)",
        "short": "Wind",
        "category": "Environmental context",
        "source_code": None,
        "provider": "Open-Meteo forecast API",
        "dataset": "Best-match numerical weather prediction model (e.g. ECMWF IFS, GFS)",
        "geometry_type": "vector_grid",
        "render_kind": "vectors",
        "data_kind": "model data (numerical weather prediction)",
        "unit": "m/s",
        "resolution": "Regular grid over the AOI (≤ 400 points); current model hour",
        "description": "10 m wind speed and direction from a weather model, drawn as arrows pointing downwind.",
        "limitations": "Model data, not station observations; the current hour, not the time of a satellite overpass. Wind does not show "
                       "that a plume exists or where it comes from.",
        "renderable": True,
    },
    {
        "code": "land_cover",
        "name": "Land cover (ESA WorldCover)",
        "short": "Land cover",
        "category": "Environmental context",
        "source_code": None,
        "provider": "ESA WorldCover via Earth Engine",
        "dataset": "ESA WorldCover v200 (2021)",
        "geometry_type": "raster",
        "render_kind": "imagery",
        "data_kind": "classification product (2021 land cover)",
        "unit": "class",
        "resolution": "10 m",
        "description": "Eleven land-cover classes (cropland, built-up, wetland, water, …) for interpreting what lies under an anomaly.",
        "limitations": "A 2021 classification, not current conditions. Land cover is context: a wetland or landfill nearby does not show that "
                       "it caused an anomaly.",
        "renderable": True,
    },
]

_BY_CODE = {layer["code"]: layer for layer in LAYER_DEFS}
# weekly / targeted catalogues: newest record older than this is reported STALE (the archive and inventories are not)
STALE_AFTER_DAYS = {"tropomi_reference_plumes": 45, "carbon_mapper_plumes": 30, "nasa_emit_plumes": 30}
LAYER_STATES = ("available", "partially_available", "unavailable", "provider_error", "stale")  # + loading / no data in AOI (client)
_SOURCE_PROVIDER = {
    "satellite_methane": "earth_engine",
    "carbon_mapper": "carbon_mapper",
    "cams_context": "cams",
    "nasa_emit": "nasa_earthdata",
}


def _source_stats() -> dict[str, dict]:
    conn = connect()
    data = rows(
        conn,
        """SELECT source_code, COUNT(*) AS n, COUNT(value) AS valued,
                  MIN(period) AS first_period, MAX(period) AS last_period,
                  MIN(observation_date) AS first_date, MAX(observation_date) AS last_date,
                  COUNT(DISTINCT grid_cell) AS cells
           FROM external_observation WHERE is_demo=0 GROUP BY source_code""",
    )
    providers = {r["code"]: r for r in rows(conn, "SELECT code,name,access_state FROM data_provider")}
    cgd = one(
        conn,
        """SELECT COUNT(*) AS records, COUNT(DISTINCT ga_id) AS gas,
                  MIN(period) AS first_period, MAX(period) AS last_period
           FROM cgd_monthly""",
    ) or {}
    pipelines = one(conn, "SELECT COUNT(*) AS n FROM pipeline") or {}
    conn.close()
    stats = {r["source_code"]: dict(r) for r in data}
    conn = connect()
    for sc, gt in (("carbon_mapper", "carbon_mapper"), ("nasa_emit", "nasa_emit_plm")):
        g = one(conn, """SELECT COUNT(*) n, COUNT(value) valued, MAX(observed_at) last, MIN(observed_at) first FROM ground_truth_observation
                         WHERE source=? AND source_id NOT IN (SELECT external_id FROM external_observation WHERE source_code=? AND external_id IS NOT NULL)""", (gt, sc))
        if g and g["n"]:
            st = stats.setdefault(sc, {"n": 0, "valued": 0, "first_date": None, "last_date": None, "first_period": None, "last_period": None, "cells": 0})
            st["n"] += g["n"]
            st["valued"] += g["valued"]
            st["last_date"] = max(filter(None, [st.get("last_date"), g["last"][:10]]))
            st["last_period"] = st["last_date"][:7]
            st["first_date"] = min(filter(None, [st.get("first_date"), g["first"][:10]]))
            st["first_period"] = st["first_date"][:7]
    conn.close()
    return {"sources": stats, "providers": providers, "cgd": cgd, "pipelines": pipelines}


def _coverage(stat: dict | None) -> dict | None:
    if not stat:
        return None
    return {
        "first_date": stat.get("first_date"),
        "last_date": stat.get("last_date"),
        "first_period": stat.get("first_period"),
        "last_period": stat.get("last_period"),
    }


def layer_catalog() -> dict:
    state = _source_stats()
    layers = []
    for definition in LAYER_DEFS:
        item = dict(definition)
        source_code = definition["source_code"]
        stat = state["sources"].get(source_code) if source_code else None
        provider = state["providers"].get(_SOURCE_PROVIDER.get(source_code)) if source_code else None
        if definition["code"] == "tropomi_reference_plumes":
            from .reference_detections import reference_layer_status
            st = reference_layer_status()
            item.update({
                "status": "available" if st["events"] else "unavailable", "available": bool(st["events"]),
                "observation_count": st["events"], "value_count": st["events"],
                "date_coverage": {"first_period": (st["first"] or "")[:7] or None, "last_period": (st["last"] or "")[:7] or None,
                                  "first_date": (st["first"] or "")[:10] or None, "last_date": (st["last"] or "")[:10] or None},
                "access_state": "available",
                "source": {"provider": definition["provider"], "dataset": definition["dataset"], "records": st["records"], "events": st["events"]},
                "note": "Ingested by app.reference_detections (idempotent). Filter by period and source; click a point to fly to it.",
            })
        elif definition["code"] == "pngrb_context":
            cgd = state["cgd"]
            item.update({
                "status": "available",
                "available": True,
                "observation_count": cgd.get("records") or 0,
                "value_count": state["pipelines"].get("n") or 0,
                "date_coverage": {
                    "first_period": cgd.get("first_period"),
                    "last_period": cgd.get("last_period"),
                    "first_date": None,
                    "last_date": None,
                },
                "access_state": "available",
                "source": {
                    "provider": definition["provider"],
                    "dataset": definition["dataset"],
                    "records": cgd.get("records") or 0,
                    "gas": cgd.get("gas") or 0,
                    "pipelines": state["pipelines"].get("n") or 0,
                },
                "note": "State context from real PNGRB records. No GA polygons or pipeline routes are stored.",
            })
        elif source_code:
            status = "available" if stat and stat.get("n") else "unavailable"
            if status == "available" and stat.get("valued", 0) < stat.get("n", 0) * 0.5:
                status = "partially_available"  # many records carry no value (e.g. plume detections without an emission estimate)
            item.update({
                "status": status,
                "available": status in {"available", "partially_available", "stale"},
                "observation_count": stat.get("n", 0) if stat else 0,
                "value_count": stat.get("valued", 0) if stat else 0,
                "date_coverage": _coverage(stat),
                "access_state": provider.get("access_state") if provider else None,
                "source": {
                    "provider": definition["provider"],
                    "dataset": definition["dataset"],
                    "records": stat.get("n", 0) if stat else 0,
                    "grid_cells": stat.get("cells", 0) if stat else 0,
                },
                "note": (
                    "Real records are stored and can be queried inside an AOI."
                    if stat and stat.get("n")
                    else "No real records are stored for this layer."
                ),
            })
        elif definition.get("render_kind") in ("imagery", "vectors"):
            from .raster_layers import provider_status
            ps = provider_status(definition["code"])
            err_newer = bool(ps.get("last_error_at") and (not ps.get("last_success") or ps["last_error_at"] > ps["last_success"]))
            item.update({
                "status": "provider_error" if err_newer else "available",
                "available": True,
                "on_demand": True,
                "observation_count": 0,
                "value_count": 0,
                "date_coverage": None,
                "access_state": "available",
                "source": {"provider": definition["provider"], "dataset": definition["dataset"]},
                "last_success": ps.get("last_success"),
                "last_error": ps.get("last_error") if err_newer else None,
                "note": "Retrieved from the provider when switched on; nothing is stored or simulated.",
            })
        else:
            item.update({
                "status": "unavailable",
                "available": False,
                "observation_count": 0,
                "value_count": 0,
                "date_coverage": None,
                "access_state": None,
                "source": None,
                "note": definition["limitations"],
            })
        stale_days = STALE_AFTER_DAYS.get(definition["code"])
        last = (item.get("date_coverage") or {}).get("last_date") or (item.get("date_coverage") or {}).get("last_period")
        run_src = {"carbon_mapper_plumes": "carbon_mapper", "nasa_emit_plumes": "nasa_emit_plm"}.get(definition["code"])
        if run_src:
            # staleness = age of our last successful retrieval; an old newest record can simply mean no newer detections exist
            c2 = connect()
            lr = one(c2, "SELECT finished_at FROM ground_truth_run WHERE source=? AND status='COMPLETED' ORDER BY id DESC LIMIT 1", (run_src,))
            c2.close()
            item["last_success"] = lr["finished_at"] if lr else None
            last = (lr["finished_at"] if lr else None) or last
        if stale_days and last and item.get("status") in ("available", "partially_available"):
            from datetime import date
            try:
                lastd = date.fromisoformat(last[:10] if len(last) >= 10 else last[:7] + "-28")
                age = (date.today() - lastd).days
                if age > stale_days:
                    item["status"] = "stale"
                    item["stale_note"] = (f"last successful retrieval {lastd.isoformat()} is {age} days old" if run_src else
                                          f"newest record {lastd.isoformat()} is {age} days old") + f" (expected refresh within {stale_days} days)"
            except ValueError:
                pass
        item.setdefault("geographic_coverage", "India evidence domain (68–98° E, 6–38° N)" if definition.get("render_kind") != "imagery"
                        else "Global dataset, shown over the visible map")
        item.setdefault("last_success", None)
        item["query_url"] = f"/api/layers/{definition['code']}" if item["available"] else None
        item["renderable"] = bool(item.get("renderable") and item["available"])
        layers.append(item)

    conn = connect()
    months = [r["period"] for r in rows(
        conn,
        "SELECT DISTINCT period FROM external_observation WHERE is_demo=0 AND period IS NOT NULL ORDER BY period",
    )]
    model = one(conn, "SELECT name,version,algorithm FROM model_registry WHERE pipeline='satellite_methane' AND active=1 ORDER BY created_at DESC LIMIT 1")
    conn.close()
    return {
        "layers": layers,
        "months": months,
        "domain": {"bbox": INDIA_BBOX, "note": "India evidence domain. Coordinates are stored provider values, not invented assets."},
        "model": model,
        "generated_at": now_ist(),
        "note": "Only layers with real stored records are renderable. Unavailable datasets are declared, not simulated.",
    }


def _geojson_geometry(value: Any) -> Any | None:
    if not isinstance(value, dict):
        return None
    if value.get("type") in {"Polygon", "MultiPolygon"}:
        return value
    return None


def _observation_features(layer: dict, period_start: str | None, period_end: str | None,
                          geometry: Any | None, limit: int) -> dict:
    source_code = layer["source_code"]
    where = ["source_code=?", "is_demo=0"]
    params: list[Any] = [source_code]
    if period_start:
        where.append("period>=?")
        params.append(period_start[:7])
    if period_end:
        where.append("period<=?")
        params.append(period_end[:7])
    if geometry is not None:
        minx, miny, maxx, maxy = geometry.bounds
        where += ["lon>=?", "lon<=?", "lat>=?", "lat<=?"]
        params += [minx, maxx, miny, maxy]
    conn = connect()
    data = rows(
        conn,
        f"""SELECT external_observation.id,provider_code,source_code,dataset,period,observation_date,lat,lon,grid_cell,
                   value,unit,uncertainty,quality,quality_flag,spatial_resolution_km,state,external_id,raw_json,
                   (SELECT mp.score FROM model_prediction mp
                     WHERE mp.external_observation_id=external_observation.id
                     ORDER BY mp.predicted_at DESC, mp.id DESC LIMIT 1) AS model_score,
                   (SELECT mp.percentile FROM model_prediction mp
                     WHERE mp.external_observation_id=external_observation.id
                     ORDER BY mp.predicted_at DESC, mp.id DESC LIMIT 1) AS model_percentile,
                   (SELECT mp.band FROM model_prediction mp
                     WHERE mp.external_observation_id=external_observation.id
                     ORDER BY mp.predicted_at DESC, mp.id DESC LIMIT 1) AS model_band
            FROM external_observation WHERE {' AND '.join(where)}
            ORDER BY observation_date DESC, id DESC""",
        tuple(params),
    )
    # Plume layers also include the newer records from the ground-truth connectors (ground_truth_observation), which
    # are refreshed incrementally; a plume already in the archive ingest (same provider id) is listed once.
    gt_source = {"carbon_mapper": "carbon_mapper", "nasa_emit": "nasa_emit_plm"}.get(source_code)
    if gt_source:
        seen = {str(item.get("external_id")) for item in data}
        gw = ["source=?", "lat IS NOT NULL"]
        gp: list[Any] = [gt_source]
        if period_start:
            gw.append("substr(observed_at,1,7)>=?")
            gp.append(period_start[:7])
        if period_end:
            gw.append("substr(observed_at,1,7)<=?")
            gp.append(period_end[:7])
        if geometry is not None:
            gw += ["lon>=?", "lon<=?", "lat>=?", "lat<=?"]
            gp += [minx, maxx, miny, maxy]
        for g in rows(conn, f"""SELECT id, source_id, lat, lon, observed_at, value, unit, quality, raw_json FROM ground_truth_observation
                                WHERE {' AND '.join(gw)} ORDER BY observed_at DESC""", tuple(gp)):
            if str(g["source_id"]) in seen:
                continue
            seen.add(str(g["source_id"]))
            data.append({"id": f"gt{g['id']}", "provider_code": gt_source, "source_code": source_code, "dataset": layer["dataset"],
                         "period": g["observed_at"][:7], "observation_date": g["observed_at"][:10], "lat": g["lat"], "lon": g["lon"],
                         "grid_cell": None, "value": g["value"], "unit": "kg/h" if (g["unit"] or "").startswith("kg/h") else g["unit"],
                         "uncertainty": None, "quality": g["quality"], "quality_flag": None, "spatial_resolution_km": None, "state": None,
                         "external_id": g["source_id"], "raw_json": g["raw_json"], "model_score": None, "model_percentile": None,
                         "model_band": None, "record_store": "ground-truth connector"})
        data.sort(key=lambda x: (x.get("observation_date") or ""), reverse=True)
    conn.close()
    if geometry is not None and data:
        import numpy as np
        import shapely
        from shapely.geometry import box

        lats = np.array([item["lat"] for item in data], dtype=float)
        lons = np.array([item["lon"] for item in data], dtype=float)
        inside = shapely.intersects_xy(geometry, lons, lats)
        kept = []
        for item, matched in zip(data, inside):
            if not matched and source_code == "carbon_mapper" and item.get("raw_json"):
                try:
                    raw = json.loads(item["raw_json"])
                    bounds = raw.get("plume_bounds")
                    if isinstance(bounds, str):
                        bounds = json.loads(bounds)
                    if bounds and len(bounds) == 4:
                        matched = geometry.intersects(box(*[float(value) for value in bounds]))
                except (TypeError, ValueError, json.JSONDecodeError):
                    matched = False
            if matched:
                kept.append(item)
        data = kept
    matched = len(data)
    data = data[:limit]
    features = []
    for item in data:
        raw = {}
        if item.get("raw_json"):
            try:
                raw = json.loads(item["raw_json"])
            except (TypeError, ValueError):
                raw = {}
        properties = {
            "id": item["id"],
            "layer": layer["code"],
            "source_code": item["source_code"],
            "dataset": item["dataset"],
            "period": item["period"],
            "observation_date": item["observation_date"],
            "value": item["value"],
            "unit": item["unit"],
            "uncertainty": item["uncertainty"],
            "quality": item["quality"],
            "quality_flag": item["quality_flag"],
            "spatial_resolution_km": item["spatial_resolution_km"],
            "state": item["state"],
            "external_id": item["external_id"],
            "grid_cell": item["grid_cell"],
            "record_store": item.get("record_store", "archive ingest"),
            "is_demo": False,
        }
        if item.get("model_percentile") is not None:
            properties.update({
                "model_score": item["model_score"],
                "model_percentile": item["model_percentile"],
                "model_band": item["model_band"],
            })
        feature_geometry: Any = {"type": "Point", "coordinates": [item["lon"], item["lat"]]}
        if source_code == "carbon_mapper":
            plume_bounds = raw.get("plume_bounds")
            if isinstance(plume_bounds, str):
                try:
                    plume_bounds = json.loads(plume_bounds)
                except ValueError:
                    plume_bounds = None
            properties.update({
                "plume_id": raw.get("plume_id"),
                "ipcc_sector": raw.get("ipcc_sector"),
                "place": raw.get("place"),
                "region": raw.get("region"),
                "instrument": raw.get("instrument"),
                "plume_bounds": plume_bounds,
                "wind_speed_m_s": raw.get("wind_speed_avg_auto"),
                "wind_direction_deg": raw.get("wind_direction_avg_auto"),
                "emission_kg_per_h": item["value"] if item["unit"] == "kg/h" else None,
            })
        elif source_code == "nasa_emit":
            observed = _geojson_geometry(raw.get("geometry"))
            if observed is not None:
                feature_geometry = observed
            props = raw.get("properties") if isinstance(raw.get("properties"), dict) else {}
            properties.update({
                "plume_id": props.get("Plume ID"),
                "granule": raw.get("granule"),
                "max_plume_concentration_ppm_m": props.get("Max Plume Concentration (ppm m)"),
                "emissions_rate_kg_per_h": props.get("Emissions Rate Estimate (kg/hr)"),
                "wind_speed_m_s": props.get("Wind Speed (m/s)"),
            })
        features.append({
            "type": "Feature",
            "id": f"{source_code}:{item['id']}",
            "geometry": feature_geometry,
            "properties": properties,
        })
    scored = sum(1 for feature in features if feature["properties"].get("model_percentile") is not None)
    return {
        "type": "FeatureCollection",
        "features": features,
        "metadata": {
            "layer": {k: layer[k] for k in ("code", "name", "source_code", "geometry_type", "unit", "limitations")},
            "matched": matched,
            "returned": len(features),
            "scored": scored,
            "limit": limit,
            "truncated": matched > limit,
            "period": [period_start, period_end],
            "aoi_bounds": aoi_bounds(geometry),
            "note": (
                "Real stored provider records only. Demonstration records are excluded. No synthetic points are added. "
                "Where a model score is present it is the latest stored Isolation Forest prediction for that observation; "
                "it is a statistical percentile, not a leak probability."
            ),
        },
    }


def _pngrb_features(state_filter: str | None, geometry: Any | None) -> dict:
    conn = connect()
    latest = scalar(conn, "SELECT MAX(period) FROM cgd_monthly")
    cgd_rows = rows(
        conn,
        """SELECT c.ga_id,c.png_achieved,c.cng_achieved,c.inchkm_achieved,ga.states_json
           FROM cgd_monthly c JOIN ga ON ga.ga_id=c.ga_id WHERE c.period=?""",
        (latest,),
    )
    pipeline_rows = rows(
        conn,
        "SELECT authorised_length_km,operating_length_km,states_json FROM pipeline",
    )
    conn.close()
    cgd: dict[str, dict] = {}
    for row in cgd_rows:
        try:
            states = json.loads(row["states_json"] or "[]")
        except ValueError:
            states = []
        for state in states:
            item = cgd.setdefault(state, {"ga_count": 0, "png": 0.0, "cng": 0.0, "inch_km": 0.0})
            item["ga_count"] += 1
            item["png"] += row["png_achieved"] or 0
            item["cng"] += row["cng_achieved"] or 0
            item["inch_km"] += row["inchkm_achieved"] or 0
    pipelines: dict[str, dict] = {}
    for row in pipeline_rows:
        try:
            states = json.loads(row["states_json"] or "[]")
        except ValueError:
            states = []
        for state in states:
            item = pipelines.setdefault(state, {"pipeline_count": 0, "authorised_km": 0.0, "operating_km": 0.0})
            item["pipeline_count"] += 1
            item["authorised_km"] += row["authorised_length_km"] or 0
            item["operating_km"] += row["operating_length_km"] or 0

    with GEO_PATH.open("r", encoding="utf-8") as fh:
        geo = json.load(fh)
    features = []
    for feature in geo["features"]:
        state = feature["properties"].get("state")
        if not state:
            continue
        if state_filter and state != state_filter:
            continue
        boundary = state_boundary(state)
        if geometry is not None and boundary is not None and not geometry.intersects(boundary):
            continue
        cgd_item = cgd.get(state, {})
        pipe_item = pipelines.get(state, {})
        features.append({
            "type": "Feature",
            "id": f"pngrb:{state}",
            "geometry": feature["geometry"],
            "properties": {
                "state": state,
                "layer": "pngrb_context",
                "period": latest,
                "ga_count": cgd_item.get("ga_count", 0),
                "png_achieved": round(cgd_item.get("png", 0), 3),
                "cng_achieved": round(cgd_item.get("cng", 0), 3),
                "inch_km_achieved": round(cgd_item.get("inch_km", 0), 3),
                "pipeline_count": pipe_item.get("pipeline_count", 0),
                "authorised_km_touching": round(pipe_item.get("authorised_km", 0), 1),
                "operating_km_touching": round(pipe_item.get("operating_km", 0), 1),
                "geometry_scope": "state boundary context",
                "is_demo": False,
            },
        })
    return {
        "type": "FeatureCollection",
        "features": features,
        "metadata": {
            "layer": {k: _BY_CODE["pngrb_context"][k] for k in ("code", "name", "geometry_type", "unit", "limitations")},
            "matched": len(features),
            "returned": len(features),
            "period": [latest, latest],
            "aoi_bounds": aoi_bounds(geometry),
            "note": "State-level PNGRB context only. GA polygons and pipeline routes are not stored and are not invented.",
        },
    }


OBSERVATION_SOURCES = ["satellite_methane", "carbon_mapper", "nasa_emit", "cams_context"]


def _spatial_filter(data: list[dict], geometry: Any | None) -> list[dict]:
    if geometry is None or not data:
        return data
    import numpy as np
    import shapely
    from shapely.geometry import box

    lats = np.array([item["lat"] for item in data], dtype=float)
    lons = np.array([item["lon"] for item in data], dtype=float)
    inside = shapely.intersects_xy(geometry, lons, lats)
    kept = []
    for item, matched in zip(data, inside):
        if not matched and item["source_code"] == "carbon_mapper" and item.get("raw_json"):
            try:
                raw = json.loads(item["raw_json"])
                bounds = raw.get("plume_bounds")
                if isinstance(bounds, str):
                    bounds = json.loads(bounds)
                if bounds and len(bounds) == 4:
                    matched = geometry.intersects(box(*[float(value) for value in bounds]))
            except (TypeError, ValueError, json.JSONDecodeError):
                matched = False
        if matched:
            kept.append(item)
    return kept


def _observations_in_area(period_start: str | None, period_end: str | None,
                          geometry: Any | None) -> list[dict]:
    placeholders = ",".join("?" for _ in OBSERVATION_SOURCES)
    where = [f"source_code IN ({placeholders})", "is_demo=0"]
    params: list[Any] = list(OBSERVATION_SOURCES)
    if period_start:
        where.append("period>=?")
        params.append(period_start[:7])
    if period_end:
        where.append("period<=?")
        params.append(period_end[:7])
    if geometry is not None:
        minx, miny, maxx, maxy = geometry.bounds
        where += ["lon>=?", "lon<=?", "lat>=?", "lat<=?"]
        params += [minx, maxx, miny, maxy]
    conn = connect()
    data = rows(
        conn,
        f"""SELECT source_code,period,observation_date,lat,lon,grid_cell,value,unit,raw_json
            FROM external_observation WHERE {' AND '.join(where)} ORDER BY period""",
        tuple(params),
    )
    conn.close()
    return _spatial_filter(data, geometry)


def compare_layers(
    period_start: str | None = None,
    period_end: str | None = None,
    aoi: str | None = None,
    state: str | None = None,
    lat: float | None = None,
    lon: float | None = None,
    radius_km: float | None = None,
) -> dict:
    """Summarise independent real evidence layers inside one spatial AOI."""
    geometry = resolve_area_geometry(state=state, lat=lat, lon=lon, aoi=aoi, radius_km=radius_km)
    source_codes = OBSERVATION_SOURCES
    data = _observations_in_area(period_start, period_end, geometry)
    out = []
    for code in source_codes:
        items = [item for item in data if item["source_code"] == code]
        values = [float(item["value"]) for item in items if item["value"] is not None]
        layer = next(definition for definition in LAYER_DEFS if definition["source_code"] == code)
        out.append({
            "code": layer["code"],
            "name": layer["name"],
            "source_code": code,
            "unit": layer["unit"],
            "count": len(items),
            "value_count": len(values),
            "cell_count": len({item["grid_cell"] for item in items if item["grid_cell"]}),
            "periods": sorted({item["period"] for item in items if item["period"]}),
            "min": round(min(values), 3) if values else None,
            "max": round(max(values), 3) if values else None,
            "mean": round(sum(values) / len(values), 3) if values else None,
            "limitations": layer["limitations"],
            "role": layer["category"],
        })
    return {
        "aoi_bounds": aoi_bounds(geometry),
        "period": [period_start, period_end],
        "layers": out,
        "note": (
            "Counts and value ranges are independent real records inside the AOI. "
            "Units, resolutions and physical meaning differ between layers; these figures are not "
            "a leak probability or a calibrated cross-sensor measurement."
        ),
    }


def layer_timeline(
    period_start: str | None = None,
    period_end: str | None = None,
    aoi: str | None = None,
    state: str | None = None,
    lat: float | None = None,
    lon: float | None = None,
    radius_km: float | None = None,
) -> dict:
    """Real per-month record counts for each observation layer inside an AOI."""
    geometry = resolve_area_geometry(state=state, lat=lat, lon=lon, aoi=aoi, radius_km=radius_km)
    data = _observations_in_area(period_start, period_end, geometry)
    months = sorted({item["period"] for item in data if item["period"]})
    by_layer = {code: {month: 0 for month in months} for code in OBSERVATION_SOURCES}
    for item in data:
        bucket = by_layer.get(item["source_code"])
        if bucket is not None and item["period"] in bucket:
            bucket[item["period"]] += 1
    series = []
    for definition in LAYER_DEFS:
        code = definition.get("source_code")
        if code not in by_layer:
            continue
        counts = by_layer[code]
        series.append({
            "code": definition["code"],
            "name": definition["name"],
            "short": definition.get("short", definition["name"]),
            "category": definition["category"],
            "unit": definition["unit"],
            "months": counts,
            "total": sum(counts.values()),
        })
    return {
        "months": months,
        "series": series,
        "aoi_bounds": aoi_bounds(geometry),
        "note": (
            "Counts are real non-demo records per month inside the selected AOI. "
            "A month with zero records may reflect provider revisit cadence, cloud screening "
            "or missing ingestion, not an absence of emissions."
        ),
    }


def _bbox_of(geometry) -> tuple[float, float, float, float] | None:
    xs, ys = [], []

    def walk(c):
        if isinstance(c, (list, tuple)) and c and isinstance(c[0], (int, float)):
            xs.append(c[0])
            ys.append(c[1])
        elif isinstance(c, (list, tuple)):
            for x in c:
                walk(x)
    g = geometry if isinstance(geometry, dict) else getattr(geometry, "__geo_interface__", None) or {}
    walk(g.get("coordinates") if isinstance(g, dict) else None)
    if not xs:
        return None
    return (min(xs), min(ys), max(xs), max(ys))


def layer_features(
    layer_code: str,
    period_start: str | None = None,
    period_end: str | None = None,
    aoi: str | None = None,
    state: str | None = None,
    lat: float | None = None,
    lon: float | None = None,
    radius_km: float | None = None,
    limit: int = 5000,
    source: str | None = None,
) -> dict:
    layer = _BY_CODE.get(layer_code)
    if not layer:
        raise ValueError("Unknown evidence layer.")
    if not layer.get("renderable"):
        raise ValueError(f"{layer['name']} is unavailable; no genuine dataset is integrated and no synthetic layer is provided.")
    if layer_code in ("land_cover", "thermal_infrared"):
        from .raster_layers import land_cover, thermal
        return land_cover() if layer_code == "land_cover" else thermal()
    if layer_code == "wind_fields":
        from .raster_layers import wind
        geometry = resolve_area_geometry(state=state, lat=lat, lon=lon, aoi=aoi, radius_km=radius_km) if (state or lat is not None or aoi) else None
        return wind(_bbox_of(geometry) if geometry else None)
    geometry = resolve_area_geometry(state=state, lat=lat, lon=lon, aoi=aoi, radius_km=radius_km)
    if layer_code == "pngrb_context":
        return _pngrb_features(state, geometry)
    if layer_code == "tropomi_reference_plumes":
        from .reference_detections import reference_layer_features
        if source and source not in ("sron_weekly", "cams_hotspot"):
            raise ValueError("source must be sron_weekly or cams_hotspot.")
        return reference_layer_features(period_start, period_end, geometry, source, max(1, min(limit, 20000)))
    return _observation_features(layer, period_start, period_end, geometry, max(1, min(limit, 20000)))
