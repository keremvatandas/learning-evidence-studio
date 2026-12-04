"""Integration tests for drafting, approving, answering and completing."""

from typing import Any
from uuid import uuid4

from flask import Flask
from flask.testing import FlaskClient

from tests.conftest import approve_example, create_example, start_session


def _url(assessment: dict[str, Any], suffix: str = "") -> str:
    return f"/api/assessments/{assessment['id']}{suffix}"


def _drafts(client: FlaskClient, csrf: dict[str, str], assessment: dict[str, Any]) -> Any:
    return client.post(
        _url(assessment, "/drafts"), json={"revision": 1, "mode": "offline"}, headers=csrf
    )


def test_drafts_for_the_example_are_offline_and_not_stored(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    created = create_example(client, csrf)
    goal_1, goal_2 = (goal["id"] for goal in created["goals"])

    response = _drafts(client, csrf, created)

    assert response.status_code == 200
    body = response.get_json()
    assert body["mode"] == "offline"
    assert [
        (q["goalId"], q["factor"], q["lineStart"], q["lineEnd"]) for q in body["questions"]
    ] == [
        (goal_1, "knowledge", 3, 4),
        (goal_2, "application", 2, 2),
        (goal_2, "self_evaluation", 2, 2),
    ]
    assert client.get(_url(created)).get_json() == created


def test_drafts_for_other_material_are_manual(client: FlaskClient, csrf: dict[str, str]) -> None:
    example = client.get("/api/example").get_json()
    example["title"] = "My own lesson"
    created = client.put(f"/api/assessments/{uuid4()}", json=example, headers=csrf).get_json()

    response = _drafts(client, csrf, created)

    assert response.get_json() == {"mode": "manual", "questions": []}


def test_drafts_with_a_stale_revision_conflict(client: FlaskClient, csrf: dict[str, str]) -> None:
    created = create_example(client, csrf)

    response = client.post(
        _url(created, "/drafts"), json={"revision": 0, "mode": "offline"}, headers=csrf
    )

    assert response.status_code == 409
    assert response.get_json()["code"] == "stale_revision"


def test_approving_moves_to_interview(client: FlaskClient, csrf: dict[str, str]) -> None:
    created = create_example(client, csrf)
    questions = _drafts(client, csrf, created).get_json()["questions"]

    response = client.put(
        _url(created, "/interview"), json={"revision": 1, "questions": questions}, headers=csrf
    )

    assert response.status_code == 200
    body = response.get_json()
    assert (body["state"], body["revision"]) == ("interview", 2)
    assert [q["position"] for q in body["questions"]] == [1, 2, 3]
    stored = client.get(_url(created)).get_json()
    assert stored["questions"] == body["questions"]
    assert (stored["state"], stored["revision"]) == ("interview", 2)
    again = client.put(
        _url(created, "/interview"), json={"revision": 2, "questions": questions}, headers=csrf
    )
    assert (again.status_code, again.get_json()["code"]) == (409, "invalid_state")
    assert _drafts(client, csrf, created).get_json()["code"] == "invalid_state"


def test_stale_approval_changes_nothing(client: FlaskClient, csrf: dict[str, str]) -> None:
    created = create_example(client, csrf)
    questions = _drafts(client, csrf, created).get_json()["questions"]

    response = client.put(
        _url(created, "/interview"), json={"revision": 7, "questions": questions}, headers=csrf
    )

    assert (response.status_code, response.get_json()["code"]) == (409, "stale_revision")
    assert client.get(_url(created)).get_json() == created


def test_invalid_question_sets_are_rejected(client: FlaskClient, csrf: dict[str, str]) -> None:
    created = create_example(client, csrf)
    questions = _drafts(client, csrf, created).get_json()["questions"]
    cases = [
        ([questions[0] | {"goalId": str(uuid4())}, *questions[1:]], "questions.0.goalId"),
        ([questions[1], questions[1], questions[2]], "questions"),
        ([questions[0] | {"lineEnd": 6}, *questions[1:]], "questions.0.lineEnd"),
        ([questions[0] | {"factor": "opinion"}, *questions[1:]], "questions.0.factor"),
        (questions[:2], "questions"),
    ]

    for submitted, field in cases:
        response = client.put(
            _url(created, "/interview"),
            json={"revision": 1, "questions": submitted},
            headers=csrf,
        )
        assert (response.status_code, response.get_json().get("field")) == (422, field)
    assert client.get(_url(created)).get_json() == created


def test_answers_are_upserted_and_validated(client: FlaskClient, csrf: dict[str, str]) -> None:
    assessment = approve_example(client, csrf)
    q1 = assessment["questions"][0]["id"]
    url = _url(assessment, f"/answers/{q1}")

    first = client.put(url, json={"status": "answered", "text": "draft"}, headers=csrf)
    second = client.put(url, json={"status": "answered", "text": "Because..."}, headers=csrf)
    blank = client.put(url, json={"status": "answered", "text": "  "}, headers=csrf)
    skipped_with_text = client.put(url, json={"status": "skipped", "text": "x"}, headers=csrf)
    unknown = client.put(
        _url(assessment, f"/answers/{uuid4()}"),
        json={"status": "skipped", "text": ""},
        headers=csrf,
    )

    assert first.status_code == second.status_code == 200
    body = second.get_json()
    assert (body["questionId"], body["status"], body["text"]) == (q1, "answered", "Because...")
    assert client.get(_url(assessment)).get_json()["answers"] == [body]
    assert (blank.status_code, blank.get_json()["field"]) == (422, "text")
    assert (skipped_with_text.status_code, skipped_with_text.get_json()["field"]) == (422, "text")
    assert unknown.status_code == 404


def test_answering_before_the_interview_is_rejected(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    created = create_example(client, csrf)

    response = client.put(
        _url(created, f"/answers/{uuid4()}"), json={"status": "skipped", "text": ""}, headers=csrf
    )

    assert (response.status_code, response.get_json()["code"]) == (409, "invalid_state")


def test_completion_requires_confirming_skips(client: FlaskClient, csrf: dict[str, str]) -> None:
    assessment = approve_example(client, csrf)
    q1, q2, q3 = (q["id"] for q in assessment["questions"])
    client.put(
        _url(assessment, f"/answers/{q1}"), json={"status": "answered", "text": "A"}, headers=csrf
    )

    refused = client.put(
        _url(assessment, "/completion"),
        json={"revision": 2, "confirmSkipped": False},
        headers=csrf,
    )
    stale = client.put(
        _url(assessment, "/completion"),
        json={"revision": 1, "confirmSkipped": True},
        headers=csrf,
    )

    assert (refused.status_code, refused.get_json()["code"]) == (409, "unanswered_questions")
    assert (stale.status_code, stale.get_json()["code"]) == (409, "stale_revision")
    unchanged = client.get(_url(assessment)).get_json()
    assert (unchanged["state"], unchanged["revision"], len(unchanged["answers"])) == (
        "interview",
        2,
        1,
    )

    done = client.put(
        _url(assessment, "/completion"),
        json={"revision": 2, "confirmSkipped": True},
        headers=csrf,
    )

    assert done.status_code == 200
    assert done.get_json() == {"state": "review", "revision": 3}
    answers = client.get(_url(assessment)).get_json()["answers"]
    assert [(a["questionId"], a["status"], a["text"]) for a in answers] == [
        (q1, "answered", "A"),
        (q2, "skipped", ""),
        (q3, "skipped", ""),
    ]
    late = client.put(
        _url(assessment, f"/answers/{q2}"), json={"status": "answered", "text": "B"}, headers=csrf
    )
    assert (late.status_code, late.get_json()["code"]) == (409, "invalid_state")


def test_other_session_cannot_answer(app: Flask, client: FlaskClient, csrf: dict[str, str]) -> None:
    assessment = approve_example(client, csrf)
    other = app.test_client()
    q1 = assessment["questions"][0]["id"]

    response = other.put(
        _url(assessment, f"/answers/{q1}"),
        json={"status": "answered", "text": "mine"},
        headers=start_session(other),
    )

    assert response.status_code == 404
    assert client.get(_url(assessment)).get_json()["answers"] == []
