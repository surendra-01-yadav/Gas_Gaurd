"""ECOSTRESS processing stages (app.ecostress): discovery, download, validation, pixels, authentication and recovery.

Provider calls are replaced by small GeoTIFFs written in a temporary directory; they exist only inside these tests.
"""
from __future__ import annotations

import numpy as np
import pytest
import rasterio
from rasterio.transform import from_origin

from app import ecostress as E

LAT, LON = 23.0, 72.5


def _tif(path, arr, dtype, nodata=None):
    # UTM zone 43N tile around the test point, 70 m pixels
    from pyproj import Transformer
    x, y = Transformer.from_crs("EPSG:4326", "EPSG:32643", always_xy=True).transform(LON, LAT)
    with rasterio.open(path, "w", driver="GTiff", width=arr.shape[1], height=arr.shape[0], count=1, dtype=dtype, crs="EPSG:32643",
                       transform=from_origin(x - 70 * arr.shape[1] / 2, y + 70 * arr.shape[0] / 2, 70, 70), nodata=nodata) as ds:
        ds.write(arr.astype(dtype), 1)


@pytest.fixture
def env(tmp_path, monkeypatch):
    src = tmp_path / "src"
    src.mkdir()
    lst = np.full((20, 20), 305.0)
    _tif(src / "G_LST.tif", lst, "float32", nodata=float("nan"))
    _tif(src / "G_QC.tif", np.zeros((20, 20)), "uint16")
    _tif(src / "G_cloud.tif", np.zeros((20, 20)), "uint8")
    monkeypatch.setattr(E, "CACHE", tmp_path / "cache")
    monkeypatch.setenv("NASA_EARTHDATA_TOKEN", "test-token-not-real")
    gran = {"granule_id": "G", "acquired_at": "2026-11-01T05:00:00Z", "day_night": "Day",
            "links": {k: f"https://example.invalid/G_{k}.tif" for k in E.LAYERS}}
    monkeypatch.setattr(E, "discover", lambda *a, **k: [gran])
    calls = []

    def fake_download(url, dest, token):
        calls.append(url)
        assert token == "test-token-not-real"
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes((src / url.rsplit("/", 1)[-1]).read_bytes())
        return {"status": "downloaded", "bytes": dest.stat().st_size}

    monkeypatch.setattr(E, "_download", fake_download)
    yield {"src": src, "calls": calls, "gran": gran}
    _cleanup()


def _cleanup():
    from app.db import connect
    c = connect()
    c.execute("DELETE FROM ecostress_processing WHERE lat=? AND lon=?", (LAT, LON))  # rows created by these tests only
    c.commit()
    c.close()


def stages(r):
    return [s["stage"] for s in r["stages"]]


def test_all_five_stages_for_a_valid_observation(env):
    r = E.process_point(LAT, LON)
    assert r["stage"] == "VALID_OBSERVATION"
    assert stages(r) == ["GRANULE_DISCOVERED", "GRANULE_DOWNLOADED", "GRANULE_VALIDATED", "PIXELS_PROCESSED", "VALID_OBSERVATION"]
    res = r["result"]
    assert res["valid_pixels"] == 9 and res["lst_k_mean"] == pytest.approx(305.0) and res["lst_c_mean"] == pytest.approx(31.85)
    assert "not methane" in res["quantity"] and res["granule_id"] == "G"
    latest = E.latest(LAT, LON)
    assert latest["thermal_evidence"] is True and latest["stage"] == "VALID_OBSERVATION"


def test_cloud_gives_no_valid_pixels_not_a_measurement(env):
    _tif(env["src"] / "G_cloud.tif", np.ones((20, 20)), "uint8")
    r = E.process_point(LAT, LON)
    assert r["stage"] == "NO_VALID_PIXELS" and r.get("result", {}).get("lst_k_mean") is None
    assert E.latest(LAT, LON)["thermal_evidence"] is False


def test_qc_rejects_pixels(env):
    _tif(env["src"] / "G_QC.tif", np.full((20, 20), 0b11), "uint16")  # mandatory QC 11: pixel not produced
    assert E.process_point(LAT, LON)["stage"] == "NO_VALID_PIXELS"


def test_discovery_without_granules_and_discovery_failure(env, monkeypatch):
    monkeypatch.setattr(E, "discover", lambda *a, **k: [])
    assert E.process_point(LAT, LON)["stage"] == "NO_GRANULE"

    def boom(*a, **k):
        raise ConnectionError("CMR down")

    monkeypatch.setattr(E, "discover", boom)
    assert E.process_point(LAT, LON)["stage"] == "DISCOVERY_FAILED"


def test_credential_required_and_auth_failure(env, monkeypatch):
    monkeypatch.delenv("NASA_EARTHDATA_TOKEN")
    r = E.process_point(LAT, LON)
    assert r["stage"] == "CREDENTIAL_REQUIRED" and "GRANULE_DOWNLOADED" not in stages(r)
    monkeypatch.setenv("NASA_EARTHDATA_TOKEN", "bad")

    def denied(url, dest, token):
        raise PermissionError("Earthdata rejected the token (HTTP 401)")

    monkeypatch.setattr(E, "_download", denied)
    r = E.process_point(LAT, LON)
    assert r["stage"] == "AUTH_FAILED" and "bad" not in (r["detail"] or "")


def test_download_failure_is_recorded(env, monkeypatch):
    def fail(url, dest, token):
        raise TimeoutError("slow")

    monkeypatch.setattr(E, "_download", fail)
    assert E.process_point(LAT, LON)["stage"] == "DOWNLOAD_FAILED"


def test_corrupt_file_is_invalid_and_recovers_on_next_run(env, tmp_path, monkeypatch):
    good = (env["src"] / "G_LST.tif").read_bytes()
    (env["src"] / "G_LST.tif").write_bytes(b"not a tiff" * 200)
    r = E.process_point(LAT, LON)
    assert r["stage"] == "INVALID_FILE"
    assert not any((E.CACHE / "G").glob("*_LST.tif"))  # corrupt download removed
    (env["src"] / "G_LST.tif").write_bytes(good)
    assert E.process_point(LAT, LON)["stage"] == "VALID_OBSERVATION"


def test_real_download_function_sends_bearer_token_and_rejects_401(tmp_path, monkeypatch):
    class R:
        status_code = 401

        def raise_for_status(self):
            pass

    class S:
        def __init__(self):
            self.headers = {}

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, **k):
            assert self.headers["Authorization"] == "Bearer secret-test-token"
            return R()

    monkeypatch.setattr(E.requests, "Session", S)
    with pytest.raises(PermissionError) as ei:
        E._download("https://example.invalid/x_LST.tif", tmp_path / "x_LST.tif", "secret-test-token")
    assert "secret-test-token" not in str(ei.value)


def test_api_reports_not_processed_without_claiming_thermal(client):
    r = client.get("/api/context/ecostress", params={"lat": 10.123, "lon": 76.456}).json()
    assert r["thermal_evidence"] is False
