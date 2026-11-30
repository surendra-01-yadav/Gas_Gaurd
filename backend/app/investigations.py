"""Investigation layer.

This module is additive: it never rewrites the PNGRB evidence tables. It adds
an investigation workflow, an evidence-source registry, a clearly separated
demonstration evidence pack, and PDF report generation.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from shapely.geometry import MultiPolygon, Point, Polygon, box, mapping, shape
from shapely.ops import unary_union
from shapely.validation import make_valid

from .db import connect, one, rows, scalar

ROOT = Path(__file__).resolve().parents[1]
GEO_PATH = ROOT / "data/geo/india_states.geojson"
REPORT_DIR = ROOT / "data/reports"
REPORT_DIR.mkdir(parents=True, exist_ok=True)

IST = timezone(timedelta(hours=5, minutes=30))
DEMO_END = datetime(2026, 8, 16, 10, 0, tzinfo=IST)

INFRA_TYPES = [
    {
        "code": "natural_gas",
        "name": "Natural Gas",
        "short": "Natural Gas Pipelines",
        "description": "Transmission pipelines and city gas distribution methane systems.",
        "gases": ["methane"],
        "primary_gas": "methane",
        "modules": ["satellite_methane", "gas_sensor", "pipeline_telemetry", "environmental"],
        "icon": "flame",
    },
    {
        "code": "lpg",
        "name": "LPG",
        "short": "LPG Facilities",
        "description": "Underground LPG storage, distribution pipelines and transfer facilities.",
        "gases": ["propane", "butane"],
        "primary_gas": "propane",
        "modules": ["gas_sensor", "environmental", "maintenance"],
        "icon": "cylinder",
    },
    {
        "code": "sewer",
        "name": "Sewer / Wastewater",
        "short": "Sewer / Wastewater",
        "description": "Sewer networks, manholes, wet wells and confined underground spaces.",
        "gases": ["hydrogen_sulphide", "methane", "carbon_monoxide", "oxygen"],
        "primary_gas": "hydrogen_sulphide",
        "modules": ["sewer_sensor", "gas_sensor", "environmental"],
        "icon": "wave",
    },
    {
        "code": "industrial",
        "name": "Industrial Gas",
        "short": "Industrial Gas Networks",
        "description": "Industrial gas pipelines, storage and transfer infrastructure.",
        "gases": ["ammonia", "hydrogen", "carbon_monoxide"],
        "primary_gas": "ammonia",
        "modules": ["gas_sensor", "pipeline_telemetry", "environmental"],
        "icon": "factory",
    },
    {
        "code": "biogas",
        "name": "Biogas",
        "short": "Biogas Systems",
        "description": "Biogas production, collection pipelines and storage systems.",
        "gases": ["methane", "carbon_dioxide"],
        "primary_gas": "methane",
        "modules": ["gas_sensor", "environmental"],
        "icon": "leaf",
    },
    {
        "code": "landfill",
        "name": "Landfill Gas",
        "short": "Landfill Gas Systems",
        "description": "Landfill gas collection networks and extraction systems.",
        "gases": ["methane", "carbon_dioxide"],
        "primary_gas": "methane",
        "modules": ["gas_sensor", "environmental", "soil_ground"],
        "icon": "mound",
    },
]

GAS_TYPES = {
    "methane": {"name": "Methane", "formula": "CH4", "unit": "%LEL", "note": "Flammable gas; sensor and satellite observations use different units."},
    "propane": {"name": "Propane", "formula": "C3H8", "unit": "ppm", "note": "Flammable LPG component."},
    "butane": {"name": "Butane", "formula": "C4H10", "unit": "ppm", "note": "Flammable LPG component."},
    "hydrogen_sulphide": {"name": "Hydrogen sulphide", "formula": "H2S", "unit": "ppm", "note": "Toxic sewer gas; threshold is gas-specific."},
    "carbon_monoxide": {"name": "Carbon monoxide", "formula": "CO", "unit": "ppm", "note": "Toxic combustion and sewer gas."},
    "oxygen": {"name": "Oxygen (depletion)", "formula": "O2", "unit": "%v/v", "note": "Oxygen deficiency indicator in confined spaces."},
    "hydrogen": {"name": "Hydrogen", "formula": "H2", "unit": "%LEL", "note": "Flammable industrial gas."},
    "ammonia": {"name": "Ammonia", "formula": "NH3", "unit": "ppm", "note": "Toxic industrial gas."},
    "carbon_dioxide": {"name": "Carbon dioxide", "formula": "CO2", "unit": "ppm", "note": "Asphyxiant and biogas/landfill component."},
}

EVIDENCE_REGISTRY = [
    {"code": "pngrb_cgd", "name": "PNGRB monthly CGD progress reports", "category": "Infrastructure records", "provider": "PNGRB", "coverage": "India · state and GA level", "time_coverage": "March 2024 – August 2026", "update_frequency": "Monthly", "availability": "available", "quality": "Official published totals; reconciliation gaps disclosed", "limitations": "No asset coordinates, city boundaries or underground route geometry.", "url": "https://pngrb.gov.in/data-bank/"},
    {"code": "pngrb_ngpl", "name": "PNGRB NGPL register", "category": "Infrastructure records", "provider": "PNGRB", "coverage": "India · register and state attribution", "time_coverage": "August 2026 MIS; as-on June 2026", "update_frequency": "Monthly", "availability": "available", "quality": "Published register; 175 km cross-document gap preserved", "limitations": "No pipeline route geometry or asset coordinates.", "url": "https://pngrb.gov.in/data-bank/"},
    {"code": "india_boundaries", "name": "geoBoundaries India ADM1", "category": "Geographic context", "provider": "geoBoundaries", "coverage": "India · state / union territory", "time_coverage": "Boundary snapshot", "update_frequency": "Static", "availability": "available", "quality": "Generalised for web display; CC BY 2.5 IN", "limitations": "Not a survey-accurate depiction of India's borders.", "url": "https://www.geoboundaries.org/"},
    {"code": "satellite_methane", "name": "Sentinel-5P TROPOMI methane", "category": "Hazard evidence", "provider": "Google Earth Engine (Copernicus S5P)", "coverage": "India · 0.25° monthly composite grid", "time_coverage": "January 2024 – December 2025", "update_frequency": "Monthly", "availability": "available", "quality": "Monthly median composites with per-cell uncertainty and aerosol fields; quality flags retained", "limitations": "Atmospheric column methane at satellite scale. Clouds, aerosol and non-pipeline methane sources affect interpretation. Cannot identify a specific buried pipeline leak.", "url": "https://developers.google.com/earth-engine/datasets/catalog/COPERNICUS_S5P_OFFL_L3_CH4"},
    {"code": "carbon_mapper", "name": "Carbon Mapper methane plumes", "category": "Hazard evidence", "provider": "Carbon Mapper", "coverage": "India · detected point plumes", "time_coverage": "Retrieved 2024–2025", "update_frequency": "Periodic", "availability": "available", "quality": "Published plume detections with instrument, ground sample distance and emission estimates where supplied", "limitations": "Sparse, targeted detections rather than continuous coverage. A plume is not pipeline ground truth and absence is not evidence of no leak.", "url": "https://data.carbonmapper.org/"},
    {"code": "cams_context", "name": "CAMS methane inversion context", "category": "Supporting evidence", "provider": "Copernicus Atmosphere Monitoring Service", "coverage": "India · model grid", "time_coverage": "Retrieved 2024–2025", "update_frequency": "Monthly", "availability": "limited", "quality": "Model first-guess fields; not independent observations", "limitations": "First-guess data are model input, not measured methane. They are context only and are never used as labels or as leak evidence.", "url": "https://ads.atmosphere.copernicus.eu/datasets/cams-global-greenhouse-gas-inversion"},
    {"code": "nasa_emit", "name": "NASA EMIT methane products", "category": "Hazard evidence", "provider": "NASA Earthdata", "coverage": "India · targeted 60 m plume complexes", "time_coverage": "January 2024 – December 2025", "update_frequency": "Targeted overpasses", "availability": "available", "quality": "EMIT L2B V002 plume complexes with max concentration, polygon, wind and emission-rate estimates where supplied", "limitations": "Targeted, sparse coverage rather than continuous monitoring. A plume is not pipeline ground truth and absence is not evidence of no leak. Not used as Sentinel-5P training data or labels.", "url": "https://earthdata.nasa.gov/"},
    {"code": "gas_sensor", "name": "Ground gas sensors", "category": "Hazard evidence", "provider": "Site operator (planned)", "coverage": "Not integrated", "time_coverage": "None in this build", "update_frequency": "Planned", "availability": "planned", "quality": "Not assessed", "limitations": "Requires calibrated, location-specific sensor feeds. No real feeds are present.", "url": None},
    {"code": "pipeline_telemetry", "name": "Pipeline pressure and flow telemetry", "category": "Hazard evidence", "provider": "Pipeline operator (planned)", "coverage": "Not integrated", "time_coverage": "None in this build", "update_frequency": "Planned", "availability": "planned", "quality": "Not assessed", "limitations": "Pressure or flow imbalance alone does not prove leakage. No real telemetry is present.", "url": None},
    {"code": "sewer_sensor", "name": "Sewer and confined-space sensors", "category": "Hazard evidence", "provider": "Municipal operator (planned)", "coverage": "Not integrated", "time_coverage": "None in this build", "update_frequency": "Planned", "availability": "planned", "quality": "Not assessed", "limitations": "Requires manhole-level gas and oxygen readings. No real feeds are present.", "url": None},
    {"code": "environmental", "name": "Environmental and wind context", "category": "Supporting evidence", "provider": "IMD / open weather (planned)", "coverage": "Not integrated", "time_coverage": "None in this build", "update_frequency": "Planned", "availability": "planned", "quality": "Not assessed", "limitations": "Supporting context only; weather does not prove an underground leak.", "url": None},
    {"code": "weather", "name": "Weather observations", "category": "Supporting evidence", "provider": "Open weather provider (planned)", "coverage": "Not integrated", "time_coverage": "None in this build", "update_frequency": "Planned", "availability": "planned", "quality": "Not assessed", "limitations": "Wind can move atmospheric plumes; it cannot confirm an underground source.", "url": None},
    {"code": "soil_ground", "name": "Soil-gas and ground monitoring", "category": "Supporting evidence", "provider": "Site survey (planned)", "coverage": "Not integrated", "time_coverage": "None in this build", "update_frequency": "Planned", "availability": "planned", "quality": "Not assessed", "limitations": "No soil-gas observations are present in this build.", "url": None},
    {"code": "maintenance", "name": "Maintenance and inspection records", "category": "Supporting evidence", "provider": "Asset operator (planned)", "coverage": "Not integrated", "time_coverage": "None in this build", "update_frequency": "Planned", "availability": "planned", "quality": "Not assessed", "limitations": "No maintenance records are present in this build.", "url": None},
    {"code": "acoustic", "name": "Acoustic / vibration observations", "category": "Hazard evidence", "provider": "Field survey (planned)", "coverage": "Not integrated", "time_coverage": "None in this build", "update_frequency": "Planned", "availability": "planned", "quality": "Not assessed", "limitations": "No acoustic observations are present in this build.", "url": None},
]

DEMO_PROFILES: dict[str, list[dict[str, Any]]] = {
    "natural_gas": [
        {"source": "satellite_methane", "gas": "methane", "label": "Satellite methane enhancement", "value": 48.7, "baseline": 12.3, "unit": "ppb", "threshold": 40.0, "method": "Satellite enhancement compared with a 30-day background", "quality": "Synthetic demonstration · coarse spatial resolution", "limitations": "Atmospheric methane can originate from wetlands, agriculture and other sources. A satellite enhancement cannot identify a specific buried pipeline."},
        {"source": "gas_sensor", "gas": "methane", "label": "Ground methane concentration", "value": 2.4, "baseline": 0.3, "unit": "%LEL", "threshold": 1.0, "method": "Gas-specific sensor threshold comparison", "quality": "Synthetic demonstration · calibrated sensor assumed", "limitations": "A sensor reading is local to the sensor; it does not establish the source or extent of a leak."},
        {"source": "pipeline_telemetry", "gas": "methane", "label": "Inlet / outlet flow imbalance", "value": 3.8, "baseline": 0.2, "unit": "%", "threshold": 2.0, "method": "Flow-balance check across the investigation window", "quality": "Synthetic demonstration · complete telemetry assumed", "limitations": "Flow imbalance can reflect metering error, line-pack changes or operational transfers. It does not prove leakage."},
        {"source": "environmental", "gas": "methane", "label": "Wind speed (supporting context)", "value": 8.4, "baseline": 6.0, "unit": "km/h", "threshold": None, "method": "Environmental context", "quality": "Synthetic demonstration", "limitations": "Supporting context only.", "supporting": True},
    ],
    "lpg": [
        {"source": "gas_sensor", "gas": "propane", "label": "Propane concentration", "value": 820.0, "baseline": 40.0, "unit": "ppm", "threshold": 500.0, "method": "Gas-specific sensor threshold comparison", "quality": "Synthetic demonstration · calibrated sensor assumed", "limitations": "A local reading does not establish the source."},
        {"source": "gas_sensor", "gas": "butane", "label": "Butane concentration", "value": 210.0, "baseline": 20.0, "unit": "ppm", "threshold": 500.0, "method": "Gas-specific sensor threshold comparison", "quality": "Synthetic demonstration · calibrated sensor assumed", "limitations": "Below the demonstration threshold but above the synthetic baseline."},
        {"source": "environmental", "gas": "propane", "label": "Wind direction and speed (supporting)", "value": 7.2, "baseline": 5.0, "unit": "km/h", "threshold": None, "method": "Environmental context", "quality": "Synthetic demonstration", "limitations": "Supporting context only.", "supporting": True},
    ],
    "sewer": [
        {"source": "sewer_sensor", "gas": "hydrogen_sulphide", "label": "Hydrogen sulphide concentration", "value": 18.0, "baseline": 2.0, "unit": "ppm", "threshold": 5.0, "method": "Confined-space gas threshold comparison", "quality": "Synthetic demonstration · manhole sensor assumed", "limitations": "Confined-space readings change quickly. Entry requires certified detectors and site procedures."},
        {"source": "sewer_sensor", "gas": "methane", "label": "Methane concentration", "value": 1.2, "baseline": 0.1, "unit": "%LEL", "threshold": 1.0, "method": "Confined-space gas threshold comparison", "quality": "Synthetic demonstration · manhole sensor assumed", "limitations": "Methane can accumulate from upstream sources; this reading alone does not locate the source."},
        {"source": "sewer_sensor", "gas": "carbon_monoxide", "label": "Carbon monoxide concentration", "value": 12.0, "baseline": 2.0, "unit": "ppm", "threshold": 25.0, "method": "Confined-space gas threshold comparison", "quality": "Synthetic demonstration · manhole sensor assumed", "limitations": "Below the demonstration threshold but above the synthetic baseline."},
        {"source": "sewer_sensor", "gas": "oxygen", "label": "Oxygen concentration (supporting)", "value": 19.8, "baseline": 20.9, "unit": "%v/v", "threshold": 19.5, "method": "Confined-space oxygen check", "quality": "Synthetic demonstration", "limitations": "Supporting context only.", "supporting": True},
    ],
    "industrial": [
        {"source": "gas_sensor", "gas": "ammonia", "label": "Ammonia concentration", "value": 38.0, "baseline": 3.0, "unit": "ppm", "threshold": 25.0, "method": "Gas-specific sensor threshold comparison", "quality": "Synthetic demonstration · calibrated sensor assumed", "limitations": "A local reading does not establish the source."},
        {"source": "gas_sensor", "gas": "hydrogen", "label": "Hydrogen concentration", "value": 1.4, "baseline": 0.1, "unit": "%LEL", "threshold": 1.0, "method": "Gas-specific sensor threshold comparison", "quality": "Synthetic demonstration · calibrated sensor assumed", "limitations": "A local reading does not establish the source."},
        {"source": "gas_sensor", "gas": "carbon_monoxide", "label": "Carbon monoxide concentration", "value": 8.0, "baseline": 1.0, "unit": "ppm", "threshold": 25.0, "method": "Gas-specific sensor threshold comparison", "quality": "Synthetic demonstration · calibrated sensor assumed", "limitations": "Below the demonstration threshold but above the synthetic baseline."},
    ],
    "biogas": [
        {"source": "gas_sensor", "gas": "methane", "label": "Methane concentration", "value": 2.1, "baseline": 0.2, "unit": "%LEL", "threshold": 1.0, "method": "Gas-specific sensor threshold comparison", "quality": "Synthetic demonstration · calibrated sensor assumed", "limitations": "Biogas systems have routine methane sources; a reading does not establish a leak."},
        {"source": "gas_sensor", "gas": "carbon_dioxide", "label": "Carbon dioxide concentration", "value": 6200.0, "baseline": 600.0, "unit": "ppm", "threshold": 5000.0, "method": "Gas-specific sensor threshold comparison", "quality": "Synthetic demonstration · calibrated sensor assumed", "limitations": "CO2 is a normal biogas component; it is not by itself evidence of a leak."},
        {"source": "environmental", "gas": "methane", "label": "Wind speed (supporting context)", "value": 6.1, "baseline": 5.0, "unit": "km/h", "threshold": None, "method": "Environmental context", "quality": "Synthetic demonstration", "limitations": "Supporting context only.", "supporting": True},
    ],
    "landfill": [
        {"source": "gas_sensor", "gas": "methane", "label": "Methane concentration", "value": 3.4, "baseline": 0.3, "unit": "%LEL", "threshold": 1.0, "method": "Gas-specific sensor threshold comparison", "quality": "Synthetic demonstration · calibrated sensor assumed", "limitations": "Landfill gas is expected; a reading does not establish a collection-system failure."},
        {"source": "gas_sensor", "gas": "carbon_dioxide", "label": "Carbon dioxide concentration", "value": 5400.0, "baseline": 500.0, "unit": "ppm", "threshold": 5000.0, "method": "Gas-specific sensor threshold comparison", "quality": "Synthetic demonstration · calibrated sensor assumed", "limitations": "CO2 is a normal landfill gas component; it is not by itself evidence of a leak."},
        {"source": "soil_ground", "gas": "methane", "label": "Soil-gas probe (supporting)", "value": 2.9, "baseline": 0.2, "unit": "%LEL", "threshold": None, "method": "Soil-gas context", "quality": "Synthetic demonstration", "limitations": "Supporting context only.", "supporting": True},
    ],
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS infrastructure_type (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    gases_json TEXT NOT NULL,
    modules_json TEXT NOT NULL,
    icon TEXT
);
CREATE TABLE IF NOT EXISTS gas_type (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    formula TEXT,
    unit TEXT,
    note TEXT
);
CREATE TABLE IF NOT EXISTS evidence_source (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    provider TEXT NOT NULL,
    coverage TEXT,
    time_coverage TEXT,
    update_frequency TEXT,
    availability TEXT NOT NULL,
    quality TEXT,
    limitations TEXT,
    url TEXT
);
CREATE TABLE IF NOT EXISTS investigation (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    status TEXT NOT NULL,
    infrastructure_code TEXT NOT NULL,
    infrastructure_name TEXT NOT NULL,
    gas_code TEXT,
    gas_name TEXT,
    state TEXT,
    ga_id TEXT,
    ga_name TEXT,
    location_label TEXT NOT NULL,
    location_kind TEXT NOT NULL,
    lat REAL,
    lon REAL,
    aoi_type TEXT,
    aoi_geojson TEXT,
    aoi_radius_km REAL,
    evidence_mode TEXT NOT NULL,
    availability_json TEXT NOT NULL,
    context_json TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    note TEXT
);
CREATE TABLE IF NOT EXISTS evidence_observation (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    investigation_id TEXT NOT NULL REFERENCES investigation(id) ON DELETE CASCADE,
    source_code TEXT NOT NULL,
    source_name TEXT NOT NULL,
    gas_code TEXT,
    gas_name TEXT,
    label TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    value REAL NOT NULL,
    baseline REAL,
    threshold REAL,
    unit TEXT,
    data_quality TEXT NOT NULL,
    is_demo INTEGER NOT NULL DEFAULT 0,
    series_json TEXT,
    lat REAL,
    lon REAL
);
CREATE TABLE IF NOT EXISTS anomaly_finding (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    investigation_id TEXT NOT NULL REFERENCES investigation(id) ON DELETE CASCADE,
    finding_ref TEXT NOT NULL,
    infrastructure_code TEXT NOT NULL,
    infrastructure_name TEXT NOT NULL,
    gas_code TEXT,
    gas_name TEXT,
    state TEXT,
    ga_id TEXT,
    location_label TEXT,
    lat REAL,
    lon REAL,
    observed_at TEXT,
    detection_method TEXT NOT NULL,
    source_code TEXT NOT NULL,
    source_name TEXT NOT NULL,
    observed_value REAL,
    baseline_value REAL,
    threshold_value REAL,
    unit TEXT,
    data_quality TEXT NOT NULL,
    confidence_level TEXT NOT NULL,
    confidence_basis TEXT NOT NULL,
    risk_level TEXT NOT NULL,
    risk_basis TEXT NOT NULL,
    limitations TEXT NOT NULL,
    evidence_json TEXT NOT NULL,
    is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS generated_report (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    investigation_id TEXT NOT NULL UNIQUE REFERENCES investigation(id) ON DELETE CASCADE,
    report_ref TEXT NOT NULL,
    generated_at TEXT NOT NULL,
    filename TEXT NOT NULL,
    size_bytes INTEGER,
    is_demo INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_investigation_created ON investigation(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_finding_investigation ON anomaly_finding(investigation_id);
CREATE INDEX IF NOT EXISTS idx_observation_investigation ON evidence_observation(investigation_id);
"""


