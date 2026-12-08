"""GasGuard AI — India gas infrastructure intelligence API.

All figures are derived from PNGRB publications retained in the SQLite
database.  Nothing here predicts safety outcomes or invents pipeline geometry.
"""
from __future__ import annotations

import json
import math
import threading
from datetime import date, datetime
from pathlib import Path

import numpy as np
from fastapi import BackgroundTasks, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from .db import connect, one, rows, scalar
from .ingestion import (
    ProviderError,
    ingest_cams,
    ingest_carbon_mapper,
    ingest_nasa_emit,
    ingest_sentinel5p,
    verify_provider,
)
from .investigations import (
    GAS_TYPES,
    INFRA_TYPES,
    availability_payload,
    create_investigation,
    findings_payload,
    generate_report,
    init_investigation_schema,
    investigation_detail,
    list_investigations,
    locations_payload,
    report_path,
    reports_payload,
    sources_payload,
)
from .layers import compare_layers, layer_catalog, layer_features, layer_timeline
from .providers import (
    init_provider_schema,
    latest_model,
    model_rows,
    observation_bounds,
    now_ist,
    provider_rows,
    public_model_meta,
)

ROOT = Path(__file__).resolve().parents[1]
GEO_PATH = ROOT / "data/geo/india_states.geojson"

app = FastAPI(
    title="GasGuard AI API",
    version="1.0.0",
    description="Source-backed India gas infrastructure intelligence. Not a safety prediction system.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173", "http://127.0.0.1:5173",
        "http://localhost:4173", "http://127.0.0.1:4173",
    ],
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["*"],
)
# Large GeoJSON layer responses (~1.3 MB per all-India pollutant layer) compress ~8-10x.
from fastapi.middleware.gzip import GZipMiddleware  # noqa: E402

app.add_middleware(GZipMiddleware, minimum_size=2048)


@app.middleware("http")
async def _origin_tag(request, call_next):
    """Automated test runs send X-GasGuard-Origin: qa so the investigations they create can be filtered out."""
    from .workspace import request_origin
    token = request_origin.set("qa" if request.headers.get("x-gasguard-origin", "").lower() == "qa" else None)
    try:
        return await call_next(request)
    finally:
        request_origin.reset(token)

init_investigation_schema()
init_provider_schema()

from .live_pipeline import (  # noqa: E402  (Pipeline B: live investigation)
    get_live,
    historical_fingerprint,
    init_live_schema,
    list_live,
    run_live_investigation,
)
from . import live_providers  # noqa: E402

init_live_schema()
from .reference_detections import init_reference_schema  # noqa: E402  (Phase 3)

init_reference_schema()
from .workspace import init_workspace_schema  # noqa: E402  (investigation workspace metadata)

init_workspace_schema()
from .pollutants import init_pollutant_schema  # noqa: E402  (multi-pollutant pipelines)

init_pollutant_schema()
from .scheduler import init_scheduler_schema, start_scheduler  # noqa: E402  (scheduled live investigations)

init_scheduler_schema()
start_scheduler()
from .validation import init_validation_schema  # noqa: E402

init_validation_schema()
from .verification import init_verification_schema  # noqa: E402

init_verification_schema()
from .governance import init_governance_schema, mark_orphaned_jobs  # noqa: E402
from .ground_truth import init_ground_truth_schema  # noqa: E402
from .monitoring import init_monitoring_schema  # noqa: E402

init_governance_schema()
init_ground_truth_schema()
init_monitoring_schema()
mark_orphaned_jobs()  # jobs left 'running' by a previous process are recorded as lost, never as successful
from .live_jobs import recover_interrupted_jobs  # noqa: E402

recover_interrupted_jobs()  # live investigations left 'running' by a stopped process -> 'interrupted' (retry possible)
from .intelligence import init_event_schema  # noqa: E402  (phase-1 intelligence: explanations, evidence fusion, events)
from .intelligence_api import router as intelligence_router  # noqa: E402

init_event_schema()
app.include_router(intelligence_router)

MONTHS = {
    "01": "January", "02": "February", "03": "March", "04": "April", "05": "May",
    "06": "June", "07": "July", "08": "August", "09": "September", "10": "October",
    "11": "November", "12": "December",
}

STATE_NAMES = [
    "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chandigarh", "Chhattisgarh",
    "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Goa", "Gujarat", "Haryana",
    "Himachal Pradesh", "Jammu and Kashmir", "Jharkhand", "Karnataka", "Kerala", "Ladakh",
    "Lakshadweep", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram",
    "Nagaland", "Odisha", "Puducherry", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu",
    "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal",
    "Andaman and Nicobar Islands",
]


def period_label(period: str) -> str:
    y, m = period.split("-")
    return f"{MONTHS[m]} {y}"


def previous_period(period: str) -> str:
    y, m = int(period[:4]), int(period[5:])
    if m == 1:
        return f"{y - 1}-12"
    return f"{y}-{m - 1:02d}"


def year_ago(period: str) -> str | None:
    y, m = int(period[:4]), int(period[5:])
    return f"{y - 1}-{m:02d}"


def pct_change(new: float | None, old: float | None) -> float | None:
    if new is None or old in (None, 0):
        return None
    return round((new - old) / old * 100, 2)


def latest_metric(conn, metric: str, period: str | None = None):
    if period:
        return scalar(conn, "SELECT value FROM national_stat WHERE metric=? AND period=?", (metric, period))
    r = one(conn, "SELECT value, period FROM national_stat WHERE metric=? ORDER BY period DESC LIMIT 1", (metric,))
    return r["value"] if r else None


def cgd_state_totals(conn, period: str) -> list[dict]:
    """Primary-state attribution: a multi-state GA is counted once, under the
    first state listed in the source.  Disclosed in methodology."""
    data = rows(
        conn,
        """SELECT ga.primary_state AS state, COUNT(*) AS ga_count,
                  SUM(c.png_achieved) AS png, SUM(c.cng_achieved) AS cng,
                  SUM(c.inchkm_achieved) AS inch_km
           FROM cgd_monthly c JOIN ga ON ga.ga_id = c.ga_id
           WHERE c.period=? AND ga.primary_state IS NOT NULL
           GROUP BY ga.primary_state""",
        (period,),
    )
    touching = rows(
        conn,
        """SELECT ga.states_json FROM cgd_monthly c JOIN ga ON ga.ga_id=c.ga_id WHERE c.period=?""",
        (period,),
    )
    touch_count: dict[str, int] = {}
    for r in touching:
        for s in json.loads(r["states_json"]):
            touch_count[s] = touch_count.get(s, 0) + 1
    by_state = {d["state"]: d for d in data}
    out = []
    for state in STATE_NAMES:
        d = by_state.get(state, {})
        out.append({
            "state": state,
            "ga_count": d.get("ga_count") or 0,
            "ga_count_touching": touch_count.get(state, 0),
            "png": d.get("png") or 0,
            "cng": d.get("cng") or 0,
            "inch_km": d.get("inch_km") or 0,
        })
    return out


def primary_share(conn, period: str) -> dict[str, str]:
    total = scalar(conn, "SELECT SUM(png_achieved) FROM cgd_monthly WHERE period=?", (period,)) or 1
    return {s["state"]: round((s["png"] or 0) / total * 100, 2) for s in cgd_state_totals(conn, period)}


@app.get("/api/health")
def health():
    conn = connect()
    n = scalar(conn, "SELECT COUNT(*) FROM cgd_monthly")
    conn.close()
    return {"status": "ok", "cgd_rows": n}


@app.get("/api/meta")
def meta():
    conn = connect()
    periods = rows(conn, "SELECT DISTINCT period FROM cgd_monthly ORDER BY period")
    latest = periods[-1]["period"]
    prev = previous_period(latest)
    docs = rows(conn, "SELECT id,doc_type,title,publisher,url,period,as_on,retrieved_at,extraction_status,validation_status FROM source_document ORDER BY doc_type, period")
    retrieved_dates = [d["retrieved_at"] for d in docs if d["retrieved_at"]]
    y, m = int(latest[:4]), int(latest[5:])
    if m == 12:
        end = date(y, 12, 31)
    else:
        from calendar import monthrange
        end = date(y, m, monthrange(y, m)[1])
    today = date.today()
    return {
        "latest_period": latest,
        "latest_label": period_label(latest),
        "previous_period": prev,
        "periods": [{"period": p["period"], "label": period_label(p["period"])} for p in periods],
        "counts": {
            "cgd_records": scalar(conn, "SELECT COUNT(*) FROM cgd_monthly"),
            "gas": scalar(conn, "SELECT COUNT(*) FROM ga"),
            "pipelines": scalar(conn, "SELECT COUNT(*) FROM pipeline"),
            "documents": scalar(conn, "SELECT COUNT(*) FROM source_document"),
            "states_with_cgd": scalar(
                conn,
                "SELECT COUNT(DISTINCT ga.primary_state) FROM cgd_monthly c JOIN ga ON ga.ga_id=c.ga_id WHERE c.period=?",
                (latest,),
            ),
        },
        "freshness": {
            "reporting_period_end": end.isoformat(),
            "days_since_period_end": (today - end).days,
            "documents_retrieved": sorted(set(retrieved_dates)),
            "state": "current" if (today - end).days <= 120 else "stale",
            "note": "Monthly CGD reports; NGPL length data is quarterly (as on June 2026).",
        },
        "documents": docs,
        "disclaimers": [
            "Figures are reproduced from PNGRB publications; where the source itself does not reconcile, the difference is shown, not adjusted.",
            "No underground pipeline route geometry is published or inferred. The map shows state boundaries and state-level statistics only.",
            "Multi-state GAs are attributed to the first state listed by PNGRB for state totals; state GA lists include every state the GA touches.",
            "This platform does not predict accidents, leaks or safety events.",
        ],
    }


