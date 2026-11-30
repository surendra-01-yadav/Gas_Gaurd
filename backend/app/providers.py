"""Provider registry, external observation storage and model registry.

The tables here are additive. They never modify the PNGRB evidence tables and
they keep real observations, model artifacts and provider state separate from
the demonstration evidence pack.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any

from .db import connect, one, rows, scalar

IST = timezone(timedelta(hours=5, minutes=30))

PROVIDERS = [
    {
        "code": "earth_engine",
        "name": "Google Earth Engine — Sentinel-5P TROPOMI",
        "role": "Hazard evidence",
        "dataset": "COPERNICUS/S5P/OFFL/L3_CH4",
        "dataset_url": "https://developers.google.com/earth-engine/datasets/catalog/COPERNICUS_S5P_OFFL_L3_CH4",
        "auth_kind": "Earth Engine OAuth credential store",
        "coverage": "India · 0.25° monthly composite grid",
        "access_state": "configured",
        "status_note": "Authentication verified; retrieve monthly India composites server-side.",
        "limitations": "Atmospheric column methane at satellite scale; clouds, aerosol and non-pipeline methane sources affect interpretation. Not an underground leak measurement.",
        "source_codes": ["satellite_methane"],
    },
    {
        "code": "carbon_mapper",
        "name": "Carbon Mapper methane plume catalogue",
        "role": "Hazard evidence",
        "dataset": "Carbon Mapper plume detections (CH4)",
        "dataset_url": "https://data.carbonmapper.org/",
        "auth_kind": "Public read API",
        "coverage": "India · point plume detections",
        "access_state": "configured",
        "status_note": "Public catalogue verified; no token required for reads.",
        "limitations": "Detected plumes are independent atmospheric observations, not pipeline ground truth. Detection coverage is sparse and not continuous.",
        "source_codes": ["carbon_mapper"],
    },
    {
        "code": "cams",
        "name": "CAMS greenhouse gas inversion",
        "role": "Supporting evidence",
        "dataset": "cams-global-greenhouse-gas-inversion",
        "dataset_url": "https://ads.atmosphere.copernicus.eu/datasets/cams-global-greenhouse-gas-inversion",
        "auth_kind": "CDS API key",
        "coverage": "India · model grid, monthly",
        "access_state": "configured",
        "status_note": "Key verified; first-guess data is model-based context, not independent satellite confirmation.",
        "limitations": "First-guess fields are model input, not observations. They must not be described as measured methane or used as labels.",
        "source_codes": ["cams_context"],
    },
    {
        "code": "nasa_earthdata",
        "name": "NASA Earthdata — EMIT methane products",
        "role": "Hazard evidence",
        "dataset": "EMIT L2B methane plume / enhancement",
        "dataset_url": "https://earthdata.nasa.gov/",
        "auth_kind": "Earthdata Login bearer token",
        "coverage": "India · targeted 60 m plume complexes",
        "access_state": "verified",
        "status_note": "Token verified against a protected EMIT granule. 16 plume-complex granules and 3,092 enhancement granules indexed for 2024–2025; 5 plume complexes inside India stored as separate evidence.",
        "limitations": "EMIT coverage is targeted, not continuous. Plume complexes are atmospheric detections, not pipeline ground truth, and are not used as Sentinel-5P training data or labels.",
        "source_codes": ["nasa_emit"],
    },
    {
        "code": "methanesat",
        "name": "MethaneSAT",
        "role": "Hazard evidence",
        "dataset": "Access pending",
        "dataset_url": "https://www.methanesat.org/",
        "auth_kind": "Approved data access",
        "coverage": "Not available",
        "access_state": "pending",
        "status_note": "Data access application submitted; approval not confirmed.",
        "limitations": "Access pending. No data are present and no integration is claimed.",
        "source_codes": [],
    },
    {
        "code": "pngrb",
        "name": "PNGRB data bank",
        "role": "Infrastructure context",
        "dataset": "CGD progress reports and NGPL register",
        "dataset_url": "https://pngrb.gov.in/data-bank/",
        "auth_kind": "Local published documents",
        "coverage": "India · state and GA level",
        "access_state": "available",
        "status_note": "30 CGD reports, 9,211 GA-month records and 37 NGPL pipelines parsed with provenance.",
        "limitations": "Infrastructure context only. No asset coordinates, route geometry or leak evidence.",
        "source_codes": ["pngrb_cgd", "pngrb_ngpl"],
    },
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS data_provider (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    dataset TEXT,
    dataset_url TEXT,
    auth_kind TEXT,
    coverage TEXT,
    access_state TEXT NOT NULL,
    status_note TEXT,
    limitations TEXT,
    last_verified_at TEXT,
    last_sync_at TEXT,
    observation_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ingestion_run (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_code TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    dataset TEXT,
    period_start TEXT,
    period_end TEXT,
    records_fetched INTEGER NOT NULL DEFAULT 0,
    records_stored INTEGER NOT NULL DEFAULT 0,
    message TEXT,
    raw_path TEXT
);
CREATE TABLE IF NOT EXISTS external_observation (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_code TEXT NOT NULL,
    source_code TEXT NOT NULL,
    dataset TEXT NOT NULL,
    gas_code TEXT NOT NULL,
    period TEXT,
    observation_date TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    grid_cell TEXT,
    value REAL,
    unit TEXT,
    uncertainty REAL,
    aerosol_optical_depth REAL,
    aerosol_height REAL,
    quality TEXT,
    quality_flag TEXT NOT NULL DEFAULT 'good',
    spatial_resolution_km REAL,
    state TEXT,
    external_id TEXT,
    raw_json TEXT,
    retrieval_at TEXT NOT NULL,
    is_demo INTEGER NOT NULL DEFAULT 0,
    UNIQUE(provider_code, dataset, external_id)
);
CREATE INDEX IF NOT EXISTS idx_external_obs_period ON external_observation(period);
CREATE INDEX IF NOT EXISTS idx_external_obs_location ON external_observation(lat, lon);
CREATE INDEX IF NOT EXISTS idx_external_obs_source ON external_observation(source_code);
CREATE INDEX IF NOT EXISTS idx_external_obs_grid ON external_observation(grid_cell, observation_date);
CREATE TABLE IF NOT EXISTS model_registry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    version TEXT NOT NULL,
    pipeline TEXT NOT NULL,
    algorithm TEXT NOT NULL,
    training_dataset TEXT NOT NULL,
    training_start TEXT,
    training_end TEXT,
    test_start TEXT,
    test_end TEXT,
    n_train INTEGER,
    n_test INTEGER,
    feature_json TEXT NOT NULL,
    params_json TEXT NOT NULL,
    metrics_json TEXT NOT NULL,
    score_distribution_json TEXT,
    limitations TEXT NOT NULL,
    artifact_path TEXT NOT NULL,
    created_at TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 0,
    UNIQUE(name, version)
);
CREATE TABLE IF NOT EXISTS model_prediction (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    model_id INTEGER NOT NULL REFERENCES model_registry(id) ON DELETE CASCADE,
    external_observation_id INTEGER REFERENCES external_observation(id) ON DELETE CASCADE,
    investigation_id TEXT,
    predicted_at TEXT NOT NULL,
    score REAL NOT NULL,
    percentile REAL,
    band TEXT NOT NULL,
    features_json TEXT,
    UNIQUE(model_id, external_observation_id)
);
CREATE INDEX IF NOT EXISTS idx_prediction_investigation ON model_prediction(investigation_id);
CREATE INDEX IF NOT EXISTS idx_prediction_observation ON model_prediction(external_observation_id, predicted_at DESC, id DESC);
"""

