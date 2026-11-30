"""Reference evidence for one point and time, grouped into the five categories that must never be presented as equivalent.

  A independent methane-plume observations  (Carbon Mapper, NASA EMIT; counted per independent acquisition)
  B surface-pollutant context               (OpenAQ / CPCB, one family; never methane evidence)
  C thermal surface-temperature observation (ECOSTRESS, only processed and screened pixels)
  D authoritative emission confirmation     (registered inspection / operator / incident / ground records)
  E unavailable or insufficient evidence    (anything missing; never a negative observation)

Each entry carries a state: MATCHED, NOT_MATCHED, DUPLICATE, INSUFFICIENT_EVIDENCE, SOURCE_UNAVAILABLE,
INCOMPATIBLE_MEASUREMENT or CONFIRMATION_AVAILABLE, and an explanation of its verification contribution.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from . import verification as V

STATES = ("MATCHED", "NOT_MATCHED", "DUPLICATE", "INSUFFICIENT_EVIDENCE", "SOURCE_UNAVAILABLE", "INCOMPATIBLE_MEASUREMENT", "CONFIRMATION_AVAILABLE")


def _t(s: str) -> datetime:
    if len(s) == 7:  # YYYY-MM (archive monthly composites): middle of the month
        s = s + "-15"
    if len(s) == 10:
        s = s + "T00:00:00Z"
    d = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def gather(lat: float, lon: float, at: str, pollutant: str = "CH4", nearby_plumes: list[dict] | None = None,
           window_days: int | None = None, monthly: bool = False) -> dict:
    pol = (pollutant or "CH4").upper()
    acq = _t(at)
    days = window_days or (V.PLUME_MATCH_DAYS + (15 if monthly else 0))  # a monthly composite spans the month
    out: dict = {"point": {"lat": lat, "lon": lon}, "time": acq.isoformat().replace("+00:00", "Z"), "pollutant": pol,
                 "thresholds": {"plume_km": V.PLUME_MATCH_KM, "plume_days": days, "surface_km": 20, "rules": V.RULES_VERSION},
                 "categories": {}}

    # A. independent methane-plume observations
    if pol == "CH4":
        pe = V.plume_evidence({"lat": lat, "lon": lon, "nearby_plumes": nearby_plumes or []}, acq, km=V.PLUME_MATCH_KM, days=days)
        recs = []
        for r in sorted(pe["records"], key=lambda x: (x.get("acquisition_group") or "", x.get("distance_km") or 0)):
            recs.append({"source": r["source"], "source_id": r["source_id"], "observed_at": r.get("observed_at"), "distance_km": r.get("distance_km"),
                         "dt_days": r.get("dt_days"), "instrument": r.get("instrument"), "platform": r.get("platform"),
                         "acquisition_id": r.get("acquisition_id"), "acquisition_group": r.get("acquisition_group"),
                         "state": "MATCHED" if r.get("duplicate_status") == "PRIMARY" else "DUPLICATE",
                         "duplicate_status": r.get("duplicate_status"), "unit": "plume detection (emission rate where published, kg/h)"})
        out["categories"]["independent_plume"] = {
            "label": "Independent methane-plume observations", "family": "independent methane-plume observation",
            "state": "MATCHED" if pe["independent_acquisitions"] else "NOT_MATCHED",
            "independent_acquisitions": pe["independent_acquisitions"], "records": recs,
            "duplicate_records": pe["same_acquisition_records"], "uncertain_grouping": pe["uncertain_grouping"],
            "contribution": (f"supports: {pe['independent_acquisitions']} independent acquisition(s) within {V.PLUME_MATCH_KM:g} km and {days} days"
                             if pe["independent_acquisitions"] else
                             "no coincident plume; not a negative observation (EMIT and airborne coverage is sparse)"),
            "limitations": "A plume is atmospheric evidence from a different instrument; it does not attribute the source to any facility."}
    else:
        out["categories"]["independent_plume"] = {"label": "Independent methane-plume observations", "state": "INCOMPATIBLE_MEASUREMENT",
                                                  "contribution": f"plume catalogues cover methane only, not {pol}", "records": []}

    # B. surface-pollutant context
    from .surface_validation import assess as surface_assess
    sv = surface_assess(pol, lat, lon, (acq - timedelta(days=3)).isoformat().replace("+00:00", "Z"), (acq + timedelta(days=1)).isoformat().replace("+00:00", "Z"))
    st = {"COMPARABLE_SURFACE_CONTEXT": "MATCHED", "INCOMPATIBLE_MEASUREMENT": "INCOMPATIBLE_MEASUREMENT", "PROVIDER_UNAVAILABLE": "SOURCE_UNAVAILABLE",
          "INSUFFICIENT_STATION_COVERAGE": "INSUFFICIENT_EVIDENCE", "INVALID_OR_UNKNOWN_UNIT": "INCOMPATIBLE_MEASUREMENT"}[sv["classification"]]
    out["categories"]["surface_context"] = {
        "label": "Surface-pollutant context", "family": sv.get("family"), "state": st, "validation": sv["classification"],
        "stations": sv.get("stations", [])[:5], "baseline": sv.get("baseline"), "reason": sv.get("reason"), "rejected_groups": sv.get("rejected_groups"),
        "contribution": ("context only: near-ground concentration of the same gas; never independent corroboration and never methane evidence"
                         if st == "MATCHED" else sv.get("reason") or ""),
        "measurement": sv.get("measurement")}

    # C. thermal surface temperature
    from .ecostress import latest as eco_latest
    eco = eco_latest(lat, lon, tol_deg=0.15)
    if eco and eco["stage"] == "VALID_OBSERVATION":
        er = eco["result"]
        out["categories"]["thermal"] = {"label": "Thermal surface temperature (ECOSTRESS)", "state": "MATCHED", "stage": eco["stage"],
                                        "value_c": er["lst_c_mean"], "value_k": er["lst_k_mean"], "valid_pixels": er["valid_pixels"],
                                        "granule_id": er["granule_id"], "acquired_at": er["acquired_at"], "stages": eco["stages"],
                                        "contribution": "context only: measured land-surface temperature, not methane and not a leak indicator"}
    else:
        out["categories"]["thermal"] = {"label": "Thermal surface temperature (ECOSTRESS)",
                                        "state": "SOURCE_UNAVAILABLE" if not eco else "INSUFFICIENT_EVIDENCE",
                                        "stage": (eco or {}).get("stage", "NOT_PROCESSED"), "stages": (eco or {}).get("stages", []),
                                        "contribution": (eco or {}).get("detail") or "no granule processed for this point; a discovered granule is not a measurement"}

    # D. authoritative confirmation
    conf = V.confirmations(pol, lat, lon, (acq - timedelta(days=days)).isoformat(), (acq + timedelta(days=days)).isoformat())
    out["categories"]["confirmation"] = {"label": "Authoritative emission confirmation", "state": "CONFIRMATION_AVAILABLE" if conf else "NOT_MATCHED",
                                         "records": conf, "contribution": ("confirms an emission at this place and period" if conf else
                                                                           "none registered; without an authoritative record nothing is confirmed")}

    # E. what is missing / insufficient (never negative evidence)
    out["missing"] = [c["label"] for c in out["categories"].values() if c["state"] in ("SOURCE_UNAVAILABLE", "INSUFFICIENT_EVIDENCE", "NOT_MATCHED")
                      and c["label"] != "Authoritative emission confirmation"]
    out["safeguards"] = ["An atmospheric anomaly is not a confirmed leak.", "Independent plumes do not attribute a source.",
                         "Surface pollutant readings are not methane evidence.", "Missing evidence is not evidence of absence.",
                         "Nothing is confirmed without an authoritative record."]
    return out