@app.get("/api/overview")
def overview():
    conn = connect()
    latest = scalar(conn, "SELECT MAX(period) FROM cgd_monthly")
    prev = previous_period(latest)
    yoy = year_ago(latest)

    def stat(metric, period=None):
        return latest_metric(conn, metric, period)

    cards = []
    for metric, label, unit, fmt in [
        ("cgd_png_connections_achieved", "PNG domestic connections", "connections", "int"),
        ("cgd_cng_stations_achieved", "CNG stations", "stations", "int"),
        ("cgd_inch_km_achieved", "CGD steel pipeline", "inch-km", "int"),
        ("cgd_ga_count", "Geographical areas reporting", "GAs", "int"),
    ]:
        cur = stat(metric)
        cards.append({
            "metric": metric,
            "label": label,
            "unit": unit,
            "format": fmt,
            "value": cur,
            "mom": pct_change(cur, stat(metric, prev)),
            "yoy": pct_change(cur, stat(metric, yoy)),
            "prorata_target": stat(metric.replace("_achieved", "_prorata_target")),
        })

    ngpl = {
        "authorised_km": stat("ngpl_authorised_length_km"),
        "operational_km": stat("ngpl_operational_length_km"),
        "register_authorised_km": stat("ngpl_register_common_carrier_authorised_km"),
        "register_operating_km": stat("ngpl_register_common_carrier_operating_km"),
        "tiein_km": stat("ngpl_tiein_authorised_km"),
        "dedicated_km": stat("ngpl_dedicated_authorised_km"),
        "uc_total_km": stat("ngpl_uc_total_km"),
        "network_total_km": stat("ngpl_network_total_authorised_km"),
        "as_on": "2026-06",
        "gap_km": round((stat("ngpl_authorised_length_km") or 0) - (stat("ngpl_network_total_authorised_km") or 0), 1),
    }

    series = rows(
        conn,
        """SELECT period,
                  MAX(CASE WHEN metric='cgd_png_connections_achieved' THEN value END) AS png,
                  MAX(CASE WHEN metric='cgd_cng_stations_achieved' THEN value END) AS cng,
                  MAX(CASE WHEN metric='cgd_inch_km_achieved' THEN value END) AS inch_km
           FROM national_stat WHERE metric LIKE 'cgd_%' GROUP BY period ORDER BY period""",
    )
    states = cgd_state_totals(conn, latest)
    top_states = sorted(states, key=lambda s: s["png"], reverse=True)[:8]

    entities = rows(
        conn,
        """SELECT ga.entity AS entity, COUNT(*) AS ga_count, SUM(c.png_achieved) AS png,
                  SUM(c.cng_achieved) AS cng, SUM(c.inchkm_achieved) AS inch_km
           FROM cgd_monthly c JOIN ga ON ga.ga_id=c.ga_id WHERE c.period=?
           GROUP BY ga.entity ORDER BY png DESC""",
        (latest,),
    )
    entity_total = sum(e["png"] for e in entities) or 1
    for e in entities:
        e["share_pct"] = round(e["png"] / entity_total * 100, 2)

    checks = rows(conn, "SELECT status, COUNT(*) AS n FROM validation_result GROUP BY status")
    discrepancy = rows(
        conn,
        """SELECT check_id,label,value_a,value_b,difference,unit,status,detail
           FROM validation_result WHERE status='discrepancy' ORDER BY check_id""",
    )
    conn.close()
    return {
        "latest_period": latest,
        "latest_label": period_label(latest),
        "cards": cards,
        "ngpl": ngpl,
        "series": series,
        "top_states": top_states,
        "entities": entities[:8],
        "validation": {"counts": checks, "discrepancies": discrepancy},
    }


@app.get("/api/states")
def states():
    conn = connect()
    latest = scalar(conn, "SELECT MAX(period) FROM cgd_monthly")
    cgd = {s["state"]: s for s in cgd_state_totals(conn, latest)}
    pipeline_rows = rows(
        conn,
        "SELECT name,entity,section,authorised_length_km,operating_length_km,states_json FROM pipeline",
    )
    pip: dict[str, dict] = {}
    for p in pipeline_rows:
        for s in json.loads(p["states_json"]):
            d = pip.setdefault(s, {"pipeline_count": 0, "authorised_km": 0.0, "operating_km": 0.0})
            d["pipeline_count"] += 1
            d["authorised_km"] += p["authorised_length_km"] or 0
            d["operating_km"] += p["operating_length_km"] or 0
    out = []
    for state in STATE_NAMES:
        c = cgd.get(state, {})
        p = pip.get(state, {})
        out.append({
            "state": state,
            "cgd": {
                "ga_count": c.get("ga_count", 0),
                "ga_count_touching": c.get("ga_count_touching", 0),
                "png": c.get("png", 0),
                "cng": c.get("cng", 0),
                "inch_km": c.get("inch_km", 0),
            },
            "ngpl": {
                "pipeline_count": p.get("pipeline_count", 0),
                "authorised_km_touching": round(p.get("authorised_km", 0), 1),
                "operating_km_touching": round(p.get("operating_km", 0), 1),
                "note": "Pipeline lengths are not apportioned between states.",
            },
            "has_cgd": c.get("ga_count", 0) > 0,
            "has_ngpl": p.get("pipeline_count", 0) > 0,
        })
    conn.close()
    return {"period": latest, "period_label": period_label(latest), "states": out}


@app.get("/api/states/{state_name}")
def state_detail(state_name: str):
    if state_name not in STATE_NAMES:
        raise HTTPException(404, "Unknown state")
    conn = connect()
    latest = scalar(conn, "SELECT MAX(period) FROM cgd_monthly")
    gases = rows(
        conn,
        """SELECT ga.ga_id, ga.name, ga.entity, ga.states_json, ga.primary_state,
                  c.png_achieved, c.cng_achieved, c.inchkm_achieved,
                  c.png_prorata, c.cng_prorata, c.inchkm_prorata
           FROM cgd_monthly c JOIN ga ON ga.ga_id=c.ga_id
           WHERE c.period=? AND ga.states_json LIKE ? ORDER BY c.png_achieved DESC""",
        (latest, f'%"{state_name}"%'),
    )
    for g in gases:
        g["states"] = json.loads(g.pop("states_json"))
        g["primary"] = g["primary_state"] == state_name
    pipes = rows(
        conn,
        """SELECT section,sno,name,entity,authorised_length_km,operating_length_km,
                  under_construction_length_km,capacity_utilisation_pct,states_json
           FROM pipeline WHERE states_json LIKE ? ORDER BY authorised_length_km DESC""",
        (f'%"{state_name}"%',),
    )
    for p in pipes:
        p["states"] = json.loads(p.pop("states_json"))
    series = rows(
        conn,
        """SELECT c.period, SUM(c.png_achieved) AS png, SUM(c.cng_achieved) AS cng,
                  SUM(c.inchkm_achieved) AS inch_km
           FROM cgd_monthly c JOIN ga ON ga.ga_id=c.ga_id
           WHERE ga.primary_state=? GROUP BY c.period ORDER BY c.period""",
        (state_name,),
    )
    conn.close()
    totals = {
        "ga_count": len(gases),
        "png": sum(g["png_achieved"] or 0 for g in gases),
        "cng": sum(g["cng_achieved"] or 0 for g in gases),
        "inch_km": sum(g["inchkm_achieved"] or 0 for g in gases),
        "primary_ga_count": sum(1 for g in gases if g["primary"]),
    }
    return {
        "state": state_name,
        "period": latest,
        "period_label": period_label(latest),
        "totals": totals,
        "gas": gases,
        "pipelines": pipes,
        "series": series,
        "note": (
            "State GA totals count every GA touching the state, so multi-state GAs appear in more "
            "than one state. National totals use primary-state attribution."
        ),
    }


@app.get("/api/cgd")
def cgd_list(
    period: str | None = None,
    q: str = "",
    state: str = "",
    entity: str = "",
    sort: str = "png_achieved",
    order: str = "desc",
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
):
    conn = connect()
    latest = scalar(conn, "SELECT MAX(period) FROM cgd_monthly")
    p = period if period else latest
    if not scalar(conn, "SELECT 1 FROM cgd_monthly WHERE period=? LIMIT 1", (p,)):
        raise HTTPException(404, "Unknown period")
    sortable = {
        "ga_id", "name", "entity", "state", "png_achieved", "cng_achieved", "inchkm_achieved",
        "png_prorata", "cng_prorata", "inchkm_prorata", "png_pct", "cng_pct", "inchkm_pct",
    }
    if sort not in sortable:
        sort = "png_achieved"
    order = "ASC" if order.lower() == "asc" else "DESC"
    where = ["c.period = ?"]
    params: list = [p]
    if q:
        where.append("(ga.name LIKE ? OR ga.entity LIKE ? OR ga.ga_id LIKE ?)")
        like = f"%{q}%"
        params += [like, like, like]
    if state:
        where.append("ga.states_json LIKE ?")
        params.append(f'%"{state}"%')
    if entity:
        where.append("ga.entity = ?")
        params.append(entity)
    clause = " AND ".join(where)
    base_sql = f"""
        SELECT ga.ga_id, ga.name, ga.entity, ga.states_json, ga.primary_state,
               ga.authorised_on, c.png_achieved, c.png_prorata,
               c.cng_achieved, c.cng_prorata, c.inchkm_achieved, c.inchkm_prorata,
               c.page,
               CASE WHEN c.png_prorata > 0 THEN ROUND(c.png_achieved * 100.0 / c.png_prorata, 1) END AS png_pct,
               CASE WHEN c.cng_prorata > 0 THEN ROUND(c.cng_achieved * 100.0 / c.cng_prorata, 1) END AS cng_pct,
               CASE WHEN c.inchkm_prorata > 0 THEN ROUND(c.inchkm_achieved * 100.0 / c.inchkm_prorata, 1) END AS inchkm_pct
        FROM cgd_monthly c JOIN ga ON ga.ga_id = c.ga_id
        WHERE {clause}
    """
    total = scalar(conn, f"SELECT COUNT(*) FROM ({base_sql})", tuple(params))
    sort_expr = {
        "state": "ga.primary_state", "name": "ga.name", "ga_id": "ga.ga_id",
        "entity": "ga.entity",
    }.get(sort, f"c.{sort}" if sort in {
        "png_achieved", "cng_achieved", "inchkm_achieved",
        "png_prorata", "cng_prorata", "inchkm_prorata",
    } else sort)
    data = rows(conn, f"{base_sql} ORDER BY {sort_expr} {order} LIMIT ? OFFSET ?", tuple(params) + (limit, offset))
    for d in data:
        d["states"] = json.loads(d.pop("states_json"))
    facets = {
        "states": [r["state"] for r in rows(conn, "SELECT DISTINCT primary_state AS state FROM ga WHERE primary_state IS NOT NULL ORDER BY state")],
        "entities": [r["entity"] for r in rows(conn, "SELECT DISTINCT entity FROM ga ORDER BY entity")],
        "periods": [r["period"] for r in rows(conn, "SELECT DISTINCT period FROM cgd_monthly ORDER BY period DESC")],
    }
    conn.close()
    return {
        "period": p,
        "period_label": period_label(p),
        "total": total,
        "rows": data,
        "facets": facets,
        "attribution_note": "State filter includes every GA touching that state; state totals use primary-state attribution.",
    }


@app.get("/api/cgd/{ga_id}")
def ga_detail(ga_id: str):
    conn = connect()
    ga = one(conn, "SELECT * FROM ga WHERE ga_id=?", (ga_id,))
    if not ga:
        conn.close()
        raise HTTPException(404, "Unknown GA")
    ga["states"] = json.loads(ga.pop("states_json"))
    history = rows(
        conn,
        """SELECT period,png_target,png_prorata,png_achieved,cng_target,cng_prorata,
                  cng_achieved,inchkm_target,inchkm_prorata,inchkm_achieved,page,source_document_id
           FROM cgd_monthly WHERE ga_id=? ORDER BY period""",
        (ga_id,),
    )
    for h in history:
        h["period_label"] = period_label(h["period"])
    sources = rows(conn, "SELECT id,title,url,period,retrieved_at FROM source_document WHERE id IN (SELECT DISTINCT source_document_id FROM cgd_monthly WHERE ga_id=?)", (ga_id,))
    conn.close()
    return {"ga": ga, "history": history, "sources": sources}


