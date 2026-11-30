"""View snapshots in the live investigation PDF (2026-11-27): validation, embedding, captions, clean-up.

Uses a stored live investigation with findings and removes the snapshot it attaches; the investigation itself and its
stored result are never modified (the cached PDF is regenerated from the persisted result).
"""
import base64
import io

import pytest

from app.live_pipeline import get_live

INV = "LIVE-20261112-102041-88E7"  # Odisha, stored methane investigation with findings


def _png(w=64, h=40) -> str:
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (w, h), (40, 20, 60)).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


@pytest.fixture()
def inv():
    r = get_live(INV)
    if not r or not r.get("findings"):
        pytest.skip("stored investigation with findings not present")
    return r


def test_snapshot_validation(client, inv):
    ref = inv["findings"][0]["ref"]
    url = f"/api/live/investigations/{INV}/snapshots"
    assert client.post(url, json={"kind": "3d", "finding_ref": ref, "image": "data:image/png;base64," + base64.b64encode(b"GIF89a....").decode()}).status_code == 400
    assert client.post(url, json={"kind": "video", "finding_ref": ref, "image": _png()}).status_code == 400
    assert client.post(url, json={"kind": "3d", "finding_ref": "LF-99", "image": _png()}).status_code == 400
    assert client.post(url, json={"kind": "3d", "finding_ref": "../../x", "image": _png()}).status_code == 400
    assert client.post(url, json={"kind": "3d", "finding_ref": ref, "image": "not a data url"}).status_code == 400
    assert client.post("/api/live/investigations/LIVE-00000000-000000-0000/snapshots", json={"kind": "3d", "finding_ref": ref, "image": _png()}).status_code == 404
    assert client.delete(f"/api/live/investigations/{INV}/snapshots/3d/..%2Fx").status_code in (400, 404)


def test_snapshot_is_embedded_with_illustrative_caption_and_removable(client, inv):
    import fitz

    ref = inv["findings"][0]["ref"]
    r = client.post(f"/api/live/investigations/{INV}/snapshots", json={"kind": "3d", "finding_ref": ref, "image": _png(), "view": {"mode": "3d", "relief": 3, "evil": {"x": 1}}})
    assert r.status_code == 200, r.text
    meta = r.json()
    assert meta["file"] == f"3d-{ref}.png" and "evil" not in meta["view"] and "path" not in meta
    try:
        listed = client.get(f"/api/live/investigations/{INV}/snapshots").json()["snapshots"]
        assert any(s["kind"] == "3d" and s["finding_ref"] == ref for s in listed)
        pdf = client.get(f"/api/live/investigations/{INV}/report")
        assert pdf.status_code == 200 and pdf.content[:4] == b"%PDF"
        text = " ".join(" ".join(pg.get_text().split()) for pg in fitz.open(stream=pdf.content, filetype="pdf"))
        assert "Illustrative 3D representation" in text and "not directly measured by Sentinel-5P" in text
        assert f"3D anomaly view · {ref}" in text or f"3D anomaly view" in text
        assert "seasonal deviation" in text  # the map is on the application's calibrated scale
        doc = fitz.open(stream=pdf.content, filetype="pdf")
        assert sum(len(p.get_images()) for p in doc) >= 1
    finally:
        assert client.delete(f"/api/live/investigations/{INV}/snapshots/3d/{ref}").status_code == 200
    pdf2 = client.get(f"/api/live/investigations/{INV}/report")
    doc2 = fitz.open(stream=pdf2.content, filetype="pdf")
    assert sum(len(p.get_images()) for p in doc2) == 0  # regenerated without the removed snapshot