def init_investigation_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    existing = {r["name"] for r in rows(conn, "PRAGMA table_info(evidence_observation)")}
    for column in ("score REAL", "percentile REAL", "band TEXT"):
        name = column.split()[0]
        if name not in existing:
            conn.execute(f"ALTER TABLE evidence_observation ADD COLUMN {column}")
    investigation_columns = {r["name"] for r in rows(conn, "PRAGMA table_info(investigation)")}
    for column in ("aoi_type TEXT", "aoi_geojson TEXT", "aoi_radius_km REAL"):
        name = column.split()[0]
        if name not in investigation_columns:
            conn.execute(f"ALTER TABLE investigation ADD COLUMN {column}")
    for item in INFRA_TYPES:
        conn.execute(
            """INSERT INTO infrastructure_type (code,name,description,gases_json,modules_json,icon)
               VALUES (?,?,?,?,?,?)
               ON CONFLICT(code) DO UPDATE SET
                 name=excluded.name, description=excluded.description,
                 gases_json=excluded.gases_json, modules_json=excluded.modules_json, icon=excluded.icon""",
            (item["code"], item["name"], item["description"], json.dumps(item["gases"]), json.dumps(item["modules"]), item["icon"]),
        )
    for code, gas in GAS_TYPES.items():
        conn.execute(
            """INSERT INTO gas_type (code,name,formula,unit,note) VALUES (?,?,?,?,?)
               ON CONFLICT(code) DO UPDATE SET name=excluded.name, formula=excluded.formula,
                 unit=excluded.unit, note=excluded.note""",
            (code, gas["name"], gas["formula"], gas["unit"], gas["note"]),
        )
    for src in EVIDENCE_REGISTRY:
        conn.execute(
            """INSERT INTO evidence_source (code,name,category,provider,coverage,time_coverage,
                 update_frequency,availability,quality,limitations,url)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(code) DO UPDATE SET name=excluded.name, category=excluded.category,
                 provider=excluded.provider, coverage=excluded.coverage, time_coverage=excluded.time_coverage,
                 update_frequency=excluded.update_frequency, availability=excluded.availability,
                 quality=excluded.quality, limitations=excluded.limitations, url=excluded.url""",
            (src["code"], src["name"], src["category"], src["provider"], src.get("coverage"), src.get("time_coverage"),
             src.get("update_frequency"), src["availability"], src.get("quality"), src.get("limitations"), src.get("url")),
        )
    conn.commit()
    conn.close()