@app.get("/api/pipelines")
def pipelines(
    q: str = "",
    section: str = "",
    entity: str = "",
    state: str = "",
    sort: str = "name",
    order: str = "asc",
):
    conn = connect()
    where = ["1=1"]
    params: list = []
    if q:
        where.append("(name LIKE ? OR entity LIKE ? OR states_raw LIKE ?)")
        like = f"%{q}%"
        params += [like, like, like]
    if section:
        where.append("section = ?")
        params.append(section)
    if entity:
        where.append("entity = ?")
        params.append(entity)
    if state:
        where.append("states_json LIKE ?")
        params.append(f'%"{state}"%')
    sortable = {
        "name", "entity", "section", "authorised_length_km", "operating_length_km",
        "under_construction_length_km", "capacity_utilisation_pct", "authorised_capacity_mmscmd",
        "authorisation_date", "sno",
    }
    if sort not in sortable:
        sort = "name"
    order = "ASC" if order.lower() == "asc" else "DESC"
    data = rows(conn, f"SELECT * FROM pipeline WHERE {' AND '.join(where)} ORDER BY {sort} {order}", tuple(params))
    for d in data:
        d["states"] = json.loads(d.pop("states_json"))
    totals = {
        "records": len(data),
        "authorised_length_km": round(sum(d["authorised_length_km"] or 0 for d in data), 1),
        "operating_length_km": round(sum(d["operating_length_km"] or 0 for d in data), 1),
        "under_construction_length_km": round(sum(d["under_construction_length_km"] or 0 for d in data), 1),
    }
    facets = {
        "entities": [r["entity"] for r in rows(conn, "SELECT DISTINCT entity FROM pipeline WHERE entity IS NOT NULL ORDER BY entity")],
        "sections": [r["section"] for r in rows(conn, "SELECT DISTINCT section FROM pipeline ORDER BY section")],
    }
    conn.close()
    return {"rows": data, "totals": totals, "facets": facets}


@app.get("/api/pipelines/{section}/{sno}")
def pipeline_detail(section: str, sno: int):
    conn = connect()
    p = one(conn, "SELECT * FROM pipeline WHERE section=? AND sno=?", (section, sno))
    if not p:
        conn.close()
        raise HTTPException(404, "Unknown pipeline")
    p["states"] = json.loads(p.pop("states_json"))
    source = one(conn, "SELECT id,title,url,period,as_on,retrieved_at,page_count FROM source_document WHERE id=?", (p["source_document_id"],))
    conn.close()
    return {"pipeline": p, "source": source}


@app.get("/api/analytics")
def analytics():
    conn = connect()
    latest = scalar(conn, "SELECT MAX(period) FROM cgd_monthly")
    prev = previous_period(latest)
    yoy = year_ago(latest)

    series = rows(
        conn,
        """SELECT period,
                  MAX(CASE WHEN metric='cgd_png_connections_achieved' THEN value END) AS png,
                  MAX(CASE WHEN metric='cgd_cng_stations_achieved' THEN value END) AS cng,
                  MAX(CASE WHEN metric='cgd_inch_km_achieved' THEN value END) AS inch_km,
                  MAX(CASE WHEN metric='cgd_ga_count' THEN value END) AS ga_count
           FROM national_stat GROUP BY period ORDER BY period""",
    )
    for i, s in enumerate(series):
        s["period_label"] = period_label(s["period"])
        if i == 0:
            s["png_added"] = s["cng_added"] = s["inch_added"] = None
        else:
            s["png_added"] = s["png"] - series[i - 1]["png"]
            s["cng_added"] = s["cng"] - series[i - 1]["cng"]
            s["inch_added"] = s["inch_km"] - series[i - 1]["inch_km"]

    states_now = {s["state"]: s for s in cgd_state_totals(conn, latest)}
    states_yoy = {s["state"]: s for s in cgd_state_totals(conn, yoy)} if yoy else {}
    state_growth = []
    for state, now in states_now.items():
        before = states_yoy.get(state)
        if before and now["png"]:
            state_growth.append({
                "state": state,
                "png": now["png"],
                "png_prior": before["png"],
                "yoy_pct": pct_change(now["png"], before["png"]),
                "cng": now["cng"],
                "cng_prior": before["cng"],
            })
    state_growth = [s for s in state_growth if s["yoy_pct"] is not None]

    entities = rows(
        conn,
        """SELECT ga.entity AS entity, COUNT(*) AS ga_count, SUM(c.png_achieved) AS png,
                  SUM(c.cng_achieved) AS cng, SUM(c.inchkm_achieved) AS inch_km,
                  SUM(c.png_prorata) AS png_prorata, SUM(c.cng_prorata) AS cng_prorata,
                  SUM(c.inchkm_prorata) AS inchkm_prorata
           FROM cgd_monthly c JOIN ga ON ga.ga_id=c.ga_id WHERE c.period=?
           GROUP BY ga.entity ORDER BY png DESC""",
        (latest,),
    )
    for e in entities:
        e["png_pct"] = round(e["png"] / e["png_prorata"] * 100, 1) if e["png_prorata"] else None
        e["cng_pct"] = round(e["cng"] / e["cng_prorata"] * 100, 1) if e["cng_prorata"] else None
        e["inchkm_pct"] = round(e["inch_km"] / e["inchkm_prorata"] * 100, 1) if e["inchkm_prorata"] else None

    # GA-level target vs achievement (pro-rata target) for scatter
    scatter = rows(
        conn,
        """SELECT ga.ga_id, ga.name, ga.entity, ga.primary_state AS state,
                  c.png_prorata AS target, c.png_achieved AS achieved,
                  ROUND(c.png_achieved * 100.0 / c.png_prorata, 1) AS pct
           FROM cgd_monthly c JOIN ga ON ga.ga_id=c.ga_id
           WHERE c.period=? AND c.png_prorata > 0""",
        (latest,),
    )

    ngpl_util = rows(
        conn,
        """SELECT section,sno,name,entity,design_capacity_mmscmd AS capacity,
                  monthly_gas_supplied_mmscmd AS supplied,capacity_utilisation_pct AS utilisation,
                  authorised_length_km,operating_length_km,states_json
           FROM pipeline WHERE capacity_utilisation_pct IS NOT NULL""",
    )
    for p in ngpl_util:
        p["states"] = json.loads(p.pop("states_json"))

    section_breakdown = rows(
        conn,
        """SELECT section, COUNT(*) AS pipelines,
                  SUM(authorised_length_km) AS authorised_km,
                  SUM(operating_length_km) AS operating_km,
                  SUM(under_construction_length_km) AS under_construction_km,
                  SUM(authorised_capacity_mmscmd) AS authorised_capacity,
                  SUM(monthly_gas_supplied_mmscmd) AS monthly_supplied
           FROM pipeline GROUP BY section""",
    )
    conn.close()
    return {
        "period": latest,
        "period_label": period_label(latest),
        "series": series,
        "top_states_png": sorted(states_now.values(), key=lambda s: s["png"], reverse=True)[:12],
        "state_growth": sorted(state_growth, key=lambda s: s["yoy_pct"], reverse=True)[:10],
        "entities": entities,
        "ga_target_scatter": scatter,
        "ngpl_utilisation": ngpl_util,
        "ngpl_sections": section_breakdown,
    }


@app.get("/api/documents")
def documents():
    conn = connect()
    docs = rows(
        conn,
        """SELECT d.*, (SELECT COUNT(*) FROM extraction_run e WHERE e.source_document_id=d.id) AS runs
           FROM source_document d ORDER BY d.doc_type, d.period""",
    )
    runs = rows(conn, "SELECT * FROM extraction_run ORDER BY id")
    checks = rows(conn, "SELECT * FROM validation_result ORDER BY status DESC, check_id")
    cgd_meta = json.loads((ROOT / "data/processed/cgd_parse_meta.json").read_text(encoding="utf-8"))
    parse_summary = [
        {
            "file": m["file"],
            "period": m["period"],
            "records": m["records"],
            "published": m["published"],
            "sums": m["sums"],
            "errors": m.get("errors", []),
        }
        for m in sorted(cgd_meta, key=lambda x: x["period"])
    ]
    gaps = {
        "ga_months_missing_png_target": scalar(conn, "SELECT COUNT(*) FROM cgd_monthly WHERE png_target IS NULL"),
        "ga_months_missing_cng_target": scalar(conn, "SELECT COUNT(*) FROM cgd_monthly WHERE cng_target IS NULL"),
        "ga_months_missing_inchkm_target": scalar(conn, "SELECT COUNT(*) FROM cgd_monthly WHERE inchkm_target IS NULL"),
        "gas_without_new_start_date": scalar(conn, "SELECT COUNT(*) FROM ga WHERE new_start_date IS NULL"),
        "pipeline_capacity_unavailable": scalar(conn, "SELECT COUNT(*) FROM pipeline WHERE authorised_capacity_mmscmd IS NULL"),
        "pipeline_utilisation_unavailable": scalar(conn, "SELECT COUNT(*) FROM pipeline WHERE capacity_utilisation_pct IS NULL"),
        "unparsed_state_cell": scalar(conn, "SELECT COUNT(*) FROM pipeline WHERE states_raw LIKE '%Agartala%'"),
        "multi_state_ga_months": scalar(conn, "SELECT COUNT(*) FROM cgd_monthly c JOIN ga ON ga.ga_id=c.ga_id WHERE json_array_length(ga.states_json) > 1"),
    }
    conn.close()
    return {
        "documents": docs,
        "runs": runs,
        "validation": checks,
        "parse_summary": parse_summary,
        "gaps": gaps,
        "methodology": [
            "CGD tables are fixed-layout, borderless PDF tables. Rows are anchored on the S.No token; numeric columns are assigned by right-aligned column edges derived per document; text columns use per-document x thresholds.",
            "Names, entities, GA IDs, dates and states are kept verbatim apart from whitespace and known state-name aliases (for example Uttrakhand to Uttarakhand).",
            "Published PNG and CNG totals reconcile exactly in all 30 reports. The printed inch-km total is used for headline KPIs; GA row sums differ by 1-9 inch-km in every report and that gap is shown here.",
            "NGPL pipeline records come from the August 2026 MIS register (printed page 2) with 37 rows across operational, partially commissioned and under-construction sections.",
            "The 175 km gap between the August 2026 MIS header (34,978 km) and the June 2026 Network report (34,803 km) is a cross-document source discrepancy and is deliberately left unresolved.",
            "State boundaries are generalised geoBoundaries ADM1 shapes (CC BY 2.5 IN) for display only. No pipeline route geometry, underground asset location or leak/incident data is present in the sources used.",
        ],
    }


