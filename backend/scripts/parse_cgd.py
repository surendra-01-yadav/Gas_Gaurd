"""Parse PNGRB Monthly CGD Progress Reports (PDF -> records).

Layout: a borderless fixed-layout table rendered as individual text cells.
Every page is word-position extracted with PyMuPDF. Row anchors are the S.No
tokens in the left margin; each cell word is assigned to its nearest anchor.
Column geometry is derived per document because PNGRB changed column widths
between 2024 and 2026.

Validation: the sum of parsed rows is compared with the published national
total row. A source-total disagreement is recorded, never patched.
"""
from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass, asdict, field
from datetime import date
from pathlib import Path

import pymupdf

MONTHS = {
    "January": 1, "February": 2, "March": 3, "April": 4, "May": 5, "June": 6,
    "July": 7, "August": 8, "September": 9, "October": 10, "November": 11, "December": 12,
}

STATES = [
    "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa",
    "Gujarat", "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka", "Kerala",
    "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland",
    "Odisha", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura",
    "Uttar Pradesh", "Uttarakhand", "West Bengal",
    "Andaman and Nicobar Islands", "Chandigarh",
    "Dadra and Nagar Haveli and Daman and Diu", "Delhi",
    "Jammu and Kashmir", "Ladakh", "Lakshadweep", "Puducherry",
]

STATE_ALIASES = {
    "Uttrakhand": "Uttarakhand", "Uttaranchal": "Uttarakhand",
    "Pondicherry": "Puducherry", "Orissa": "Odisha",
    "National Capital Territory of Delhi": "Delhi", "NCT of Delhi": "Delhi",
    "UT of Jammu and Kashmir": "Jammu and Kashmir",
    "Jammu & Kashmir": "Jammu and Kashmir",
    "Dadra & Nagar Haveli": "Dadra and Nagar Haveli and Daman and Diu",
    "Dadra & Nagra Haveli": "Dadra and Nagar Haveli and Daman and Diu",
    "Dadra and Nagar Haveli": "Dadra and Nagar Haveli and Daman and Diu",
    "Dadra and Nagra Haveli": "Dadra and Nagar Haveli and Daman and Diu",
    "Daman & Diu": "Dadra and Nagar Haveli and Daman and Diu",
    "Daman and Diu": "Dadra and Nagar Haveli and Daman and Diu",
    "Andaman & Nicobar Islands": "Andaman and Nicobar Islands",
}

DATE_TEXT_RE = re.compile(r"\b(\d{1,2})[-/]([A-Za-z]{3})[-/](\d{2,4})\b")
DATE_NUM_RE = re.compile(r"\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b")
NEW_DATE_RE = re.compile(r"New\s+Start\s+date\s*(\d{1,2})[./-](\d{1,2})[./-](\d{4})", re.I)
DATE_FULL_RE = re.compile(r"\d{1,2}[./-](?:[A-Za-z]{3}|\d{1,2})[./-]\d{2,4}")
NEW_DATE_TOKEN_RE = re.compile(r"\d{1,2}[./-]\d{1,2}[./-]\d{4}\)?")


@dataclass
class CgdRecord:
    period: str
    row_order: int
    sno: int
    ga_id: str
    ga_name: str
    state_raw: str
    states: list[str]
    entity: str
    authorised_on: str | None
    new_start_date: str | None
    png_target: int | None
    png_prorata: int | None
    png_achieved: int | None
    cng_target: int | None
    cng_prorata: int | None
    cng_achieved: int | None
    inchkm_target: int | None
    inchkm_prorata: int | None
    inchkm_achieved: int | None
    na_columns: list[int]
    page: int
    source_file: str