def _decode(value: str | None, fallback: Any) -> Any:
    if not value:
        return fallback
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return fallback


def infra(code: str) -> dict | None:
    return next((i for i in INFRA_TYPES if i["code"] == code), None)


def gas(code: str) -> dict | None:
    g = GAS_TYPES.get(code)
    return {"code": code, **g} if g else None


def gas_options(infra_code: str) -> list[dict]:
    item = infra(infra_code)
    return [gas(g) for g in item["gases"]] if item else []


def _geo_features():
    with GEO_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)["features"]


_GEO_CACHE: list | None = None


def _geo():
    global _GEO_CACHE
    if _GEO_CACHE is None:
        _GEO_CACHE = _geo_features()
    return _GEO_CACHE


_STATE_GEOMETRY_CACHE: dict[str, Any] = {}
INDIA_BBOX = (68.0, 6.0, 98.0, 38.0)


def _polygonal_only(geometry: Any) -> Any:
    """Keep only polygonal parts after repair; reject points and lines."""
    if geometry.geom_type in {"Polygon", "MultiPolygon"}:
        return geometry
    polygons = []
    for part in getattr(geometry, "geoms", []):
        if part.geom_type == "Polygon":
            polygons.append(part)
        elif part.geom_type == "MultiPolygon":
            polygons.extend(part.geoms)
    if not polygons:
        raise ValueError("AOI geometry must contain at least one polygon.")
    return MultiPolygon(polygons) if len(polygons) > 1 else polygons[0]


def state_boundary(state: str) -> Any | None:
    if state in _STATE_GEOMETRY_CACHE:
        return _STATE_GEOMETRY_CACHE[state]
    feature = next((f for f in _geo() if f["properties"].get("state") == state), None)
    if not feature:
        return None
    geometry = shape(feature["geometry"])
    if not geometry.is_valid:
        geometry = make_valid(geometry)
    geometry = _polygonal_only(geometry)
    _STATE_GEOMETRY_CACHE[state] = geometry
    return geometry


def parse_aoi_geometry(value: Any) -> Any | None:
    """Parse a GeoJSON polygon, feature or feature collection into a valid polygon."""
    if value is None or value == "":
        return None
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError as exc:
            raise ValueError("AOI must be valid GeoJSON.") from exc
    if not isinstance(value, dict):
        raise ValueError("AOI must be a GeoJSON geometry, feature or feature collection.")
    kind = value.get("type")
    if kind == "FeatureCollection":
        parts = [parse_aoi_geometry(feature) for feature in value.get("features", [])]
        parts = [part for part in parts if part is not None]
        if not parts:
            raise ValueError("AOI feature collection is empty.")
        geometry = unary_union(parts)
    elif kind == "Feature":
        geometry = parse_aoi_geometry(value.get("geometry"))
    elif kind in {"Polygon", "MultiPolygon"}:
        try:
            geometry = shape(value)
        except Exception as exc:  # noqa: BLE001
            raise ValueError("AOI must be a valid GeoJSON Polygon or MultiPolygon.") from exc
    else:
        raise ValueError("AOI must be a GeoJSON Polygon or MultiPolygon.")
    if geometry is None or geometry.is_empty:
        raise ValueError("AOI geometry is empty.")
    if not geometry.is_valid:
        geometry = make_valid(geometry)
    geometry = _polygonal_only(geometry)
    if not geometry.intersects(box(*INDIA_BBOX)):
        raise ValueError("AOI must overlap the India evidence domain (68E-98E, 6N-38N).")
    if geometry.area <= 0:
        raise ValueError("AOI geometry has no measurable area.")
    return geometry


def circle_geometry(lat: float, lon: float, radius_km: float, steps: int = 72) -> Any:
    """Build a geodesic circle as a polygon using great-circle destinations."""
    if radius_km <= 0 or radius_km > 1000:
        raise ValueError("AOI radius must be between 0 and 1000 km.")
    earth_radius = 6371.0088
    lat1, lon1 = math.radians(lat), math.radians(lon)
    angular = radius_km / earth_radius
    coordinates = []
    for step in range(steps):
        bearing = math.radians(step * 360.0 / steps)
        lat2 = math.asin(
            math.sin(lat1) * math.cos(angular)
            + math.cos(lat1) * math.sin(angular) * math.cos(bearing)
        )
        lon2 = lon1 + math.atan2(
            math.sin(bearing) * math.sin(angular) * math.cos(lat1),
            math.cos(angular) - math.sin(lat1) * math.sin(lat2),
        )
        coordinates.append((math.degrees(lon2), math.degrees(lat2)))
    coordinates.append(coordinates[0])
    return Polygon(coordinates)


def resolve_area_geometry(
    *,
    state: str | None = None,
    lat: float | None = None,
    lon: float | None = None,
    aoi: Any | None = None,
    aoi_type: str | None = None,
    radius_km: float | None = None,
) -> Any | None:
    """Resolve an AOI to a polygon without inventing any administrative geometry."""
    custom = parse_aoi_geometry(aoi)
    if custom is not None:
        return custom
    if lat is not None and lon is not None:
        if radius_km is not None:
            radius = float(radius_km)
        else:
            radius = 60.0
        return circle_geometry(float(lat), float(lon), radius)
    if aoi_type == "circle" and lat is not None and lon is not None:
        return circle_geometry(float(lat), float(lon), float(radius_km or 60.0))
    if state:
        return state_boundary(state)
    return None


def aoi_bounds(geometry: Any | None) -> list[float] | None:
    return [round(value, 5) for value in geometry.bounds] if geometry is not None else None


def state_centroid(state: str | None) -> tuple[float | None, float | None]:
    if not state:
        return None, None
    for feature in _geo():
        if feature["properties"].get("state") == state:
            centroid = shape(feature["geometry"]).representative_point()
            return round(centroid.y, 6), round(centroid.x, 6)
    return None, None


def state_for_point(lat: float, lon: float) -> str | None:
    point = Point(lon, lat)
    for feature in _geo():
        geom = shape(feature["geometry"])
        if geom.contains(point) or geom.touches(point):
            return feature["properties"].get("state")
    return None


def validate_point(lat: float | None, lon: float | None) -> tuple[float, float]:
    if lat is None or lon is None:
        raise ValueError("Latitude and longitude are required for a map point.")
    if not (6.0 <= lat <= 38.0 and 68.0 <= lon <= 98.0):
        raise ValueError("The selected point must be within India's geographic bounds (lat 6–38, lon 68–98).")
    return round(float(lat), 6), round(float(lon), 6)


def locations_payload(state: str | None = None) -> dict:
    conn = connect()
    states = rows(conn, "SELECT primary_state AS state, COUNT(*) AS ga_count FROM ga WHERE primary_state IS NOT NULL GROUP BY primary_state")
    by_state = {r["state"]: r["ga_count"] for r in states}
    pipeline_counts = {}
    for row in rows(conn, "SELECT states_json FROM pipeline"):
        for s in _decode(row["states_json"], []):
            pipeline_counts[s] = pipeline_counts.get(s, 0) + 1
    state_list = []
    for s in sorted(set(by_state) | set(pipeline_counts)):
        lat, lon = state_centroid(s)
        state_list.append({
            "name": s,
            "ga_count": by_state.get(s, 0),
            "pipeline_count": pipeline_counts.get(s, 0),
            "lat": lat,
            "lon": lon,
        })
    gas_rows = []
    if state:
        gas_rows = rows(
            conn,
            """SELECT ga_id, name, entity, primary_state, states_json
               FROM ga WHERE states_json LIKE ? ORDER BY name""",
            (f'%"{state}"%',),
        )
    conn.close()
    for g in gas_rows:
        g["states"] = _decode(g.pop("states_json"), [])
    return {
        "states": state_list,
        "gas": gas_rows,
        "selection_modes": [
            {"kind": "verified_state", "label": "State / UT", "description": "Verified PNGRB state totals. No asset coordinates."},
            {"kind": "verified_ga", "label": "Geographical area", "description": "Verified PNGRB GA record. No GA boundary or asset coordinates."},
            {"kind": "free_point", "label": "Map point", "description": "User-selected latitude/longitude. Not a verified asset location."},
        ],
        "note": "Verified state boundaries and GA names come from PNGRB/geoBoundaries. No city boundaries, GA polygons or underground assets are invented.",
    }


def _context(conn, state: str | None, ga_id: str | None) -> dict:
    context: dict[str, Any] = {"state": state, "ga": None, "state_cgd": None, "state_ngpl": None}
    period = scalar(conn, "SELECT MAX(period) FROM cgd_monthly")
    if state:
        context["state_cgd"] = one(
            conn,
            """SELECT COUNT(*) AS ga_count, SUM(c.png_achieved) AS png, SUM(c.cng_achieved) AS cng,
                      SUM(c.inchkm_achieved) AS inch_km
               FROM cgd_monthly c JOIN ga ON ga.ga_id=c.ga_id
               WHERE c.period=? AND ga.states_json LIKE ?""",
            (period, f'%"{state}"%'),
        )
        pipeline_rows = rows(conn, "SELECT authorised_length_km, operating_length_km, states_json FROM pipeline")
        touching = [p for p in pipeline_rows if state in _decode(p["states_json"], [])]
        context["state_ngpl"] = {
            "pipeline_count": len(touching),
            "authorised_km_touching": round(sum((p["authorised_length_km"] or 0) for p in touching), 1),
            "operating_km_touching": round(sum((p["operating_length_km"] or 0) for p in touching), 1),
            "note": "Pipeline lengths are not apportioned between states; no route geometry is stored.",
        }
    if ga_id:
        ga = one(conn, "SELECT ga_id,name,entity,states_json,primary_state,authorised_on FROM ga WHERE ga_id=?", (ga_id,))
        if ga:
            ga["states"] = _decode(ga.pop("states_json"), [])
            latest = one(
                conn,
                """SELECT period,png_achieved,cng_achieved,inchkm_achieved
                   FROM cgd_monthly WHERE ga_id=? ORDER BY period DESC LIMIT 1""",
                (ga_id,),
            )
            ga["latest"] = latest
            context["ga"] = ga
    context["period"] = period
    context["note"] = "PNGRB CGD and NGPL records are infrastructure context only. They are not hazard evidence and do not locate a leak."
    return context