@app.get("/api/ml/trend")
def ml_trend():
    conn = connect()
    series = rows(
        conn,
        """SELECT period, value FROM national_stat
           WHERE metric='cgd_png_connections_achieved' ORDER BY period""",
    )
    conn.close()
    values = np.array([r["value"] for r in series], dtype=float)
    periods = [r["period"] for r in series]
    additions = np.diff(values)
    points = [{"period": periods[i + 1], "label": period_label(periods[i + 1]), "added": float(additions[i])} for i in range(len(additions))]

    holdout = 6
    if len(points) < holdout + 12:
        return {"available": False, "reason": "Insufficient genuine history for a holdout baseline."}

    x = np.arange(len(points), dtype=float)
    y = np.array([p["added"] for p in points], dtype=float)
    train_x, test_x = x[:-holdout], x[-holdout:]
    train_y, test_y = y[:-holdout], y[-holdout:]

    slope, intercept = np.polyfit(train_x, train_y, 1)
    pred_test = slope * test_x + intercept
    naive_test = np.full_like(test_y, train_y[-1])
    mae = float(np.mean(np.abs(test_y - pred_test)))
    rmse = float(math.sqrt(np.mean((test_y - pred_test) ** 2)))
    naive_mae = float(np.mean(np.abs(test_y - naive_test)))
    mape = float(np.mean(np.abs((test_y - pred_test) / test_y)) * 100)
    residuals = train_y - (slope * train_x + intercept)
    sigma = float(np.std(residuals, ddof=2))

    horizon = 6
    future_x = np.arange(len(points), len(points) + horizon, dtype=float)
    future_pred = slope * future_x + intercept
    future_periods = []
    y0, m0 = int(periods[-1][:4]), int(periods[-1][5:])
    for i in range(1, horizon + 1):
        m = m0 + i
        yy = y0 + (m - 1) // 12
        mm = (m - 1) % 12 + 1
        future_periods.append(f"{yy}-{mm:02d}")

    forecast = [
        {
            "period": future_periods[i],
            "label": period_label(future_periods[i]),
            "predicted_added": max(0.0, float(future_pred[i])),
            "lower_80": max(0.0, float(future_pred[i] - 1.28 * sigma)),
            "upper_80": max(0.0, float(future_pred[i] + 1.28 * sigma)),
        }
        for i in range(horizon)
    ]

    baseline = {
        "slope_connections_per_month": float(slope),
        "intercept": float(intercept),
        "train_points": len(train_x),
        "holdout_points": holdout,
        "holdout_periods": [period_label(p) for p in periods[-holdout:]],
        "mae": round(mae, 0),
        "rmse": round(rmse, 0),
        "mape_pct": round(mape, 2),
        "naive_mae": round(naive_mae, 0),
        "beats_naive": mae < naive_mae,
        "residual_sigma": round(sigma, 0),
    }
    return {
        "available": True,
        "experimental": True,
        "target": "Net monthly additions to cumulative PNG domestic connections",
        "unit": "connections per month",
        "disclaimer": (
            "Experimental infrastructure trend baseline only. It models reported PNG connection additions; "
            "it is not a safety, accident, leak or demand forecast and must not be used for operational decisions."
        ),
        "training_series": points,
        "forecast": forecast,
        "backtest": baseline,
        "limitations": [
            "30 monthly cumulative totals yield only 29 monthly change observations.",
            "Reported additions include revisions and reporting changes at GA level; the series is not seasonally adjusted.",
            "A straight-line fit cannot represent commissioning schedules, policy shifts or entity-specific constraints.",
            "There is no incident, leak, integrity or safety data in the PNGRB CGD MIS reports used here.",
        ],
    }


@app.get("/api/search")
def search(q: str = Query("", min_length=1)):
    conn = connect()
    latest = scalar(conn, "SELECT MAX(period) FROM cgd_monthly")
    like = f"%{q}%"
    gases = rows(
        conn,
        """SELECT ga.ga_id, ga.name, ga.entity, ga.primary_state AS state
           FROM ga WHERE name LIKE ? OR entity LIKE ? OR ga_id LIKE ?
           ORDER BY name LIMIT 8""",
        (like, like, like),
    )
    pipes = rows(
        conn,
        """SELECT section, sno, name, entity FROM pipeline
           WHERE name LIKE ? OR entity LIKE ? ORDER BY name LIMIT 8""",
        (like, like),
    )
    states = [s for s in STATE_NAMES if q.lower() in s.lower()][:8]
    conn.close()
    return {"gas": gases, "pipelines": pipes, "states": states, "period": latest}


@app.get("/api/geo")
def geo():
    return FileResponse(GEO_PATH, media_type="application/geo+json")


# ---------------------------------------------------------------------------
# Investigation layer (multi-infrastructure)
# ---------------------------------------------------------------------------

def _bad_request(exc: ValueError) -> HTTPException:
    return HTTPException(status_code=400, detail=str(exc))


def _pdf_file(report_id: int) -> FileResponse:
    found = report_path(report_id)
    if not found:
        raise HTTPException(status_code=404, detail="Report not found.")
    path, meta = found
    if not path.exists():
        raise HTTPException(status_code=404, detail="Report file is missing.")
    return FileResponse(path, media_type="application/pdf", filename=meta["filename"])


@app.get("/api/infrastructure/types")
def infrastructure_types():
    return {
        "types": INFRA_TYPES,
        "gases": GAS_TYPES,
        "note": "Six infrastructure categories, each with its own gases and analysis modules. No generic methane model is applied across categories.",
    }


@app.get("/api/infrastructure/locations")
def infrastructure_locations(state: str | None = Query(None)):
    return locations_payload(state)


@app.get("/api/evidence/availability")
def evidence_availability(
    infrastructure_code: str,
    state: str | None = None,
    ga_id: str | None = None,
    lat: float | None = None,
    lon: float | None = None,
    mode: str = "real",
    gas_code: str | None = None,
    period_start: str = "2024-01-01",
    period_end: str = "2025-12-31",
    aoi: str | None = None,
    aoi_type: str | None = None,
    radius_km: float | None = None,
):
    try:
        return availability_payload(
            infrastructure_code, state, ga_id, lat, lon, mode, gas_code, period_start, period_end,
            aoi=aoi, aoi_type=aoi_type, radius_km=radius_km,
        )
    except ValueError as exc:
        raise _bad_request(exc)


@app.get("/api/sources")
def sources():
    return sources_payload()


@app.post("/api/investigations")
def post_investigation(payload: dict):
    try:
        return create_investigation(payload)
    except ValueError as exc:
        raise _bad_request(exc)


@app.get("/api/investigations")
def get_investigations(limit: int = Query(50, ge=1, le=200), mode: str | None = None):
    return list_investigations(limit=limit, mode=mode)


@app.get("/api/investigations/{inv_id}")
def get_investigation(inv_id: str):
    detail = investigation_detail(inv_id)
    if not detail:
        raise HTTPException(status_code=404, detail="Investigation not found.")
    return detail


