"""Repair the historical CAMS 1e-9 scaling defect without rebuilding the database.

The original ingestion multiplied CAMS CH4 values by 1e9 even though the raw
variable is already in ppb-equivalent magnitude (`1e-9` mol/mol). This script
verifies the retained raw NetCDF files, divides the affected stored values,
and updates the processed CSVs. Raw provider responses are left untouched.

Run from backend/:
    python scripts/fix_cams_units.py
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.db import connect, one  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data/external/raw/cams"
PROCESSED_DIR = ROOT / "data/external/processed/cams"
SCALE = 1_000_000_000.0
SAMPLE_PERIODS = ("2024-01", "2025-12")


def verify_against_raw(conn) -> list[dict]:
    import xarray as xr

    checks = []
    for period in SAMPLE_PERIODS:
        path = RAW_DIR / f"cams_ch4_first_guess_{period}.extracted.nc"
        if not path.exists():
            path = RAW_DIR / f"cams_ch4_first_guess_{period}.nc"
        if not path.exists():
            raise SystemExit(f"Retained raw CAMS file is missing for {period}: {path}")
        with xr.open_dataset(path, engine="netcdf4") as dataset:
            variable = "CH4" if "CH4" in dataset.data_vars else next(iter(dataset.data_vars))
            raw = dataset[variable]
            units = str(raw.attrs.get("units", "")).strip()
            if units not in {"1e-9", "1e-09"}:
                raise SystemExit(f"Unexpected CAMS units for {period}: {units!r}")
            monthly = raw.mean(dim="time", skipna=True)
            lat = float(monthly["latitude"].values[0])
            lon = float(monthly["longitude"].values[0])
            raw_value = float(monthly.isel(latitude=0, longitude=0))
        stored = one(
            conn,
            """SELECT value FROM external_observation
               WHERE source_code='cams_context' AND period=? AND lat=? AND lon=?""",
            (period, lat, lon),
        )
        if not stored:
            raise SystemExit(f"No stored CAMS row for {period} at {lat},{lon}")
        repaired = stored["value"] / SCALE
        if abs(repaired - raw_value) > 0.01:
            raise SystemExit(
                f"Raw/stored mismatch for {period}: raw={raw_value:.6f}, repaired={repaired:.6f}"
            )
        checks.append({"period": period, "lat": lat, "lon": lon,
                       "raw_value": raw_value, "stored_value": stored["value"],
                       "repaired_value": repaired})
    return checks


def main() -> None:
    import pandas as pd

    conn = connect()
    checks = verify_against_raw(conn)
    before = one(
        conn,
        "SELECT COUNT(*) AS n, MIN(value) AS low, MAX(value) AS high FROM external_observation WHERE source_code='cams_context'",
    )
    with conn:
        conn.execute(
            """UPDATE external_observation
               SET value = ROUND(value / ?, 3), unit = 'ppb'
               WHERE source_code='cams_context' AND value > 1000000""",
            (SCALE,),
        )
    after = one(
        conn,
        "SELECT COUNT(*) AS n, MIN(value) AS low, MAX(value) AS high FROM external_observation WHERE source_code='cams_context'",
    )
    conn.close()

    csv_count = 0
    for path in sorted(PROCESSED_DIR.glob("cams_ch4_*.csv")):
        frame = pd.read_csv(path)
        if "value" not in frame or frame.empty:
            continue
        frame["value"] = (frame["value"] / SCALE).round(3)
        frame["unit"] = "ppb"
        frame.to_csv(path, index=False)
        csv_count += 1

    print("Raw-file verification:")
    for check in checks:
        print(
            f"  {check['period']} raw={check['raw_value']:.3f} "
            f"stored_before={check['stored_value']:.3f} repaired={check['repaired_value']:.3f}"
        )
    print(f"Database rows: {before['n']} before, {after['n']} after")
    print(f"Value range: {before['low']:.3f}..{before['high']:.3f} -> {after['low']:.3f}..{after['high']:.3f} ppb")
    print(f"Processed CSVs updated: {csv_count}")


if __name__ == "__main__":
    main()
