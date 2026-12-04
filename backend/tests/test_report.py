"""Integration tests for the report and teacher reviews, including the full journey."""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from flask import Flask
from flask.testing import FlaskClient
from sqlalchemy import func, select

from studio.db import transaction
from studio.tables import metadata
from tests.conftest import approve_example, start_session


def _utc(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    assert parsed.utcoffset() == timedelta(0)
    return parsed


def _row_counts(app: Flask) -> dict[str, int]:
    with app.app_context(), transaction() as conn:
        return {
            name: conn.execute(select(func.count()).select_from(table)).scalar_one()
            for name, table in metadata.tables.items()
        }


def _in_review(client: FlaskClient, csrf: dict[str, str]) -> dict[str, Any]:
    """Approve the example, answer Q1 and Q2, skip Q3 and complete."""
    assessment = approve_example(client, csrf)
    url = f"/api/assessments/{assessment['id']}"
    q1, q2, q3 = (q["id"] for q in assessment["questions"])
    for qid, body in [
        (q1, {"status": "answered", "text": "Nothing was found, so 404 is honest."}),
        (q2, {"status": "answered", "text": "Retry once, then return 503."}),
        (q3, {"status": "skipped", "text": ""}),
    ]:
        assert client.put(f"{url}/answers/{qid}", json=body, headers=csrf).status_code == 200
    completion = client.put(
        f"{url}/completion", json={"revision": 2, "confirmSkipped": False}, headers=csrf
    )
    assert completion.get_json() == {"state": "review", "revision": 3}
    return assessment


def test_full_journey(app: Flask, client: FlaskClient) -> None:
    started = datetime.now(UTC)
    csrf = start_session(client)
    assessment = _in_review(client, csrf)
    url = f"/api/assessments/{assessment['id']}"
    g1, g2 = (g["id"] for g in assessment["goals"])
    q1, _q2, q3 = (q["id"] for q in assessment["questions"])

    pending = client.get(f"{url}/report").get_json()
    assert [g["review"] for g in pending["goals"]] == [
        {"decision": "pending", "note": "", "citedQuestionIds": [], "decidedAt": None}
    ] * 2

    first = client.put(
        f"{url}/reviews/{g1}",
        json={"decision": "sufficient", "note": "", "citedQuestionIds": [q1]},
        headers=csrf,
    )
    second = client.put(
        f"{url}/reviews/{g2}",
        json={"decision": "follow_up", "note": "Discuss the retry test.", "citedQuestionIds": [q3]},
        headers=csrf,
    )
    assert first.status_code == second.status_code == 200
    assert first.get_json()["goalId"] == g1

    report = client.get(f"{url}/report")
    assert report.status_code == 200
    body = report.get_json()
    assert body["assessment"] == {
        "id": assessment["id"],
        "title": "Reservation lookup",
        "sourceFilename": "reservation.py",
        "sourceText": assessment["sourceText"],
        "state": "review",
        "revision": 3,
    }
    goal_1, goal_2 = body["goals"]
    assert (goal_1["id"], goal_1["position"], goal_2["id"], goal_2["position"]) == (g1, 1, g2, 2)
    assert goal_1["review"]["decision"] == "sufficient"
    assert goal_1["review"]["citedQuestionIds"] == [q1]
    assert goal_2["review"]["decision"] == "follow_up"
    assert goal_2["review"]["note"] == "Discuss the retry test."
    assert goal_2["review"]["citedQuestionIds"] == [q3]
    assert [(c["factor"], c["status"]) for c in goal_2["coverage"]] == [
        ("application", "answered"),
        ("self_evaluation", "skipped"),
    ]
    assert goal_1["questions"][0]["answer"]["text"] == "Nothing was found, so 404 is honest."
    assert goal_2["questions"][1]["answer"] == {
        "status": "skipped",
        "text": "",
        "answeredAt": goal_2["questions"][1]["answer"]["answeredAt"],
    }
    stamps = [g["review"]["decidedAt"] for g in body["goals"]] + [
        q["answer"]["answeredAt"] for g in body["goals"] for q in g["questions"]
    ]
    for stamp in stamps:
        assert started <= _utc(stamp) <= datetime.now(UTC)

    assert client.delete("/api/session", headers=csrf).status_code == 204
    assert set(_row_counts(app).values()) == {0}
    assert client.get("/api/session").get_json()["assessment"] is None


def test_rejected_review_keeps_the_previous_decision(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    assessment = _in_review(client, csrf)
    url = f"/api/assessments/{assessment['id']}"
    g2 = assessment["goals"][1]["id"]
    q1, q2, q3 = (q["id"] for q in assessment["questions"])
    saved = client.put(
        f"{url}/reviews/{g2}",
        json={"decision": "follow_up", "note": "Ask again.", "citedQuestionIds": [q2, q3]},
        headers=csrf,
    ).get_json()
    before = client.get(f"{url}/report").get_json()

    rejected = [
        client.put(f"{url}/reviews/{g2}", json=body, headers=csrf)
        for body in (
            {"decision": "sufficient", "note": "", "citedQuestionIds": [q3]},
            {"decision": "sufficient", "note": "", "citedQuestionIds": [q1]},  # goal 1's
            {"decision": "pending", "note": "", "citedQuestionIds": [q2]},
        )
    ]

    assert [(r.status_code, r.get_json()["field"]) for r in rejected] == [
        (422, "citedQuestionIds"),
        (422, "citedQuestionIds"),
        (422, "decision"),
    ]
    after = client.get(f"{url}/report").get_json()
    assert after == before
    assert after["goals"][1]["review"] == {k: v for k, v in saved.items() if k != "goalId"}
    assert after["goals"][0]["review"]["decision"] == "pending"
    missing = client.put(
        f"{url}/reviews/{uuid4()}",
        json={"decision": "sufficient", "note": "", "citedQuestionIds": [q1]},
        headers=csrf,
    )
    assert missing.status_code == 404


def test_report_and_review_need_the_review_state(client: FlaskClient, csrf: dict[str, str]) -> None:
    assessment = approve_example(client, csrf)
    url = f"/api/assessments/{assessment['id']}"
    g1 = assessment["goals"][0]["id"]

    report = client.get(f"{url}/report")
    review = client.put(
        f"{url}/reviews/{g1}",
        json={"decision": "follow_up", "note": "n", "citedQuestionIds": []},
        headers=csrf,
    )

    assert (report.status_code, report.get_json()["code"]) == (409, "invalid_state")
    assert (review.status_code, review.get_json()["code"]) == (409, "invalid_state")


def test_other_session_cannot_read_the_report_or_review(
    app: Flask, client: FlaskClient, csrf: dict[str, str]
) -> None:
    assessment = _in_review(client, csrf)
    url = f"/api/assessments/{assessment['id']}"
    other = app.test_client()
    other_csrf = start_session(other)

    report = other.get(f"{url}/report")
    review = other.put(
        f"{url}/reviews/{assessment['goals'][0]['id']}",
        json={
            "decision": "sufficient",
            "note": "",
            "citedQuestionIds": [assessment["questions"][0]["id"]],
        },
        headers=other_csrf,
    )

    assert report.status_code == review.status_code == 404
    assert "Nothing was found" not in report.get_data(as_text=True)
