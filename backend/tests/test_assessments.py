"""Integration tests for the example package and assessment creation."""

import json
from datetime import datetime
from typing import Any
from uuid import uuid4

import pytest
from flask import Flask
from flask.testing import FlaskClient
from sqlalchemy import func, select

from studio.assessments import create_assessment
from studio.db import read_transaction, write_transaction
from studio.errors import ApiError
from studio.schemas import AssessmentIn
from studio.tables import assessment
from tests.conftest import approve_example, create_example, start_session

EXAMPLE_SOURCE = (
    "def get_reservation(key):\n"
    "    row = store.get(key)\n"
    "    if row is None:\n"
    '        return {"error": "missing"}, 404\n'
    '    return {"id": row.id}, 200\n'
)


def _payload(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "title": "Loops",
        "sourceFilename": "loop.py",
        "sourceText": "for i in range(3):\n    print(i)\n",
        "goals": [{"text": "Explain the loop bounds."}],
    }
    return body | overrides


def _assessment_count(app: Flask) -> int:
    with app.app_context(), read_transaction() as conn:
        return conn.execute(select(func.count()).select_from(assessment)).scalar_one()


def test_example_needs_no_session(client: FlaskClient) -> None:
    response = client.get("/api/example")

    assert response.status_code == 200
    assert response.get_json() == {
        "title": "Reservation lookup",
        "sourceFilename": "reservation.py",
        "sourceText": EXAMPLE_SOURCE,
        "goals": [
            {"text": "Explain how a missing reservation is handled and justify the response."},
            {
                "text": "Handle a temporary store failure: "
                "propose a change and a test for the new behaviour."
            },
        ],
    }
    assert client.get_cookie("studio_session") is None


def test_create_returns_the_full_assessment(client: FlaskClient, csrf: dict[str, str]) -> None:
    assessment_id = str(uuid4())

    response = client.put(f"/api/assessments/{assessment_id}", json=_payload(), headers=csrf)

    assert response.status_code == 201
    body = response.get_json()
    assert body["id"] == assessment_id
    assert body["state"] == "setup"
    assert body["revision"] == 1
    assert body["title"] == "Loops"
    assert body["sourceFilename"] == "loop.py"
    assert datetime.fromisoformat(body["createdAt"]).utcoffset() is not None
    assert [(g["position"], g["text"]) for g in body["goals"]] == [(1, "Explain the loop bounds.")]
    assert body["questions"] == []
    assert body["answers"] == []
    assert client.get(f"/api/assessments/{assessment_id}").get_json() == body
    assert client.get("/api/session").get_json()["assessment"] == {
        "id": assessment_id,
        "state": "setup",
        "revision": 1,
    }


def test_replayed_create_returns_the_stored_record(
    app: Flask, client: FlaskClient, csrf: dict[str, str]
) -> None:
    created = create_example(client, csrf)

    replay = client.put(
        f"/api/assessments/{created['id']}", json=_payload(title="Changed"), headers=csrf
    )

    assert replay.status_code == 200
    assert replay.get_json() == created
    assert _assessment_count(app) == 1


def test_replay_after_setup_returns_the_stored_record(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    approved = approve_example(client, csrf)
    example = client.get("/api/example").get_json()

    replay = client.put(f"/api/assessments/{approved['id']}", json=example, headers=csrf)

    assert replay.status_code == 200
    assert replay.get_json() == approved


def test_second_assessment_in_one_session_conflicts(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    create_example(client, csrf)

    response = client.put(f"/api/assessments/{uuid4()}", json=_payload(), headers=csrf)

    assert response.status_code == 409
    assert response.get_json()["code"] == "assessment_exists"


def test_other_session_cannot_see_or_claim_the_assessment(
    app: Flask, client: FlaskClient, csrf: dict[str, str]
) -> None:
    created = create_example(client, csrf)
    other = app.test_client()
    other_csrf = start_session(other)
    url = f"/api/assessments/{created['id']}"

    read = other.get(url)
    write = other.put(url, json=_payload(), headers=other_csrf)

    for response in (read, write):
        assert response.status_code == 404
        assert response.get_json()["code"] == "not_found"
    assert _assessment_count(app) == 1


def test_create_for_a_deleted_session_is_rejected_like_a_stale_token(app: Flask) -> None:
    data = AssessmentIn.model_validate(_payload())

    with app.app_context(), write_transaction() as conn, pytest.raises(ApiError) as caught:
        create_assessment(conn, "deleted-session", uuid4(), data)

    assert (caught.value.status, caught.value.code) == (403, "csrf_failed")
    assert _assessment_count(app) == 0


def test_read_without_session_is_not_found(app: Flask, client: FlaskClient) -> None:
    created = create_example(client, start_session(client))

    response = app.test_client().get(f"/api/assessments/{created['id']}")

    assert response.status_code == 404


def test_invalid_field_reports_its_path_without_echoing_input(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    secret = "SECRET-GOAL " * 30
    response = client.put(
        f"/api/assessments/{uuid4()}",
        json=_payload(goals=[{"text": "fine"}, {"text": secret}]),
        headers=csrf,
    )

    assert response.status_code == 422
    body = response.get_json()
    assert body["code"] == "validation_error"
    assert body["field"] == "goals.1.text"
    assert "SECRET" not in response.get_data(as_text=True)


def test_blank_title_and_oversized_source_are_rejected(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    blank = client.put(f"/api/assessments/{uuid4()}", json=_payload(title="  "), headers=csrf)
    # 11,000 three-byte characters: under 32 Ki characters but over 32 KiB of UTF-8.
    big = client.put(
        f"/api/assessments/{uuid4()}",
        data=json.dumps(_payload(sourceText="€" * 11_000), ensure_ascii=False).encode(),
        content_type="application/json",
        headers=csrf,
    )

    assert (blank.status_code, blank.get_json()["field"]) == (422, "title")
    assert (big.status_code, big.get_json()["field"]) == (422, "sourceText")


@pytest.mark.parametrize("field", ["title", "sourceText"])
def test_whitespace_only_text_is_rejected_and_nothing_is_stored(
    app: Flask, client: FlaskClient, csrf: dict[str, str], field: str
) -> None:
    response = client.put(
        f"/api/assessments/{uuid4()}", json=_payload(**{field: " \n\t "}), headers=csrf
    )

    assert response.status_code == 422
    assert response.get_json() == {
        "code": "validation_error",
        "message": "Enter some text, not only spaces.",
        "field": field,
    }
    assert _assessment_count(app) == 0


def test_client_cannot_send_a_state(client: FlaskClient, csrf: dict[str, str]) -> None:
    response = client.put(
        f"/api/assessments/{uuid4()}", json=_payload(state="review"), headers=csrf
    )

    assert response.status_code == 422
    assert response.get_json()["field"] == "state"


def test_malformed_json_is_a_bad_request(client: FlaskClient, csrf: dict[str, str]) -> None:
    response = client.put(
        f"/api/assessments/{uuid4()}",
        data='{"title": "SECRET',
        content_type="application/json",
        headers=csrf,
    )

    assert response.status_code == 400
    assert response.get_json()["code"] == "bad_request"
    assert "SECRET" not in response.get_data(as_text=True)


def test_oversized_body_is_rejected(client: FlaskClient, csrf: dict[str, str]) -> None:
    response = client.put(
        f"/api/assessments/{uuid4()}",
        data="x" * (64 * 1024 + 1),
        content_type="application/json",
        headers=csrf,
    )

    assert response.status_code == 413
    assert response.get_json()["code"] == "request_entity_too_large"
