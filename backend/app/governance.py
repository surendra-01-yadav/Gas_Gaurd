"""Model governance, experiment tracking and the background-job audit trail.

Registry lifecycle (additive columns on model_registry; existing rows are back-filled, never rewritten):
  EXPERIMENTAL  trained for study, not proposed for use
  CANDIDATE     passed training and evaluation, proposed; inactive until explicitly promoted
  ACTIVE        the one model used by a pipeline (exactly one per pipeline)
  RETIRED       previously active, replaced; artifact kept for rollback and reproducibility
Promotion is an explicit call that checks the documented gate stored with the candidate; nothing is promoted
automatically. Rollback re-activates the most recently retired model of the pipeline.

Experiments: every training/evaluation study writes a JSON record (data/processed/supervised/experiments) and a row
in ml_experiment (protocol, dataset version, code hash, seeds, library versions, results path). This replaces MLflow,
which is not installed and would add infrastructure without changing reproducibility here.

Jobs: job_run records every background job (start, finish, status, error, attempt) so a failed job can never look
successful and duplicates are visible.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone

from .db import connect, one, rows

STATUSES = ("EXPERIMENTAL", "CANDIDATE", "ACTIVE", "RETIRED")
SCHEMA = """
CREATE TABLE IF NOT EXISTS ml_experiment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    study TEXT NOT NULL,
    created_at TEXT NOT NULL,
    dataset_version TEXT,
    code_sha256 TEXT,
    outcome TEXT,
    summary_json TEXT NOT NULL,
    record_path TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS job_run (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL CHECK (status IN ('running','completed','failed','cancelled','lost')),
    attempt INTEGER NOT NULL DEFAULT 1,
    error TEXT,
    detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_job_run_key ON job_run(job_key, started_at);
CREATE TABLE IF NOT EXISTS model_promotion_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    model_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    at TEXT NOT NULL,
    gate_json TEXT,
    note TEXT
);
"""
EXTRA_COLS = (("status", "TEXT"), ("label_definition", "TEXT"), ("validation_methodology", "TEXT"), ("reproducibility_json", "TEXT"))


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def init_governance_schema() -> None:
    conn = connect()
    conn.executescript(SCHEMA)
    cols = {r["name"] for r in rows(conn, "PRAGMA table_info(model_registry)")}
    for col, kind in EXTRA_COLS:
        if col not in cols:
            conn.execute(f"ALTER TABLE model_registry ADD COLUMN {col} {kind}")  # additive migration
    # back-fill status for rows that predate the lifecycle: active -> ACTIVE; inactive rows that were once replaced by a
    # newer version of the same pipeline -> RETIRED; never-active study candidates -> EXPERIMENTAL
    for r in rows(conn, "SELECT id, name, version, pipeline, active FROM model_registry WHERE status IS NULL"):
        if r["active"]:
            st = "ACTIVE"
        else:
            newer_active = one(conn, "SELECT id FROM model_registry WHERE pipeline=? AND active=1 AND id > ?", (r["pipeline"], r["id"]))
            was_primary = r["name"].endswith("_xgb") or r["pipeline"].startswith("pollutant_") or r["name"].endswith("_iforest")
            st = "RETIRED" if (newer_active and was_primary and not r["version"].startswith("v2.1")) else "EXPERIMENTAL"
        conn.execute("UPDATE model_registry SET status=? WHERE id=?", (st, r["id"]))
    conn.commit()
    conn.close()


def log_experiment(study: str, record: dict, path: str) -> int:
    init_governance_schema()
    summary = {k: record.get(k) for k in ("selection", "outcome", "sizes", "promotion_gate")}
    conn = connect()
    cur = conn.execute("INSERT INTO ml_experiment (study, created_at, dataset_version, code_sha256, outcome, summary_json, record_path) VALUES (?,?,?,?,?,?,?)",
                       (study, record.get("created_at") or _now(), record.get("dataset_version"), record.get("code_sha256"), record.get("outcome"),
                        json.dumps(summary, default=str), path))
    conn.commit()
    eid = cur.lastrowid
    conn.close()
    return eid


def register_model(*, name, version, pipeline, algorithm, dataset, train, test, n_train, n_test, features, params, metrics, limitations,
                   artifact_path, status="CANDIDATE", label_definition=None, validation_methodology=None, reproducibility=None) -> int:
    if status not in ("EXPERIMENTAL", "CANDIDATE"):
        raise ValueError("New models are registered as EXPERIMENTAL or CANDIDATE; ACTIVE only through promote().")
    init_governance_schema()
    conn = connect()
    if one(conn, "SELECT id FROM model_registry WHERE name=? AND version=?", (name, version)):
        conn.close()
        raise FileExistsError(f"{name} {version} already registered (versions are never overwritten)")
    cur = conn.execute(
        """INSERT INTO model_registry (name,version,pipeline,algorithm,training_dataset,training_start,training_end,test_start,test_end,
           n_train,n_test,feature_json,params_json,metrics_json,score_distribution_json,limitations,artifact_path,created_at,active,
           status,label_definition,validation_methodology,reproducibility_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?)""",
        (name, version, pipeline, algorithm, dataset, train[0], train[1], test[0], test[1], n_train, n_test, json.dumps(features),
         json.dumps(params, default=str), json.dumps(metrics, default=str), "{}", limitations, artifact_path, _now(), status,
         label_definition, validation_methodology, json.dumps(reproducibility or {}, default=str)))
    conn.commit()
    mid = cur.lastrowid
    conn.close()
    return mid


def _gate_of(model: dict) -> dict | None:
    try:
        meta = json.loads(open(model["artifact_path"], encoding="utf-8").read())
        return meta.get("promotion_gate")
    except Exception:  # noqa: BLE001
        return None


def promote(model_id: int, note: str = "") -> dict:
    """Make a CANDIDATE the ACTIVE model of its pipeline, only if its stored promotion gate passed."""
    init_governance_schema()
    conn = connect()
    m = one(conn, "SELECT * FROM model_registry WHERE id=?", (model_id,))
    if not m:
        conn.close()
        raise KeyError(model_id)
    if m["status"] != "CANDIDATE":
        conn.close()
        raise ValueError(f"Only CANDIDATE models can be promoted (this one is {m['status']}).")
    gate = _gate_of(m)
    if not gate or not gate.get("eligible_for_promotion"):
        conn.execute("INSERT INTO model_promotion_log (model_id, action, at, gate_json, note) VALUES (?,?,?,?,?)",
                     (model_id, "promotion_refused", _now(), json.dumps(gate, default=str), note))
        conn.commit()
        conn.close()
        raise PermissionError("Promotion refused: the documented promotion gate was not met (see the model's evaluation).")
    for prev in rows(conn, "SELECT id FROM model_registry WHERE pipeline=? AND active=1", (m["pipeline"],)):
        conn.execute("UPDATE model_registry SET active=0, status='RETIRED' WHERE id=?", (prev["id"],))
    conn.execute("UPDATE model_registry SET active=1, status='ACTIVE' WHERE id=?", (model_id,))
    conn.execute("INSERT INTO model_promotion_log (model_id, action, at, gate_json, note) VALUES (?,?,?,?,?)",
                 (model_id, "promoted", _now(), json.dumps(gate, default=str), note))
    conn.commit()
    conn.close()
    return {"promoted": model_id}


def rollback(pipeline: str, note: str = "") -> dict:
    """Re-activate the most recently retired model of a pipeline (the current active one becomes RETIRED)."""
    init_governance_schema()
    conn = connect()
    cur = one(conn, "SELECT id FROM model_registry WHERE pipeline=? AND active=1", (pipeline,))
    prev = one(conn, "SELECT id FROM model_registry WHERE pipeline=? AND status='RETIRED' ORDER BY id DESC LIMIT 1", (pipeline,))
    if not prev:
        conn.close()
        raise ValueError("No retired model to roll back to.")
    if cur:
        conn.execute("UPDATE model_registry SET active=0, status='RETIRED' WHERE id=?", (cur["id"],))
    conn.execute("UPDATE model_registry SET active=1, status='ACTIVE' WHERE id=?", (prev["id"],))
    conn.execute("INSERT INTO model_promotion_log (model_id, action, at, note) VALUES (?,?,?,?)", (prev["id"], "rollback", _now(), note))
    conn.commit()
    conn.close()
    return {"active": prev["id"], "retired": cur["id"] if cur else None}


def registry() -> list[dict]:
    init_governance_schema()
    conn = connect()
    out = rows(conn, """SELECT id, name, version, pipeline, algorithm, status, active, created_at, training_dataset, training_start, training_end,
                               test_start, test_end, n_train, n_test, label_definition, validation_methodology, limitations, metrics_json, reproducibility_json
                        FROM model_registry ORDER BY pipeline, id""")
    conn.close()
    for r in out:
        for k in ("metrics_json", "reproducibility_json"):
            try:
                r[k[:-5]] = json.loads(r.pop(k) or "{}")
            except (TypeError, ValueError):
                r[k[:-5]] = None
    return out


# ---------------------------------------------------------------- job audit trail
def job_start(job_key: str, kind: str, detail: dict | None = None) -> int:
    init_governance_schema()
    conn = connect()
    attempt = 1 + (one(conn, "SELECT COUNT(*) n FROM job_run WHERE job_key=? AND status='failed'", (job_key,))["n"] or 0)
    cur = conn.execute("INSERT INTO job_run (job_key, kind, started_at, status, attempt, detail_json) VALUES (?,?,?,?,?,?)",
                       (job_key, kind, _now(), "running", attempt, json.dumps(detail or {}, default=str)))
    conn.commit()
    rid = cur.lastrowid
    conn.close()
    return rid


def job_finish(run_id: int, status: str, error: str | None = None, detail: dict | None = None) -> None:
    conn = connect()
    conn.execute("UPDATE job_run SET finished_at=?, status=?, error=?, detail_json=COALESCE(?, detail_json) WHERE id=?",
                 (_now(), status, (error or "")[:1000] or None, json.dumps(detail, default=str) if detail is not None else None, run_id))
    conn.commit()
    conn.close()


def mark_orphaned_jobs() -> int:
    """At startup: jobs still 'running' from a previous process can never finish -> 'lost' (never silently successful)."""
    init_governance_schema()
    conn = connect()
    n = conn.execute("UPDATE job_run SET status='lost', finished_at=?, error='API process stopped before the job finished' WHERE status='running'",
                     (_now(),)).rowcount
    conn.commit()
    conn.close()
    return n


def jobs(limit: int = 100) -> list[dict]:
    init_governance_schema()
    conn = connect()
    out = rows(conn, "SELECT * FROM job_run ORDER BY id DESC LIMIT ?", (limit,))
    conn.close()
    return out
