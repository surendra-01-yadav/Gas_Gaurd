"""HTTP routes for Phase-1 intelligence (explanations, evidence fusion, methane events). Read-only except the
derived event tables, which are rebuilt from stored findings."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from . import intelligence as I

router = APIRouter(prefix="/api/intelligence", tags=["intelligence"])


def _not_found(exc: KeyError) -> HTTPException:
    return HTTPException(status_code=404, detail=str(exc).strip("'\""))


@router.get("/findings/{inv_id}/{ref}/explanation")
def get_explanation(inv_id: str, ref: str):
    """Why the classifier scored this finding as it did (exact TreeSHAP with the model version on the finding)."""
    try:
        return I.explain_finding(inv_id, ref)
    except KeyError as exc:
        raise _not_found(exc) from exc


@router.get("/findings/{inv_id}/{ref}/evidence")
def get_evidence_fusion(inv_id: str, ref: str):
    """Independent satellite evidence for this finding, classified with documented rules (fusion-v1)."""
    try:
        return I.evidence_fusion(inv_id, ref)
    except KeyError as exc:
        raise _not_found(exc) from exc


@router.get("/events")
def get_events(classification: str | None = None, state: str | None = None, status: str | None = None,
               limit: int = Query(500, ge=1, le=2000)):
    return I.list_events(classification, state, status, limit)


@router.post("/events/rebuild")
def post_events_rebuild():
    return I.build_events(force=True)


@router.get("/events/{event_id}")
def get_event(event_id: str):
    try:
        return I.event_detail(event_id)
    except KeyError as exc:
        raise _not_found(exc) from exc