_INVESTIGATION_COLUMNS = {
    "period_start": "TEXT",
    "period_end": "TEXT",
    "model_id": "INTEGER",
    "inference_json": "TEXT",
}


def now_ist() -> str:
    return datetime.now(IST).isoformat(timespec="seconds")


def init_provider_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    existing = {r["name"] for r in rows(conn, "PRAGMA table_info(investigation)")}
    for column, kind in _INVESTIGATION_COLUMNS.items():
        if column not in existing:
            conn.execute(f"ALTER TABLE investigation ADD COLUMN {column} {kind}")
    stamp = now_ist()
    for item in PROVIDERS:
        conn.execute(
            """INSERT INTO data_provider (code,name,role,dataset,dataset_url,auth_kind,coverage,
                 access_state,status_note,limitations,last_verified_at,observation_count)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,0)
               ON CONFLICT(code) DO UPDATE SET name=excluded.name, role=excluded.role,
                 dataset=excluded.dataset, dataset_url=excluded.dataset_url, auth_kind=excluded.auth_kind,
                 coverage=excluded.coverage, access_state=excluded.access_state,
                 status_note=excluded.status_note, limitations=excluded.limitations,
                 last_verified_at=COALESCE(data_provider.last_verified_at, excluded.last_verified_at)""",
            (item["code"], item["name"], item["role"], item["dataset"], item["dataset_url"], item["auth_kind"],
             item["coverage"], item["access_state"], item["status_note"], item["limitations"], stamp),
        )
    conn.commit()
    conn.close()


