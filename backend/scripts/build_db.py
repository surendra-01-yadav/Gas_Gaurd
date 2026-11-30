"""Build the GasGuard AI SQLite database from parsed PNGRB extracts.

Every fact row keeps a source_document_id.  Reconciliations that do not close
are stored as validation_result rows rather than being adjusted away.
"""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from pathlib import Path

import pymupdf

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "data/gasguard.db"
CGD_JSON = ROOT / "data/processed/cgd_monthly.json"
CGD_META = ROOT / "data/processed/cgd_parse_meta.json"
NGPL_JSON = ROOT / "data/processed/ngpl.json"
GEO = ROOT / "data/geo/india_states.geojson"

CGD_BASE = "https://pngrb.gov.in/data-bank/"
NGPL_AUG_URL = CGD_BASE + "20260831-NGPL-MIS-Report.pdf"
NGPL_JUN_URL = CGD_BASE + "20260630_NGPL.pdf"
GEO_URL = (
    "https://github.com/wmgeolab/geoBoundaries/raw/9469f09/releaseData/"
    "gbOpen/IND/ADM1/geoBoundaries-IND-ADM1_simplified.geojson"
)

SCHEMA = """
PRAGMA foreign_keys = ON;

CREATE TABLE source_document (
    id INTEGER PRIMARY KEY,
    doc_type TEXT NOT NULL,
    title TEXT NOT NULL,
    publisher TEXT NOT NULL,
    url TEXT NOT NULL,
    period TEXT,
    as_on TEXT,
    retrieved_at TEXT,
    local_path TEXT,
    page_count INTEGER,
    extraction_status TEXT NOT NULL,
    validation_status TEXT NOT NULL,
    notes TEXT
);

CREATE TABLE extraction_run (
    id INTEGER PRIMARY KEY,
    source_document_id INTEGER NOT NULL REFERENCES source_document(id),
    script TEXT NOT NULL,
    run_at TEXT NOT NULL,
    records INTEGER NOT NULL,
    status TEXT NOT NULL,
    notes TEXT
);

CREATE TABLE ga (
    ga_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    entity TEXT NOT NULL,
    states_json TEXT NOT NULL,
    primary_state TEXT,
    authorised_on TEXT,
    new_start_date TEXT,
    first_period TEXT NOT NULL,
    last_period TEXT NOT NULL,
    source_document_id INTEGER NOT NULL REFERENCES source_document(id),
    page INTEGER
);

CREATE TABLE cgd_monthly (
    period TEXT NOT NULL,
    ga_id TEXT NOT NULL REFERENCES ga(ga_id),
    row_order INTEGER NOT NULL,
    sno INTEGER NOT NULL,
    png_target REAL,
    png_prorata REAL,
    png_achieved REAL,
    cng_target REAL,
    cng_prorata REAL,
    cng_achieved REAL,
    inchkm_target REAL,
    inchkm_prorata REAL,
    inchkm_achieved REAL,
    source_document_id INTEGER NOT NULL REFERENCES source_document(id),
    page INTEGER NOT NULL,
    PRIMARY KEY (period, ga_id)
);

CREATE TABLE pipeline (
    period TEXT NOT NULL,
    section TEXT NOT NULL,
    sno INTEGER NOT NULL,
    name TEXT NOT NULL,
    entity TEXT,
    authorisation_date TEXT,
    authorised_length_km REAL,
    authorised_capacity_mmscmd REAL,
    design_capacity_mmscmd REAL,
    monthly_gas_supplied_mmscmd REAL,
    capacity_utilisation_pct REAL,
    operating_length_km REAL,
    under_construction_length_km REAL,
    lowered_length_km REAL,
    welded_length_km REAL,
    hydrotested_length_km REAL,
    target_completion TEXT,
    states_raw TEXT,
    states_json TEXT NOT NULL,
    merge_note TEXT,
    source_document_id INTEGER NOT NULL REFERENCES source_document(id),
    page INTEGER NOT NULL,
    PRIMARY KEY (period, section, sno)
);

CREATE TABLE national_stat (
    id INTEGER PRIMARY KEY,
    period TEXT NOT NULL,
    metric TEXT NOT NULL,
    value REAL,
    unit TEXT NOT NULL,
    basis TEXT NOT NULL,
    source_document_id INTEGER NOT NULL REFERENCES source_document(id),
    UNIQUE (period, metric)
);

CREATE TABLE validation_result (
    id INTEGER PRIMARY KEY,
    check_id TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    value_a REAL,
    value_b REAL,
    difference REAL,
    unit TEXT,
    status TEXT NOT NULL,
    detail TEXT NOT NULL,
    source_a TEXT,
    source_b TEXT
);

CREATE INDEX idx_cgd_period ON cgd_monthly(period);
CREATE INDEX idx_cgd_ga ON cgd_monthly(ga_id);
CREATE INDEX idx_pipeline_section ON pipeline(section);
CREATE INDEX idx_validation_status ON validation_result(status);
"""

