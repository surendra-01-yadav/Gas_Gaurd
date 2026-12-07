"""PDF report for a LIVE investigation (Pipeline B). Kept separate from the historical report."""
from __future__ import annotations

from datetime import datetime
from pathlib import Path

from .live_pipeline import get_live
from .live_providers import iso, utc_now

LIVE_REPORT_DIR = Path(__file__).resolve().parents[1] / "data/reports/live"
LIVE_REPORT_DIR.mkdir(parents=True, exist_ok=True)
SEV_HEX = {"critical": "#dc2626", "high": "#f97316", "moderate": "#eab308", "low": "#3b82f6"}
RAMP = ["#0b1d8f", "#1f6bff", "#18c8e8", "#28d27a", "#c8e83a", "#ffb020", "#ff4d1f", "#c2002a"]  # non-methane pollutants
# methane cells: the application's scale — seasonal deviation on the archive-calibrated signed-square-root transfer,
# inferno above the baseline (perceptually uniform), slate below it (frontend/src/live/anomalyScene.ts normDeviation)
INFERNO = ["#000004", "#1b0c41", "#4a0c6b", "#781c6d", "#a52c60", "#cf4446", "#ed6925", "#fb9b06", "#f7d13d", "#fcffa4"]


def _inferno(t: float) -> str:
    t = max(0.0, min(1.0, t)) * (len(INFERNO) - 1)
    i = min(len(INFERNO) - 2, int(t))
    f = t - i
    a, b = INFERNO[i], INFERNO[i + 1]
    ca = [int(a[k:k + 2], 16) for k in (1, 3, 5)]
    cb = [int(b[k:k + 2], 16) for k in (1, 3, 5)]
    return "#" + "".join(f"{round(x + (y - x) * f):02x}" for x, y in zip(ca, cb))


def _dev_colour(dev: float, scale: float) -> tuple[str, float]:
    """(hex colour, fill opacity) of a seasonal deviation on the application's calibrated transfer."""
    t = (1 if dev >= 0 else -1) * min(abs(dev), scale) ** 0.5 / scale ** 0.5
    if t > 0:
        return _inferno(0.22 + 0.78 * t), 0.85
    return "#64748b", 0.25 + 0.35 * -t


_GLYPHS = {"₄": "4", "₂": "2", "₃": "3", "≤": "<=", "≥": ">=", "≈": "~", "±": "+/-", "µ": "u", "²": "2"}


def _safe(text: str) -> str:
    for k, v in _GLYPHS.items():
        text = text.replace(k, v)
    return text


def _t(v) -> str:
    if v is None or v == "":
        return "not available"
    return str(v).replace("T", " ").replace("Z", " UTC")[:24]


def _ppb(v) -> str:
    return "not available" if v is None else f"{v:,.1f} ppb"


def _qty(v, unit: str) -> str:
    if v is None:
        return "not available"
    d = 1 if abs(v) >= 100 else 2 if abs(v) >= 1 else 3
    return f"{v:,.{d}f} {unit}"


def _is_methane(result: dict) -> bool:
    return (result.get("pollutant") or "CH4").upper() == "CH4"


def _calibration_scale() -> float | None:
    """The archive-calibrated half-range S used by every view (None if it cannot be computed — then raw values are shown)."""
    try:
        from .visual_calibration import calibration

        return float(calibration()["scale"]["max"])
    except Exception:  # noqa: BLE001
        return None