def provider_rows() -> list[dict]:
    conn = connect()
    data = rows(conn, "SELECT * FROM data_provider ORDER BY CASE role WHEN 'Hazard evidence' THEN 0 WHEN 'Supporting evidence' THEN 1 ELSE 2 END, name")
    runs = {r["provider_code"]: r for r in rows(
        conn,
        """SELECT provider_code, MAX(finished_at) AS last_run FROM ingestion_run
           WHERE status IN ('completed','partial') GROUP BY provider_code""",
    )}
    counts = {r["provider_code"]: r for r in rows(
        conn,
        "SELECT provider_code, COUNT(*) AS n, COUNT(DISTINCT period) AS periods FROM external_observation GROUP BY provider_code",
    )}
    context_records = (
        (scalar(conn, "SELECT COUNT(*) FROM cgd_monthly") or 0)
        + (scalar(conn, "SELECT COUNT(*) FROM pipeline") or 0)
        + (scalar(conn, "SELECT COUNT(*) FROM ga") or 0)
    )
    conn.close()
    for p in data:
        p["last_sync_at"] = p["last_sync_at"] or (runs.get(p["code"], {}) or {}).get("last_run")
        p["observation_count"] = (counts.get(p["code"], {}) or {}).get("n", 0)
        p["period_count"] = (counts.get(p["code"], {}) or {}).get("periods", 0)
        if p["code"] == "pngrb":
            p["observation_count"] = int(context_records)
            p["period_count"] = 30
        p["source_codes_csv"] = ",".join(next((x["source_codes"] for x in PROVIDERS if x["code"] == p["code"]), []))
    return data


def latest_model(pipeline: str = "satellite_methane") -> dict | None:
    conn = connect()
    match = one(conn, "SELECT * FROM model_registry WHERE pipeline=? AND active=1 ORDER BY created_at DESC LIMIT 1", (pipeline,))
    conn.close()
    if not match:
        return None
    for key in ("feature_json", "params_json", "metrics_json", "score_distribution_json"):
        try:
            match[key.replace("_json", "")] = json.loads(match.pop(key) or "null")
        except ValueError:
            match[key.replace("_json", "")] = None
    return match


def model_rows() -> list[dict]:
    conn = connect()
    data = rows(conn, "SELECT * FROM model_registry ORDER BY created_at DESC")
    conn.close()
    for m in data:
        for key in ("feature_json", "params_json", "metrics_json", "score_distribution_json"):
            try:
                m[key.replace("_json", "")] = json.loads(m.pop(key) or "null")
            except ValueError:
                m[key.replace("_json", "")] = None
    return data