def clean(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip()


def to_int(tok: str | None) -> int | None:
    if tok is None:
        return None
    t = tok.replace(",", "").strip()
    if not t or t.upper() in {"NA", "N/A", "-"}:
        return None
    try:
        return int(float(t))
    except ValueError:
        return None


MONTH_ABBR = {k[:3]: v for k, v in MONTHS.items()}


def iso_date(d: str | None, m: str, y: str) -> str | None:
    day, year = int(d), int(y)
    month = int(m) if m.isdigit() else MONTH_ABBR.get(m.title())
    if year < 100:
        year += 2000
    if month is None:
        return None
    try:
        return date(year, month, day).isoformat()
    except ValueError:
        return None


def find_anchor_rows(words: list[tuple]) -> list[tuple[float, int]]:
    anchors = []
    for w in words:
        x0, y0, x1, y1, txt = w[0], w[1], w[2], w[3], w[4]
        if x0 < 35 and txt.isdigit() and 1 <= int(txt) <= 400 and 65 < y0 < 590:
            anchors.append((y0, int(txt)))
    anchors.sort()
    return anchors


def split_states(raw: str) -> list[str]:
    found: list[tuple[int, str]] = []
    for alias, canonical in sorted(STATE_ALIASES.items(), key=lambda kv: -len(kv[0])):
        for m in re.finditer(re.escape(alias), raw, re.I):
            found.append((m.start(), canonical))
    for st in sorted(STATES, key=len, reverse=True):
        for m in re.finditer(re.escape(st), raw, re.I):
            found.append((m.start(), st))
    found.sort()
    out: list[str] = []
    consumed = 0
    for pos, name in found:
        if pos < consumed:
            continue
        out.append(name)
        consumed = pos + len(name)
    return list(dict.fromkeys(out))


def find_gap_threshold(hist: dict[int, int], lo: int, hi: int) -> int:
    """Pick the midpoint of the widest empty run in [lo, hi]."""
    best = None
    run_start = None
    for x in range(lo, hi + 1):
        if hist.get(x, 0) == 0:
            if run_start is None:
                run_start = x
            run_len = x - run_start + 1
            if best is None or run_len > best[0]:
                best = (run_len, run_start, x)
        else:
            run_start = None
    if best:
        return (best[1] + best[2]) // 2
    # no empty bin: use the least populated bin
    return min(range(lo, hi + 1), key=lambda x: hist.get(x, 0))


def text_thresholds(words: list[tuple], e0: float) -> tuple[float, float, float]:
    hist: dict[int, int] = {}
    for w in words:
        x0, y0, txt = w[0], w[1], w[4]
        if not (65 < y0 < 590) or x0 <= 50 or x0 >= e0 - 12:
            continue
        if txt.replace(",", "").replace(".", "").isdigit():
            continue
        if DATE_FULL_RE.fullmatch(txt):
            continue
        b = int(x0)
        hist[b] = hist.get(b, 0) + 1
    name_state = find_gap_threshold(hist, max(55, int(e0) - 330), max(60, int(e0) - 220))
    state_entity = find_gap_threshold(hist, max(name_state + 5, int(e0) - 260), max(name_state + 10, int(e0) - 150))
    entity_date = find_gap_threshold(hist, max(state_entity + 5, int(e0) - 150), max(state_entity + 10, int(e0) - 55))
    return float(name_state), float(state_entity), float(entity_date)


def numeric_edges(words: list[tuple]) -> list[float]:
    by_y: dict[float, list[tuple[float, str]]] = {}
    for w in words:
        x0, y0, x1, txt = w[0], w[1], w[2], w[4]
        if y0 < 68 or y0 > 590:
            continue
        if x0 > 330 and txt.replace(",", "").replace(".", "").isdigit():
            key = round(y0, 1)
            by_y.setdefault(key, []).append((x1, txt))
    for y in sorted(by_y):
        vals = sorted(by_y[y])
        if len(vals) == 9:
            edges = [v[0] for v in vals]
            if all(edges[i + 1] - edges[i] > 25 for i in range(8)):
                return edges
    # fallback: cluster every numeric token, keep 9 widest spaced clusters
    xs = sorted(w[2] for w in words if w[0] > 330 and 68 < w[1] < 590
                and w[4].replace(",", "").replace(".", "").isdigit())
    clusters: list[list[float]] = []
    for x in xs:
        if clusters and x - clusters[-1][-1] <= 2.5:
            clusters[-1].append(x)
        else:
            clusters.append([x])
    centers = [sum(c) / len(c) for c in clusters if len(c) >= 3]
    return centers[-9:]


def report_period(doc: pymupdf.Document, filename: str) -> str:
    text = " ".join(doc[0].get_text().split())
    m = re.search(r"as\s+on\s+(\d{2})[./-](\d{2})[./-](\d{4})", text, re.I)
    if m:
        return f"{m.group(3)}-{int(m.group(2)):02d}"
    m = re.search(r"Country\s*-?\s*(" + "|".join(MONTHS) + r")\s+(\d{4})", text)
    if m:
        return f"{m.group(2)}-{MONTHS[m.group(1)]:02d}"
    m = re.search(r"(" + "|".join(MONTHS) + r")\s+(\d{4})", text)
    if m:
        return f"{m.group(2)}-{MONTHS[m.group(1)]:02d}"
    m = re.search(r"(\d{4})(\d{2})\d{2}", filename)
    if m:
        return f"{m.group(1)}-{m.group(2)}"
    raise ValueError("reporting period not found")


def parse_report(pdf: Path) -> tuple[list[CgdRecord], dict]:
    doc = pymupdf.open(pdf)
    period = report_period(doc, pdf.name)
    page_words = [[tuple(w) for w in pg.get_text("words")] for pg in doc]
    all_words = [w for ws in page_words for w in ws]
    edges = numeric_edges(all_words)
    if len(edges) != 9:
        raise ValueError(f"expected 9 numeric columns, found {len(edges)}")
    nt, se, dt = text_thresholds(all_words, edges[0])

    rows: list[CgdRecord] = []
    published: dict[str, int | None] = {}
    for pno, words in enumerate(page_words):
        anchors = find_anchor_rows(words)
        if not anchors:
            continue

        text_words = [w for w in words if 50 <= w[0] < edges[0] - 12 and 65 < w[1] < 590]
        numeric_words = [w for w in words if w[0] >= edges[0] - 12 and 65 < w[1] < 590]

        for ay, sno in anchors:
            name_parts, state_parts, entity_parts, date_parts = [], [], [], []
            for x0, y0, x1, y1, txt, *_ in text_words:
                if abs(y0 - ay) > 30:
                    continue
                nearest = min(anchors, key=lambda a: abs(a[0] - y0))
                if nearest[1] != sno:
                    continue
                is_date_token = bool(DATE_FULL_RE.fullmatch(txt)) or (
                    x0 > se and (
                        bool(NEW_DATE_TOKEN_RE.fullmatch(txt))
                        or txt.lower() in {"(new", "start", "date", "new"}
                    )
                )
                if is_date_token:
                    date_parts.append((y0, x0, txt))
                elif x0 < nt:
                    name_parts.append((y0, x0, txt))
                elif x0 < se:
                    state_parts.append((y0, x0, txt))
                elif x0 < dt:
                    entity_parts.append((y0, x0, txt))
                else:
                    date_parts.append((y0, x0, txt))

            name = clean(" ".join(t for _, _, t in sorted(name_parts)))
            state_raw = clean(" ".join(t for _, _, t in sorted(state_parts)))
            entity = clean(" ".join(t for _, _, t in sorted(entity_parts)))
            date_raw = clean(" ".join(t for _, _, t in sorted(date_parts)))

            ga_id = ""
            for x0, y0, x1, y1, txt, *_ in words:
                if 35 <= x0 < 50 and abs(y0 - ay) < 1.5 and re.fullmatch(r"\d{1,2}[A-Z]?(?:\.\d{1,2})?", txt):
                    ga_id = txt
                    break

            nums: dict[int, int | None] = {}
            na_cols: list[int] = []
            for x0, y0, x1, y1, txt, *_ in numeric_words:
                if abs(y0 - ay) > 1.5:
                    continue
                ci = min(range(9), key=lambda i: abs(x1 - edges[i]))
                if abs(x1 - edges[ci]) > 12:
                    continue
                if txt.upper() in {"NA", "N/A"}:
                    na_cols.append(ci)
                else:
                    nums[ci] = to_int(txt)

            dm = DATE_TEXT_RE.search(date_raw) or DATE_NUM_RE.search(date_raw)
            authorised = iso_date(dm.group(1), dm.group(2), dm.group(3)) if dm else None
            nm = NEW_DATE_RE.search(date_raw)
            new_start = iso_date(nm.group(1), nm.group(2), nm.group(3)) if nm else None

            rows.append(CgdRecord(
                period=period, row_order=len(rows) + 1, sno=sno, ga_id=ga_id, ga_name=name,
                state_raw=state_raw, states=split_states(state_raw), entity=entity,
                authorised_on=authorised, new_start_date=new_start,
                png_target=nums.get(0), png_prorata=nums.get(1), png_achieved=nums.get(2),
                cng_target=nums.get(3), cng_prorata=nums.get(4), cng_achieved=nums.get(5),
                inchkm_target=nums.get(6), inchkm_prorata=nums.get(7), inchkm_achieved=nums.get(8),
                na_columns=sorted(set(na_cols)), page=pno + 1, source_file=pdf.name,
            ))

        for x0, y0, x1, y1, txt, *_ in words:
            if txt == "Total" and abs(y0) >= 0:
                line = " ".join(w[4] for w in sorted(words, key=lambda w: w[0]) if abs(w[1] - y0) < 2)
                if "CGD" in line and "Network" in line:
                    comp: dict[int, int | None] = {}
                    for wx0, wy0, wx1, wy1, wtxt, *_ in words:
                        if abs(wy0 - y0) < 2 and wx0 >= edges[0] - 20:
                            ci = min(range(9), key=lambda i: abs(wx1 - edges[i]))
                            comp[ci] = to_int(wtxt)
                    if len(comp) >= 8:
                        for i in range(9):
                            published[f"total_{i}"] = comp.get(i)

    sums = {
        "png_achieved": sum(r.png_achieved or 0 for r in rows),
        "cng_achieved": sum(r.cng_achieved or 0 for r in rows),
        "inchkm_achieved": sum(r.inchkm_achieved or 0 for r in rows),
    }
    checks = {}
    for i, key in ((2, "png_achieved"), (5, "cng_achieved"), (8, "inchkm_achieved")):
        pub = published.get(f"total_{i}")
        checks[key] = {
            "parsed": sums[key], "published": pub,
            "difference": (sums[key] - pub) if pub is not None else None,
            "matches": pub == sums[key],
        }
    meta = {
        "file": pdf.name, "period": period, "records": len(rows),
        "numeric_edges": [round(e, 1) for e in edges],
        "thresholds": {"name_state": nt, "state_entity": se, "entity_date": dt},
        "published": {k: published.get(f"total_{i}") for i, k in
                      enumerate(["png_target", "png_prorata", "png_achieved", "cng_target",
                                 "cng_prorata", "cng_achieved", "inchkm_target",
                                 "inchkm_prorata", "inchkm_achieved"])},
        "sums": sums, "checks": checks,
        "missing": {
            "name": sum(1 for r in rows if not r.ga_name),
            "state": sum(1 for r in rows if not r.states),
            "entity": sum(1 for r in rows if not r.entity),
            "date": sum(1 for r in rows if not r.authorised_on),
        },
    }
    return rows, meta


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    raw = root / "data" / "raw" / "cgd"
    out_dir = root / "data" / "processed"
    out_dir.mkdir(parents=True, exist_ok=True)

    all_rows: list[dict] = []
    metas: list[dict] = []
    for pdf in sorted(raw.glob("*.pdf")):
        try:
            rows, meta = parse_report(pdf)
        except Exception as exc:  # keep going, record the failure
            metas.append({"file": pdf.name, "error": f"{type(exc).__name__}: {exc}"})
            print(f"FAIL {pdf.name}: {exc}")
            continue
        all_rows.extend(asdict(r) for r in rows)
        metas.append(meta)
        chk = meta["checks"]
        status = "OK" if all(c["matches"] for c in chk.values()) else "MISMATCH"
        print(f"{meta['period']} {pdf.name:28s} rows={meta['records']:3d} "
              f"png={chk['png_achieved']['parsed']:,}/{chk['png_achieved']['published']} "
              f"cng={chk['cng_achieved']['parsed']}/{chk['cng_achieved']['published']} "
              f"inch={chk['inchkm_achieved']['parsed']:,}/{chk['inchkm_achieved']['published']} {status}")

    (out_dir / "cgd_monthly.json").write_text(json.dumps(all_rows, indent=1), encoding="utf-8")
    (out_dir / "cgd_parse_meta.json").write_text(json.dumps(metas, indent=1), encoding="utf-8")
    ok = [m for m in metas if "error" not in m]
    print(f"\nrows={len(all_rows)} documents={len(ok)} periods={len({m['period'] for m in ok})}")
    print(f"outputs: {out_dir / 'cgd_monthly.json'}, {out_dir / 'cgd_parse_meta.json'}")


if __name__ == "__main__":
    sys.exit(main())
