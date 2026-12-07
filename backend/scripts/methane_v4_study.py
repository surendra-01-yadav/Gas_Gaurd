"""Run the methane v4 study end to end.

    python scripts/methane_v4_study.py build      # data layer only (Earth Engine + NASA CMR; cached, idempotent)
    python scripts/methane_v4_study.py run        # development study -> freeze -> single external read -> gate -> register
    python scripts/methane_v4_study.py thresholds # threshold rules, F-beta, false negatives, early stopping (selection data only)
    python scripts/methane_v4_study.py report     # regenerate docs/ml_v4/RESULTS_GENERATED.md from the latest record

`run --no-register` skips the registry write. Nothing here activates a model: activation is governance.promote() only.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def main(argv: list[str]) -> int:
    cmd = argv[1] if len(argv) > 1 else "run"
    if cmd == "build":
        from app import ml_v4_data as v
        _, p = v.build_development_v4()
        print(json.dumps(p, indent=1, default=str)[:4000])
        _, q = v.build_external_2026()
        print(json.dumps(q, indent=1, default=str)[:4000])
        return 0
    if cmd == "run":
        from app.ml_methane_v4 import run
        from app.ml_v4_report import results_markdown
        rec = run(register_model="--no-register" not in argv, log=lambda m: print(m, flush=True))
        print("record:", rec["record_path"])
        print(json.dumps(rec.get("promotion"), indent=1))
        results_markdown(rec["record_path"])
        return 0
    if cmd == "thresholds":
        from app.ml_v4_thresholds import run as run_thresholds
        out = run_thresholds()
        print("record:", out["path"])
        return 0
    if cmd == "report":
        from app.ml_methane_v4 import EXP_DIR
        from app.ml_v4_report import results_markdown
        latest = sorted(EXP_DIR.glob("methane_v4_2*Z.json"))[-1]
        results_markdown(latest)
        print("written from", latest.name)
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
