"""Integration tests for editing an assessment's setup before the interview."""

from typing import Any
from uuid import UUID

import pytest
from flask import Flask
from flask.testing import FlaskClient

from studio.assessments import edit_setup
from studio.db import read_transaction, write_transaction
from studio.errors import ApiError
from studio.schemas import SetupIn
from studio.session import load_session
from tests.conftest import approve_example, create_example, start_session


def _setup(at_revision: int, **overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "revision": at_revision,
        "title": "Loops",
        "sourceFilename": "loop.py",
        "sourceText": "for i in range(3):\n    print(i)\n",
        "goals": [
            {"text": "Explain the loop bounds."},
            {"text": "Change the loop to count down."},
            {"text": "Judge your own change."},
        ],
    }
    return body | overrides


def _url(assessment: dict[str, Any], suffix: str = "/setup") -> str:
    return f"/api/assessments/{assessment['id']}{suffix}"


def _drafts(
    client: FlaskClient, csrf: dict[str, str], created: dict[str, Any], revision: int
) -> Any:
    response = client.post(
        _url(created, "/drafts"), json={"revision": revision, "mode": "offline"}, headers=csrf
    )
    return response.get_json()


def test_edit_replaces_the_setup_and_bumps_the_revision(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    created = create_example(client, csrf)

    response = client.put(_url(created), json=_setup(1), headers=csrf)

    assert response.status_code == 200
    body = response.get_json()
    assert (body["id"], body["state"], body["revision"]) == (created["id"], "setup", 2)
    assert (body["title"], body["sourceFilename"], body["sourceText"]) == (
        "Loops",
        "loop.py",
        "for i in range(3):\n    print(i)\n",
    )
    assert [(g["position"], g["text"]) for g in body["goals"]] == [
        (1, "Explain the loop bounds."),
        (2, "Change the loop to count down."),
        (3, "Judge your own change."),
    ]
    assert body["createdAt"] == created["createdAt"]
    assert client.get(_url(created, "")).get_json() == body
    assert client.get("/api/session").get_json()["assessment"]["revision"] == 2


def test_edit_use_case_checks_the_revision_before_writing(
    app: Flask, client: FlaskClient, csrf: dict[str, str]
) -> None:
    created = create_example(client, csrf)
    cookie = client.get_cookie("studio_session")
    assert cookie is not None
    with app.app_context(), read_transaction() as conn:
        owner = load_session(conn, cookie.value)
    assert owner is not None
    data = SetupIn.model_validate(_setup(1, goals=[{"text": "Only goal."}]))

    with app.app_context(), write_transaction() as conn:
        edited = edit_setup(conn, owner.id, UUID(created["id"]), data)
    with app.app_context(), write_transaction() as conn, pytest.raises(ApiError) as caught:
        edit_setup(conn, owner.id, UUID(created["id"]), data)

    assert (edited.revision, [g.text for g in edited.goals]) == (2, ["Only goal."])
    assert (caught.value.status, caught.value.code) == (409, "stale_revision")


# 2**63 does not fit an SQLite integer: it must still read as stale, not crash.
@pytest.mark.parametrize("revision", [0, 2, 2**63])
def test_stale_edit_changes_nothing(
    client: FlaskClient, csrf: dict[str, str], revision: int
) -> None:
    created = create_example(client, csrf)

    response = client.put(_url(created), json=_setup(revision), headers=csrf)

    assert (response.status_code, response.get_json()["code"]) == (409, "stale_revision")
    assert client.get(_url(created, "")).get_json() == created


def test_edit_after_the_interview_started_is_invalid_state(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    approved = approve_example(client, csrf)

    response = client.put(_url(approved), json=_setup(approved["revision"]), headers=csrf)

    assert (response.status_code, response.get_json()["code"]) == (409, "invalid_state")
    assert client.get(_url(approved, "")).get_json() == approved


def test_other_session_cannot_edit(app: Flask, client: FlaskClient, csrf: dict[str, str]) -> None:
    created = create_example(client, csrf)
    other = app.test_client()
    other_csrf = start_session(other)

    foreign = other.put(_url(created), json=_setup(1), headers=other_csrf)
    no_token = client.put(_url(created), json=_setup(1))

    assert (foreign.status_code, foreign.get_json()["code"]) == (404, "not_found")
    assert (no_token.status_code, no_token.get_json()["code"]) == (403, "csrf_failed")
    assert client.get(_url(created, "")).get_json() == created


@pytest.mark.parametrize(
    ("overrides", "field", "message"),
    [
        (
            {"goals": [{"text": "Fine."}, {"text": "   "}]},
            "goals.1.text",
            "Enter some text, not only spaces.",
        ),
        ({"goals": [{"text": f"Goal {n}."} for n in range(4)]}, "goals", "Keep at most 3 goals."),
        ({"goals": []}, "goals", "Add at least 1 goal."),
        ({"goals": [{"text": "x" * 251}]}, "goals.0.text", "Use at most 250 characters."),
        ({"title": "x" * 121}, "title", "Use at most 120 characters."),
        ({"title": ""}, "title", "Enter some text."),
        ({"sourceFilename": "x" * 121}, "sourceFilename", "Use at most 120 characters."),
        ({"sourceText": ""}, "sourceText", "Enter some text."),
        ({"sourceText": " \n\t "}, "sourceText", "Enter some text, not only spaces."),
        (
            {"sourceText": "x" * (32 * 1024 + 1)},
            "sourceText",
            "Keep the source text within 32 KiB.",
        ),
        ({"state": "interview"}, "state", "This field is not allowed."),
        ({"revision": "1"}, "revision", "Enter a whole number."),
        ({"goals": "SECRET"}, "goals", "This value has the wrong type."),
    ],
)
def test_invalid_setup_is_rejected_with_a_plain_message_and_changes_nothing(
    client: FlaskClient,
    csrf: dict[str, str],
    overrides: dict[str, Any],
    field: str,
    message: str,
) -> None:
    created = create_example(client, csrf)

    response = client.put(_url(created), json=_setup(1, **overrides), headers=csrf)

    assert response.status_code == 422
    assert response.get_json() == {"code": "validation_error", "message": message, "field": field}
    assert client.get(_url(created, "")).get_json() == created


def test_missing_revision_is_rejected(client: FlaskClient, csrf: dict[str, str]) -> None:
    created = create_example(client, csrf)
    body = _setup(1)
    del body["revision"]

    response = client.put(_url(created), json=body, headers=csrf)

    assert response.get_json() == {
        "code": "validation_error",
        "message": "This field is required.",
        "field": "revision",
    }


def test_drafts_keep_the_questions_of_goals_left_as_in_the_example(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    created = create_example(client, csrf)
    example = client.get("/api/example").get_json()
    goals = [*example["goals"], {"text": "Explain the status codes."}]

    edited = client.put(
        _url(created), json={"revision": 1, **example, "goals": goals}, headers=csrf
    ).get_json()
    drafts = _drafts(client, csrf, created, 2)

    g1, g2, g3 = (goal["id"] for goal in edited["goals"])
    assert drafts["mode"] == "offline"
    assert [q["goalId"] for q in drafts["questions"]] == [g1, g2, g2]
    assert g3 not in {q["goalId"] for q in drafts["questions"]}


def test_drafts_follow_the_edited_content(client: FlaskClient, csrf: dict[str, str]) -> None:
    created = create_example(client, csrf)
    example = client.get("/api/example").get_json()
    assert _drafts(client, csrf, created, 1)["mode"] == "offline"

    away = client.put(
        _url(created),
        json={"revision": 1, **example, "title": "My own lesson"},
        headers=csrf,
    )
    assert away.get_json()["revision"] == 2
    assert _drafts(client, csrf, created, 2) == {"mode": "manual", "questions": []}

    back = client.put(_url(created), json={"revision": 2, **example}, headers=csrf).get_json()
    drafts = _drafts(client, csrf, created, 3)

    assert back["revision"] == 3
    assert drafts["mode"] == "offline"
    goal_ids = {g["id"] for g in back["goals"]}
    assert {q["goalId"] for q in drafts["questions"]} == goal_ids
    assert _drafts(client, csrf, created, 2)["code"] == "stale_revision"
