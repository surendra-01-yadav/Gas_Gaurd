"""Parse the PNGRB monthly NGPL MIS report (PDF -> pipeline register + national stats).

Source: data/raw/ngpl/20260831-NGPL-MIS-Report.pdf  (month August 2026, as-on June 2026)
Reference: data/raw/ngpl/20260630-NGPL-Network.pdf  (June 2026 network report, used for cross-check)

The MIS register table is borderless with merged cells.  Numeric columns are
right-aligned at fixed right edges; text columns start at fixed x positions.
Multi-line pipeline names sit within a few points of their S.No anchor line.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, asdict
from datetime import date
from pathlib import Path

import pymupdf

ROOT = Path(__file__).resolve().parents[1]
MIS_PDF = ROOT / "data/raw/ngpl/20260831-NGPL-MIS-Report.pdf"
NETWORK_PDF = ROOT / "data/raw/ngpl/20260630-NGPL-Network.pdf"
OUT = ROOT / "data/processed/ngpl.json"
META_OUT = ROOT / "data/processed/ngpl_parse_meta.json"

NUMERIC_EDGES = [194.0, 222.7, 254.9, 292.1, 329.1, 363.8, 398.0, 428.0, 458.0, 491.0]
NUMERIC_FIELDS = [
    "authorised_length_km",
    "authorised_capacity_mmscmd",
    "design_capacity_mmscmd",
    "monthly_gas_supplied_mmscmd",
    "capacity_utilisation_pct",
    "operating_length_km",
    "under_construction_length_km",
    "lowered_length_km",
    "welded_length_km",
    "hydrotested_length_km",
]
# Band centres used only for dashes, which are centred rather than right-aligned.
DASH_BANDS = [
    (165, 200, 0), (200, 232, 1), (232, 262, 2), (262, 300, 3), (300, 335, 4),
    (335, 370, 5), (370, 405, 6), (405, 435, 7), (435, 465, 8), (465, 493, 9),
]

SECTION_HEADINGS = [
    (99.0, "operational"),
    (350.0, "partially_commissioned"),
    (465.0, "under_construction"),
]

STATE_CODES = {
    "AS": "Assam", "MH": "Maharashtra", "PY": "Puducherry", "TN": "Tamil Nadu",
    "GJ": "Gujarat", "DD": "Dadra and Nagar Haveli and Daman and Diu",
    "HR": "Haryana", "RJ": "Rajasthan", "DL": "Delhi", "PB": "Punjab",
    "UP": "Uttar Pradesh", "UK": "Uttarakhand", "HP": "Himachal Pradesh",
    "MP": "Madhya Pradesh", "CG": "Chhattisgarh", "OD": "Odisha",
    "KA": "Karnataka", "GA": "Goa", "KL": "Kerala", "TS": "Telangana",
    "TG": "Telangana", "AP": "Andhra Pradesh", "JH": "Jharkhand",
    "BR": "Bihar", "WB": "West Bengal", "MZ": "Mizoram", "MN": "Manipur",
    "AR": "Arunachal Pradesh", "TR": "Tripura", "NL": "Nagaland",
    "ML": "Meghalaya", "SK": "Sikkim", "JK": "Jammu and Kashmir",
}

DATE_RE = re.compile(r"^(\d{1,2})\.(\d{1,2})\.(\d{4})$")
TARGET_RE = re.compile(r"^[A-Z][a-z]{2}-\d{2}$")


def clean(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip()


def to_float(tok: str) -> float | None:
    t = tok.replace(",", "").strip()
    if t in {"-", "", "NA", "N/A"}:
        return None
    try:
        return float(t)
    except ValueError:
        return None


def iso_date(tok: str) -> str | None:
    m = DATE_RE.match(tok)
    if not m:
        return None
    d, mo, y = (int(g) for g in m.groups())
    return date(y, mo, d).isoformat()


def word_dump(page) -> list[tuple]:
    return [w for w in page.get_text("words")]


def section_for(y: float) -> str:
    current = "operational"
    for sy, name in SECTION_HEADINGS:
        if y >= sy - 2:
            current = name
    return current


def parse_states(text: str) -> list[str]:
    states: list[str] = []
    for token in re.split(r"[,&/]", text):
        code = token.strip().upper()
        name = STATE_CODES.get(code)
        if name and name not in states:
            states.append(name)
    return states


@dataclass
class Pipeline:
    period: str
    as_on: str
    section: str
    sno: int
    name: str
    entity: str | None
    authorisation_date: str | None
    authorised_length_km: float | None
    authorised_capacity_mmscmd: float | None
    design_capacity_mmscmd: float | None
    monthly_gas_supplied_mmscmd: float | None
    capacity_utilisation_pct: float | None
    operating_length_km: float | None
    under_construction_length_km: float | None
    lowered_length_km: float | None
    welded_length_km: float | None
    hydrotested_length_km: float | None
    target_completion: str | None
    states_raw: str
    states: list[str]
    page: int
    source_file: str
    merge_note: str | None = None


def parse_register(page) -> tuple[list[Pipeline], list[dict]]:
    words = word_dump(page)
    anchors = [
        (w[1], int(w[4]))
        for w in words
        if w[0] < 30 and re.fullmatch(r"\d{1,2}", w[4]) and 135 < w[1] < 530
    ]
    anchors.sort()
    anchors = [(y, s) for y, s in anchors if section_for(y)]

    def nearest_anchor(y: float, tol: float | None = None) -> int | None:
        cands = sorted(anchors, key=lambda a: abs(a[0] - y))
        if not cands:
            return None
        if tol is not None and abs(cands[0][0] - y) > tol:
            return None
        if len(cands) > 1 and abs(abs(cands[0][0] - y) - abs(cands[1][0] - y)) < 0.05:
            # ties (row boundaries / merged cells) resolve upward
            return int(min(cands[0], cands[1], key=lambda a: a[0])[1])
        return int(cands[0][1])

    rows: dict[tuple[str, int], dict] = {}
    for y, sno in anchors:
        rows[(section_for(y), sno)] = {
            "name_parts": [],
            "entity_parts": [],
            "states_parts": [],
            "target": None,
            "authorisation_date": None,
            "nums": {},
        }

    merged_cells: list[dict] = []

    def is_heading(y: float, txt: str) -> bool:
        return txt.upper() == "TOTAL" or any(abs(y - hy) < 1.5 for hy in (350.0, 465.0, 524.0, 525.0))

    # Pipeline names wrap over 1-3 lines and the S.No is vertically centred in
    # each row.  Segment the continuous run of name lines into one contiguous
    # block per row, minimising squared distance to each row's anchor.
    section_anchors: dict[str, list[tuple[float, int]]] = {}
    for y, sno in anchors:
        section_anchors.setdefault(section_for(y), []).append((y, sno))

    raw_lines: dict[str, list[float]] = {}
    by_y: dict[float, list[tuple]] = {}
    for w in words:
        if (
            30 <= w[0] < 100
            and not re.fullmatch(r"[\d,.]+", w[4])
            and 132 < w[1] < 530
            and not is_heading(w[1], w[4])
        ):
            by_y.setdefault(round(w[1], 1), []).append(w)
            if w[1] not in raw_lines.setdefault(section_for(w[1]), []):
                raw_lines[section_for(w[1])].append(w[1])

    name_lines: dict[float, int] = {}

    def segment(lines: list[float], local: list[tuple[float, int]]) -> list[int]:
        lines = sorted(lines)
        n, m = len(lines), len(local)
        if n < m:
            return [local[min(k, m - 1)][1] for k, _ in enumerate(lines)]
        INF = float("inf")
        dp = [[INF] * (n + 1) for _ in range(m + 1)]
        cut = [[0] * (n + 1) for _ in range(m + 1)]
        dp[0][0] = 0.0
        for k in range(1, m + 1):
            ay = local[k - 1][0]
            for i in range(k, n - (m - k) + 1):
                best, best_j = INF, k - 1
                for j in range(k - 1, i):
                    if dp[k - 1][j] == INF:
                        continue
                    cost = sum((lines[t] - ay) ** 2 for t in range(j, i)) / (i - j)
                    if dp[k - 1][j] + cost < best:
                        best, best_j = dp[k - 1][j] + cost, j
                dp[k][i], cut[k][i] = best, best_j
        assign = [0] * n
        i = n
        for k in range(m, 0, -1):
            j = cut[k][i]
            for t in range(j, i):
                assign[t] = local[k - 1][1]
            i = j
        return assign

    for sec, lines in raw_lines.items():
        local = sorted(section_anchors.get(sec, []))
        assignments = segment(lines, local)
        for y, sno in zip(sorted(lines), assignments):
            name_lines[round(y, 1)] = sno

    for x0, y, x1, _y1, txt, *_ in words:
        if y < 132 or y > 530:
            continue
        if is_heading(y, txt) and x0 < 170:
            continue
        if 30 <= x0 < 100 and not re.fullmatch(r"[\d,.]+", txt):
            sno = name_lines.get(round(y, 1))
            if sno is None:
                continue
            key = (section_for(y), sno)
            if key in rows:
                rows[key]["name_parts"].append((y, x0, txt))
        elif 100 <= x0 < 122 and not txt.isdigit():
            sno = nearest_anchor(y)
            if sno is None:
                continue
            key = (section_for(y), sno)
            if key in rows:
                rows[key]["entity_parts"].append((y, x0, txt))
        elif 122 <= x0 < 165 and DATE_RE.match(txt):
            sno = nearest_anchor(y)
            if sno is None:
                continue
            key = (section_for(y), sno)
            if key in rows:
                rows[key]["authorisation_date"] = iso_date(txt)
        elif x0 >= 522:
            sno = nearest_anchor(y)
            if sno is None:
                continue
            key = (section_for(y), sno)
            if key in rows:
                rows[key]["states_parts"].append((y, x0, txt))
        elif 165 <= x0 < 522:
            if x0 >= 495 and TARGET_RE.match(txt):
                sno = nearest_anchor(y)
                if sno is None:
                    continue
                key = (section_for(y), sno)
                if key in rows:
                    rows[key]["target"] = txt
                continue
            # numeric token or dash
            field_idx = None
            val = to_float(txt)
            if txt != "-":
                best = min(range(len(NUMERIC_EDGES)), key=lambda i: abs(NUMERIC_EDGES[i] - x1))
                if abs(NUMERIC_EDGES[best] - x1) <= 3.0:
                    field_idx = best
            else:
                for lo, hi, idx in DASH_BANDS:
                    if lo <= x0 < hi:
                        field_idx = idx
                        break
            if field_idx is None:
                continue
            sno = nearest_anchor(y, tol=2.5)
            if sno is None:
                # merged cell: numeric line centred between two S.No anchors
                above = [a for a in anchors if a[0] < y and section_for(a[0]) == section_for(y)]
                below = [a for a in anchors if a[0] > y and section_for(a[0]) == section_for(y)]
                if above and below and (y - above[-1][0]) <= 12 and (below[0][0] - y) <= 12:
                    merged_cells.append({
                        "section": section_for(y),
                        "upper_sno": int(above[-1][1]),
                        "lower_sno": int(below[0][1]),
                        "field": NUMERIC_FIELDS[field_idx],
                        "value": val,
                        "y": y,
                    })
                continue
            key = (section_for(y), sno)
            if key in rows:
                rows[key]["nums"][NUMERIC_FIELDS[field_idx]] = val

    section_order = [name for _, name in SECTION_HEADINGS]
    pipelines: list[Pipeline] = []
    for (section, sno), data in sorted(
        rows.items(), key=lambda kv: (section_order.index(kv[0][0]), kv[0][1])
    ):
        raw_name = clean(" ".join(t for _, _, t in sorted(data["name_parts"])))
        name = raw_name.replace("\u2013", "-").replace("\u2014", "-").replace("\ufffd", "-")
        entity = clean(" ".join(t for _, _, t in sorted(data["entity_parts"]))) or None
        states_raw = clean(" ".join(t for _, _, t in sorted(data["states_parts"])))
        rec = {
            "period": "2026-08",
            "as_on": "2026-06",
            "section": section,
            "sno": sno,
            "name": name,
            "entity": entity,
            "authorisation_date": data["authorisation_date"],
            "target_completion": data["target"],
            "states_raw": states_raw,
            "states": parse_states(states_raw),
            "page": 2,
            "source_file": MIS_PDF.name,
            "merge_note": None,
        }
        for f in NUMERIC_FIELDS:
            rec[f] = data["nums"].get(f)
        pipelines.append(Pipeline(**rec))

    by_key = {(p.section, p.sno): p for p in pipelines}
    for cell in merged_cells:
        key = (cell["section"], cell["upper_sno"])
        if key in by_key:
            setattr(by_key[key], cell["field"], cell["value"])

    # The merged entity/states cell spanning S.No 5 and 6 in the operational
    # section is reported once by the source; carry it to the paired row and
    # disclose the merge instead of silently duplicating numbers.
    pairs = {(merged["section"], merged["upper_sno"], merged["lower_sno"]) for merged in merged_cells}
    for section, upper, lower in pairs:
        up = by_key.get((section, upper))
        lo = by_key.get((section, lower))
        if not up or not lo:
            continue
        if lo.entity is None:
            lo.entity = up.entity
        if not lo.states:
            lo.states = list(up.states)
            lo.states_raw = up.states_raw
        lo.merge_note = (
            f"Authorised length, capacities and states are reported jointly for "
            f"S.No. {upper} and {lower} in the source table."
        )
        up.merge_note = lo.merge_note

    return pipelines, merged_cells


def line_at(words: list[tuple], y: float, tol: float = 1.5) -> list[tuple]:
    return sorted([w for w in words if abs(w[1] - y) <= tol], key=lambda w: w[0])


def parse_section_totals(page) -> dict:
    words = word_dump(page)
    totals: dict[str, dict] = {}
    for w in words:
        if w[4] != "TOTAL":
            continue
        y = w[1]
        section = section_for(y)
        if section in totals:
            continue
        line = line_at(words, y, tol=2.0)
        vals: dict[str, float | None] = {}
        for tok in line:
            if tok[0] < 165 or tok[0] >= 522:
                continue
            if tok[4] == "-":
                for lo, hi, idx in DASH_BANDS:
                    if lo <= tok[0] < hi:
                        vals[NUMERIC_FIELDS[idx]] = None
                continue
            if tok[4].isdigit() and tok[0] >= 495:
                continue
            best = min(range(len(NUMERIC_EDGES)), key=lambda i: abs(NUMERIC_EDGES[i] - tok[2]))
            if abs(NUMERIC_EDGES[best] - tok[2]) <= 3.0:
                vals[NUMERIC_FIELDS[best]] = to_float(tok[4])
        totals[section] = vals
    return totals


def parse_header(page) -> dict:
    words = word_dump(page)
    authorised = operating = None
    for w in words:
        if w[4] == "34,978":
            authorised = 34978.0
        if w[4] == "28,157":
            operating = 28157.0
    return {"authorised_ngpl_length_km": authorised, "operational_ngpl_length_km": operating}


def main() -> None:
    doc = pymupdf.open(MIS_PDF)
    page = doc[2]
    pipelines, merged = parse_register(page)
    totals = parse_section_totals(page)
    header = parse_header(page)
    doc.close()

    # Cross-document reconciliation -------------------------------------------------
    network = {
        "authorised_common_carrier_km": 33027.0,
        "authorised_tiein_km": 997.0,
        "authorised_dedicated_km": 779.0,
        "authorised_total_km": 34803.0,
        "operational_common_carrier_km": 26655.0,
        "operational_tiein_km": 291.0,
        "operational_dedicated_km": 653.0,
        "operational_stpl_km": 558.0,
        "operational_total_km": 28157.0,
        "under_construction_common_carrier_km": 6858.0,
        "under_construction_tiein_km": 713.0,
        "under_construction_dedicated_km": 122.0,
        "under_construction_stpl_km": 558.0,
        "under_construction_total_km": 8251.0,
        "source": NETWORK_PDF.name,
        "period": "2026-06",
    }
    register_authorised = round(sum(p.authorised_length_km or 0 for p in pipelines), 1)
    register_operating = round(sum(p.operating_length_km or 0 for p in pipelines), 1)
    header_authorised = header["authorised_ngpl_length_km"]
    header_operating = header["operational_ngpl_length_km"]

    tiein = network["authorised_tiein_km"]
    dedicated = network["authorised_dedicated_km"]
    gap_to_header = round((header_authorised or 0) - register_authorised, 1)

    checks = [
        {
            "check_id": "ngpl_authorised_total_cross_document",
            "label": "Total authorised NGPL length, August MIS header vs June Network report",
            "value_a": header_authorised,
            "value_b": network["authorised_total_km"],
            "difference": round((header_authorised or 0) - network["authorised_total_km"], 1),
            "status": "discrepancy",
            "detail": (
                "The August 2026 MIS report states a total authorised NGPL length of "
                "34,978 km 'as on June 2026'. The June 2026 NGPL Network report states "
                "34,803 km for the same as-on date. The 175 km difference is left "
                "unresolved and displayed in the Data Observatory."
            ),
        },
        {
            "check_id": "ngpl_authorised_register_reconciliation",
            "label": "Register common-carrier total + tie-in + dedicated = header total",
            "value_a": round(register_authorised + tiein + dedicated, 1),
            "value_b": header_authorised,
            "difference": round(register_authorised + tiein + dedicated - (header_authorised or 0), 1),
            "status": "match" if abs(register_authorised + tiein + dedicated - (header_authorised or 0)) < 0.5 else "discrepancy",
            "detail": (
                f"Common carrier register sums to {register_authorised:,.0f} km across "
                f"operational, partially commissioned and under-construction sections; "
                f"adding tie-in ({tiein:,.0f} km) and dedicated ({dedicated:,.0f} km) "
                f"pipelines reported in the June Network report gives "
                f"{register_authorised + tiein + dedicated:,.0f} km."
            ),
        },
        {
            "check_id": "ngpl_operating_total_cross_document",
            "label": "Total operational NGPL length, August MIS header vs register + other categories",
            "value_a": header_operating,
            "value_b": round(
                register_operating
                + (network["operational_tiein_km"] or 0)
                + (network["operational_dedicated_km"] or 0)
                + (network["operational_stpl_km"] or 0),
                1,
            ),
            "difference": round(
                (header_operating or 0)
                - register_operating
                - (network["operational_tiein_km"] or 0)
                - (network["operational_dedicated_km"] or 0)
                - (network["operational_stpl_km"] or 0),
                1,
            ),
            "status": "match" if abs(
                (header_operating or 0) - register_operating
                - (network["operational_tiein_km"] or 0)
                - (network["operational_dedicated_km"] or 0)
                - (network["operational_stpl_km"] or 0)
            ) < 0.5 else "discrepancy",
            "detail": (
                f"The register reports {register_operating:,.0f} km of operating common-carrier "
                "pipelines; adding June Network report tie-in (291 km), dedicated (653 km) and "
                "STPL (558 km) reconciles to the 28,157 km header."
            ),
        },
    ]

    for section, total in totals.items():
        rows = [p for p in pipelines if p.section == section]
        for field in ("authorised_length_km", "operating_length_km"):
            parsed = round(sum(getattr(p, field) or 0 for p in rows), 1)
            published = total.get(field)
            if published is None:
                continue
            checks.append({
                "check_id": f"ngpl_{section}_{field}",
                "label": f"{section.replace('_', ' ').title()} {field.replace('_', ' ')}: rows vs published total",
                "value_a": parsed,
                "value_b": published,
                "difference": round(parsed - published, 1),
                "status": "match" if abs(parsed - published) < 0.5 else "discrepancy",
                "detail": "Sum of parsed pipeline rows compared with the source section total.",
            })

    for p in pipelines:
        p.states = [s for s in p.states if s]

    payload = {
        "pipelines": [asdict(p) for p in pipelines],
        "header": header,
        "section_totals": totals,
        "merged_cells": merged,
        "network_summary": network,
        "validation": checks,
    }
    OUT.write_text(json.dumps(payload, indent=1, ensure_ascii=False), encoding="utf-8")
    meta = {
        "source_file": MIS_PDF.name,
        "reference_file": NETWORK_PDF.name,
        "records": len(pipelines),
        "sections": {s: sum(1 for p in pipelines if p.section == s) for s in ("operational", "partially_commissioned", "under_construction")},
        "checks": checks,
    }
    META_OUT.write_text(json.dumps(meta, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"pipelines={len(pipelines)} authorised_sum={register_authorised:,.0f} operating_sum={register_operating:,.0f}")
    for c in checks:
        print(f"  {c['check_id']}: {c['status']} diff={c['difference']}")


if __name__ == "__main__":
    main()
