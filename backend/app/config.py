"""Backend-only configuration and secret loading.

Secrets are read from environment variables first, then from backend/.secrets/
(files are ignored by git). Nothing here is ever returned to the frontend:
public status payloads expose only booleans, lengths and file locations.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
SECRETS_DIR = BACKEND_ROOT / ".secrets"


def _load_dotenv() -> None:
    path = BACKEND_ROOT / ".env"
    if not path.exists():
        return
    try:
        from dotenv import load_dotenv
    except ImportError:
        return
    load_dotenv(path, override=False)


_load_dotenv()


def _path(value: str | None, default: str) -> Path:
    raw = Path(value or default)
    return raw if raw.is_absolute() else BACKEND_ROOT / raw


EXTERNAL_DIR = _path(os.getenv("EXTERNAL_DATA_DIR"), "data/external")
RAW_DIR = EXTERNAL_DIR / "raw"
PROCESSED_DIR = EXTERNAL_DIR / "processed"
CACHE_DIR = EXTERNAL_DIR / "cache"
MODEL_DIR = _path(os.getenv("MODEL_DIR"), "data/models")
REPORTS_DIR = BACKEND_ROOT / "data/reports"
for _directory in (EXTERNAL_DIR, RAW_DIR, PROCESSED_DIR, CACHE_DIR, MODEL_DIR, REPORTS_DIR):
    _directory.mkdir(parents=True, exist_ok=True)

GEE_PROJECT = os.getenv("GEE_PROJECT", "innate-solution-478716-f1")
GEE_CREDENTIALS = os.getenv("GEE_CREDENTIALS_PATH", "")
S5P_DATASET = os.getenv("S5P_DATASET", "COPERNICUS/S5P/OFFL/L3_CH4")
CARBON_MAPPER_API_BASE = os.getenv("CARBON_MAPPER_API_BASE", "https://api.carbonmapper.org/api/v1")
CAMS_DATASET = os.getenv("CAMS_DATASET", "cams-global-greenhouse-gas-inversion")
METHANESAT_ACCESS = os.getenv("METHANESAT_ACCESS", "pending")

_JWT = re.compile(r"eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")


def _read(path: Path) -> str | None:
    try:
        text = path.read_text(encoding="utf-8", errors="ignore").strip()
    except OSError:
        return None
    return text or None


def cams_credentials() -> tuple[str, str] | None:
    """Return (url, key) without logging or returning them to clients."""
    key = os.getenv("CAMS_API_KEY", "").strip()
    url = os.getenv("CAMS_API_URL", "").strip() or "https://ads.atmosphere.copernicus.eu/api"
    if key:
        return url, key
    for candidate in (SECRETS_DIR / "cdsapirc", Path.home() / ".cdsapirc"):
        text = _read(candidate)
        if not text:
            continue
        found_url, found_key = url, None
        for line in text.splitlines():
            if line.lower().startswith("url:"):
                found_url = line.split(":", 1)[1].strip() or found_url
            elif line.lower().startswith("key:"):
                found_key = line.split(":", 1)[1].strip()
        if found_key:
            return found_url, found_key
    return None


def nasa_token() -> str | None:
    token = os.getenv("NASA_EARTHDATA_TOKEN", "").strip()
    if token:
        return token
    text = _read(SECRETS_DIR / "nasa_earthdata_token.txt")
    if not text:
        return None
    matches = _JWT.findall(text)
    return max(matches, key=len) if matches else None


def carbon_mapper_token() -> str | None:
    return os.getenv("CARBON_MAPPER_TOKEN", "").strip() or None


def secret_state() -> dict[str, dict]:
    """Non-sensitive summary used by status endpoints."""
    cams = cams_credentials()
    nasa = nasa_token()
    carbon = carbon_mapper_token()
    gee_path = Path(GEE_CREDENTIALS).expanduser() if GEE_CREDENTIALS else Path.home() / ".config/earthengine/credentials"
    return {
        "earth_engine": {"configured": gee_path.exists(), "source": "local credential store"},
        "cams": {"configured": cams is not None, "source": "backend/.secrets or ~/.cdsapirc"},
        "nasa_earthdata": {"configured": nasa is not None, "token_length": len(nasa or "")},
        "carbon_mapper": {"configured": True, "source": "public read API" if not carbon else "bearer token"},
    }