@app.get("/api/investigations/{inv_id}/findings")
def get_investigation_findings(inv_id: str):
    try:
        return findings_payload(inv_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@app.post("/api/investigations/{inv_id}/report")
def post_investigation_report(inv_id: str):
    if not investigation_detail(inv_id):
        raise HTTPException(status_code=404, detail="Investigation not found.")
    try:
        return generate_report(inv_id)
    except ValueError as exc:
        raise _bad_request(exc)


@app.get("/api/investigations/{inv_id}/report")
def get_investigation_report(inv_id: str):
    detail = investigation_detail(inv_id)
    if not detail:
        raise HTTPException(status_code=404, detail="Investigation not found.")
    report = detail["report"] or generate_report(inv_id)
    return _pdf_file(report["id"])


@app.get("/api/reports")
def get_reports():
    return reports_payload()


@app.get("/api/reports/{report_id}/download")
def download_report(report_id: int):
    return _pdf_file(report_id)


@app.get("/api/layers")
def get_layers():
    cat = layer_catalog()
    try:
        cat["layers"].extend(_pollutant_layer_defs())
    except Exception:  # noqa: BLE001 - the methane catalog must never fail because of the pollutant tables
        pass
    return cat


def _pollutant_layer_defs() -> list[dict]:
    """One catalog entry per ingested non-methane pollutant (monthly OFFL cells, coloured by a per-pollutant ramp)."""
    from .pollutants import POLLUTANTS
    conn = connect()
    stats = {r["pollutant"]: r for r in rows(conn, """SELECT pollutant, COUNT(*) n, COUNT(DISTINCT grid_cell) cells, MIN(period) a, MAX(period) b
                                                      FROM pollutant_observation GROUP BY pollutant""")}
    conn.close()
    out = []
    for code, cfg in POLLUTANTS.items():
        if cfg["pipeline"] == "methane":
            continue
        st = stats.get(code)
        n = st["n"] if st else 0
        out.append({
            "code": f"pollutant_{code}", "name": f"Sentinel-5P {cfg['name']}", "short": f"S5P {cfg['formula']}",
            "category": "Atmospheric pollutants", "source_code": f"pollutant_{code}", "provider": "Google Earth Engine · Copernicus Sentinel-5P",
            "dataset": f"{cfg['offl']} monthly median, 27.75 km cells", "geometry_type": "point_grid_0_25_degree", "unit": cfg["unit"],
            "resolution": cfg["resolution"], "description": cfg["measures"], "limitations": cfg["notes"], "renderable": True,
            "status": "available" if n else "unavailable", "available": bool(n), "observation_count": n, "value_count": n,
            "date_coverage": {"first_period": st["a"], "last_period": st["b"], "first_date": None, "last_date": None} if st else None,
            "access_state": "available" if n else "not ingested",
            "source": {"provider": "Google Earth Engine · Copernicus Sentinel-5P", "dataset": cfg["offl"], "records": n, "grid_cells": st["cells"] if st else 0},
            "note": "Colour = position within this month's p2–p98 range for the area (legend in the layer card). Column amounts, not surface air quality.",
            "ramp": cfg["ramp"], "query_url": f"/api/layers/pollutant_{code}",
            "data_kind": "satellite measurement (vertical column, not surface air quality)", "render_kind": "points",
            "geographic_coverage": "India evidence domain (68–98° E, 6–38° N)", "last_success": None,
        })
    return out


@app.get("/api/layers/{layer_code}")
def get_layer(
    layer_code: str,
    period_start: str | None = None,
    period_end: str | None = None,
    aoi: str | None = None,
    state: str | None = None,
    lat: float | None = None,
    lon: float | None = None,
    radius_km: float | None = None,
    limit: int = Query(5000, ge=1, le=20000),
    source: str | None = None,
):
    if layer_code.startswith("pollutant_"):
        return get_pollutant_layer(layer_code[len("pollutant_"):], period=(period_start or "")[:7] or None, state=state, lat=lat, lon=lon,
                                   radius_km=radius_km, aoi=aoi)
    try:
        return layer_features(
            layer_code, period_start, period_end, aoi, state, lat, lon, radius_km, limit, source=source
        )
    except ValueError as exc:
        raise _bad_request(exc)


@app.get("/api/evidence/timeline")
def evidence_timeline(
    period_start: str | None = None,
    period_end: str | None = None,
    aoi: str | None = None,
    state: str | None = None,
    lat: float | None = None,
    lon: float | None = None,
    radius_km: float | None = None,
):
    try:
        return layer_timeline(period_start, period_end, aoi, state, lat, lon, radius_km)
    except ValueError as exc:
        raise _bad_request(exc)


@app.get("/api/evidence/compare")
def evidence_compare(
    period_start: str | None = None,
    period_end: str | None = None,
    aoi: str | None = None,
    state: str | None = None,
    lat: float | None = None,
    lon: float | None = None,
    radius_km: float | None = None,
):
    try:
        return compare_layers(period_start, period_end, aoi, state, lat, lon, radius_km)
    except ValueError as exc:
        raise _bad_request(exc)


# ---------------------------------------------------------------------------
# Real provider, model and observation endpoints
# ---------------------------------------------------------------------------

_JOBS: dict[str, dict] = {}
_JOBS_LOCK = threading.Lock()


def _start_job(key: str, runner):
    with _JOBS_LOCK:
        if (_JOBS.get(key) or {}).get("status") == "running":
            raise HTTPException(status_code=409, detail="This job is already running.")
        _JOBS[key] = {"status": "running", "started_at": now_ist()}

    from .governance import job_finish, job_start
    run_id = job_start(key, key.split(":")[0])

    def run():
        try:
            result = runner()
            with _JOBS_LOCK:
                _JOBS[key] = {"status": "completed", "started_at": _JOBS[key]["started_at"],
                              "finished_at": now_ist(), "result": result}
            # a runner that reports a failed/blocked outcome is recorded as such, never as a silent success
            st = str((result or {}).get("status", "")).upper() if isinstance(result, dict) else ""
            job_finish(run_id, "failed" if st in ("FAILED", "CREDENTIAL_REQUIRED") else "completed",
                       error=(result or {}).get("error") if isinstance(result, dict) else None)
        except Exception as exc:  # noqa: BLE001
            with _JOBS_LOCK:
                _JOBS[key] = {"status": "failed", "started_at": _JOBS[key]["started_at"],
                              "finished_at": now_ist(), "error": f"{type(exc).__name__}: {str(exc)[:300]}"}
            job_finish(run_id, "failed", error=f"{type(exc).__name__}: {str(exc)[:300]}")

    threading.Thread(target=run, daemon=True, name=f"gasguard-{key}").start()
    return {"status": "started", "job": key, "started_at": _JOBS[key]["started_at"]}


@app.get("/api/providers")
def get_providers():
    from .config import secret_state

    conn = connect()
    runs = rows(conn, "SELECT * FROM ingestion_run ORDER BY id DESC LIMIT 25")
    conn.close()
    return {
        "providers": provider_rows(),
        "models": [public_model_meta(m) for m in model_rows() if m["pipeline"] == "satellite_methane"],
        "supervised_models": [public_model_meta(m) for m in model_rows() if m["pipeline"] == "satellite_methane_supervised"],
        "bounds": {
            "sentinel5p": observation_bounds(["satellite_methane"]),
            "carbon_mapper": observation_bounds(["carbon_mapper"]),
            "cams": observation_bounds(["cams_context"]),
            "nasa_emit": observation_bounds(["nasa_emit"]),
        },
        "secrets": {key: {"configured": value.get("configured", False)} for key, value in secret_state().items()},
        "recent_runs": runs,
        "jobs": _JOBS,
        "note": "A configured token is not shown as a working integration. Access state and record counts reflect verified retrieval.",
    }


@app.post("/api/providers/{code}/verify")
def post_verify_provider(code: str):
    allowed = {"earth_engine", "carbon_mapper", "nasa_earthdata", "cams", "methanesat", "pngrb"}
    if code not in allowed:
        raise HTTPException(status_code=404, detail="Unknown provider.")
    result = verify_provider(code)
    ok = bool(result.get("ok"))
    state = "verified" if ok else ("invalid" if code == "nasa_earthdata" else "configured")
    note = result.get("reason") or ("Access verified." if ok else "Verification failed.")
    conn = connect()
    conn.execute(
        "UPDATE data_provider SET last_verified_at=?, access_state=?, status_note=? WHERE code=?",
        (now_ist(), state, note, code),
    )
    conn.commit()
    conn.close()
    return {"provider": code, "result": result, "access_state": state}


@app.post("/api/providers/{code}/sync")
def post_sync_provider(code: str, start: str = "2024-01-01", end: str = "2025-12-31"):
    if code == "earth_engine":
        runner = lambda: ingest_sentinel5p(start[:7], end[:7])
    elif code == "carbon_mapper":
        runner = lambda: ingest_carbon_mapper(start, end)
    elif code == "cams":
        runner = lambda: ingest_cams(start[:7], end[:7])
    elif code == "nasa_earthdata":
        runner = lambda: ingest_nasa_emit(start, end)
    else:
        raise HTTPException(status_code=400, detail="This provider has no sync action in this build.")
    return _start_job(f"sync:{code}", runner)


@app.get("/api/providers/jobs/{key}")
def get_job(key: str):
    job = _JOBS.get(key) or _JOBS.get(f"sync:{key}") or _JOBS.get(f"ml:{key}")
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job.")
    return {"job": key, **job}


@app.post("/api/ml/train")
def post_train_model(version: str | None = None, activate: bool = False):
    """Controlled retraining: a new version is written; existing versions are never overwritten.

    Training reads only the historical archive (Pipeline A). Live observations
    are stored in separate tables and are never used for training.
    """
    from .ml_satellite import next_version, train_model

    target = version or next_version()
    return _start_job("ml:train", lambda: train_model(version=target, activate=activate))


@app.post("/api/ml/models/{model_id}/activate")
def post_activate_model(model_id: int):
    from .ml_satellite import activate_model

    try:
        return activate_model(model_id)
    except ValueError as exc:
        raise _bad_request(exc) from exc


@app.get("/api/ml/status")
def get_ml_status():
    from .ml_supervised import load_active_supervised

    model = latest_model("satellite_methane")
    sup = load_active_supervised()
    return {
        "active_model": public_model_meta(model),
        "primary_model": ({"id": sup[0]["id"], "name": sup[0]["name"], "version": sup[0]["version"], "algorithm": sup[0]["algorithm"],
                           "kind": "supervised"} if sup else public_model_meta(model)),
        "supplementary_model": public_model_meta(model) if sup else None,
        "models": [public_model_meta(m) for m in model_rows()],
        "bounds": observation_bounds(["satellite_methane"]),
        "job": _JOBS.get("ml:train"),
        "labels": ("Supervised plume classifier trained on verified Carbon Mapper / NASA EMIT plume detections "
                   "(METHANE PLUME DETECTED vs NO VERIFIED PLUME DETECTED); no pipeline-leak labels exist."),
        "note": "Plume probabilities are calibrated on the labelled population and are not leak probabilities. "
                "Isolation Forest scores are statistical anomaly percentiles.",
    }


def _supervised_report(model_id: int | None = None) -> dict | None:
    import json as _json
    from pathlib import Path as _Path

    from .ml_supervised import supervised_models
    models = supervised_models()
    target = next((m for m in models if m["id"] == model_id), None) if model_id else next((m for m in models if m["active"]), None)
    target = target or (models[-1] if models else None)
    if not target:
        return None
    meta_path = _Path(next(r["artifact_path"] for r in model_rows() if r["id"] == target["id"])).with_suffix(".json")
    meta = _json.loads(meta_path.read_text(encoding="utf-8"))
    return meta


@app.get("/api/ml/supervised")
def get_supervised():
    """Registered supervised models, the active (primary) one, and the measured comparison."""
    from .ml_supervised import FEATURE_DEFINITIONS, PROMOTION_CRITERIA, SELECTION_RULE, supervised_models
    models = supervised_models()
    comparison = []
    for m in models:
        meta = _supervised_report(m["id"]) or {}
        r = meta.get("results", {})
        # v2.1 models were developed on matched_pure labels; for a like-for-like table every row is shown on the
        # original v2 test labels (2025-H2, 2,883 rows), and the v2.1 own-policy test is returned separately.
        same_test = r.get("test_on_v2_original_labels") or r.get("test") or {}
        comparison.append({
            "id": m["id"], "name": m["name"], "version": m["version"], "algorithm": m["algorithm"], "active": m["active"],
            "selected_as_primary": meta.get("selected_as_primary"), "dataset_version": m["training_dataset"],
            "protocol": meta.get("protocol", "v2.0"), "label_policy": meta.get("label_policy", "v2_original"),
            "test_label_set": "v2_original (2025-07..12)",
            "test_own_policy": ({k: (r.get("test") or {}).get(k) for k in ("roc_auc", "average_precision", "n", "positives")}
                                if r.get("test_on_v2_original_labels") else None),
            "spatial_cv_definition": ("mean of 2-deg and 4-deg block CV, matched_pure labels" if meta.get("protocol") == "v2.1"
                                      else "2-deg block CV, v2_original labels"),
            "test": {k: (same_test or {}).get(k) for k in ("accuracy", "precision", "recall", "f1", "roc_auc", "average_precision",
                                                                "brier", "confusion_matrix", "prevalence", "threshold", "n", "positives")},
            "validation": {k: (r.get("validation") or {}).get(k) for k in ("roc_auc", "average_precision", "precision", "recall", "f1")},
            "spatial_cv": r.get("spatial_cv"), "pr_curve": (r.get("test") or {}).get("pr_curve"),
            "training_time_s": r.get("training_time_s"), "inference_ms_per_cell": r.get("inference_ms_per_cell"),
            "meets_promotion_criteria": r.get("meets_promotion_criteria"),
            "top_features": (r.get("feature_importance") or [])[:6], "params": r.get("params"),
            "error_analysis": {k: (r.get("error_analysis") or {}).get(k) for k in ("false_positives", "false_negatives", "true_positives", "notes")},
        })
    active = next((m for m in models if m["active"]), None)
    meta = _supervised_report(active["id"]) if active else (_supervised_report() if models else None)
    return {
        "primary": active, "models": comparison, "selection_rule": SELECTION_RULE, "promotion_criteria": PROMOTION_CRITERIA,
        "feature_definitions": FEATURE_DEFINITIONS, "baselines": (meta or {}).get("baselines"),
        "dataset": {k: v for k, v in ((meta or {}).get("dataset") or {}).items() if k != "file"},
        "task": (meta or {}).get("task"),
        "limitations": ((meta or {}).get("limitations") or "").replace(
            "Probabilities are calibrated on", "Scores were Platt-scaled on").replace(
            "they are not the probability of a gas leak.",
            "Phase 2 showed this calibration does not transfer across regions, so the output is presented as a model plume "
            "score (a ranking), not as the probability of a plume or a gas leak.") or None,
        "supplementary": public_model_meta(latest_model("satellite_methane")),
        "rollback": "POST /api/ml/supervised/{id}/activate to switch versions; POST /api/ml/supervised/deactivate returns to the Isolation Forest only.",
    }


@app.post("/api/ml/supervised/train")
def post_train_supervised(activate: str = "auto"):
    """Retrain both candidates under new version ids (never overwrites). 'auto' promotes only if criteria are met."""
    from .ml_supervised import train_supervised
    if activate not in ("auto", "none"):
        raise _bad_request(ValueError("activate must be 'auto' or 'none'."))
    return _start_job("ml:train-supervised", lambda: train_supervised(activate=activate))


@app.post("/api/ml/supervised/{model_id}/activate")
def post_activate_supervised(model_id: int):
    from .ml_supervised import activate_supervised
    try:
        return activate_supervised(model_id)
    except ValueError as exc:
        raise _bad_request(exc) from exc


@app.post("/api/ml/supervised/deactivate")
def post_deactivate_supervised():
    from .ml_supervised import deactivate_supervised
    return deactivate_supervised()


@app.post("/api/ml/supervised/predict")
def post_supervised_predict(payload: dict):
    """Classify feature vectors with the active supervised model. Missing features are allowed (handled as missing)."""
    import pandas as pd

    from .ml_supervised import FEATURES, predict_frame
    items = payload.get("observations") if isinstance(payload.get("observations"), list) else [payload]
    if not items or len(items) > 500:
        raise _bad_request(ValueError("Send 1-500 observations."))
    unknown = sorted({k for it in items for k in it} - set(FEATURES) - {"id", "prev_mean_3"})
    if unknown:
        raise _bad_request(ValueError(f"Unknown features: {', '.join(unknown)}"))
    frame = pd.DataFrame([{f: it.get(f) for f in FEATURES + ["prev_mean_3"]} for it in items], dtype=float)
    out = predict_frame(frame)
    if out is None:
        raise HTTPException(status_code=409, detail="No supervised model is active.")
    pred, info = out
    reg = info["registry"]
    return {
        "model": {"id": reg["id"], "name": reg["name"], "version": reg["version"], "algorithm": info["algorithm"],
                  "threshold": info["threshold"], "status": info["status"]},
        "predictions": [{"id": it.get("id"), "predicted_class": r.predicted_class_guarded,
                         "plume_probability": round(float(r.plume_probability), 5), "missing_features": list(r.features_missing),
                         "input_validation": r.input_guard, "operating_modes": r.mode_classes,
                         "contributions": list(r.contributions)} for it, r in zip(items, pred.itertuples())],
        "input_validation_rules": "guard-v1: physically impossible values are treated as missing; a cell without XCH4, without any "
                                  "spatial methane contrast, or with more than 40% of inputs missing is INSUFFICIENT EVIDENCE (neither "
                                  "positive nor negative); inputs outside the development-data range are reported as outside validated conditions.",
        "meaning": "Model plume score: Platt-scaled on labelled 2025 data where most plumes were at already-known sites. Phase-2 tests showed this calibration does not transfer reliably across regions, so read it as a ranking score, not as the probability that a plume or a leak is present.",
    }


@app.get("/api/observations")
def get_observations(
    source_code: str | None = None,
    period_start: str | None = None,
    period_end: str | None = None,
    bbox: str | None = None,
    limit: int = Query(3000, ge=1, le=20000),
):
    where = ["is_demo=0"]
    params: list = []
    if source_code:
        where.append("source_code=?")
        params.append(source_code)
    if period_start:
        where.append("period>=?")
        params.append(period_start[:7])
    if period_end:
        where.append("period<=?")
        params.append(period_end[:7])
    if bbox:
        try:
            west, south, east, north = [float(v) for v in bbox.split(",")]
        except ValueError as exc:
            raise _bad_request(ValueError("bbox must be west,south,east,north.")) from exc
        where += ["lon>=?", "lon<=?", "lat>=?", "lat<=?"]
        params += [west, east, south, north]
    conn = connect()
    data = rows(
        conn,
        f"""SELECT id,provider_code,source_code,dataset,period,observation_date,lat,lon,value,unit,
                   uncertainty,quality_flag,state,external_id
            FROM external_observation WHERE {' AND '.join(where)}
            ORDER BY observation_date DESC, id DESC LIMIT ?""",
        tuple(params) + (limit,),
    )
    conn.close()
    return {
        "observations": data,
        "returned": len(data),
        "limit": limit,
        "note": "Real provider observations only. Satellite values are atmospheric, not underground measurements.",
    }


# ---------------------------------------------------------------------------
# Pipeline B — live investigation
# ---------------------------------------------------------------------------

@app.get("/api/live/providers")
def get_live_providers():
    return {
        "providers": live_providers.provider_status(),
        "live_max_age_days": live_providers.LIVE_MAX_AGE_DAYS,
        "classification": {
            "LIVE": f"Retrieved from the provider for this investigation; newest observation at most {live_providers.LIVE_MAX_AGE_DAYS} days old.",
            "DELAYED": f"Retrieved for this investigation, but the newest observation is older than {live_providers.LIVE_MAX_AGE_DAYS} days.",
            "HISTORICAL": "From the stored 2024–2025 archive (Pipeline A). Used for training, baselines and comparison only.",
            "UNAVAILABLE": "The provider could not supply an observation. Historical data are not substituted.",
        },
    }


@app.post("/api/live/investigations")
def post_live_investigation(payload: dict):
    try:
        return run_live_investigation(payload)
    except ValueError as exc:
        raise _bad_request(exc) from exc


@app.get("/api/live/investigations")
def get_live_investigations(limit: int = Query(50, ge=1, le=200)):
    return {"investigations": list_live(limit)}


@app.get("/api/live/anomaly-timeline")
def get_anomaly_timeline(lat: float, lon: float, radius_km: float = Query(60.0, ge=10, le=150),
                         context_km: float = Query(150.0, ge=10, le=300)):
    """Stored, measured Sentinel-5P CH4 frames around a location (monthly archive + live windows) for playback."""
    from .anomaly_timeline import anomaly_timeline
    try:
        return anomaly_timeline(lat, lon, radius_km, context_km)
    except ValueError as exc:
        raise _bad_request(exc) from exc


@app.get("/api/live/visual-calibration")
def get_visual_calibration():
    """Archive-derived colour scale for Sentinel-5P CH4 seasonal deviation (cached, versioned, recomputed on data change)."""
    from .visual_calibration import calibration
    try:
        return calibration()
    except ValueError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@app.get("/api/live/investigations/{inv_id}")
def get_live_investigation(inv_id: str):
    found = get_live(inv_id)
    if not found:
        raise HTTPException(status_code=404, detail="Unknown live investigation.")
    return found


@app.post("/api/live/investigations/{inv_id}/refresh")
def post_live_refresh(inv_id: str):
    """Re-request the newest observations for the same area as a NEW investigation."""
    found = get_live(inv_id)
    if not found:
        raise HTTPException(status_code=404, detail="Unknown live investigation.")
    loc = dict(found["location"])
    payload = {"refresh": True, "parent_id": inv_id, "location": _location_payload(loc)}
    try:
        return run_live_investigation(payload)
    except ValueError as exc:
        raise _bad_request(exc) from exc


def _location_payload(loc: dict) -> dict:
    kind = loc.get("kind")
    if kind in {"state", "ga"} and loc.get("state"):
        return {"kind": "state", "state": loc["state"], "label": loc.get("label")}
    return {"kind": "polygon", "geojson": loc.get("geojson"), "label": loc.get("label")}


@app.post("/api/live/jobs")
def post_live_job(payload: dict):
    """Start a live investigation in the background; poll /api/live/jobs/{id} for real stage progress."""
    from .live_jobs import start_job
    from .live_pipeline import resolve_location

    try:
        resolve_location(payload.get("location") or payload)  # validate before starting
    except ValueError as exc:
        raise _bad_request(exc) from exc
    return start_job(payload)


@app.post("/api/live/investigations/{inv_id}/refresh-job")
def post_live_refresh_job(inv_id: str):
    from .live_jobs import start_job

    found = get_live(inv_id)
    if not found:
        raise HTTPException(status_code=404, detail="Unknown live investigation.")
    return start_job({"refresh": True, "parent_id": inv_id, "location": _location_payload(dict(found["location"])),
                      "pollutant": found.get("pollutant") or "CH4"})


@app.get("/api/live/jobs/{job_id}")
def get_live_job(job_id: str):
    from .live_jobs import get_job

    job = get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job.")
    return job


@app.post("/api/live/jobs/{job_id}/retry")
def post_retry_live_job(job_id: str):
    """Re-run an interrupted / failed / timed-out live investigation from the beginning (newest available data)."""
    from .live_jobs import retry_job

    try:
        job = retry_job(job_id)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job.")
    return job


@app.post("/api/live/jobs/{job_id}/cancel")
def post_cancel_live_job(job_id: str):
    from .live_jobs import cancel_job

    job = cancel_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Unknown job.")
    return job


@app.get("/api/live/investigations/{inv_id}/report")
def get_live_report(inv_id: str, regenerate: bool = False):
    from .live_report import generate_live_report

    try:
        path = generate_live_report(inv_id, force=regenerate)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return FileResponse(path, media_type="application/pdf", filename=path.name)


@app.post("/api/live/investigations/{inv_id}/snapshots")
async def post_live_snapshot(inv_id: str, request: Request):
    """Attach the application's rendered view of a finding (3D anomaly view or map) to the investigation's PDF report."""
    from .report_snapshots import MAX_BYTES, SnapshotError, save_snapshot

    if int(request.headers.get("content-length") or 0) > MAX_BYTES * 4 // 3 + 4096:
        raise HTTPException(status_code=413, detail="Snapshot larger than 4 MB.")
    found = get_live(inv_id)
    if not found:
        raise HTTPException(status_code=404, detail="Unknown live investigation.")
    try:
        payload = await request.json()
        if not isinstance(payload, dict):
            raise SnapshotError("JSON object expected.")
        meta = save_snapshot(inv_id, found, payload)
    except SnapshotError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid JSON.") from exc
    return {k: v for k, v in meta.items() if k != "path"}  # the next report download regenerates with it


@app.get("/api/live/investigations/{inv_id}/snapshots")
def get_live_snapshots(inv_id: str):
    from .report_snapshots import list_snapshots

    return {"snapshots": [{k: v for k, v in m.items() if k != "path"} for m in list_snapshots(inv_id)]}


@app.delete("/api/live/investigations/{inv_id}/snapshots/{kind}/{ref}")
def delete_live_snapshot(inv_id: str, kind: str, ref: str):
    from .report_snapshots import SnapshotError, delete_snapshot

    try:
        hit = delete_snapshot(inv_id, kind, ref)
    except SnapshotError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not hit:
        raise HTTPException(status_code=404, detail="No such snapshot.")
    from .report_snapshots import touch_marker

    touch_marker(inv_id)  # the next report download regenerates without it
    return {"deleted": True}


@app.get("/api/live/reports")
def get_live_reports():
    from .live_report import list_live_reports

    return {"reports": list_live_reports()}


@app.get("/api/live/geocode")
def get_live_geocode(q: str = Query(..., min_length=2, max_length=120)):
    try:
        found = live_providers.geocode(q)
    except live_providers.ProviderUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"places": found["data"]["places"], "retrieved_at": found["retrieved_at"], "cache_hit": found["cache_hit"],
            "provider": "OpenStreetMap Nominatim"}


