"""Fetch real provider data into the GasGuard database.

Examples (run from backend/):
    python scripts/sync_providers.py --provider s5p --start 2024-01 --end 2025-12
    python scripts/sync_providers.py --provider cm --start 2024-01-01 --end 2025-12-31
    python scripts/sync_providers.py --provider nasa
    python scripts/sync_providers.py --provider cams --start 2024-01 --end 2025-12
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.ingestion import (  # noqa: E402
    ingest_cams,
    ingest_carbon_mapper,
    ingest_nasa_emit,
    ingest_sentinel5p,
)
from app.providers import init_provider_schema  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="Synchronise external providers.")
    parser.add_argument("--provider", required=True, choices=["s5p", "cm", "nasa", "cams", "all"])
    parser.add_argument("--start", default="2024-01")
    parser.add_argument("--end", default="2025-12")
    args = parser.parse_args()
    init_provider_schema()
    results = []
    if args.provider in {"s5p", "all"}:
        results.append(ingest_sentinel5p(args.start, args.end))
    if args.provider in {"cm", "all"}:
        results.append(ingest_carbon_mapper(args.start if len(args.start) == 10 else f"{args.start}-01",
                                            args.end if len(args.end) == 10 else f"{args.end}-31"))
    if args.provider in {"nasa", "all"}:
        results.append(ingest_nasa_emit(args.start if len(args.start) == 10 else f"{args.start}-01",
                                        args.end if len(args.end) == 10 else f"{args.end}-31"))
    if args.provider in {"cams", "all"}:
        results.append(ingest_cams(args.start, args.end))
    print(json.dumps(results, indent=2, default=str))


if __name__ == "__main__":
    main()