def _risk(value: float, threshold: float) -> tuple[str, str]:
    ratio = value / threshold if threshold else 0.0
    if ratio >= 2.5:
        level, word = "Critical", "far above"
    elif ratio >= 1.5:
        level, word = "High", "well above"
    elif ratio >= 1.0:
        level, word = "Moderate", "above"
    else:
        level, word = "Low", "below"
    return level, f"{value:g} vs {threshold:g} demonstration threshold ({ratio:.2f}×; {word}). This is a demonstration value, not a certified safety limit."


def _risk_counts(findings: list[dict]) -> dict:
    counts = {"Low": 0, "Moderate": 0, "High": 0, "Critical": 0}
    for f in findings:
        counts[f["risk_level"]] = counts.get(f["risk_level"], 0) + 1
    return counts


def _max_risk(findings: list[dict]) -> str | None:
    order = ["Low", "Moderate", "High", "Critical"]
    present = [f["risk_level"] for f in findings if f["risk_level"] in order]
    return max(present, key=order.index) if present else None


def _demo_series(value: float, baseline: float) -> list[dict]:
    shape = [0.12, 0.18, 0.3, 0.45, 1.0, 0.68, 0.52]
    out = []
    for i, frac in enumerate(shape):
        day = DEMO_END.date() - timedelta(days=6 - i)
        out.append({"date": day.isoformat(), "value": round(baseline + (value - baseline) * frac, 2)})
    return out


def _demo_marker(lat: float, lon: float, index: int) -> tuple[float, float]:
    # Synthetic display offsets only. These are not asset coordinates.
    angle = (index * 2.399963)
    radius = 0.012 + index * 0.004
    return round(lat + math.cos(angle) * radius, 6), round(lon + math.sin(angle) * radius, 6)


def _area_source_counts(source_codes: list[str], geometry: Any | None, period_start: str,
                        period_end: str) -> dict[str, int]:
    """Count stored real observations by source inside a real AOI polygon."""
    counts = {code: 0 for code in source_codes}
    if not source_codes or geometry is None:
        return counts
    import numpy as np
    import shapely

    minx, miny, maxx, maxy = geometry.bounds
    marks = ",".join("?" for _ in source_codes)
    conn = connect()
    data = rows(
        conn,
        f"""SELECT source_code, lat, lon, raw_json FROM external_observation
            WHERE source_code IN ({marks}) AND is_demo=0
              AND period>=? AND period<=?
              AND lon>=? AND lon<=? AND lat>=? AND lat<=?""",
        tuple(source_codes) + (period_start[:7], period_end[:7], minx, maxx, miny, maxy),
    )
    conn.close()
    if not data:
        return counts
    lats = np.array([item["lat"] for item in data], dtype=float)
    lons = np.array([item["lon"] for item in data], dtype=float)
    inside = shapely.intersects_xy(geometry, lons, lats)
    for item, matched in zip(data, inside):
        # A Carbon Mapper plume footprint can overlap the AOI even when its
        # centroid lies outside it. Use the stored plume bounds, not a
        # synthetic polygon.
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
            counts[item["source_code"]] = counts.get(item["source_code"], 0) + 1
    return counts


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    radius = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = math.sin(dlat / 2) ** 2 + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    return 2 * radius * math.asin(math.sqrt(a))


def availability_payload(
    infrastructure_code: str,
    state: str | None,
    ga_id: str | None,
    lat: float | None,
    lon: float | None,
    mode: str,
    gas_code: str | None = None,
    period_start: str = "2024-01-01",
    period_end: str = "2025-12-31",
    aoi: Any | None = None,
    aoi_type: str | None = None,
    radius_km: float | None = None,
    geometry: Any | None = None,
) -> dict:
    item = infra(infrastructure_code)
    if not item:
        raise ValueError("Unknown infrastructure type.")
    mode = "demo" if mode == "demo" else "real"
    gas_code = gas_code or item["primary_gas"]
    if lat is not None or lon is not None:
        lat, lon = validate_point(lat, lon)
        state = state_for_point(lat, lon) or state
    if geometry is None:
        geometry = resolve_area_geometry(
            state=state, lat=lat, lon=lon, aoi=aoi, aoi_type=aoi_type, radius_km=radius_km
        )
    if geometry is not None and not state:
        centroid = geometry.centroid
        state = state_for_point(centroid.y, centroid.x) or state
    if aoi_type is None:
        if aoi is not None:
            aoi_type = "polygon"
        elif lat is not None and lon is not None:
            aoi_type = "point"
        elif ga_id:
            aoi_type = "ga"
        elif state:
            aoi_type = "state"
    demo_sources = {spec["source"] for spec in DEMO_PROFILES.get(infrastructure_code, [])}
    methane_relevant = gas_code == "methane" and infrastructure_code in {"natural_gas", "sewer", "biogas", "landfill"}
    counts = {} if mode == "demo" else _area_source_counts(
        ["satellite_methane", "carbon_mapper", "cams_context", "nasa_emit"], geometry,
        period_start, period_end
    )
    model_row = None
    if mode == "real":
        conn = connect()
        model_row = one(conn, "SELECT name,version,algorithm FROM model_registry WHERE pipeline='satellite_methane' AND active=1 ORDER BY created_at DESC LIMIT 1")
        conn.close()
    sources = []
    for src in EVIDENCE_REGISTRY:
        code = src["code"]
        status = "unavailable"
        note = ""
        is_hazard = src["category"] == "Hazard evidence"
        if mode == "demo":
            if code in demo_sources:
                status = "demonstration"
                note = "Synthetic demonstration observation generated for this scenario. Not a real measurement."
            elif code in {"pngrb_cgd", "pngrb_ngpl", "india_boundaries"} and infrastructure_code == "natural_gas":
                status = "limited"
                note = "PNGRB context only; no point-level hazard evidence."
            elif code == "gas_sensor" and infrastructure_code in {"lpg", "industrial", "biogas", "landfill"}:
                status = "demonstration"
                note = "Synthetic demonstration observation generated for this scenario."
            else:
                status = "unavailable"
                note = "Not part of this demonstration scenario."
        else:
            count = counts.get(code, 0)
            if code == "satellite_methane":
                if methane_relevant and count:
                    status = "available"
                    note = f"{count:,} monthly Sentinel-5P grid observations in this area and period. Atmospheric evidence only; not a leak measurement."
                elif methane_relevant:
                    status = "unavailable"
                    note = "No Sentinel-5P observations overlap this area and period."
                else:
                    status = "unavailable"
                    note = f"Sentinel-5P methane is not applicable to {GAS_TYPES.get(gas_code, {}).get('name', gas_code)}."
            elif code == "carbon_mapper":
                if methane_relevant and count:
                    status = "available"
                    note = f"{count:,} Carbon Mapper plume detection(s) in this area and period. Sparse targeted coverage; a plume is not pipeline ground truth."
                elif methane_relevant:
                    status = "limited"
                    note = "No Carbon Mapper plume detections in this area and period. Sparse coverage means absence is not evidence of no leak."
                else:
                    status = "unavailable"
                    note = "Carbon Mapper methane plumes are not applicable to this gas."
            elif code == "cams_context":
                if methane_relevant:
                    status = "limited"
                    note = f"{count:,} CAMS grid values available as model context. First-guess fields are not observations, labels or leak evidence." if count else "CAMS context is configured but no grid values overlap this selection."
                else:
                    status = "unavailable"
                    note = "CAMS methane inversion context is not applicable to this gas."
            elif code == "nasa_emit":
                if methane_relevant and count:
                    status = "available"
                    note = f"{count:,} NASA EMIT plume complex(es) in this area and period. Targeted 60 m atmospheric detections; a plume is not pipeline ground truth."
                elif methane_relevant:
                    status = "limited"
                    note = "No EMIT plume complexes in this area and period. EMIT coverage is targeted and sparse; absence is not evidence of no leak."
                else:
                    status = "unavailable"
                    note = "EMIT methane plume complexes are not applicable to this gas."
            elif code == "pngrb_cgd" and infrastructure_code == "natural_gas" and state:
                status, note = "available", "State/GA totals are available as infrastructure context, not hazard evidence."
            elif code == "pngrb_ngpl" and infrastructure_code == "natural_gas" and state:
                status, note = "limited", "State attribution only; no pipeline route geometry."
            elif code == "india_boundaries" and (state or (lat is not None and lon is not None)):
                status, note = "available", "Administrative context only."
            elif code in {"pngrb_cgd", "pngrb_ngpl"}:
                status, note = "unavailable", "No verified natural-gas infrastructure record for this selection."
            elif src["availability"] == "planned":
                status, note = "planned", "Integration is planned; no observations are present in this build."
            else:
                status, note = "unavailable", "No real observations are present in this build."
        sources.append({
            **src,
            "status": status,
            "note": note,
            "is_hazard_evidence": is_hazard,
            "record_count": counts.get(code, 0),
        })
    hazard_statuses = {s["status"] for s in sources if s["is_hazard_evidence"]}
    hazard_available = bool(hazard_statuses & {"available", "limited", "demonstration"})
    summary = {
        "available": sum(1 for s in sources if s["status"] == "available"),
        "limited": sum(1 for s in sources if s["status"] == "limited"),
        "unavailable": sum(1 for s in sources if s["status"] == "unavailable"),
        "planned": sum(1 for s in sources if s["status"] == "planned"),
        "demonstration": sum(1 for s in sources if s["status"] == "demonstration"),
    }
    if mode == "demo":
        warning = "Demonstration mode: every observation and finding is synthetic and clearly labelled. It is not a real leak detection."
    elif not hazard_available:
        warning = "Insufficient data for a hazard analysis. The investigation will be recorded as an evidence gap; no findings will be produced."
    else:
        warning = "Real atmospheric observations are available for this selection. They are environmental evidence and statistical anomalies, not confirmation of a leak."
    return {
        "infrastructure": item,
        "mode": mode,
        "gas_code": gas_code,
        "state": state,
        "ga_id": ga_id,
        "aoi": {
            "type": aoi_type,
            "bounds": aoi_bounds(geometry),
            "radius_km": radius_km,
            "geojson": mapping(geometry) if aoi is not None and geometry is not None else None,
        },
        "period": [period_start, period_end],
        "sources": sources,
        "summary": summary,
        "hazard_available": hazard_available,
        "warning": warning,
        "can_start": True,
        "can_run_demo": bool(DEMO_PROFILES.get(infrastructure_code)),
        "demo_note": "Demonstration data is stored separately, labelled in every view and excluded from real analytics.",
        "model": model_row,
        "real_counts": counts if mode == "real" else {},
    }


def _observation_rows_for_response(inv_id: str) -> list[dict]:
    conn = connect()
    data = rows(conn, "SELECT * FROM evidence_observation WHERE investigation_id=? ORDER BY id", (inv_id,))
    conn.close()
    for d in data:
        d["series"] = _decode(d.pop("series_json"), [])
        d["is_demo"] = bool(d["is_demo"])
    return data


def _finding_rows_for_response(inv_id: str) -> list[dict]:
    conn = connect()
    data = rows(conn, "SELECT * FROM anomaly_finding WHERE investigation_id=? ORDER BY id", (inv_id,))
    conn.close()
    for d in data:
        d["evidence"] = _decode(d.pop("evidence_json"), {})
        d["is_demo"] = bool(d["is_demo"])
    return data