@app.get("/api/live/place")
def get_live_place(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180)):
    """OpenStreetMap place name at a coordinate (reverse geocoding). 503 when the provider is unreachable."""
    try:
        found = live_providers.reverse_geocode(lat, lon)
    except live_providers.ProviderUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {**found["data"], "retrieved_at": found["retrieved_at"], "cache_hit": found["cache_hit"]}


@app.get("/api/live/integrity")
def get_live_integrity():
    return historical_fingerprint()


@app.post("/api/live/providers/{code}/block")
def post_block_provider(code: str, blocked: bool = True):
    """Outage simulation for testing; only enabled when GASGUARD_TEST_MODE=1."""
    import os

    if os.getenv("GASGUARD_TEST_MODE") != "1":
        raise HTTPException(status_code=403, detail="Provider blocking is only available in test mode.")
    try:
        live_providers.set_runtime_block(code, blocked)
    except ValueError as exc:
        raise _bad_request(exc) from exc
    return {"provider": code, "blocked": blocked, "blocked_providers": sorted(live_providers.blocked_providers())}


# ---------------------------------------------------------------------------
# Phase 3: TROPOMI-scale reference detections (SRON / CAMS) and benchmark
# ---------------------------------------------------------------------------

@app.get("/api/reference/summary")
def get_reference_summary():
    from .reference_detections import summary
    return summary()


@app.post("/api/reference/ingest")
def post_reference_ingest():
    """Idempotent incremental ingestion of SRON weekly CSVs and the CAMS archive (background job)."""
    from .reference_detections import ingest_all
    return _start_job("reference:ingest", ingest_all)


@app.get("/api/reference/events")
def get_reference_events(period_start: str | None = None, period_end: str | None = None, source: str | None = None,
                         state: str | None = None, limit: int = Query(2000, ge=1, le=20000)):
    from .layers import resolve_area_geometry
    from .reference_detections import reference_layer_features
    if source and source not in ("sron_weekly", "cams_hotspot"):
        raise _bad_request(ValueError("source must be sron_weekly or cams_hotspot."))
    geometry = resolve_area_geometry(state=state, lat=None, lon=None, aoi=None, radius_km=None) if state else None
    return reference_layer_features(period_start, period_end, geometry, source, limit)


@app.get("/api/reference/benchmark")
def get_reference_benchmark():
    """Stored outputs of app.reference_benchmark.run_all (nothing is recomputed on request)."""
    import json as _json
    from pathlib import Path as _Path
    folder = _Path(__file__).resolve().parents[1] / "data/processed/benchmark"
    out = {}
    for name in ("summary", "india_coverage", "benchmark", "native_scale", "live_comparison", "training_readiness"):
        f = folder / f"{name}.json"
        out[name] = _json.loads(f.read_text(encoding="utf-8")) if f.exists() else None
    if out.get("india_coverage"):
        out["india_coverage"].pop("clusters", None)
    return out