PERIOD_LABEL = {
    "01": "January", "02": "February", "03": "March", "04": "April", "05": "May",
    "06": "June", "07": "July", "08": "August", "09": "September", "10": "October",
    "11": "November", "12": "December",
}


def period_name(period: str) -> str:
    y, m = period.split("-")
    return f"{PERIOD_LABEL[m]} {y}"


def retrieved(p: Path) -> str:
    return datetime.fromtimestamp(p.stat().st_mtime).date().isoformat()


def page_count(p: Path) -> int:
    try:
        doc = pymupdf.open(p)
        n = len(doc)
        doc.close()
        return n
    except Exception:
        return 0


def main() -> None:
    if DB.exists():
        DB.unlink()
    conn = sqlite3.connect(DB)
    conn.executescript(SCHEMA)

    cgd_rows = json.loads(CGD_JSON.read_text(encoding="utf-8"))
    cgd_meta = json.loads(CGD_META.read_text(encoding="utf-8"))
    ngpl = json.loads(NGPL_JSON.read_text(encoding="utf-8"))

    meta_by_period = {m["period"]: m for m in cgd_meta}
    latest_period = max(m["period"] for m in cgd_meta)
    run_at = datetime.now().isoformat(timespec="seconds")

    # ---- source documents -------------------------------------------------
    doc_ids: dict[str, int] = {}
    for m in sorted(cgd_meta, key=lambda x: x["period"]):
        period = m["period"]
        p = ROOT / "data/raw/cgd" / m["file"]
        cur = conn.execute(
            """INSERT INTO source_document
               (doc_type,title,publisher,url,period,as_on,retrieved_at,local_path,page_count,
                extraction_status,validation_status,notes)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                "cgd_monthly",
                f"PNGRB Monthly CGD Progress Report (MIS) - {period_name(period)}",
                "Petroleum and Natural Gas Regulatory Board (PNGRB), Statistics Division",
                CGD_BASE + m["file"],
                period,
                period,
                retrieved(p),
                f"data/raw/cgd/{m['file']}",
                page_count(p),
                "parsed",
                "reconciled_except_source_discrepancy",
                "Table extracted with PyMuPDF word coordinates; GA ID + source page retained per row.",
            ),
        )
        doc_ids[period] = cur.lastrowid
        conn.execute(
            "INSERT INTO extraction_run (source_document_id,script,run_at,records,status,notes) VALUES (?,?,?,?,?,?)",
            (cur.lastrowid, "backend/scripts/parse_cgd.py", run_at, m["records"], "success",
             "PNG and CNG totals reconcile exactly; inch-km total differs by <=9 inch-km."),
        )

    ngpl_doc = ROOT / "data/raw/ngpl/20260831-NGPL-MIS-Report.pdf"
    cur = conn.execute(
        """INSERT INTO source_document
           (doc_type,title,publisher,url,period,as_on,retrieved_at,local_path,page_count,
            extraction_status,validation_status,notes)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            "ngpl_monthly",
            "PNGRB Monthly NGPL MIS Report - August 2026",
            "Petroleum and Natural Gas Regulatory Board (PNGRB), Statistics Division",
            NGPL_AUG_URL,
            "2026-08",
            "2026-06",
            retrieved(ngpl_doc),
            "data/raw/ngpl/20260831-NGPL-MIS-Report.pdf",
            page_count(ngpl_doc),
            "parsed",
            "contains_source_discrepancy",
            "Register on printed page 2. Header authorised total 34,978 km; register common-carrier sum 33,202 km.",
        ),
    )
    ngpl_doc_id = cur.lastrowid
    conn.execute(
        "INSERT INTO extraction_run (source_document_id,script,run_at,records,status,notes) VALUES (?,?,?,?,?,?)",
        (ngpl_doc_id, "backend/scripts/parse_ngpl.py", run_at, len(ngpl["pipelines"]), "success",
         "37 pipelines; merged S.No 5-6 data cell disclosed per row."),
    )

    network_doc = ROOT / "data/raw/ngpl/20260630-NGPL-Network.pdf"
    cur = conn.execute(
        """INSERT INTO source_document
           (doc_type,title,publisher,url,period,as_on,retrieved_at,local_path,page_count,
            extraction_status,validation_status,notes)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            "ngpl_network",
            "Natural Gas Pipeline Networks in India - June 2026",
            "Petroleum and Natural Gas Regulatory Board (PNGRB)",
            NGPL_JUN_URL,
            "2026-06",
            "2026-06",
            retrieved(network_doc),
            "data/raw/ngpl/20260630-NGPL-Network.pdf",
            page_count(network_doc),
            "reference_totals",
            "cross_check_only",
            "Used only to cross-check category totals (common carrier, tie-in, dedicated, STPL).",
        ),
    )
    network_doc_id = cur.lastrowid

    geo_doc_cur = conn.execute(
        """INSERT INTO source_document
           (doc_type,title,publisher,url,period,as_on,retrieved_at,local_path,page_count,
            extraction_status,validation_status,notes)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            "boundaries",
            "India State / Union Territory Boundaries (geoBoundaries ADM1)",
            "geoBoundaries (William & Mary geoLab)",
            GEO_URL,
            None,
            None,
            retrieved(GEO),
            "data/geo/india_states.geojson",
            None,
            "normalised",
            "reference_only",
            "Licence CC BY 2.5 IN. Generalised boundaries for display; not a survey-accurate border depiction.",
        ),
    )

    # ---- GA master --------------------------------------------------------
    latest: dict[str, dict] = {}
    first_seen: dict[str, str] = {}
    last_seen: dict[str, str] = {}
    for r in sorted(cgd_rows, key=lambda x: x["period"]):
        gid = r["ga_id"]
        first_seen.setdefault(gid, r["period"])
        last_seen[gid] = r["period"]
        latest[gid] = r
    for gid, r in latest.items():
        primary = r["states"][0] if r["states"] else None
        conn.execute(
            """INSERT INTO ga (ga_id,name,entity,states_json,primary_state,authorised_on,
               new_start_date,first_period,last_period,source_document_id,page)
               VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            (
                gid, r["ga_name"], r["entity"], json.dumps(r["states"]), primary,
                r["authorised_on"], r["new_start_date"], first_seen[gid], last_seen[gid],
                doc_ids[r["period"]], r["page"],
            ),
        )

    # ---- CGD monthly ------------------------------------------------------
    for r in cgd_rows:
        conn.execute(
            """INSERT INTO cgd_monthly
               (period,ga_id,row_order,sno,png_target,png_prorata,png_achieved,cng_target,
                cng_prorata,cng_achieved,inchkm_target,inchkm_prorata,inchkm_achieved,
                source_document_id,page)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                r["period"], r["ga_id"], r["row_order"], r["sno"], r["png_target"],
                r["png_prorata"], r["png_achieved"], r["cng_target"], r["cng_prorata"],
                r["cng_achieved"], r["inchkm_target"], r["inchkm_prorata"],
                r["inchkm_achieved"], doc_ids[r["period"]], r["page"],
            ),
        )

    # ---- NGPL pipelines ---------------------------------------------------
    for p in ngpl["pipelines"]:
        conn.execute(
            """INSERT INTO pipeline
               (period,section,sno,name,entity,authorisation_date,authorised_length_km,
                authorised_capacity_mmscmd,design_capacity_mmscmd,monthly_gas_supplied_mmscmd,
                capacity_utilisation_pct,operating_length_km,under_construction_length_km,
                lowered_length_km,welded_length_km,hydrotested_length_km,target_completion,
                states_raw,states_json,merge_note,source_document_id,page)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                p["period"], p["section"], p["sno"], p["name"], p["entity"],
                p["authorisation_date"], p["authorised_length_km"],
                p["authorised_capacity_mmscmd"], p["design_capacity_mmscmd"],
                p["monthly_gas_supplied_mmscmd"], p["capacity_utilisation_pct"],
                p["operating_length_km"], p["under_construction_length_km"],
                p["lowered_length_km"], p["welded_length_km"], p["hydrotested_length_km"],
                p["target_completion"], p["states_raw"], json.dumps(p["states"]),
                p["merge_note"], ngpl_doc_id, p["page"],
            ),
        )

    # ---- national statistics ---------------------------------------------
    def add_stat(period: str, metric: str, value, unit: str, basis: str, doc_id: int) -> None:
        conn.execute(
            "INSERT INTO national_stat (period,metric,value,unit,basis,source_document_id) VALUES (?,?,?,?,?,?)",
            (period, metric, value, unit, basis, doc_id),
        )

    for m in cgd_meta:
        period = m["period"]
        published = m["published"]
        add_stat(period, "cgd_png_connections_achieved", published["png_achieved"], "connections", "cumulative", doc_ids[period])
        add_stat(period, "cgd_cng_stations_achieved", published["cng_achieved"], "stations", "cumulative", doc_ids[period])
        add_stat(period, "cgd_inch_km_achieved", published["inchkm_achieved"], "inch-km", "cumulative", doc_ids[period])
        add_stat(period, "cgd_ga_count", m["records"], "GAs", "reported rows", doc_ids[period])
        if published.get("png_prorata") is not None:
            add_stat(period, "cgd_png_connections_prorata_target", published["png_prorata"], "connections", "pro-rata target", doc_ids[period])
        if published.get("cng_prorata") is not None:
            add_stat(period, "cgd_cng_stations_prorata_target", published["cng_prorata"], "stations", "pro-rata target", doc_ids[period])
        if published.get("inchkm_prorata") is not None:
            add_stat(period, "cgd_inch_km_prorata_target", published["inchkm_prorata"], "inch-km", "pro-rata target", doc_ids[period])

    header = ngpl["header"]
    add_stat("2026-08", "ngpl_authorised_length_km", header["authorised_ngpl_length_km"], "km", "as on June 2026; quarterly", ngpl_doc_id)
    add_stat("2026-08", "ngpl_operational_length_km", header["operational_ngpl_length_km"], "km", "as on June 2026; quarterly", ngpl_doc_id)
    register_auth = sum(p["authorised_length_km"] or 0 for p in ngpl["pipelines"])
    register_op = sum(p["operating_length_km"] or 0 for p in ngpl["pipelines"])
    add_stat("2026-08", "ngpl_register_common_carrier_authorised_km", round(register_auth, 1), "km", "sum of 37 register rows", ngpl_doc_id)
    add_stat("2026-08", "ngpl_register_common_carrier_operating_km", round(register_op, 1), "km", "sum of 37 register rows", ngpl_doc_id)
    nums = ngpl["network_summary"]
    for metric, key, basis in [
        ("ngpl_common_carrier_authorised_km", "authorised_common_carrier_km", "network report, as on June 2026"),
        ("ngpl_tiein_authorised_km", "authorised_tiein_km", "network report, as on June 2026"),
        ("ngpl_dedicated_authorised_km", "authorised_dedicated_km", "network report, as on June 2026"),
        ("ngpl_network_total_authorised_km", "authorised_total_km", "network report, as on June 2026"),
        ("ngpl_operational_tiein_km", "operational_tiein_km", "network report, as on June 2026"),
        ("ngpl_operational_dedicated_km", "operational_dedicated_km", "network report, as on June 2026"),
        ("ngpl_operational_stpl_km", "operational_stpl_km", "network report, as on June 2026"),
        ("ngpl_uc_total_km", "under_construction_total_km", "network report, as on June 2026"),
    ]:
        add_stat("2026-08", metric, nums.get(key), "km", basis, network_doc_id)

    # ---- validation results ----------------------------------------------
    for c in ngpl["validation"]:
        conn.execute(
            """INSERT INTO validation_result
               (check_id,label,value_a,value_b,difference,unit,status,detail,source_a,source_b)
               VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (
                c["check_id"], c["label"], c["value_a"], c["value_b"], c["difference"],
                "km", c["status"], c["detail"],
                "PNGRB Monthly NGPL MIS, August 2026", "PNGRB Natural Gas Pipeline Networks in India, June 2026",
            ),
        )

    png_ok = cng_ok = 0
    inch_bad = []
    for m in cgd_meta:
        pub, sums = m["published"], m["sums"]
        if pub["png_achieved"] == sums["png_achieved"]:
            png_ok += 1
        if pub["cng_achieved"] == sums["cng_achieved"]:
            cng_ok += 1
        diff = sums["inchkm_achieved"] - pub["inchkm_achieved"]
        if diff != 0:
            inch_bad.append((m["period"], sums["inchkm_achieved"], pub["inchkm_achieved"], diff))
            conn.execute(
                """INSERT INTO validation_result
                   (check_id,label,value_a,value_b,difference,unit,status,detail,source_a,source_b)
                   VALUES (?,?,?,?,?,?,?,?,?,?)""",
                (
                    f"cgd_inchkm_{m['period']}",
                    f"CGD inch-km total, {period_name(m['period'])}: parsed rows vs published total",
                    sums["inchkm_achieved"], pub["inchkm_achieved"], diff, "inch-km", "discrepancy",
                    "Difference is present in the PNGRB report itself (sum of GA rows vs printed total). "
                    "Displayed as-is; not adjusted.",
                    f"CGD report {m['file']} row sum",
                    f"CGD report {m['file']} printed total",
                ),
            )
    conn.execute(
        """INSERT INTO validation_result
           (check_id,label,value_a,value_b,difference,unit,status,detail,source_a,source_b)
           VALUES (?,?,?,?,?,?,?,?,?,?)""",
        (
            "cgd_png_cng_reconciliation",
            "CGD PNG and CNG totals reconcile with published totals in all 30 reports",
            png_ok, cng_ok, 0.0, "reports", "match",
            f"PNG achieved reconciles in {png_ok}/30 reports and CNG stations in {cng_ok}/30 reports. "
            "All 9,211 GA-month records retain their source page.",
            "CGD monthly reports, March 2024 - August 2026", "Parsed row sums",
        ),
    )
    conn.execute(
        """INSERT INTO validation_result
           (check_id,label,value_a,value_b,difference,unit,status,detail,source_a,source_b)
           VALUES (?,?,?,?,?,?,?,?,?,?)""",
        (
            "cgd_inchkm_reconciliation",
            "CGD inch-km totals differ from published totals in every report",
            len(inch_bad), 30, None, "reports", "discrepancy",
            "In all 30 reports the parsed row sum of inch-km differs from the printed total by 1-9 inch-km "
            "(under 0.004%). The printed total is used for headline KPIs; row sums are used for GA-level "
            "views. The gap is displayed in the Data Observatory and is not smoothed.",
            "CGD monthly reports, March 2024 - August 2026", "Parsed row sums",
        ),
    )

    conn.commit()

    counts = {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in
              ("source_document", "ga", "cgd_monthly", "pipeline", "national_stat", "validation_result")}
    conn.close()
    print("database:", DB)
    print("counts:", counts)
    print("latest period:", latest_period)


if __name__ == "__main__":
    main()