def investigation_detail(inv_id: str) -> dict | None:
    conn = connect()
    inv = one(conn, "SELECT * FROM investigation WHERE id=?", (inv_id,))
    conn.close()
    if not inv:
        return None
    inv["availability"] = _decode(inv.pop("availability_json"), {})
    inv["context"] = _decode(inv.pop("context_json"), {})
    inv["summary"] = _decode(inv.pop("summary_json"), {})
    inv["inference"] = _decode(inv.pop("inference_json", None), None)
    inv["aoi"] = _decode(inv.pop("aoi_geojson", None), None)
    findings = _finding_rows_for_response(inv_id)
    observations = _observation_rows_for_response(inv_id)
    return {"investigation": inv, "findings": findings, "observations": observations, "report": _report_for(inv_id)}


def _report_for(inv_id: str) -> dict | None:
    conn = connect()
    r = one(conn, "SELECT * FROM generated_report WHERE investigation_id=?", (inv_id,))
    conn.close()
    if r:
        r["is_demo"] = bool(r["is_demo"])
        r["download_url"] = f"/api/reports/{r['id']}/download"
    return r


def create_investigation(payload: dict) -> dict:
    infra_code = (payload.get("infrastructure_code") or "").strip()
    item = infra(infra_code)
    if not item:
        raise ValueError("Select a supported infrastructure category.")
    gas_code = (payload.get("gas_code") or item["primary_gas"]).strip()
    if gas_code not in item["gases"]:
        raise ValueError(f"{GAS_TYPES.get(gas_code, {}).get('name', gas_code)} is not a supported gas for {item['name']}.")
    mode = "demo" if payload.get("evidence_mode") == "demo" else "real"
    state = (payload.get("state") or "").strip() or None
    ga_id = (payload.get("ga_id") or "").strip() or None
    lat = payload.get("lat")
    lon = payload.get("lon")
    label = (payload.get("label") or "").strip() or None
    aoi_payload = payload.get("aoi") or payload.get("aoi_geojson")
    aoi_type = (payload.get("aoi_type") or "").strip() or None
    try:
        radius_km = float(payload["radius_km"]) if payload.get("radius_km") is not None else None
    except (TypeError, ValueError) as exc:
        raise ValueError("AOI radius must be a number of kilometres.") from exc
    period_start = (payload.get("period_start") or "2025-01-01").strip()
    period_end = (payload.get("period_end") or "2025-12-31").strip()
    try:
        start_date = date.fromisoformat(period_start)
        end_date = date.fromisoformat(period_end)
    except ValueError as exc:
        raise ValueError("Investigation period must use ISO dates (YYYY-MM-DD).") from exc
    if start_date > end_date:
        raise ValueError("The investigation period start must precede its end.")
    if end_date < date(2024, 1, 1) or start_date > date(2025, 12, 31):
        raise ValueError("The integrated evidence covers January 2024 to December 2025; select a period inside that window.")

    custom_geometry = parse_aoi_geometry(aoi_payload)
    if custom_geometry is None and aoi_type == "circle" and lat is not None and lon is not None:
        lat, lon = validate_point(lat, lon)
        custom_geometry = circle_geometry(lat, lon, radius_km or 60.0)
    if custom_geometry is None and aoi_type in {"polygon", "rectangle", "aoi"}:
        raise ValueError("A drawn AOI requires a GeoJSON Polygon or MultiPolygon.")

    conn = connect()
    area_geometry = None
    if custom_geometry is not None:
        representative = custom_geometry.representative_point()
        lat, lon = representative.y, representative.x
        state = state_for_point(lat, lon) or state
        location_kind = "custom_aoi"
        aoi_type = aoi_type or "polygon"
        location_label = label or f"Custom AOI {lat:.4f}, {lon:.4f}"
        location_note = (
            "User-drawn AOI. Evidence is restricted to observations inside this polygon; "
            "no asset, pipeline or administrative geometry is inferred."
        )
        ga_name = None
        area_geometry = custom_geometry
    elif lat is not None or lon is not None:
        lat, lon = validate_point(lat, lon)
        radius_km = radius_km or 60.0
        if radius_km <= 0 or radius_km > 1000:
            conn.close()
            raise ValueError("AOI radius must be between 0 and 1000 km.")
        location_kind = "free_point"
        aoi_type = "point"
        resolved_state = state_for_point(lat, lon)
        state = resolved_state or state
        location_label = label or f"Unverified point {lat:.4f}, {lon:.4f}"
        location_note = f"User-selected map point with a {radius_km:g} km radius. Not a verified asset location."
        ga_name = None
        area_geometry = circle_geometry(lat, lon, radius_km)
    elif ga_id:
        ga = one(conn, "SELECT ga_id,name,entity,states_json,primary_state FROM ga WHERE ga_id=?", (ga_id,))
        if not ga:
            conn.close()
            raise ValueError("Unknown geographical area.")
        states = _decode(ga["states_json"], [])
        if state and state not in states:
            conn.close()
            raise ValueError("The selected GA does not touch the selected state.")
        state = state or ga["primary_state"] or (states[0] if states else None)
        lat, lon = state_centroid(state)
        location_kind = "verified_ga"
        aoi_type = "ga_state_scope"
        location_label = f"{ga['name']}, {state}" if state else ga["name"]
        location_note = (
            "Verified GA record. The evidence scope is the state boundary because no GA boundary "
            "is stored; no GA polygon or asset coordinate is invented."
        )
        ga_name = ga["name"]
        area_geometry = state_boundary(state) if state else None
    elif state:
        lat, lon = state_centroid(state)
        location_kind = "verified_state"
        aoi_type = "state"
        location_label = state
        location_note = "Verified state selection. Evidence is scored inside the state boundary; no asset coordinates are stored."
        ga_name = None
        area_geometry = state_boundary(state)
    else:
        conn.close()
        raise ValueError("Select a state, a verified GA, a map point, or draw an AOI.")

    context = _context(conn, state, ga_id)
    conn.close()
    # State and GA selections use the state boundary. A point uses its radius.
    # A custom AOI uses exactly the polygon supplied by the user.
    evidence_lat = lat if location_kind == "free_point" else None
    evidence_lon = lon if location_kind == "free_point" else None
    inference_aoi = None
    if area_geometry is not None:
        if location_kind == "custom_aoi" or (location_kind == "free_point" and (radius_km or 60.0) != 60.0):
            inference_aoi = mapping(area_geometry)
    availability = availability_payload(
        infra_code, state, ga_id, evidence_lat, evidence_lon, mode, gas_code, period_start, period_end,
        aoi=mapping(custom_geometry) if custom_geometry is not None else None,
        aoi_type=aoi_type, radius_km=radius_km, geometry=area_geometry,
    )

    inv_id = f"INV-{datetime.now(IST).strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
    now = datetime.now(IST).isoformat(timespec="seconds")
    findings: list[dict] = []
    observations: list[dict] = []
    model_id = None
    inference_meta = None
    predictions: list[dict] = []
    if mode == "demo":
        spec = DEMO_PROFILES.get(infra_code, [])
        source_names = {s["code"]: s["name"] for s in availability["sources"]}
        for idx, raw in enumerate(spec):
            source_name = source_names.get(raw["source"], raw["source"].replace("_", " ").title())
            g = gas(raw["gas"])
            flat, flon = _demo_marker(lat or 20.0, lon or 78.0, idx)
            observed_at = (DEMO_END + timedelta(minutes=idx * 11)).isoformat(timespec="seconds")
            series = _demo_series(raw["value"], raw["baseline"])
            obs = {
                "source_code": raw["source"],
                "source_name": source_name,
                "gas_code": raw["gas"],
                "gas_name": g["name"] if g else raw["gas"],
                "label": raw["label"],
                "observed_at": observed_at,
                "value": raw["value"],
                "baseline": raw["baseline"],
                "threshold": raw.get("threshold"),
                "unit": raw["unit"],
                "data_quality": raw["quality"],
                "is_demo": 1,
                "series": series,
                "lat": flat,
                "lon": flon,
            }
            observations.append(obs)
            if raw.get("supporting") or raw.get("threshold") is None:
                continue
            risk_level, risk_basis = _risk(raw["value"], raw["threshold"])
            same_gas_sources = len({r["source"] for r in spec if r["gas"] == raw["gas"] and not r.get("supporting")})
            if same_gas_sources >= 2:
                confidence, conf_basis = "High", f"{same_gas_sources} independent demonstration sources report the same gas; synthetic completeness is high."
            elif same_gas_sources == 1:
                confidence, conf_basis = "Moderate", "One demonstration source reports this gas; no independent corroboration is available."
            else:
                confidence, conf_basis = "Low", "Only limited supporting observations are available."
            evidence = {
                "observed_value": raw["value"],
                "baseline_value": raw["baseline"],
                "threshold_value": raw["threshold"],
                "unit": raw["unit"],
                "source_code": raw["source"],
                "source_name": source_name,
                "series": series,
                "data_quality": raw["quality"],
                "observation_note": "Synthetic demonstration observation. Not a real measurement.",
            }
            findings.append({
                "finding_ref": f"A-{len(findings)+1:03d}",
                "infrastructure_code": infra_code,
                "infrastructure_name": item["name"],
                "gas_code": raw["gas"],
                "gas_name": g["name"] if g else raw["gas"],
                "state": state,
                "ga_id": ga_id,
                "location_label": location_label,
                "lat": flat,
                "lon": flon,
                "observed_at": observed_at,
                "detection_method": raw["method"],
                "source_code": raw["source"],
                "source_name": source_name,
                "observed_value": raw["value"],
                "baseline_value": raw["baseline"],
                "threshold_value": raw["threshold"],
                "unit": raw["unit"],
                "data_quality": raw["quality"],
                "confidence_level": confidence,
                "confidence_basis": conf_basis,
                "risk_level": risk_level,
                "risk_basis": risk_basis,
                "limitations": raw["limitations"] + " This is a synthetic demonstration finding, not evidence of a real leak.",
                "evidence": evidence,
                "is_demo": 1,
            })
        status = "completed"
        summary = {
            "finding_count": len(findings),
            "observation_count": len(observations),
            "risk_counts": _risk_counts(findings),
            "max_risk": _max_risk(findings),
            "headline": "Demonstration scenario completed. All observations are synthetic.",
            "mode_note": "Demonstration data is synthetic, stored separately and never mixed with real observations.",
        }
        note = location_note + " Demonstration observations are synthetic."
    else:
        from .ml_satellite import build_investigation_evidence, infer_for_area

        inference = infer_for_area(
            period_start, period_end, state, evidence_lat, evidence_lon, infra_code, gas_code,
            aoi_geometry=inference_aoi,
        )
        built = build_investigation_evidence(
            inference, infra_code, item["name"], gas_code, GAS_TYPES[gas_code]["name"],
            state, ga_id, location_label,
        )
        status = built["status"]
        observations = built["observations"]
        findings = built["findings"]
        summary = built["summary"] or {
            "finding_count": 0,
            "observation_count": 0,
            "risk_counts": {"Low": 0, "Moderate": 0, "High": 0, "Critical": 0},
            "max_risk": None,
            "headline": "No real hazard observation dataset is available for this selection.",
            "mode_note": "PNGRB records provide infrastructure context only. They are not leak evidence. No findings were produced.",
        }
        if inference.get("available"):
            model_id = inference["model"]["registry"]["id"]
            inference_meta = {
                "available": True,
                "model": inference["model"],
                "area_note": inference["area_note"],
                "period": inference["period"],
                "in_sample": period_end <= "2024-12-31",
                "note": (
                    "The investigation window overlaps the model training period; scores are in-sample and should be read as descriptive."
                    if period_end <= "2024-12-31" else
                    "The investigation window is later than the 2024 training period; scores are out-of-sample."
                ),
                "release_note": "No synthetic observations were generated. Real provider records are stored in external_observation.",
            }
            for obs in observations:
                predictions.append({
                    "external_observation_id": obs.pop("external_observation_id", None),
                    "score": obs.get("score"),
                    "percentile": obs.get("percentile"),
                    "band": obs.get("band"),
                    "features": obs.pop("features", None),
                })
        else:
            inference_meta = {"available": False, "reason": built["note"], "period": [period_start, period_end]}
        note = f"{location_note} {built['note']} Period: {period_start} to {period_end}."
        emit_count = int((availability.get("real_counts") or {}).get("nasa_emit") or 0)
        if emit_count:
            note += (
                f" {emit_count} NASA EMIT plume complex(es) overlap this area and period as separate atmospheric"
                " evidence; they are not converted into Sentinel-5P findings or pipeline attribution."
            )

    conn = connect()
    conn.execute(
        """INSERT INTO investigation (id,created_at,updated_at,status,infrastructure_code,infrastructure_name,
             gas_code,gas_name,state,ga_id,ga_name,location_label,location_kind,lat,lon,aoi_type,aoi_geojson,
             aoi_radius_km,evidence_mode,availability_json,context_json,summary_json,note,period_start,period_end,
             model_id,inference_json)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (inv_id, now, now, status, infra_code, item["name"], gas_code, GAS_TYPES[gas_code]["name"], state, ga_id, ga_name,
         location_label, location_kind, lat, lon, aoi_type,
         json.dumps(mapping(area_geometry)) if area_geometry is not None else None, radius_km,
         mode, json.dumps(availability), json.dumps(context), json.dumps(summary), note,
         period_start, period_end, model_id, json.dumps(inference_meta) if inference_meta else None),
    )
    for obs in observations:
        conn.execute(
            """INSERT INTO evidence_observation (investigation_id,source_code,source_name,gas_code,gas_name,label,
                 observed_at,value,baseline,threshold,unit,data_quality,is_demo,series_json,lat,lon,
                 score,percentile,band)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (inv_id, obs["source_code"], obs["source_name"], obs["gas_code"], obs["gas_name"], obs["label"],
             obs["observed_at"], obs["value"], obs["baseline"], obs["threshold"], obs["unit"], obs["data_quality"],
             obs["is_demo"], json.dumps(obs["series"]), obs["lat"], obs["lon"],
             obs.get("score"), obs.get("percentile"), obs.get("band")),
        )
    for finding in findings:
        conn.execute(
            """INSERT INTO anomaly_finding (investigation_id,finding_ref,infrastructure_code,infrastructure_name,
                 gas_code,gas_name,state,ga_id,location_label,lat,lon,observed_at,detection_method,source_code,
                 source_name,observed_value,baseline_value,threshold_value,unit,data_quality,confidence_level,
                 confidence_basis,risk_level,risk_basis,limitations,evidence_json,is_demo)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (inv_id, finding["finding_ref"], finding["infrastructure_code"], finding["infrastructure_name"],
             finding["gas_code"], finding["gas_name"], finding["state"], finding["ga_id"], finding["location_label"],
             finding["lat"], finding["lon"], finding["observed_at"], finding["detection_method"], finding["source_code"],
             finding["source_name"], finding["observed_value"], finding["baseline_value"], finding["threshold_value"],
             finding["unit"], finding["data_quality"], finding["confidence_level"], finding["confidence_basis"],
             finding["risk_level"], finding["risk_basis"], finding["limitations"], json.dumps(finding["evidence"]),
             finding["is_demo"]),
        )
    if model_id:
        for prediction in predictions:
            if prediction.get("score") is None:
                continue
            conn.execute(
                """INSERT OR REPLACE INTO model_prediction (model_id,external_observation_id,investigation_id,
                     predicted_at,score,percentile,band,features_json)
                   VALUES (?,?,?,?,?,?,?,?)""",
                (model_id, prediction.get("external_observation_id"), inv_id, now, prediction["score"],
                 prediction.get("percentile"), prediction.get("band"), json.dumps(prediction.get("features"))),
            )
    conn.commit()
    conn.close()
    from .workspace import record_origin
    record_origin("historical", inv_id)
    return investigation_detail(inv_id) or {}


def list_investigations(limit: int = 50, mode: str | None = None) -> dict:
    conn = connect()
    where, params = [], []
    if mode in {"real", "demo"}:
        where.append("evidence_mode=?")
        params.append(mode)
    clause = f"WHERE {' AND '.join(where)}" if where else ""
    data = rows(conn, f"SELECT * FROM investigation {clause} ORDER BY created_at DESC LIMIT ?", tuple(params) + (limit,))
    for d in data:
        d["summary"] = _decode(d.pop("summary_json"), {})
        d.pop("availability_json", None)
        d.pop("context_json", None)
        d.pop("aoi_geojson", None)
    counts = one(conn, "SELECT COUNT(*) AS total, SUM(evidence_mode='demo') AS demo, SUM(evidence_mode='real') AS real FROM investigation") or {}
    conn.close()
    return {"investigations": data, "counts": {"total": counts.get("total") or 0, "demo": counts.get("demo") or 0, "real": counts.get("real") or 0}}


def findings_payload(inv_id: str) -> dict:
    detail = investigation_detail(inv_id)
    if not detail:
        raise ValueError("Unknown investigation.")
    return {"investigation_id": inv_id, "findings": detail["findings"]}


def sources_payload() -> dict:
    conn = connect()
    cgd_count = scalar(conn, "SELECT COUNT(*) FROM cgd_monthly") or 0
    ga_count = scalar(conn, "SELECT COUNT(*) FROM ga") or 0
    pipeline_count = scalar(conn, "SELECT COUNT(*) FROM pipeline") or 0
    doc_types = rows(conn, "SELECT doc_type, COUNT(*) AS n, MAX(retrieved_at) AS latest FROM source_document GROUP BY doc_type")
    docs = {r["doc_type"]: r for r in doc_types}
    latest = scalar(conn, "SELECT MAX(period) FROM cgd_monthly")
    conn.close()
    real = [
        {
            "code": "pngrb_cgd",
            "name": "PNGRB monthly CGD progress reports",
            "provider": "PNGRB",
            "category": "Infrastructure records",
            "coverage": "India · state and GA level",
            "time_coverage": "March 2024 – August 2026",
            "last_update": latest,
            "availability": "available",
            "quality": "Official published totals; 9,211 GA-month records retained with source pages.",
            "limitations": "No asset coordinates, city boundaries or underground route geometry.",
            "url": "https://pngrb.gov.in/data-bank/",
            "records": cgd_count,
            "documents": docs.get("cgd_monthly", {}).get("n", 0),
        },
        {
            "code": "pngrb_ngpl",
            "name": "PNGRB NGPL MIS register",
            "provider": "PNGRB",
            "category": "Infrastructure records",
            "coverage": "India · register and state attribution",
            "time_coverage": "August 2026 MIS; as-on June 2026",
            "last_update": "2026-08",
            "availability": "available",
            "quality": f"{pipeline_count} pipeline rows; 175 km cross-document gap preserved.",
            "limitations": "No pipeline route geometry or asset coordinates.",
            "url": "https://pngrb.gov.in/data-bank/",
            "records": pipeline_count,
            "documents": docs.get("ngpl_mis", {}).get("n", 0) + docs.get("ngpl_network", {}).get("n", 0),
        },
        {
            "code": "india_boundaries",
            "name": "geoBoundaries India ADM1",
            "provider": "geoBoundaries",
            "category": "Geographic context",
            "coverage": "India · 36 state / union territory features",
            "time_coverage": "Static boundary snapshot",
            "last_update": "2026-11",
            "availability": "available",
            "quality": "Generalised for web display; CC BY 2.5 IN.",
            "limitations": "Not a survey-accurate depiction of India's borders.",
            "url": "https://www.geoboundaries.org/",
            "records": 36,
            "documents": 1,
        },
        {
            "code": "pngrb_ga_records",
            "name": "PNGRB geographical area register",
            "provider": "PNGRB",
            "category": "Infrastructure records",
            "coverage": "India · GA name and state attribution",
            "time_coverage": "March 2024 – August 2026",
            "last_update": latest,
            "availability": "available",
            "quality": f"{ga_count} GAs with entity, authorisation and state attribution.",
            "limitations": "GA boundaries and asset coordinates are not published in the source.",
            "url": "https://pngrb.gov.in/data-bank/",
            "records": ga_count,
            "documents": 30,
        },
    ]
    demonstration = [{
        "code": "demo_scenarios",
        "name": "Built-in demonstration scenarios",
        "provider": "Underground GasGuard AI",
        "category": "Demonstration data",
        "coverage": "User-selected investigation point in India",
        "time_coverage": "Synthetic 7-day window ending 16 August 2026",
        "last_update": "Generated on demand",
        "availability": "demonstration",
        "quality": "Deterministic synthetic readings with explicit labels; stored with is_demo=1.",
        "limitations": "Synthetic data is not a real measurement and must never be read as a leak detection.",
        "url": None,
        "records": 0,
        "documents": 0,
    }]
    planned = [{**src, "last_update": "Not integrated", "records": 0} for src in EVIDENCE_REGISTRY if src["availability"] == "planned"]
    from .providers import model_rows, provider_rows, public_model_meta

    return {
        "real": real,
        "demonstration": demonstration,
        "planned": planned,
        "providers": provider_rows(),
        "models": [public_model_meta(m) for m in model_rows() if m["pipeline"] == "satellite_methane"],
        "supervised_models": [public_model_meta(m) for m in model_rows() if m["pipeline"] == "satellite_methane_supervised"],
        "note": "Real, demonstration and planned sources are kept separate. Demonstration data never enters the real source registry.",
    }


# ---------------------------------------------------------------------------
# PDF report
# ---------------------------------------------------------------------------

def _pdf_safe(text: Any) -> str:
    value = str(text if text is not None else "—")
    replacements = {
        "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4", "₅": "5",
        "₆": "6", "₇": "7", "₈": "8", "₉": "9", "×": "x", "–": "-", "—": "-",
        "≥": ">=", "≤": "<=", "·": "-", "→": "->", "’": "'", "“": '"', "”": '"',
    }
    for a, b in replacements.items():
        value = value.replace(a, b)
    return value


def _period_text(value: Any) -> str:
    if isinstance(value, (list, tuple)):
        return " to ".join(_period_text(part) for part in value)
    return _pdf_safe(value)


def generate_report(inv_id: str) -> dict:
    detail = investigation_detail(inv_id)
    if not detail:
        raise ValueError("Unknown investigation.")
    inv = detail["investigation"]
    findings = detail["findings"]
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_LEFT
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import (
        HRFlowable, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle,
    )

    report_ref = f"REP-{datetime.now(IST).strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
    filename = f"{inv_id}-report.pdf"
    path = REPORT_DIR / filename
    styles = getSampleStyleSheet()
    brand = colors.HexColor("#176B4D")
    deep = colors.HexColor("#104B38")
    ink = colors.HexColor("#1C2923")
    muted = colors.HexColor("#66736B")
    line = colors.HexColor("#DDE6E0")
    amber = colors.HexColor("#B45309")
    red = colors.HexColor("#A3271F")
    styles.add(ParagraphStyle("GGTitle", parent=styles["Title"], fontName="Helvetica-Bold", fontSize=20, leading=24, textColor=deep, spaceAfter=4, alignment=TA_LEFT))
    styles.add(ParagraphStyle("GGSub", parent=styles["Normal"], fontSize=10, leading=14, textColor=muted, spaceAfter=10))
    styles.add(ParagraphStyle("GGH", parent=styles["Heading2"], fontName="Helvetica-Bold", fontSize=12, leading=15, textColor=deep, spaceBefore=12, spaceAfter=5))
    styles.add(ParagraphStyle("GGBody", parent=styles["Normal"], fontSize=9, leading=12.5, textColor=ink))
    styles.add(ParagraphStyle("GGSmall", parent=styles["Normal"], fontSize=7.5, leading=10, textColor=muted))
    styles.add(ParagraphStyle("GGCell", parent=styles["Normal"], fontSize=8, leading=10.5, textColor=ink))
    styles.add(ParagraphStyle("GGCellBold", parent=styles["Normal"], fontName="Helvetica-Bold", fontSize=8, leading=10.5, textColor=ink))
    demo = inv["evidence_mode"] == "demo"
    story: list[Any] = []

    def table(data, widths=None, header=False, zebra=True):
        t = Table(data, colWidths=widths, hAlign="LEFT")
        commands = [
            ("GRID", (0, 0), (-1, -1), 0.5, line),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 5),
            ("RIGHTPADDING", (0, 0), (-1, -1), 5),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ]
        if header:
            commands += [("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#EEF3EF")), ("TEXTCOLOR", (0, 0), (-1, 0), deep)]
        if zebra:
            for i in range(1 if header else 0, len(data), 2):
                commands.append(("BACKGROUND", (0, i), (-1, i), colors.HexColor("#FAFBF9")))
        t.setStyle(TableStyle(commands))
        return t

    story.append(Paragraph("Underground GasGuard AI", styles["GGTitle"]))
    story.append(Paragraph("Multi-Infrastructure Gas Hazard Investigation - Investigation report", styles["GGSub"]))
    story.append(Paragraph("<b>HISTORICAL INVESTIGATION</b> - scored from the stored 2024-2025 archive; not a live detection.", styles["GGSub"]))
    if demo:
        banner = Table([[Paragraph("<b>DEMONSTRATION DATA - SYNTHETIC.</b> This report describes a simulated scenario. It is not a real leak detection and must not be used for operational decisions.", styles["GGCell"])]], colWidths=[176 * mm])
        banner.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#FDF6E7")),
            ("BOX", (0, 0), (-1, -1), 1, amber),
            ("LEFTPADDING", (0, 0), (-1, -1), 8), ("RIGHTPADDING", (0, 0), (-1, -1), 8),
            ("TOPPADDING", (0, 0), (-1, -1), 7), ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
        ]))
        story.append(banner)
        story.append(Spacer(1, 7))
    story.append(HRFlowable(width="100%", thickness=0.7, color=line, spaceAfter=10))

    meta = [
        [Paragraph("Investigation ID", styles["GGCellBold"]), Paragraph(_pdf_safe(inv["id"]), styles["GGCell"])],
        [Paragraph("Status", styles["GGCellBold"]), Paragraph(_pdf_safe(inv["status"].replace("_", " ")), styles["GGCell"])],
        [Paragraph("Generated", styles["GGCellBold"]), Paragraph(_pdf_safe(datetime.now(IST).strftime("%d %b %Y, %H:%M IST")), styles["GGCell"])],
        [Paragraph("Infrastructure", styles["GGCellBold"]), Paragraph(_pdf_safe(inv["infrastructure_name"]), styles["GGCell"])],
        [Paragraph("Gas", styles["GGCellBold"]), Paragraph(_pdf_safe(inv["gas_name"] or "—"), styles["GGCell"])],
        [Paragraph("Location", styles["GGCellBold"]), Paragraph(_pdf_safe(inv["location_label"]), styles["GGCell"])],
        [Paragraph("Selection basis", styles["GGCellBold"]), Paragraph(_pdf_safe(inv["location_kind"].replace("_", " ")), styles["GGCell"])],
        [Paragraph("Evidence mode", styles["GGCellBold"]), Paragraph(_pdf_safe("Demonstration (synthetic)" if demo else "Real evidence only"), styles["GGCell"])],
        [Paragraph("Investigation period", styles["GGCellBold"]), Paragraph(_pdf_safe(f"{inv.get('period_start') or '—'} to {inv.get('period_end') or '—'}"), styles["GGCell"])],
    ]
    inference = inv.get("inference") or {}
    model_info = (inference.get("model") or {}) if isinstance(inference, dict) else {}
    if model_info:
        meta.append([Paragraph("Model", styles["GGCellBold"]), Paragraph(_pdf_safe(f"{model_info.get('name')} {model_info.get('version')} ({model_info.get('algorithm')})"), styles["GGCell"])])
        meta.append([Paragraph("Training / test", styles["GGCellBold"]), Paragraph(_pdf_safe(f"{_period_text(model_info.get('training_period'))} / {_period_text(model_info.get('test_period'))}"), styles["GGCell"])])
    story.append(table(meta, [40 * mm, 136 * mm], zebra=False))
    story.append(Paragraph(_pdf_safe(inv.get("note") or ""), styles["GGSmall"]))
    story.append(Paragraph("Location note: verified GA records do not carry asset coordinates; map references use state centroids. Free points are user-selected and unverified.", styles["GGSmall"]))

    summary = inv["summary"]
    story.append(Paragraph("1. Investigation summary", styles["GGH"]))
    risk_counts = summary.get("risk_counts") or {}
    story.append(Paragraph(
        f"<b>{summary.get('finding_count', 0)}</b> finding(s) recorded. "
        f"Risk distribution: Low {risk_counts.get('Low', 0)}, Moderate {risk_counts.get('Moderate', 0)}, "
        f"High {risk_counts.get('High', 0)}, Critical {risk_counts.get('Critical', 0)}. "
        f"{_pdf_safe(summary.get('headline', ''))}",
        styles["GGBody"],
    ))
    story.append(Paragraph(_pdf_safe(summary.get("mode_note", "")), styles["GGSmall"]))

    story.append(Paragraph("2. Data availability", styles["GGH"]))
    avail_rows = [[Paragraph("Source", styles["GGCellBold"]), Paragraph("Category", styles["GGCellBold"]), Paragraph("Status", styles["GGCellBold"]), Paragraph("Note", styles["GGCellBold"])]]
    for src in inv["availability"].get("sources", []):
        avail_rows.append([
            Paragraph(_pdf_safe(src.get("name", "")), styles["GGCell"]),
            Paragraph(_pdf_safe(src.get("category", "")), styles["GGCell"]),
            Paragraph(_pdf_safe(src.get("status", "").title()), styles["GGCell"]),
            Paragraph(_pdf_safe(src.get("note", "")), styles["GGCell"]),
        ])
    story.append(table(avail_rows, [40 * mm, 32 * mm, 22 * mm, 82 * mm], header=True))
    if inv["availability"].get("warning"):
        story.append(Spacer(1, 5))
        story.append(Paragraph(f"<b>Availability note.</b> {_pdf_safe(inv['availability']['warning'])}", styles["GGSmall"]))

    story.append(Paragraph("3. Methodology and data quality", styles["GGH"]))
    if demo:
        story.append(Paragraph(
            "The investigation compares synthetic gas-specific observations with a synthetic baseline and a demonstration threshold. "
            "Risk classification is a threshold-band comparison. Detection confidence is qualitative and reflects source count and "
            "synthetic completeness. A finding is a potential anomaly, never a confirmed leak.",
            styles["GGBody"],
        ))
    elif model_info:
        metrics = model_info.get("metrics") or {}
        story.append(Paragraph(
            "Real Sentinel-5P TROPOMI monthly methane composites were retrieved through Google Earth Engine on a 0.25° India grid. "
            "Values are bias-corrected column methane (ppb). Preprocessing removes physically implausible values, de-duplicates grid-cell months, "
            "retains quality flags, median-imputes missing uncertainty and aerosol fields from the training period only, and engineers "
            "temporal and spatial features without using future months. Features: " + ", ".join(model_info.get("features") or []) + ". "
            "An Isolation Forest is fitted on 2024 observations and evaluated on 2025 observations in a time-based split. "
            "Only low-score cells with a positive deviation from the monthly spatial median are converted to findings; "
            "negative statistical outliers are retained as observations but are not treated as emission signals. "
            "No labelled leak dataset exists in this build, so the model is unsupervised: no accuracy, precision, recall or leak probability is reported.",
            styles["GGBody"],
        ))
        metric_rows = [[Paragraph("Model metric", styles["GGCellBold"]), Paragraph("Value", styles["GGCellBold"])]]
        metric_rows += [
            [Paragraph("Training rows / cells", styles["GGCell"]), Paragraph(_pdf_safe(f"{metrics.get('train_rows', '—')} / {metrics.get('train_cells', '—')}"), styles["GGCell"])],
            [Paragraph("Test rows / cells", styles["GGCell"]), Paragraph(_pdf_safe(f"{metrics.get('test_rows', '—')} / {metrics.get('test_cells', '—')}"), styles["GGCell"])],
            [Paragraph("Test anomaly rate at train 1st percentile", styles["GGCell"]), Paragraph(_pdf_safe(f"{(metrics.get('test_anomaly_rate_pct_at_train_threshold') or {}).get('q1', '—')}%"), styles["GGCell"])],
            [Paragraph("Train vs test score KS distance", styles["GGCell"]), Paragraph(_pdf_safe(metrics.get("ks_distance_train_vs_test", "—")), styles["GGCell"])],
            [Paragraph("Label availability", styles["GGCell"]), Paragraph("No labelled leak data; unsupervised score distribution only.", styles["GGCell"])],
        ]
        story.append(table(metric_rows, [70 * mm, 106 * mm], header=True))
        if inference.get("note"):
            story.append(Paragraph(_pdf_safe(inference["note"]), styles["GGSmall"]))
        story.append(Paragraph(
            "Data-quality caveats: monthly composites may mix observations across varying cloud and aerosol conditions; limited-quality cells are retained with a flag; "
            "CAMS first-guess fields are model context and are not used as model features or labels; Carbon Mapper plumes are independent detections, not pipeline ground truth; "
            "no EMIT granules were retrieved because the NASA token was rejected.",
            styles["GGSmall"],
        ))
    else:
        story.append(Paragraph(
            "No real hazard observation dataset was available for this selection, so no model inference was run. "
            "The record documents an evidence gap. PNGRB infrastructure records are context only and are not evidence of a leak.",
            styles["GGBody"],
        ))

    story.append(Paragraph("4. Findings", styles["GGH"]))
    if not findings:
        if inv["status"] == "no_significant_anomaly":
            story.append(Paragraph(
                "Real observations were analysed, but no positive methane enhancement fell below the 5th-percentile threshold for this window. "
                "Negative statistical outliers are not treated as emission findings. "
                "This is not a clearance: absence of a detected anomaly is not evidence that no leak exists.",
                styles["GGBody"],
            ))
        else:
            story.append(Paragraph(
                "No hazard findings were produced. The selection has no real hazard observation dataset for this period. "
                "PNGRB infrastructure records are context only and are not evidence of a leak.",
                styles["GGBody"],
            ))
    for f in findings:
        block = [
            Paragraph(f"{_pdf_safe(f['finding_ref'])} — {_pdf_safe(f['gas_name'])} · {_pdf_safe(f['risk_level'])} risk", styles["GGCellBold"]),
            Spacer(1, 3),
        ]
        evidence = f.get("evidence") or {}
        rows_f = [
            [Paragraph("Detection method", styles["GGCellBold"]), Paragraph(_pdf_safe(f["detection_method"]), styles["GGCell"])],
            [Paragraph("Observed", styles["GGCellBold"]), Paragraph(f"{f['observed_value']:g} {_pdf_safe(f['unit'] or '')}" if f.get("observed_value") is not None else "—", styles["GGCell"])],
            [Paragraph("Baseline", styles["GGCellBold"]), Paragraph(f"{f['baseline_value']:g} {_pdf_safe(f['unit'] or '')}" if f.get("baseline_value") is not None else "—", styles["GGCell"])],
            [Paragraph("Threshold", styles["GGCellBold"]), Paragraph(
                f"{f['threshold_value']:g} {_pdf_safe(f['unit'] or '')}" if f.get('threshold_value') is not None
                else ("Percentile band (lower is more anomalous)" if evidence.get("anomaly_score") is not None else "—"),
                styles["GGCell"],
            )],
        ]
        if evidence.get("anomaly_score") is not None:
            rows_f += [
                [Paragraph("Anomaly score", styles["GGCellBold"]), Paragraph(_pdf_safe(evidence.get("anomaly_score")), styles["GGCell"])],
                [Paragraph("Score percentile", styles["GGCellBold"]), Paragraph(_pdf_safe(f"{evidence.get('anomaly_percentile')}% (lower is more anomalous)"), styles["GGCell"])],
                [Paragraph("Classification", styles["GGCellBold"]), Paragraph(_pdf_safe(evidence.get("classification")), styles["GGCell"])],
                [Paragraph("Temporal z / spatial deviation", styles["GGCellBold"]), Paragraph(_pdf_safe(f"{evidence.get('temporal_z')} / {evidence.get('spatial_deviation_ppb')} ppb"), styles["GGCell"])],
            ]
        rows_f += [
            [Paragraph("Source", styles["GGCellBold"]), Paragraph(_pdf_safe(f["source_name"]), styles["GGCell"])],
            [Paragraph("Data quality", styles["GGCellBold"]), Paragraph(_pdf_safe(f["data_quality"]), styles["GGCell"])],
            [Paragraph("Risk basis", styles["GGCellBold"]), Paragraph(_pdf_safe(f["risk_basis"]), styles["GGCell"])],
            [Paragraph("Confidence", styles["GGCellBold"]), Paragraph(f"{_pdf_safe(f['confidence_level'])} — {_pdf_safe(f['confidence_basis'])}", styles["GGCell"])],
            [Paragraph("Limitations", styles["GGCellBold"]), Paragraph(_pdf_safe(f["limitations"]), styles["GGCell"])],
        ]
        if not f.get("is_demo") and f.get("lat") is not None and f.get("observed_at") and (f.get("gas_code") in (None, "methane")):
            try:
                from .reference_evidence import gather
                ref = gather(f["lat"], f["lon"], f["observed_at"][:7], monthly=True)["categories"]
                pl = ref["independent_plume"]
                rows_f += [
                    [Paragraph("Independent plumes", styles["GGCellBold"]), Paragraph(_pdf_safe(
                        f"{pl.get('state', '').replace('_', ' ')}: {pl.get('independent_acquisitions', 0)} independent acquisition(s) from "
                        f"{len(pl.get('records') or [])} record(s) within 20 km and the observation month ± 30 days"
                        + "".join(f"; {r['source']} {r['source_id']} ({r['acquisition_id'] or '—'}, {r['distance_km']} km, "
                                  f"{'counted' if r['state'] == 'MATCHED' else 'same acquisition, counted once'})" for r in (pl.get("records") or [])[:4])
                        + ". Atmospheric evidence only; not source attribution."), styles["GGCell"])],
                    [Paragraph("Surface context", styles["GGCellBold"]), Paragraph(_pdf_safe(
                        f"{ref['surface_context']['state'].replace('_', ' ')} - {ref['surface_context'].get('contribution') or ''}"), styles["GGCell"])],
                    [Paragraph("Thermal surface temp.", styles["GGCellBold"]), Paragraph(_pdf_safe(
                        f"{ref['thermal']['state'].replace('_', ' ')} - {ref['thermal'].get('contribution') or ''}"), styles["GGCell"])],
                    [Paragraph("Authoritative confirmation", styles["GGCellBold"]), Paragraph(_pdf_safe(
                        f"{ref['confirmation']['state'].replace('_', ' ')} - {ref['confirmation'].get('contribution') or ''}"), styles["GGCell"])],
                ]
            except Exception as exc:  # noqa: BLE001 - reference evidence is optional in the report; its absence is stated
                rows_f.append([Paragraph("Reference evidence", styles["GGCellBold"]), Paragraph(_pdf_safe(f"not available ({type(exc).__name__})"), styles["GGCell"])])
        block.append(table(rows_f, [32 * mm, 144 * mm], zebra=True))
        block.append(Spacer(1, 7))
        story.append(KeepTogether(block))

    story.append(Paragraph(
        "Evidence independence: the same acquisition republished by Carbon Mapper and NASA EMIT, or several plumes in one scene, is counted once; "
        "surface monitors (OpenAQ and CPCB, one family) are context and never methane evidence; ECOSTRESS temperature is reported only from processed, "
        "screened pixels; missing evidence is not a negative observation; nothing is confirmed without an authoritative record.", styles["GGSmall"]))
    story.append(Paragraph("5. Limitations", styles["GGH"]))
    limitations = [
        "This report is an investigation aid, not a certified safety system or emergency response procedure.",
        "A potential anomaly is not proof of a leak. Field verification with certified instruments and site procedures is required.",
        "Satellite methane observations are coarse; atmospheric methane has many possible sources.",
        "Pressure and flow imbalance can reflect metering, line-pack or operational changes.",
        "PNGRB records provide state/GA/register context only; no underground route geometry or asset coordinates are stored.",
    ]
    if model_info:
        limitations += [
            "The anomaly model is unsupervised and has no labelled leak ground truth. Scores are not leak probabilities and no accuracy is claimed.",
            "Monthly 0.25° composites aggregate over large areas and cannot identify a specific buried asset or leak point.",
            "CAMS first-guess fields are model context only and were not used as observations or labels.",
            "No NASA EMIT granules were retrieved; the stored Earthdata token was rejected.",
        ]
    if demo:
        limitations.insert(0, "All observations in this report are synthetic demonstration data. They do not describe a real location or event.")
    for item in limitations:
        story.append(Paragraph(f"- {_pdf_safe(item)}", styles["GGBody"]))

    story.append(Paragraph("6. Recommended inspection actions", styles["GGH"]))
    actions = [
        "Obtain real, calibrated observations from the site before drawing any operational conclusion.",
        "If real readings indicate a hazard, follow the site's emergency response and confined-space entry procedures.",
        "Corroborate any anomaly with an independent source and record instrument calibration and timestamps.",
    ]
    if model_info:
        actions = [
            "Treat each statistical anomaly as a screening signal only; verify with calibrated ground measurement or targeted inspection.",
            "Check whether nearby Carbon Mapper plume detections or known industrial, waste, agricultural or wetland sources explain the atmospheric signal.",
            "Record the model version, score, percentile and feature values with any field verification so the result can be audited.",
            "If field readings indicate a hazard, follow the site's emergency response and confined-space entry procedures.",
        ]
    if demo:
        actions[0] = "This is a demonstration scenario. Do not dispatch a field team based on these synthetic values."
    for item in actions:
        story.append(Paragraph(f"- {_pdf_safe(item)}", styles["GGBody"]))

    story.append(Paragraph("7. Source references", styles["GGH"]))
    for src in inv["availability"].get("sources", []):
        if src.get("status") in {"available", "limited", "demonstration"}:
            story.append(Paragraph(
                f"- {_pdf_safe(src.get('name'))} - {_pdf_safe(src.get('provider'))}. {_pdf_safe(src.get('url') or 'No public URL')}",
                styles["GGSmall"],
            ))
    story.append(Paragraph("PNGRB data bank: https://pngrb.gov.in/data-bank/ · geoBoundaries: https://www.geoboundaries.org/", styles["GGSmall"]))
    story.append(Spacer(1, 8))
    story.append(Paragraph("Underground GasGuard AI - Multi-Infrastructure Gas Leak Investigation - Not a safety prediction system", styles["GGSmall"]))

    def footer(canvas, doc):
        canvas.saveState()
        if demo:
            canvas.setFillColor(colors.Color(0.64, 0.15, 0.12, alpha=0.08))
            canvas.setFont("Helvetica-Bold", 46)
            canvas.translate(105 * mm, 148 * mm)
            canvas.rotate(32)
            canvas.drawCentredString(0, 0, "DEMONSTRATION DATA")
        canvas.setStrokeColor(line)
        canvas.setLineWidth(0.5)
        canvas.line(18 * mm, 15 * mm, 192 * mm, 15 * mm)
        canvas.setFillColor(muted)
        canvas.setFont("Helvetica", 7)
        canvas.drawString(18 * mm, 10 * mm, "Underground GasGuard AI - investigation report")
        canvas.drawRightString(192 * mm, 10 * mm, f"Page {doc.page}")
        canvas.restoreState()

    doc = SimpleDocTemplate(str(path), pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=16 * mm, bottomMargin=20 * mm, title=f"{inv_id} investigation report", author="Underground GasGuard AI")
    doc.build(story, onFirstPage=footer, onLaterPages=footer)

    size = path.stat().st_size
    generated_at = datetime.now(IST).isoformat(timespec="seconds")
    conn = connect()
    existing = one(conn, "SELECT id FROM generated_report WHERE investigation_id=?", (inv_id,))
    if existing:
        conn.execute(
            "UPDATE generated_report SET report_ref=?,generated_at=?,filename=?,size_bytes=?,is_demo=? WHERE investigation_id=?",
            (report_ref, generated_at, filename, size, 1 if demo else 0, inv_id),
        )
        report_id = existing["id"]
    else:
        cur = conn.execute(
            "INSERT INTO generated_report (investigation_id,report_ref,generated_at,filename,size_bytes,is_demo) VALUES (?,?,?,?,?,?)",
            (inv_id, report_ref, generated_at, filename, size, 1 if demo else 0),
        )
        report_id = cur.lastrowid
    conn.commit()
    conn.close()
    return {
        "id": report_id,
        "investigation_id": inv_id,
        "report_ref": report_ref,
        "generated_at": generated_at,
        "filename": filename,
        "size_bytes": size,
        "is_demo": demo,
        "download_url": f"/api/reports/{report_id}/download",
    }


def reports_payload() -> dict:
    conn = connect()
    data = rows(
        conn,
        """SELECT r.id,r.investigation_id,r.report_ref,r.generated_at,r.filename,r.size_bytes,r.is_demo,
                  i.infrastructure_name,i.gas_name,i.location_label,i.evidence_mode,i.status
           FROM generated_report r JOIN investigation i ON i.id=r.investigation_id
           ORDER BY r.generated_at DESC""",
    )
    conn.close()
    for d in data:
        d["is_demo"] = bool(d["is_demo"])
        d["download_url"] = f"/api/reports/{d['id']}/download"
    return {"reports": data}


def report_path(report_id: int) -> tuple[Path, dict] | None:
    conn = connect()
    r = one(conn, "SELECT * FROM generated_report WHERE id=?", (report_id,))
    conn.close()
    if not r:
        return None
    path = REPORT_DIR / r["filename"]
    if not path.exists():
        generate_report(r["investigation_id"])
        conn = connect()
        r = one(conn, "SELECT * FROM generated_report WHERE id=?", (report_id,))
        conn.close()
        path = REPORT_DIR / r["filename"] if r else path
    return path, r
