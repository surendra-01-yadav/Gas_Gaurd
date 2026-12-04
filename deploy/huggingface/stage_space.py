"""Assemble the Hugging Face Space repository from git-tracked files only.

usage: python deploy/huggingface/stage_space.py <out_dir>
Copies backend/ and frontend/ (tracked files only, so .env, .secrets and the database can never be included), plus the
Space Dockerfile, start.sh and README.md. Line endings of start.sh are normalised to LF for Linux.
"""
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
out = Path(sys.argv[1]).resolve()
if out.exists():
    shutil.rmtree(out)
out.mkdir(parents=True)

files = subprocess.run(["git", "ls-files", "backend", "frontend"], cwd=ROOT, capture_output=True, text=True,
                       check=True).stdout.splitlines()
blocked = (".env", ".secrets", ".db")
n = 0
for f in files:
    if any(b in Path(f).parts or f.endswith(b) for b in blocked) and not f.endswith(".env.example"):
        raise SystemExit(f"refusing to stage {f}")
    src, dst = ROOT / f, out / f
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)
    n += 1
for name in ("Dockerfile", "README.md"):
    shutil.copy2(HERE / name, out / name)
(out / "start.sh").write_bytes((HERE / "start.sh").read_bytes().replace(b"\r\n", b"\n"))
(out / ".dockerignore").write_text("**/node_modules\n**/__pycache__\nfrontend/dist\n", encoding="utf-8")
print(f"staged {n} tracked files + Dockerfile, start.sh, README.md into {out}")
