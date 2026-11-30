"""Minimal text extraction for ReportLab PDFs (ASCII85 + Flate streams) used by tests; no third-party PDF library needed."""
from __future__ import annotations

import base64
import re
import zlib


def pdf_text(path) -> str:
    data = open(path, "rb").read()
    out: list[str] = []
    for m in re.finditer(rb"stream\r?\n(.*?)endstream", data, re.S):
        raw = m.group(1).strip()
        dec = None
        for fn in (lambda x: zlib.decompress(base64.a85decode(x.rstrip(b"~>"), adobe=False)), zlib.decompress):
            try:
                dec = fn(raw)
                break
            except Exception:  # noqa: BLE001
                continue
        if dec:
            out += [t.decode("latin-1") for t in re.findall(rb"\(((?:\\.|[^\\)])*)\)", dec)]
    return re.sub(r"\s+", " ", "".join(out))