def _map_drawing(result: dict, width: float = 480, height: float = 300):
    """Vector geographic representation: AOI outline, scored cells and flagged footprints."""
    from reportlab.graphics.shapes import Drawing, Line, PolyLine, Rect, String
    from reportlab.lib import colors

    b = result["location"]["bounds"]
    w, s, e, n = b[0] - 0.15, b[1] - 0.15, b[2] + 0.15, b[3] + 0.15
    scale = min(width / max(e - w, 1e-6), height / max(n - s, 1e-6))
    ox = (width - (e - w) * scale) / 2
    oy = (height - (n - s) * scale) / 2
    X = lambda lon: ox + (lon - w) * scale  # noqa: E731
    Y = lambda lat: oy + (lat - s) * scale  # noqa: E731
    d = Drawing(width, height + 34)
    d.add(Rect(0, 0, width, height, fillColor=colors.HexColor("#eef3ee"), strokeColor=colors.HexColor("#9fb5a6")))
    vals = [c["value_ppb"] for c in result.get("cells", []) if c.get("value_ppb") is not None]
    lo, hi = (min(vals), max(vals)) if vals else (0, 1)
    methane = _is_methane(result)
    S = _calibration_scale() if methane else None
    devs = [c["value_ppb"] - c["seasonal_baseline_ppb"] for c in result.get("cells", [])
            if c.get("value_ppb") is not None and c.get("seasonal_baseline_ppb") is not None]
    for c in result.get("cells", []):
        if c.get("value_ppb") is None:
            continue
        fp = c["footprint"]
        if S and c.get("seasonal_baseline_ppb") is not None:
            hexc, op = _dev_colour(c["value_ppb"] - c["seasonal_baseline_ppb"], S)
        elif S:
            continue  # no seasonal baseline for this cell: not coloured (never guessed)
        else:
            t = (c["value_ppb"] - lo) / max(1e-6, hi - lo)
            hexc, op = RAMP[min(len(RAMP) - 1, int(t * (len(RAMP) - 1)))], 0.75
        d.add(Rect(X(fp[0][0]), Y(fp[0][1]), (fp[2][0] - fp[0][0]) * scale, (fp[2][1] - fp[0][1]) * scale,
                   fillColor=colors.HexColor(hexc), strokeColor=None, fillOpacity=op))
    geo = result["location"]["geojson"]
    rings = [geo["coordinates"][0]] if geo["type"] == "Polygon" else [p[0] for p in geo["coordinates"]]
    for ring in rings:
        pts = []
        for lon, lat in ring:
            pts += [X(lon), Y(lat)]
        d.add(PolyLine(pts, strokeColor=colors.HexColor("#0f2f20"), strokeWidth=1))
    for f in result.get("findings", []):
        fp = f["footprint"]
        col = colors.HexColor(SEV_HEX.get(f["severity"], "#3b82f6"))
        d.add(Rect(X(fp[0][0]), Y(fp[0][1]), (fp[2][0] - fp[0][0]) * scale, (fp[2][1] - fp[0][1]) * scale,
                   fillColor=None, strokeColor=col, strokeWidth=2))
        lx, ly = X(fp[2][0]) + 2, Y(fp[2][1]) - 9
        d.add(Rect(lx - 1, ly - 2, 24, 9, fillColor=colors.white, strokeColor=col, strokeWidth=0.8))  # legible over any cell colour
        d.add(String(lx + 1, ly + 0.5, f["ref"], fontSize=6.5, fillColor=colors.HexColor("#111827")))
    legend = (f"colour: seasonal deviation (cell minus its same-month 2024-25 mean); inferno above, grey at/below the baseline; "
              f"clipped at {S:.0f} ppb (archive p99); here {min(devs):+.1f} to {max(devs):+.1f} ppb" if S and devs else
              f"cell colour {lo:.0f}–{hi:.0f} ppb (30-day median XCH4)" if methane
              else f"cell colour {_qty(lo, result.get('unit') or '')} – {_qty(hi, result.get('unit') or '')} (30-day median {result.get('pollutant')})")
    d.add(String(4, height + 22, _safe(f"Lon {w:.2f}–{e:.2f}°E · Lat {s:.2f}–{n:.2f}°N · 0.25° Sentinel-5P cells (30-day median) · boxes: flagged findings"),
                 fontSize=7, fillColor=colors.HexColor("#334")))
    d.add(String(4, height + 11, _safe(legend), fontSize=6.6, fillColor=colors.HexColor("#334")))
    if S:
        for k in range(40):  # colour bar: 0 .. +S on the same transfer (ticks at +S/16, +S/4, +9S/16, +S)
            d.add(Rect(4 + k * 3, 4, 3, 7, fillColor=colors.HexColor(_dev_colour((k + 0.5) / 40 * S * ((k + 0.5) / 40), S)[0]), strokeColor=None))
        d.add(String(4, 13, f"0 ... +{S:.0f} ppb", fontSize=6, fillColor=colors.HexColor("#334")))
    d.add(Line(width - 60, 10, width - 60 + 0.25 * scale, 10, strokeColor=colors.black))
    d.add(String(width - 60, 14, "0.25°", fontSize=6))
    return d


