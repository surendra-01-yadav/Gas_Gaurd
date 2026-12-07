import os
import sys
import warnings
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
warnings.filterwarnings("ignore", category=DeprecationWarning)
os.environ.setdefault("GASGUARD_TEST_MODE", "1")


def pytest_configure(config):
    config.addinivalue_line("markers", "data: needs locally built study data files; skips when they are absent")


@pytest.fixture(scope="session")
def client():
    from fastapi.testclient import TestClient

    from app.main import app

    # automated test runs are tagged so their investigations can be filtered out of the user's lists
    return TestClient(app, headers={"X-GasGuard-Origin": "qa"})


@pytest.fixture(scope="session")
def fingerprint_before():
    from app.live_pipeline import historical_fingerprint

    return historical_fingerprint()


@pytest.fixture(scope="session")
def gujarat(client, fingerprint_before):
    """One genuinely fresh (cache-bypassing) live investigation for Gujarat."""
    r = client.post("/api/live/investigations", json={"location": {"kind": "state", "state": "Gujarat"}, "refresh": True})
    assert r.status_code == 200, r.text
    body = r.json()
    detail = client.get(f"/api/live/investigations/{body['id']}").json()
    return detail
