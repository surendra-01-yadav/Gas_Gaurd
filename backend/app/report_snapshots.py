"""View snapshots attached to a live investigation report (2026-11-27).

The user captures the application's own rendered view of a finding (the 3D anomaly view or the map) and attaches it to
the investigation's PDF. A snapshot is a picture of the visualisation, not a measurement: the 3D view's vertical
structure is illustrative, and the report says so under every 3D snapshot.

Security: the image arrives as a base64 data URL. Only PNG or JPEG (checked by file signature, not by the declared type)
up to 4 MB decoded is accepted; the storage path is built only from validated parts (investigation id pattern, a fixed
kind, a finding ref that exists in the stored result) — nothing from the request is used as a path component directly.
"""
from __future__ import annotations

import base64
import json
import re
from pathlib import Path

from .live_providers import iso, utc_now

SNAP_DIR = Path(__file__).resolve().parents[1] / "data/reports/live/snapshots"
MAX_BYTES = 4 * 1024 * 1024
KINDS = {"3d": "3D anomaly view", "map": "Map view"}
_ID_RE = re.compile(r"^LIVE-\d{8}-\d{6}-[0-9A-F]{4}$")
_REF_RE = re.compile(r"^LF-\d{2}$")
_PNG = b"\x89PNG\r\n\x1a\n"
_JPEG = b"\xff\xd8\xff"

CAPTION_3D = ("Illustrative 3D representation — vertical structure and dispersion are not directly measured by Sentinel-5P. "
              "The footprint, the seasonal-deviation colour and the terrain are measured; the plume's height, shape and spread are not.")
CAPTION_MAP = ("Map view captured from the application: measured Sentinel-5P cells on the archive-calibrated seasonal-deviation scale "
               "over the basemap shown.")


class SnapshotError(ValueError):
    pass


def _dir(inv_id: str) -> Path:
    if not _ID_RE.match(inv_id or ""):
        raise SnapshotError("Invalid investigation id.")
    return SNAP_DIR / inv_id


def save_snapshot(inv_id: str, result: dict, payload: dict) -> dict:
    kind = payload.get("kind")
    if kind not in KINDS:
        raise SnapshotError("kind must be '3d' or 'map'.")
    ref = payload.get("finding_ref")
    if not isinstance(ref, str) or not _REF_RE.match(ref) or ref not in {f["ref"] for f in result.get("findings", [])}:
        raise SnapshotError("finding_ref must be a finding of this investigation.")
    data_url = payload.get("image")
    if not isinstance(data_url, str) or "," not in data_url or len(data_url) > MAX_BYTES * 4 // 3 + 64:
        raise SnapshotError("image must be a base64 data URL of at most 4 MB.")
    head, b64 = data_url.split(",", 1)
    if not head.startswith("data:image/") or ";base64" not in head:
        raise SnapshotError("image must be a base64 data URL.")
    try:
        raw = base64.b64decode(b64, validate=True)
    except (ValueError, base64.binascii.Error) as exc:  # type: ignore[attr-defined]
        raise SnapshotError("image is not valid base64.") from exc
    if len(raw) > MAX_BYTES:
        raise SnapshotError("image is larger than 4 MB.")
    ext = "png" if raw.startswith(_PNG) else "jpg" if raw.startswith(_JPEG) else None
    if not ext:
        raise SnapshotError("Only PNG or JPEG images are accepted.")
    d = _dir(inv_id)
    d.mkdir(parents=True, exist_ok=True)
    for old in d.glob(f"{kind}-{ref}.*"):  # one current snapshot per kind and finding
        old.unlink()
    img = d / f"{kind}-{ref}.{ext}"
    img.write_bytes(raw)
    view = payload.get("view") if isinstance(payload.get("view"), dict) else {}
    meta = {
        "investigation_id": inv_id, "finding_ref": ref, "kind": kind, "title": KINDS[kind], "file": img.name,
        "bytes": len(raw), "captured_at": iso(utc_now()),
        # descriptive context only (whitelisted scalar fields)
        "view": {k: view[k] for k in ("mode", "basemap", "relief", "frame") if isinstance(view.get(k), (str, int, float))},
        "caption": CAPTION_3D if kind == "3d" else CAPTION_MAP,
    }
    (d / f"{kind}-{ref}.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")
    return meta


def list_snapshots(inv_id: str) -> list[dict]:
    try:
        d = _dir(inv_id)
    except SnapshotError:
        return []
    out = []
    for mp in sorted(d.glob("*.json")) if d.exists() else []:
        meta = json.loads(mp.read_text(encoding="utf-8"))
        if (d / meta["file"]).exists():
            meta["path"] = str(d / meta["file"])
            out.append(meta)
    return out


def touch_marker(inv_id: str) -> None:
    """Record that the snapshot set changed (a deletion leaves no newer file behind)."""
    d = _dir(inv_id)
    d.mkdir(parents=True, exist_ok=True)
    (d / ".changed").write_text(iso(utc_now()), encoding="utf-8")


def changed_after(inv_id: str, mtime: float) -> bool:
    """True when any snapshot (or a deletion) is newer than a cached report of the given modification time."""
    try:
        d = _dir(inv_id)
    except SnapshotError:
        return False
    return d.exists() and any(p.stat().st_mtime > mtime for p in d.iterdir())


def delete_snapshot(inv_id: str, kind: str, ref: str) -> bool:
    if kind not in KINDS or not _REF_RE.match(ref or ""):
        raise SnapshotError("Invalid snapshot.")
    d = _dir(inv_id)
    hit = False
    for p in list(d.glob(f"{kind}-{ref}.*")) if d.exists() else []:
        p.unlink()
        hit = True
    return hit