def _snapshot_flowables(snap: dict, body) -> list:
    """A captured view of the application with its caption (3D views carry the illustrative statement)."""
    from reportlab.lib import colors
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.lib.utils import ImageReader
    from reportlab.platypus import Image, KeepTogether, Paragraph, Spacer

    try:
        iw, ih = ImageReader(snap["path"]).getSize()
    except Exception:  # noqa: BLE001  (an unreadable file is skipped, never shown as a blank box)
        return []
    w = 180 * mm
    h = min(105 * mm, w * ih / max(1, iw))
    w = h * iw / max(1, ih)
    cap = ParagraphStyle("cap", parent=body, fontSize=7.5, leading=9.5, textColor=colors.HexColor("#7a2e0e" if snap["kind"] == "3d" else "#334"))
    return [KeepTogether([Spacer(1, 4), Paragraph(f"<b>{_safe(snap['title'])} · {snap['finding_ref']}</b> (captured {_t(snap['captured_at'])} from the application)", body),
                          Image(snap["path"], width=w, height=h), Paragraph(_safe(snap["caption"]), cap)])]


def generate_live_report(inv_id: str, force: bool = False) -> Path:
    result = get_live(inv_id)
    if not result:
        raise ValueError("Unknown live investigation.")
    path = LIVE_REPORT_DIR / f"{inv_id}.pdf"
    from .report_snapshots import changed_after

    if path.exists() and not force and not changed_after(inv_id, path.stat().st_mtime):
        return path
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    ss = getSampleStyleSheet()
    body = ParagraphStyle("b", parent=ss["BodyText"], fontSize=8.5, leading=11)
    h2 = ParagraphStyle("h2", parent=ss["Heading2"], fontSize=11, spaceBefore=8, spaceAfter=3, textColor=colors.HexColor("#17402b"))
    story = []
    from .report_snapshots import list_snapshots

    snapshots = list_snapshots(inv_id)
    banner = Table([["LIVE INVESTIGATION  ·  Pipeline B  ·  newest available satellite observations"]], colWidths=[180 * mm])
    banner.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#17402b")), ("TEXTCOLOR", (0, 0), (-1, -1), colors.white),
                                ("FONTNAME", (0, 0), (-1, -1), "Helvetica-Bold"), ("FONTSIZE", (0, 0), (-1, -1), 10)]))
    methane = _is_methane(result)
    unit = result.get("unit") or ""
    gas_word = "methane" if methane else _safe(result.get("gas") or result.get("pollutant") or "pollutant")
    story += [banner, Spacer(1, 4), Paragraph(f"<b>GasGuard AI {gas_word} investigation {result['id']}</b>", ss["Title"])]
    from .verification import DISCLAIMER, freshness_state
    ver = result.get("verification") or {}
    acq_s = result.get("observation_time")
    fresh_now = freshness_state((result.get("pollutant") or "CH4"), datetime.fromisoformat(acq_s.replace("Z", "+00:00")) if acq_s else None)
    story += [Paragraph(f"<b>{_safe(DISCLAIMER)}</b>", ParagraphStyle("disc", parent=body, textColor=colors.HexColor("#7a2e0e"))), Spacer(1, 4)]
    cls = result.get("classification") or {}
    status_label = {"ENHANCEMENT_DETECTED": (f"METHANE ENHANCEMENT DETECTED in {cls.get('enhanced_findings', '?')} of {len(result.get('findings') or [])} "
                                            "flagged cell(s) (atmospheric enhancement — not a confirmed leak)" if methane else
                                            "ABOVE SEASONAL BASELINE (statistical deviation of the column — not an attributed emission)"),
                    "MODEL_ANOMALY_NO_ENHANCEMENT": ("MODEL ANOMALY WITHOUT METHANE ENHANCEMENT (the model flagged cells, but no cell is above its "
                                                     "usual level beyond the measurement uncertainty)"),
                    "NO_ENHANCEMENT_DETECTED": "NO ANOMALY DETECTED (not a clearance)",
                    "INSUFFICIENT_EVIDENCE": "INSUFFICIENT EVIDENCE",
                    "LIVE_DATA_UNAVAILABLE": "INSUFFICIENT EVIDENCE — live data unavailable, no historical data substituted"}.get(result["status"], str(result["status"]))
    summ = result.get("summary") or {}
    rows = [
        ["Status", status_label], ["Freshness", result.get("freshness")],
        ["Investigation time", _t(result["created_at"])], ["Observation acquisition (newest pass)", _t(result.get("acquisition_time") or result.get("observation_time"))],
        ["Satellite L2 processing date", _t(result.get("processing_time"))], ["Retrieved from provider", _t(result.get("retrieval_at")) + (" (cache)" if result.get("cache_hit") else "")],
        ["Observation window", f"{_t(result.get('observation_window_start'))[:10]} to {_t(result.get('observation_window_end'))[:10]} (30-day median)"],
        ["Area", result["location"]["label"]], ["Area centre", f"{result['location']['centroid']['lat']:.4f}, {result['location']['centroid']['lon']:.4f}"
                                                  + (f" ({result['location']['place']['name']}, OpenStreetMap)" if (result["location"].get("place") or {}).get("name") else "")],
        ["Classification rule", cls.get("rule") or "n/a"],
        ["Gas", (result.get("gas") or "Methane (CH4)").replace("₄", "4")], ["Provider / dataset", f"{result['provider']} · {result['dataset']}"],
        ["Coverage", (lambda c: f"{c['cells_with_valid_retrieval']}/{c['cells_sampled']} cells ({c['coverage_fraction']:.0%})")(result["coverage"]) if result.get("coverage") else "not available"],
        ["Primary model", (lambda m: f"{m.get('name', '—')} {m.get('version', '')} · {m.get('algorithm', '')} · "
                                     + ("supervised plume classifier (METHANE PLUME DETECTED / NO VERIFIED PLUME DETECTED); "
                                        f"test precision {(m.get('test_metrics') or {}).get('precision')}, recall {(m.get('test_metrics') or {}).get('recall')}, "
                                        f"ROC-AUC {(m.get('test_metrics') or {}).get('roc_auc')}; {m.get('status', '')}"
                                        if m.get('kind') == 'supervised' else
                                        "robust seasonal-baseline statistical detector; supervised training not justified (no independent labels)"
                                        if m.get('kind') == 'baseline' else "unsupervised anomaly detector")
                                     + " (applied without refitting)")(result.get('model') or {})],
        ["Supplementary model", (lambda m: f"{m['name']} {m['version']} (Isolation Forest anomaly score)" if m else "none")(result.get('supplementary_model'))],
        ["Product identifier", (result.get("product_id") or "not available") + (f" (processor {result.get('processor_version')})" if result.get("processor_version") else "")],
        ["Freshness at report time", f"{fresh_now['state']} - newest observation {fresh_now['age_days']} days old ({fresh_now['rule']['product']}; LIVE <= {fresh_now['rule']['live_days']} d, "
                                     f"RECENT <= {fresh_now['rule']['recent_days']} d, DELAYED <= {fresh_now['rule']['delayed_days']} d, STALE after)" if fresh_now["age_days"] is not None else "UNAVAILABLE"],
        ["Verification (overall)", f"{ver.get('label', 'not assessed')}: {ver.get('summary', '')}"],
        ["Most unusual cell", f"{_ppb(summ.get('methane_ppb'))} vs baseline {_ppb(summ.get('baseline_ppb'))}" if methane else
         f"{_qty(summ.get('value'), unit)} vs seasonal baseline {_qty(summ.get('baseline_value'), unit)} (robust z {summ.get('seasonal_z')})"],
    ]
    t = Table([[Paragraph(f"<b>{k}</b>", body), Paragraph(_safe(str(v)), body)] for k, v in rows], colWidths=[55 * mm, 125 * mm])
    t.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#c9d6cc")), ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    from reportlab.platypus import KeepTogether

    story += [t, KeepTogether([Paragraph("Geographical representation", h2), _map_drawing(result)])]
    if result.get("unavailable_reason") or result.get("insufficient_reason"):
        story += [Paragraph("Why no result", h2), Paragraph(result.get("unavailable_reason") or result.get("insufficient_reason"), body)]
    for f in result.get("findings", []):
        e = f["explanation"]
        sig = f.get("signal") or {}
        kind = ("Methane enhancement" if methane else "Enhancement") if f.get("finding_type") == "ENHANCEMENT" else "Model anomaly without enhancement"
        story += [Paragraph(f"Finding {f['ref']} · {kind} · model severity {f['severity'].upper()} · evidence {f['evidence_quality']}", h2)]
        frows = [
            ["Place (OpenStreetMap)", (f.get("place") or {}).get("name") or "no named place returned"],
            ["Coordinates (cell centre)", f"{f['lat']:.5f}, {f['lon']:.5f}"],
            ["Measured signal", f"{sig.get('label', 'n/a')} — rule: {sig.get('rule', 'n/a')}"],
            ["Emission origin shown", f"{f['source']['label']} ({f['source']['lat']:.5f}, {f['source']['lon']:.5f})"],
            ["Acquisition (newest pass)", _t(f["observation"].get("latest_overpass_utc"))],
            ["Processing date", _t(f["observation"].get("processing_utc"))],
            *([["Observed concentration", _ppb(f["measured"]["xch4_30d_median_ppb"])],
               ["Baseline", f"{_ppb(f['baselines']['seasonal_ppb'])} ({f['baselines']['seasonal_kind'] or 'n/a'})"],
               ["Deviation", _ppb(f["baselines"]["seasonal_deviation_ppb"])]] if methane else
              [["Observed column (30-day median)", _qty(f["measured"].get("value"), unit)],
               ["Seasonal baseline", f"{_qty(f['baselines']['seasonal_ppb'], unit)} ({f['baselines']['seasonal_kind'] or 'n/a'})"],
               ["Deviation", _qty(f["baselines"]["seasonal_deviation_ppb"], unit)],
               ["Robust z / method", f"{f['model']['score']} · {f['model']['name']} {f['model']['version']} (statistical; not a probability)"]]),
            *([["Model output class", f"{f['model']['predicted_class']} ({f['model']['name']} {f['model']['version']}; a model pattern, not a measurement)"],
               ["Model plume score (experimental)", f"{f['model']['plume_probability']:.3f} vs threshold {f['model']['threshold']:.3f} on a 0–1 scale "
                                                  "(ranking score from an experimental model; not a calibrated plume or leak probability)"],
               ["Main contributing features", ", ".join(f"{c['feature']} ({'+' if c['contribution_log_odds'] > 0 else '-'})" for c in f['model'].get('contributions') or []) or "n/a"]]
              if f['model'].get('kind') == 'supervised' else []),
            *([["Supplementary anomaly score / percentile", f"{f['model']['score']} / {f['model']['percentile']:.3f} (Isolation Forest; not a probability)"]]
              if f['model'].get('percentile') is not None else []),
            ["Wind (overpass hour)", f"{f['wind']['speed_ms']} m/s from {f['wind']['direction_from_deg']}° · {f['wind']['source']} · {_t(f['wind']['valid_time_utc'])}" if f["wind"]["available"] else "not available — radial illustrative dispersion"],
            ["Measured station wind", f"{f['metar']['station']} {f['metar'].get('wind_speed_ms')} m/s, {f['metar'].get('wind_direction_deg')}° at {_t(f['metar'].get('observed_at_utc'))}" if f.get("metar") else "not available"],
        ]
        ft = Table([[Paragraph(f"<b>{k}</b>", body), Paragraph(_safe(str(v)), body)] for k, v in frows], colWidths=[55 * mm, 125 * mm])
        ft.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#c9d6cc"))]))
        story.append(ft)
        for snap in [s_ for s_ in snapshots if s_["finding_ref"] == f["ref"]]:
            story += _snapshot_flowables(snap, body)
        fv = f.get("verification")
        if fv:
            story += [Spacer(1, 3), Paragraph(f"<b>Verification: {_safe(fv['label'])}</b> - {_safe(fv['meaning'])} <i>Why:</i> {_safe(fv['why'])}.", body),
                      Paragraph(f"Supporting: {', '.join(fv['supporting']) or 'none'} | Contradicting: {', '.join(fv['contradicting']) or 'none'} | "
                                f"Missing: {', '.join(fv['missing']) or 'none'}", body),
                      Paragraph(f"Geographic uncertainty: {_safe(fv['geographic_uncertainty'])}. {_safe(fv['confidence_note'])}", body)]
            erows = [["Evidence", "Kind / family", "Finding", "Effect", "Status"]] + [
                [e["name"], e.get("family") or e["kind"], e["finding"], e["effect"], (e.get("status") or "").replace("_", " ")] for e in fv["evidence"]]
            et = Table([[Paragraph(_safe(str(c)), ParagraphStyle("ec", parent=body, fontSize=7, leading=8.5)) for c in r] for r in erows],
                       colWidths=[36 * mm, 40 * mm, 54 * mm, 18 * mm, 32 * mm])
            et.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#c9d6cc")), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e7efe9")),
                                    ("VALIGN", (0, 0), (-1, -1), "TOP")]))
            story += [et]
            plume = next((e for e in fv["evidence"] if e["name"] == "Independent plume measurement" and e.get("records")), None)
            if plume:
                prow = [["Source", "Record id", "Acquisition (instrument · scene)", "Distance", "Δt", "Counted as"]] + [
                    [r.get("source"), str(r.get("source_id"))[:44], r.get("acquisition_id") or r.get("acquisition_group") or "—",
                     f"{r.get('distance_km')} km" if r.get("distance_km") is not None else "—",
                     f"{r.get('dt_days')} d" if r.get("dt_days") is not None else "—",
                     "independent acquisition" if r.get("duplicate_status") == "PRIMARY" else "same acquisition (counted once)"] for r in plume["records"]]
                rt = Table([[Paragraph(_safe(str(c)), ParagraphStyle("rc", parent=body, fontSize=6.8, leading=8.2)) for c in r] for r in prow],
                           colWidths=[22 * mm, 50 * mm, 42 * mm, 18 * mm, 14 * mm, 34 * mm])
                rt.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#c9d6cc")), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e7efe9")),
                                        ("VALIGN", (0, 0), (-1, -1), "TOP")]))
                story += [Spacer(1, 3), Paragraph("<b>Reference plume observations</b> (independent acquisitions are counted once; a record of the same "
                                                  "acquisition from another catalogue is shown but not counted again)", body), rt]
        story += [Spacer(1, 3), Paragraph("<b>Evidence provenance</b> (each item listed once; independence from GasGuard's Sentinel-5P input stated)", body)]
        ob = f["observation"]
        cmp = result.get("evidence", {}).get("carbon_mapper") or {}
        prov_rows = [
            ["Evidence", "Source", "Observed (UTC)", "Retrieved (UTC)", "Independence"],
            ["Satellite XCH4" if methane else f"Satellite {result.get('pollutant')}", f"{ob.get('provider')} · {ob.get('dataset')}", _t(ob.get('latest_overpass_utc')), _t(ob.get('retrieval_at')), "satellite input"],
            ["Seasonal baseline", "GasGuard methane archive" if methane else f"GasGuard {result.get('pollutant')} OFFL archive", ", ".join(f["baselines"].get("seasonal_periods") or []) or "not available", "—", "same sensor"],
            ["Wind (overpass)", (f["wind"].get("source") or "Open-Meteo") if f["wind"]["available"] else "unavailable",
             _t(f["wind"].get("valid_time_utc")) if f["wind"]["available"] else "—", _t(f["wind"].get("retrieved_at")) if f["wind"]["available"] else "—", "modelled"],
            ["Station wind", f"METAR {f['metar']['station']}" if f.get("metar") else "unavailable",
             _t((f.get("metar") or {}).get("observed_at_utc")) if f.get("metar") else "—", _t((f.get("metar") or {}).get("retrieved_at")) if f.get("metar") else "—", "measured (current)"],
            ["High-res plume", "Carbon Mapper" + (" (in cell)" if f["source"]["kind"] == "independent_detection" else " (none in cell)"),
             _t((f["source"].get("plume") or {}).get("observed_at")) if f["source"]["kind"] == "independent_detection" else "—", _t(cmp.get("retrieved_at")), "independent sensor"],
            ["Infrastructure", "OpenStreetMap", "—", _t(f["infrastructure"].get("retrieved_at")) if f["infrastructure"].get("available") else "unavailable", "context only"],
            ["Model", f"{f['model']['name']} {f['model']['version']}", "—", "—", "model output (experimental)" if f["model"].get("kind") == "supervised" else "statistical anomaly"],
        ]
        pt = Table([[Paragraph(_safe(str(c)), ParagraphStyle("pc", parent=body, fontSize=7, leading=8.5)) for c in r] for r in prov_rows],
                   colWidths=[28 * mm, 52 * mm, 34 * mm, 34 * mm, 32 * mm])
        pt.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#c9d6cc")),
                                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e7efe9")), ("VALIGN", (0, 0), (-1, -1), "TOP")]))
        story += [pt, Spacer(1, 3)]
        for key, title in (("what_was_observed", "What was observed"), ("why_flagged", "Why it was flagged"),
                           ("possible_source", "Possible source"), ("environmental_conditions", "Environmental conditions"),
                           ("evidence_quality", "Evidence quality")):
            if e.get(key):
                story.append(Paragraph(f"<b>{title}.</b> {_safe(e[key])}", body))
    if result.get("missing"):
        story += [Paragraph("Missing or limited data", h2)] + [Paragraph(f"• {_safe(m)}", body) for m in result["missing"]]
    limitation_text = ("Sentinel-5P TROPOMI measures column-averaged methane over ~5.5 × 7 km footprints; this report aggregates a 30-day median on a "
        "27.75 km grid, delivered several days after acquisition. It does not detect underground or surface leaks, cannot identify a "
        "specific pipeline or building, and natural and agricultural sources produce similar signals. The supervised classifier is trained on "
        "verified plume detections (Carbon Mapper, NASA EMIT), not on pipeline leaks, and its measured skill is limited "
        "(see Model section); its ranking score is not a probability, and a flagged cell is not a leak. The Isolation Forest is a supplementary anomaly detector. The 3D plume in the application is illustrative. Field verification is required.") if methane else (
        _safe((result.get("explanation") or {}).get("scientific_limitation") or "") + " This is a vertical-column measurement from Sentinel-5P, "
        "not a surface concentration; a flag is a statistical deviation from this cell's own seasonal history, not an identified emission source, "
        "a violation or a health assessment. No plume is simulated for this pollutant. Supervised training is not justified for it because no "
        "independent labelled event dataset exists.")
    from .verification import PLUME_MATCH_DAYS, PLUME_MATCH_KM, RULES_VERSION
    method = (f"Verification rules {RULES_VERSION}. Independent methane-plume observations (Carbon Mapper, NASA EMIT) are matched within "
              f"{PLUME_MATCH_KM:g} km and {PLUME_MATCH_DAYS} days and counted per independent acquisition: the same scene republished by two catalogues, "
              "or several plumes in one scene, count once (cross-source provenance rules xsrc-v1). Surface monitors (OpenAQ and CPCB are one family) are "
              "used only after unit validation, converted to µg/m³, against a regional baseline, as context; they are never methane evidence and never "
              "independent corroboration. ECOSTRESS land-surface temperature is reported only from processed, cloud- and QC-screened pixels, as context. "
              "Missing evidence is reported as missing, never as a negative observation. Nothing is confirmed without an authoritative record.")
    story += [Paragraph("Verification methodology", h2), Paragraph(_safe(method), body),
              Paragraph("Scientific limitations", h2), Paragraph(limitation_text, body), Spacer(1, 4),
              Paragraph("<i>3D plume geometry is an illustrative representation of atmospheric anomaly intensity. It does not represent directly "
                        "measured plume height, shape or emission rate.</i>", body), Spacer(1, 4),
              Paragraph(f"<b>{_safe(DISCLAIMER)}</b>", body),
        Spacer(1, 6), Paragraph(f"Generated {_t(iso(utc_now()))} · LIVE INVESTIGATION report · never mixed with historical investigations.", body)]
    SimpleDocTemplate(str(path), pagesize=A4, leftMargin=15 * mm, rightMargin=15 * mm, topMargin=12 * mm, bottomMargin=12 * mm,
                      title=f"GasGuard AI live investigation {inv_id}").build(story)
    return path


def list_live_reports() -> list[dict]:
    out = []
    for p in sorted(LIVE_REPORT_DIR.glob("LIVE-*.pdf"), key=lambda x: x.stat().st_mtime, reverse=True):
        out.append({"investigation_id": p.stem, "filename": p.name, "size_bytes": p.stat().st_size})
    return out
