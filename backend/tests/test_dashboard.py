"""The teacher's list of assessments, and deleting one."""

from typing import Any

from flask import Flask
from flask.testing import FlaskClient
from sqlalchemy import func, select

from studio.db import read_transaction
from studio.tables import metadata
from tests.conftest import create_example, review_example

CONTENT = ("assessment", "goal", "question", "answer", "review", "review_citation")


def _row_counts(app: Flask) -> dict[str, int]:
    with app.app_context(), read_transaction() as conn:
        return {
            name: conn.execute(select(func.count()).select_from(table)).scalar_one()
            for name, table in metadata.tables.items()
        }


def _decide(client: FlaskClient, csrf: dict[str, str], assessment: dict[str, Any]) -> None:
    q1 = assessment["questions"][0]
    response = client.put(
        f"/api/assessments/{assessment['id']}/reviews/{q1['goalId']}",
        json={"decision": "sufficient", "note": "", "citedQuestionIds": [q1["id"]]},
        headers=csrf,
    )
    assert response.status_code == 200


def test_the_list_is_newest_first_and_counts_what_a_delete_removes(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    first = create_example(client, csrf)
    reviewed = review_example(client, csrf)
    _decide(client, csrf, reviewed)

    body = client.get("/api/assessments").get_json()

    assert body == {
        "assessments": [
            {
                "id": reviewed["id"],
                "title": "Reservation lookup",
                "state": "review",
                "revision": 3,
                "createdAt": reviewed["createdAt"],
                "questionCount": 3,
                "answerCount": 2,  # the skip carries no answer
                "decisionCount": 1,
            },
            {
                "id": first["id"],
                "title": "Reservation lookup",
                "state": "setup",
                "revision": 1,
                "createdAt": first["createdAt"],
                "questionCount": 0,
                "answerCount": 0,
                "decisionCount": 0,
            },
        ]
    }


def test_a_new_teacher_has_an_empty_list(client: FlaskClient, csrf: dict[str, str]) -> None:
    assert client.get("/api/assessments").get_json() == {"assessments": []}


def test_delete_removes_the_assessment_with_everything_in_it(
    app: Flask, client: FlaskClient, csrf: dict[str, str]
) -> None:
    reviewed = review_example(client, csrf)
    _decide(client, csrf, reviewed)
    kept = create_example(client, csrf)
    url = f"/api/assessments/{reviewed['id']}"

    response = client.delete(url, headers=csrf)

    assert (response.status_code, response.get_data()) == (204, b"")
    counts = _row_counts(app)
    assert {name: counts[name] for name in CONTENT} == {
        "assessment": 1,
        "goal": 2,
        "question": 0,
        "answer": 0,
        "review": 0,
        "review_citation": 0,
    }
    assert (counts["teacher"], counts["session"]) == (1, 1)
    assert client.get(url).status_code == 404
    assert [a["id"] for a in client.get("/api/assessments").get_json()["assessments"]] == [
        kept["id"]
    ]


def test_a_repeated_delete_is_not_found(client: FlaskClient, csrf: dict[str, str]) -> None:
    url = f"/api/assessments/{create_example(client, csrf)['id']}"
    assert client.delete(url, headers=csrf).status_code == 204

    again = client.delete(url, headers=csrf)

    assert (again.status_code, again.get_json()["code"]) == (404, "not_found")


def test_delete_needs_the_csrf_token(client: FlaskClient, csrf: dict[str, str]) -> None:
    url = f"/api/assessments/{create_example(client, csrf)['id']}"

    response = client.delete(url)

    assert (response.status_code, response.get_json()["code"]) == (403, "csrf_failed")
    assert client.get(url).status_code == 200