def register_ingestion(provider_code: str, status: str, started_at: str, finished_at: str | None,
                       dataset: str, period_start: str | None, period_end: str | None,
                       fetched: int, stored: int, message: str | None, raw_path: str | None) -> None:
    conn = connect()
    conn.execute(
        """INSERT INTO ingestion_run (provider_code,started_at,finished_at,status,dataset,period_start,period_end,
             records_fetched,records_stored,message,raw_path) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
        (provider_code, started_at, finished_at, status, dataset, period_start, period_end, fetched, stored, message, raw_path),
    )
    if status in {"completed", "partial"}:
        conn.execute(
            "UPDATE data_provider SET last_sync_at=?, observation_count=(SELECT COUNT(*) FROM external_observation WHERE provider_code=?) WHERE code=?",
            (finished_at or now_ist(), provider_code, provider_code),
        )
    conn.commit()
    conn.close()


def observation_bounds(source_codes: list[str] | None = None) -> dict:
    conn = connect()
    if source_codes:
        marks = ",".join("?" for _ in source_codes)
        row = one(conn, f"""SELECT COUNT(*) AS n, MIN(period) AS first_period, MAX(period) AS last_period,
                 COUNT(DISTINCT grid_cell) AS cells FROM external_observation
                 WHERE source_code IN ({marks}) AND is_demo=0""", tuple(source_codes))
    else:
        row = one(conn, """SELECT COUNT(*) AS n, MIN(period) AS first_period, MAX(period) AS last_period,
                 COUNT(DISTINCT grid_cell) AS cells FROM external_observation WHERE is_demo=0""")
    conn.close()
    return row or {"n": 0, "first_period": None, "last_period": None, "cells": 0}


def public_model_meta(model: dict | None) -> dict | None:
    if not model:
        return None
    return {
        "id": model.get("id"),
        "name": model.get("name"),
        "version": model.get("version"),
        "pipeline": model.get("pipeline"),
        "algorithm": model.get("algorithm"),
        "training_dataset": model.get("training_dataset"),
        "training_start": model.get("training_start"),
        "training_end": model.get("training_end"),
        "test_start": model.get("test_start"),
        "test_end": model.get("test_end"),
        "n_train": model.get("n_train"),
        "n_test": model.get("n_test"),
        "features": model.get("feature"),
        "parameters": model.get("params"),
        "metrics": model.get("metrics"),
        "score_distribution": model.get("score_distribution"),
        "limitations": model.get("limitations"),
        "created_at": model.get("created_at"),
        "artifact": (model.get("artifact_path") or "").replace("\\", "/").rsplit("/", 1)[-1] or None,
    }


def store_observations(provider_code: str, source_code: str, dataset: str, gas_code: str,
                       observations: list[dict], raw_path: str | None = None) -> int:
    """Upsert external observations. Returns the number of rows written."""
    if not observations:
        return 0
    stamp = now_ist()
    conn = connect()
    written = 0
    for obs in observations:
        external_id = obs.get("external_id")
        if external_id is None:
            external_id = f"{obs['observation_date']}:{obs['lat']:.5f}:{obs['lon']:.5f}"
        conn.execute(
            """INSERT INTO external_observation (provider_code,source_code,dataset,gas_code,period,
                 observation_date,lat,lon,grid_cell,value,unit,uncertainty,aerosol_optical_depth,
                 aerosol_height,quality,quality_flag,spatial_resolution_km,state,external_id,raw_json,
                 retrieval_at,is_demo)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)
               ON CONFLICT(provider_code,dataset,external_id) DO UPDATE SET
                 value=excluded.value, uncertainty=excluded.uncertainty,
                 aerosol_optical_depth=excluded.aerosol_optical_depth,
                 aerosol_height=excluded.aerosol_height, quality=excluded.quality,
                 quality_flag=excluded.quality_flag, raw_json=excluded.raw_json,
                 retrieval_at=excluded.retrieval_at""",
            (provider_code, source_code, dataset, gas_code, obs.get("period"), obs["observation_date"],
             obs["lat"], obs["lon"], obs.get("grid_cell"), obs.get("value"), obs.get("unit"),
             obs.get("uncertainty"), obs.get("aerosol_optical_depth"), obs.get("aerosol_height"),
             obs.get("quality"), obs.get("quality_flag", "good"), obs.get("spatial_resolution_km"),
             obs.get("state"), external_id, json.dumps(obs.get("raw")) if obs.get("raw") is not None else None,
             obs.get("retrieval_at") or stamp),
        )
        written += 1
    conn.commit()
    conn.close()
    return written


def observation_count_by_source(source_code: str) -> int:
    conn = connect()
    n = scalar(conn, "SELECT COUNT(*) FROM external_observation WHERE source_code=? AND is_demo=0", (source_code,)) or 0
    conn.close()
    return int(n)