# ---------------------------------------------------------------------------
# Investigation workspace: search, archive/bookmark/notes, comparison, timeline, dashboard
# ---------------------------------------------------------------------------

@app.get("/api/workspace/investigations")
def get_workspace_investigations(q: str | None = None, kind: str | None = None, status: str | None = None,
                                 state: str | None = None, date_from: str | None = None, date_to: str | None = None,
                                 quality: str | None = None, bookmarked: bool = False, include_archived: bool = False,
                                 origin: str | None = None, sort: str = "newest",
                                 limit: int = Query(50, ge=1, le=500), offset: int = Query(0, ge=0)):
    from .workspace import STATUSES, search
    if kind not in (None, "", "live", "historical"):
        raise _bad_request(ValueError("kind must be live or historical."))
    if status and status not in STATUSES:
        raise _bad_request(ValueError(f"status must be one of {', '.join(STATUSES)}."))
    if sort not in ("newest", "oldest", "score", "location"):
        raise _bad_request(ValueError("sort must be newest, oldest, score or location."))
    return search(q, kind, status, state, date_from, date_to, quality, bookmarked, include_archived, origin, sort, limit, offset)


@app.post("/api/workspace/investigations/{kind}/{inv_id}/meta")
def post_workspace_meta(kind: str, inv_id: str, payload: dict):
    from .workspace import update_meta
    try:
        return update_meta(kind, inv_id, payload.get("archived"), payload.get("bookmarked"), payload.get("note"))
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise _bad_request(exc) from exc


@app.post("/api/workspace/archive")
def post_workspace_archive(payload: dict):
    """Hide (or unhide) investigations from default lists. Reversible; never deletes anything."""
    from .workspace import bulk_archive
    try:
        return bulk_archive(payload.get("items") or [], bool(payload.get("archived", True)))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@app.post("/api/workspace/compare")
def post_workspace_compare(payload: dict):
    from .workspace import compare
    try:
        return compare(payload.get("items") or [])
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise _bad_request(exc) from exc


@app.get("/api/workspace/timeline")
def get_workspace_timeline(lat: float, lon: float, radius_km: float = 50.0, include_archived: bool = False):
    from .workspace import timeline
    try:
        return timeline(lat, lon, radius_km, include_archived)
    except ValueError as exc:
        raise _bad_request(exc) from exc


@app.get("/api/workspace/dashboard")
def get_workspace_dashboard(include_archived: bool = False):
    from .workspace import dashboard
    return dashboard(include_archived)


# ---------------------------------------------------------------------------
# Cities (GeoNames cities1000, CC BY 4.0): every populated place >= 1000 people, grouped by app state boundaries
# ---------------------------------------------------------------------------

@app.get("/api/geo/cities")
def get_geo_cities(state: str | None = Query(None, max_length=80), min_population: int = Query(0, ge=0), limit: int = Query(5000, ge=1, le=10000),
                   district: str | None = Query(None, max_length=80)):
    from .cities import cities_for_state
    return cities_for_state(state, min_population, limit, district)


@app.get("/api/geo/coverage")
def get_geo_coverage():
    from .cities import coverage
    return coverage()


@app.get("/api/geo/districts")
def get_geo_districts(state: str = Query(..., min_length=2, max_length=80)):
    from .cities import districts_for_state
    return districts_for_state(state)


@app.get("/api/geo/cities/search")
def get_geo_city_search(q: str = Query(..., min_length=2, max_length=80), limit: int = Query(20, ge=1, le=100)):
    from .cities import search_cities
    return {"query": q, "cities": search_cities(q, limit)}


# ---------------------------------------------------------------------------
# Multi-pollutant pipelines (app.pollutants): registry status, preprocessing reports, ingestion, baselines
# ---------------------------------------------------------------------------

@app.get("/api/pollutants")
def get_pollutants():
    from .pollutants import status
    return {"pollutants": status(),
            "note": "Each pollutant has its own product, preprocessing, baseline and method. Only methane has labelled data "
                    "for supervised training; the others use a statistical seasonal-baseline detector."}


@app.get("/api/pollutants/{code}/report")
def get_pollutant_report(code: str):
    from .pollutants import report
    try:
        return report(code)
    except ValueError as exc:
        raise _bad_request(exc) from exc


@app.get("/api/pollutants/{code}/model")
def get_pollutant_model(code: str):
    import json as _json
    from pathlib import Path as _Path
    from .pollutants import _cfg
    try:
        cfg = _cfg(code)
    except ValueError as exc:
        raise _bad_request(exc) from exc
    if cfg["pipeline"] == "methane":
        return {"pollutant": "CH4", "see": "/api/ml/supervised"}
    conn = connect()
    regs = rows(conn, "SELECT id, name, version, algorithm, active, created_at, artifact_path FROM model_registry WHERE pipeline=? ORDER BY id",
                (f"pollutant_{code.upper()}",))
    conn.close()
    for r in regs:
        p = _Path(r.pop("artifact_path"))
        r["metadata"] = _json.loads(p.read_text(encoding="utf-8")) if p.exists() else None
    return {"pollutant": code.upper(), "models": regs}


@app.post("/api/pollutants/{code}/ingest")
def post_pollutant_ingest(code: str):
    from .pollutants import _cfg, evaluate_and_register, ingest
    try:
        _cfg(code)
    except ValueError as exc:
        raise _bad_request(exc) from exc

    def run():
        rep = ingest(code)
        return {"ingest": rep, "model": evaluate_and_register(code)}
    return _start_job(f"pollutant:{code.upper()}", run)


@app.get("/api/layers/pollutant/{code}")
def get_pollutant_layer(code: str, period: str | None = None, state: str | None = None, lat: float | None = None,
                        lon: float | None = None, radius_km: float | None = None, aoi: str | None = None):
    """Historical monthly cells for one pollutant with a colour-ramp position (p2-p98 of the returned set)."""
    from .layers import resolve_area_geometry
    from .pollutants import POLLUTANTS, _cfg
    try:
        cfg = _cfg(code)
    except ValueError as exc:
        raise _bad_request(exc) from exc
    if cfg["pipeline"] == "methane":
        raise _bad_request(ValueError("Use /api/layers/s5p_ch4 for methane."))
    conn = connect()
    if not period:
        r = one(conn, "SELECT MAX(period) p FROM pollutant_observation WHERE pollutant=?", (code.upper(),))
        period = r["p"] if r else None
    data = rows(conn, "SELECT grid_cell, lat, lon, value, n_valid FROM pollutant_observation WHERE pollutant=? AND period=?", (code.upper(), period)) if period else []
    conn.close()
    geometry = resolve_area_geometry(state=state, lat=lat, lon=lon, aoi=aoi, radius_km=radius_km) if (state or aoi or lat is not None) else None
    if geometry is not None and data:
        import shapely
        import numpy as np
        inside = shapely.intersects_xy(geometry, np.array([d["lon"] for d in data]), np.array([d["lat"] for d in data]))
        data = [d for d, k in zip(data, inside) if k]
    vals = sorted(d["value"] for d in data)
    lo = vals[int(0.02 * (len(vals) - 1))] if vals else 0
    hi = vals[int(0.98 * (len(vals) - 1))] if vals else 1
    feats = [{"type": "Feature", "geometry": {"type": "Point", "coordinates": [d["lon"], d["lat"]]},
              "properties": {"kind": "pollutant_cell", "layer": f"pollutant_{code.upper()}", "pollutant": code.upper(), "value": round(d["value"], 4), "ramp": cfg["ramp"],
                             "unit": cfg["unit"], "period": period, "n_valid": d["n_valid"],
                             "ramp_t": max(0.0, min(1.0, (d["value"] - lo) / (hi - lo))) if hi > lo else 0.5}} for d in data]
    return {"type": "FeatureCollection", "features": feats,
            "metadata": {"pollutant": code.upper(), "name": cfg["name"], "unit": cfg["unit"], "period": period, "matched": len(feats),
                         "returned": len(feats), "truncated": False, "legend": {"min": lo, "max": hi, "ramp": cfg["ramp"]},
                         "product": cfg["offl"], "aggregation": "monthly median, 27.75 km cells", "measures": cfg["measures"],
                         "note": cfg["notes"]}}


# ---------------------------------------------------------------------------
# Scheduled live investigations (app.scheduler)
# ---------------------------------------------------------------------------

@app.get("/api/live/watches")
def get_live_watches():
    from .scheduler import list_watches, status
    return {"scheduler": status(), "watches": list_watches()}


@app.post("/api/live/watches")
def post_live_watch(payload: dict):
    from .scheduler import create_watch
    try:
        return create_watch(payload.get("pollutant") or "CH4", payload.get("location") or {}, str(payload.get("label") or ""),
                            float(payload.get("interval_hours") or 24))
    except (ValueError, TypeError) as exc:
        raise _bad_request(exc) from exc


@app.patch("/api/live/watches/{wid}")
def patch_live_watch(wid: int, payload: dict):
    from .scheduler import update_watch
    try:
        return update_watch(wid, payload.get("enabled"), payload.get("interval_hours"))
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Unknown watch.") from exc
    except (ValueError, TypeError) as exc:
        raise _bad_request(exc) from exc


@app.delete("/api/live/watches/{wid}")
def delete_live_watch(wid: int):
    """Deletes the schedule only; investigations it produced are kept."""
    from .scheduler import delete_watch
    if not delete_watch(wid):
        raise HTTPException(status_code=404, detail="Unknown watch.")
    return {"deleted": wid, "investigations_kept": True}


@app.post("/api/live/watches/run-due")
def post_live_watches_run_due():
    """Run every due watch now (the background thread does this every minute when enabled)."""
    from .scheduler import run_due
    return {"started": run_due()}


# ---------------------------------------------------------------------------
# Independent-reference validation of the pollutant pipelines (app.validation)
# ---------------------------------------------------------------------------

@app.get("/api/pollutants/{code}/validation")
def get_pollutant_validation(code: str):
    from .pollutants import _cfg
    from .validation import latest
    try:
        _cfg(code)
    except ValueError as exc:
        raise _bad_request(exc) from exc
    res = latest(code)
    return res or {"pollutant": code.upper(), "status": "not yet validated", "checks": []}


@app.post("/api/pollutants/{code}/validate")
def post_pollutant_validate(code: str):
    from .pollutants import _cfg
    from .validation import validate
    try:
        if _cfg(code)["pipeline"] == "methane":
            raise ValueError("Methane is validated by the Phase 3 reference benchmark (/api/reference/benchmark).")
    except ValueError as exc:
        raise _bad_request(exc) from exc
    return _start_job(f"validate:{code.upper()}", lambda: validate(code))


# ---------------------------------------------------------------------------
# Verification: authoritative confirmation records (the ONLY route to "confirmed emission")
# ---------------------------------------------------------------------------

@app.get("/api/verification/confirmations")
def get_confirmations():
    from .verification import init_verification_schema
    init_verification_schema()
    conn = connect()
    data = rows(conn, "SELECT * FROM emission_confirmation ORDER BY id DESC")
    conn.close()
    return {"confirmations": data, "note": "Only records listed here can turn a satellite anomaly into a confirmed emission."}


