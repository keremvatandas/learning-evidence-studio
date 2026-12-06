"""A teacher reaches only their own assessments; without signing in, none."""

from typing import Any

from flask import Flask
from flask.testing import FlaskClient

from tests.conftest import anonymous_csrf, review_example, start_session

NOT_FOUND = {"code": "not_found", "message": "Not found."}
NOT_SIGNED_IN = {"code": "not_signed_in", "message": "Sign in to continue."}


def requests_for(assessment: dict[str, Any], example: dict[str, Any]) -> list[tuple[str, str, Any]]:
    """One schema-valid request for every operation on one assessment."""
    url = f"/api/assessments/{assessment['id']}"
    goal_id = assessment["goals"][0]["id"]
    question_id = assessment["questions"][0]["id"]
    draft = {"goalId": goal_id, "factor": "knowledge", "prompt": "Why?"}
    return [
        ("GET", url, None),
        ("PUT", url, example),
        ("DELETE", url, None),
        ("PUT", f"{url}/setup", example | {"revision": 3}),
        ("POST", f"{url}/drafts", {"revision": 3, "mode": "offline"}),
        (
            "PUT",
            f"{url}/interview",
            {"revision": 3, "questions": [draft | {"lineStart": 1, "lineEnd": 1}] * 3},
        ),
        ("PUT", f"{url}/answers/{question_id}", {"status": "skipped", "text": ""}),
        ("PUT", f"{url}/completion", {"revision": 3, "confirmSkipped": True}),
        ("GET", f"{url}/report", None),
        (
            "PUT",
            f"{url}/reviews/{goal_id}",
            {"decision": "follow_up", "note": "n", "citedQuestionIds": [question_id]},
        ),
    ]


def _snapshot(client: FlaskClient, assessment: dict[str, Any]) -> tuple[Any, Any]:
    url = f"/api/assessments/{assessment['id']}"
    return client.get(url).get_json(), client.get(f"{url}/report").get_json()


def test_another_teacher_gets_404_everywhere_and_changes_nothing(
    app: Flask, client: FlaskClient
) -> None:
    assessment = review_example(client, start_session(client))
    before = _snapshot(client, assessment)
    other = app.test_client()
    other_csrf = start_session(other)
    example = other.get("/api/example").get_json()

    for method, target, body in requests_for(assessment, example):
        response = other.open(target, method=method, json=body, headers=other_csrf)
        assert (response.status_code, response.get_json()) == (404, NOT_FOUND), (method, target)

    assert _snapshot(client, assessment) == before
    assert other.get("/api/assessments").get_json() == {"assessments": []}
    listed = client.get("/api/assessments").get_json()["assessments"]
    assert [item["id"] for item in listed] == [assessment["id"]]


def test_without_signing_in_every_assessment_operation_is_401(
    app: Flask, client: FlaskClient
) -> None:
    assessment = review_example(client, start_session(client))
    before = _snapshot(client, assessment)
    visitor = app.test_client()
    csrf = anonymous_csrf(visitor)
    example = visitor.get("/api/example").get_json()

    for method, target, body in [
        *requests_for(assessment, example),
        ("GET", "/api/assessments", None),
    ]:
        response = visitor.open(target, method=method, json=body, headers=csrf)
        assert (response.status_code, response.get_json()) == (401, NOT_SIGNED_IN), (
            method,
            target,
        )

    assert _snapshot(client, assessment) == before
