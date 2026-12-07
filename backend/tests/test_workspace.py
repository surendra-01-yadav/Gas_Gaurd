"""Investigation workspace: search/filter/sort, reversible archive + notes, comparison caveats, timeline, dashboard counts."""
import sqlite3


def _counts():
    from app.db import DB_PATH
    c = sqlite3.connect(DB_PATH)
    out = (c.execute("SELECT COUNT(*) FROM investigation").fetchone()[0], c.execute("SELECT COUNT(*) FROM live_investigation").fetchone()[0])
    c.close()
    return out


def test_search_filters_and_sorting(client):
    allr = client.get("/api/workspace/investigations", params={"limit": 500}).json()
    assert allr["total_all"] == sum(_counts())
    live = client.get("/api/workspace/investigations", params={"kind": "live", "limit": 500}).json()
    assert live["items"] and all(i["kind"] == "live" for i in live["items"])
    unav = client.get("/api/workspace/investigations", params={"status": "LIVE_DATA_UNAVAILABLE", "limit": 500}).json()
    assert all(i["status"] == "LIVE_DATA_UNAVAILABLE" for i in unav["items"])
    old = client.get("/api/workspace/investigations", params={"sort": "oldest", "limit": 20}).json()["items"]
    assert [i["created_at"] for i in old] == sorted(i["created_at"] for i in old)
    scored = client.get("/api/workspace/investigations", params={"sort": "score", "limit": 500}).json()["items"]
    vals = [i["model_score"] for i in scored if i["model_score"] is not None]
    assert vals == sorted(vals, reverse=True)
    assert all(i["model_score"] is None for i in scored[len(vals):])  # unscored never ranked with invented values
    assert all(i["model_score"] is None for i in scored if i["kind"] == "historical")
    assert client.get("/api/workspace/investigations", params={"sort": "nope"}).status_code == 400
    assert client.get("/api/workspace/investigations", params={"status": "LEAK"}).status_code == 400


def test_coordinate_and_text_search(client):
    item = next(i for i in client.get("/api/workspace/investigations", params={"kind": "live", "limit": 500}).json()["items"] if i["lat"] is not None)
    by_id = client.get("/api/workspace/investigations", params={"q": item["id"]}).json()
    assert [i["id"] for i in by_id["items"]] == [item["id"]]
    near = client.get("/api/workspace/investigations", params={"q": f"{item['lat']:.2f},{item['lon']:.2f}", "limit": 500}).json()
    assert any(i["id"] == item["id"] for i in near["items"])


def test_archive_bookmark_note_are_reversible_and_never_delete(client):
    before = _counts()
    item = client.get("/api/workspace/investigations", params={"kind": "live", "limit": 1}).json()["items"][0]
    k, i = item["kind"], item["id"]
    try:
        assert client.post(f"/api/workspace/investigations/{k}/{i}/meta", json={"bookmarked": True, "note": "workspace test"}).json()["bookmarked"] is True
        r = client.post("/api/workspace/archive", json={"items": [{"kind": k, "id": i}], "archived": True}).json()
        assert r["updated"] == 1 and "nothing is deleted" in r["note"].lower()
        hidden = client.get("/api/workspace/investigations", params={"q": i}).json()
        assert hidden["items"] == [] and hidden["archived_hidden"] >= 1
        shown = client.get("/api/workspace/investigations", params={"q": i, "include_archived": True}).json()["items"]
        assert shown and shown[0]["archived"] and shown[0]["note"] == "workspace test"
        assert _counts() == before  # archive hides, never deletes
    finally:
        client.post("/api/workspace/archive", json={"items": [{"kind": k, "id": i}], "archived": False})
        client.post(f"/api/workspace/investigations/{k}/{i}/meta", json={"bookmarked": False, "note": ""})
    assert client.get("/api/workspace/investigations", params={"q": i}).json()["items"][0]["archived"] is False
    assert client.post("/api/workspace/investigations/live/NOT-A-RUN/meta", json={"bookmarked": True}).status_code == 404
    assert client.post(f"/api/workspace/investigations/{k}/{i}/meta", json={"note": "x" * 2001}).status_code == 400


def test_compare_labels_incompatible_results(client):
    live = client.get("/api/workspace/investigations", params={"kind": "live", "status": "ANOMALY_DETECTED", "limit": 1}).json()["items"][0]
    hist = client.get("/api/workspace/investigations", params={"kind": "historical", "limit": 1}).json()["items"][0]
    r = client.post("/api/workspace/compare", json={"items": [{"kind": "live", "id": live["id"]}, {"kind": "historical", "id": hist["id"]}]}).json()
    assert len(r["investigations"]) == 2 and r["pairs"][0]["same_pipeline_and_model"] is False
    text = " ".join(r["caveats"]).lower()
    assert "different aggregations" in text and "not, by itself, evidence that emissions" in text
    assert r["investigations"][1]["model_score"] is None  # Isolation Forest percentile is not presented as a plume score
    assert client.post("/api/workspace/compare", json={"items": [{"kind": "live", "id": live["id"]}]}).status_code == 400


def test_timeline_orders_by_observation_and_flags_repeats(client):
    r = client.get("/api/workspace/timeline", params={"lat": 23.02, "lon": 72.57, "radius_km": 60}).json()
    dates = [e["observation_date"] for e in r["events"]]
    assert dates == sorted(dates)
    assert "do not establish a continuous" in r["assessment"] or r["investigations"] == 0
    assert all(e["runs"] == len(e["ids"]) for e in r["events"])
    assert client.get("/api/workspace/timeline", params={"lat": 123, "lon": 72}).status_code == 400


def test_dashboard_counts_match_database(client):
    d = client.get("/api/workspace/dashboard", params={"include_archived": True}).json()
    hist, live = _counts()
    t = d["totals"]
    assert (t["historical"], t["live"], t["investigations"]) == (hist, live, hist + live)
    assert sum(t.get(s, 0) for s in ("anomaly_detected", "model_anomaly_no_enhancement", "no_anomaly_detected", "insufficient_evidence",
                                      "live_data_unavailable")) == t["investigations"]
    assert "EXPERIMENTAL" in d["models"]["primary"]["status"]
    assert d["data_sources"]["historical_archive"]["rows"] > 70000


def test_qa_origin_header_tags_new_live_runs(client):
    r = client.post("/api/live/investigations", headers={"X-GasGuard-Origin": "qa"},
                    json={"location": {"kind": "point", "lat": 86.0, "lon": 10.0, "radius_km": 60}})
    assert r.status_code == 200
    inv_id = r.json()["id"]
    found = client.get("/api/workspace/investigations", params={"q": inv_id}).json()["items"][0]
    assert found["origin"] == "qa"