@app.post("/api/verification/confirmations")
def post_confirmation(payload: dict):
    """Register an authoritative confirmation (ground measurement, inspection, operator or incident report)."""
    from datetime import datetime as _dt, timezone as _tz
    from .pollutants import POLLUTANTS
    try:
        pol = str(payload["pollutant"]).upper()
        lat, lon = float(payload["lat"]), float(payload["lon"])
        kind, source, ref = str(payload["kind"]), str(payload["source"]).strip(), str(payload["reference"]).strip()
        vf, vt = str(payload["valid_from"])[:10], str(payload["valid_to"])[:10]
        radius = float(payload.get("radius_km") or 15)
    except (KeyError, TypeError, ValueError) as exc:
        raise _bad_request(ValueError(f"Missing or invalid field: {exc}")) from exc
    if pol not in POLLUTANTS or not (6 <= lat <= 38 and 68 <= lon <= 98) or not (0.5 <= radius <= 50):
        raise _bad_request(ValueError("pollutant, coordinates (India) or radius_km (0.5-50) out of range"))
    if kind not in ("ground_measurement", "inspection_record", "operator_report", "incident_report", "independent_measurement"):
        raise _bad_request(ValueError("kind must be ground_measurement, inspection_record, operator_report, incident_report or independent_measurement"))
    if len(source) < 3 or len(ref) < 3:
        raise _bad_request(ValueError("source and reference (document id, URL or record number) are required"))
    conn = connect()
    cur = conn.execute("""INSERT INTO emission_confirmation (pollutant,lat,lon,radius_km,valid_from,valid_to,kind,source,reference,added_by,added_at)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?)""", (pol, lat, lon, radius, vf, vt, kind, source[:200], ref[:300], str(payload.get("added_by") or "")[:80],
                                                           _dt.now(_tz.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")))
    conn.commit()
    rid = cur.lastrowid
    conn.close()
    return {"id": rid}


# ---------------------------------------------------------------------------
# Geographic context around a detection (app.context): measured thermal, places, plants, street imagery
# ---------------------------------------------------------------------------

def _india_point(lat: float, lon: float) -> None:
    if not (5 <= lat <= 38 and 66 <= lon <= 99):
        raise HTTPException(status_code=400, detail="Coordinates must be within the India domain.")


@app.get("/api/context/location")
def get_context_location(lat: float, lon: float):
    from .context import location
    _india_point(lat, lon)
    return location(lat, lon)


@app.get("/api/context/thermal")
def get_context_thermal(lat: float, lon: float, days: int = Query(90, ge=16, le=365)):
    from .context import landsat_thermal
    _india_point(lat, lon)
    try:
        return landsat_thermal(lat, lon, days)
    except Exception as exc:  # noqa: BLE001 - provider failure is reported, never replaced
        return {"available": False, "reason": f"Landsat query failed: {type(exc).__name__}: {str(exc)[:160]}"}


@app.get("/api/context/thermal/tiles/{token}/{z}/{x}/{y}")
def get_context_thermal_tile(token: str, z: int, x: int, y: int):
    from fastapi import Response
    from .context import tile
    if len(token) > 40 or not all(c.isalnum() or c in "-_" for c in token) or not (0 <= z <= 20):
        raise HTTPException(status_code=400, detail="bad tile request")
    t = tile(token, z, x, y)
    if t is None:
        raise HTTPException(status_code=404, detail="tile unavailable or expired")
    return Response(content=t[0], media_type=t[1], headers={"Cache-Control": "max-age=3600"})


@app.get("/api/context/ecostress")
def get_context_ecostress(lat: float, lon: float):
    """Latest stored ECOSTRESS processing outcome at a point (stages recorded separately; only VALID_OBSERVATION is thermal evidence)."""
    from .ecostress import latest
    _india_point(lat, lon)
    return latest(lat, lon) or {"stage": "NOT_PROCESSED", "status": "unavailable", "thermal_evidence": False,
                                "detail": "no ECOSTRESS granule has been processed for this point; discovery alone is not a measurement"}


@app.post("/api/context/ecostress")
def post_context_ecostress(lat: float, lon: float, days: int = Query(30, ge=1, le=90)):
    """Discover, download (server-side Earthdata token), validate and read ECOSTRESS LST pixels at a point."""
    from .ecostress import process_point
    _india_point(lat, lon)
    r = process_point(lat, lon, days=days)
    return {**r, "thermal_evidence": r.get("stage") == "VALID_OBSERVATION"}


@app.get("/api/evidence/reference")
def get_reference_evidence(lat: float, lon: float, at: str = Query(..., min_length=7, max_length=30, pattern=r"^\d{4}-\d{2}(-\d{2}(T[0-9:.]+Z?)?)?$"),
                           pollutant: str = Query("CH4", pattern=r"^[A-Za-z0-9_]{2,8}$"), monthly: bool = False):
    """Reference evidence at a point and time in five non-equivalent categories (plumes, surface context, thermal, confirmation, missing)."""
    from .reference_evidence import gather
    _india_point(lat, lon)
    return gather(lat, lon, at, pollutant=pollutant, monthly=monthly)


@app.get("/api/ground-truth/crosssource")
def get_crosssource():
    """Cross-source duplicate decisions and independent-acquisition counts for methane-plume reference records."""
    from .provenance import summary
    return summary()


@app.post("/api/ground-truth/crosssource/rebuild")
def post_crosssource_rebuild():
    from .provenance import rebuild
    return rebuild()


@app.get("/api/context/street")
def get_context_street(lat: float, lon: float, radius_km: float = Query(1.0, ge=0.2, le=3.0), limit: int = Query(12, ge=1, le=20)):
    from .context import street_imagery
    _india_point(lat, lon)
    return street_imagery(lat, lon, radius_km=radius_km, limit=limit)


@app.get("/api/live/current")
def get_live_current(hours: float = Query(24, ge=1, le=168)):
    """Only investigations created in the last `hours` whose observation is not stale (the live workstation view)."""
    from datetime import datetime as _dt, timedelta as _td, timezone as _tz
    from .verification import freshness_state
    since = (_dt.now(_tz.utc) - _td(hours=hours)).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    out = []
    for it in list_live(500):
        if (it.get("created_at") or "") < since:
            continue
        t = it.get("observation_time")
        st = freshness_state(it.get("pollutant") or "CH4", _dt.fromisoformat(t.replace("Z", "+00:00")) if t else None)
        if st["state"] == "STALE":
            continue
        out.append({**it, "freshness_now": st})
    return {"investigations": out, "window_hours": hours,
            "note": "Archived and stale investigations are excluded here; they remain stored and are listed in the Workspace."}


# ---------------------------------------------------------------------------
# ML governance, experiments, ground truth, monitoring and the job audit trail
# ---------------------------------------------------------------------------

@app.get("/api/ml/registry")
def get_ml_registry():
    from .governance import STATUSES, registry
    return {"statuses": STATUSES, "models": registry(),
            "rule": "New models are EXPERIMENTAL or CANDIDATE. ACTIVE only via an explicit promotion that passes the model's documented gate."}


@app.get("/api/ml/experiments")
def get_ml_experiments(limit: int = Query(50, ge=1, le=500)):
    from .governance import init_governance_schema
    init_governance_schema()
    conn = connect()
    data = rows(conn, "SELECT * FROM ml_experiment ORDER BY id DESC LIMIT ?", (limit,))
    conn.close()
    for d in data:
        d["summary"] = json.loads(d.pop("summary_json") or "{}")
    return {"experiments": data}


@app.get("/api/ml/experiments/{exp_id}")
def get_ml_experiment(exp_id: int):
    from pathlib import Path as _P
    from .governance import init_governance_schema
    init_governance_schema()
    conn = connect()
    r = one(conn, "SELECT record_path FROM ml_experiment WHERE id=?", (exp_id,))
    conn.close()
    if not r:
        raise HTTPException(status_code=404, detail="Unknown experiment.")
    p = _P(r["record_path"])
    base = (_P(__file__).resolve().parents[1] / "data").resolve()
    if not p.resolve().is_relative_to(base) or not p.exists():  # never serve files outside data/
        raise HTTPException(status_code=404, detail="Experiment record unavailable.")
    return json.loads(p.read_text(encoding="utf-8"))


@app.post("/api/ml/methane/v3/run")
def post_methane_v3_run():
    from .ml_methane_v3 import run_study
    return _start_job("ml:methane_v3", lambda: {k: v for k, v in run_study("v2_original", register=True).items()
                                                  if k in ("outcome", "selection", "registry", "promotion_gate", "path")})


@app.post("/api/ml/models/{model_id}/promote")
def post_promote(model_id: int, payload: dict | None = None):
    from .governance import promote
    try:
        return promote(model_id, str((payload or {}).get("note") or ""))
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Unknown model.") from exc
    except PermissionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise _bad_request(exc) from exc


@app.post("/api/ml/pipelines/{pipeline}/rollback")
def post_rollback(pipeline: str, payload: dict | None = None):
    from .governance import rollback
    if not pipeline.replace("_", "").isalnum() or len(pipeline) > 60:
        raise HTTPException(status_code=400, detail="bad pipeline name")
    try:
        return rollback(pipeline, str((payload or {}).get("note") or ""))
    except ValueError as exc:
        raise _bad_request(exc) from exc


@app.get("/api/ground-truth/status")
def get_ground_truth_status():
    from .ground_truth import status
    return {"connectors": status(), "note": "Plume catalogues are independent remote measurements of plumes, not of pipeline leaks; "
                                            "surface monitors measure surface concentration, not columns or emissions."}


@app.post("/api/ground-truth/{source}/run")
def post_ground_truth_run(source: str):
    from .ground_truth import CONNECTORS
    if source not in CONNECTORS:
        raise HTTPException(status_code=404, detail="Unknown connector.")
    return _start_job(f"ground_truth:{source}", lambda: CONNECTORS[source].run())


@app.get("/api/monitoring/drift")
def get_monitoring_drift():
    from .monitoring import latest_report
    return latest_report() or {"status": "no monitoring report yet"}


@app.post("/api/monitoring/run")
def post_monitoring_run():
    from .monitoring import run_monitoring
    return _start_job("monitoring:drift", lambda: {"created_at": run_monitoring()["created_at"]})


@app.get("/api/jobs")
def get_jobs(limit: int = Query(100, ge=1, le=1000)):
    from .governance import jobs
    return {"jobs": jobs(limit)}


# ---------------------------------------------------------------------------
# Single-container deployment (Hugging Face Space): serve the built React app.
# Only active when FRONTEND_DIST points at a Vite build; local development is unchanged.
# Registered last, so every /api route above takes precedence.
# ---------------------------------------------------------------------------
import os as _os  # noqa: E402

_FRONTEND_DIST = _os.getenv("FRONTEND_DIST")
if _FRONTEND_DIST and Path(_FRONTEND_DIST, "index.html").is_file():
    _DIST = Path(_FRONTEND_DIST).resolve()

    @app.get("/{full_path:path}", include_in_schema=False)
    def _spa(full_path: str):
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        target = (_DIST / full_path).resolve()
        if full_path and target.is_file() and _DIST in target.parents and target.name != "index.html":
            # Vite file names carry a content hash, so they never change and can be cached for good
            hashed = full_path.startswith("assets/")
            return FileResponse(target, headers={"Cache-Control": "public, max-age=31536000, immutable"} if hashed else None)
        # index.html must never be reused from a browser cache: after a deploy it points at the new asset files
        return FileResponse(_DIST / "index.html", headers={"Cache-Control": "no-cache, no-store, must-revalidate"})
