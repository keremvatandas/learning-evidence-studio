"""Tests that the API behaves as its OpenAPI document says."""

import re
import sqlite3
from collections.abc import Callable
from typing import Any, NoReturn
from uuid import uuid4

import pytest
from flask import Flask
from flask.testing import FlaskClient
from openapi_schema_validator import OAS30Validator, oas30_format_checker
from sqlalchemy.exc import OperationalError
from werkzeug.test import TestResponse

from studio.openapi import build_spec, operation_of
from tests.conftest import anonymous_csrf, approve_example, create_example, start_session
from tests.test_openapi import operations, resolve

Start = Callable[[FlaskClient, dict[str, str]], dict[str, Any]]

# How an existing test provokes each declared conflict: (start, revision to send).
CONFLICTS: dict[tuple[str, str], tuple[Start, int]] = {
    ("putSetup", "invalid_state"): (approve_example, 2),
    ("putSetup", "stale_revision"): (create_example, 9),
    ("postDrafts", "invalid_state"): (approve_example, 2),
    ("postDrafts", "stale_revision"): (create_example, 9),
    ("putInterview", "invalid_state"): (approve_example, 2),
    ("putInterview", "stale_revision"): (create_example, 9),
    ("putAnswer", "invalid_state"): (create_example, 0),
    ("putCompletion", "invalid_state"): (create_example, 1),
    ("putCompletion", "stale_revision"): (approve_example, 1),
    ("putCompletion", "unanswered_questions"): (approve_example, 2),
    ("getReport", "invalid_state"): (approve_example, 0),
    ("putReview", "invalid_state"): (approve_example, 0),
}


@pytest.fixture
def spec(app: Flask) -> dict[str, Any]:
    """Return the document built for the test application."""
    return build_spec(app)


def body_schema(spec: dict[str, Any], operation: dict[str, Any], status: int) -> Any:
    """The JSON schema the document declares for a response, or None for no body."""
    response = operation["responses"][str(status)]
    if "$ref" in response:
        response = resolve(spec, response["$ref"])
    return response.get("content", {}).get("application/json", {}).get("schema")


def check_body(spec: dict[str, Any], schema: dict[str, Any], body: Any) -> None:
    """Validate `body` as OpenAPI 3.0 against `schema`, whose `$ref`s point into `spec`."""
    root = {"components": spec["components"], "allOf": [schema]}
    OAS30Validator(root, format_checker=oas30_format_checker).validate(body)


def _codes(spec: dict[str, Any], response: dict[str, Any]) -> list[str]:
    """The error codes a response lists, one per description paragraph."""
    described = resolve(spec, response["$ref"]) if "$ref" in response else response
    return re.findall(r"^`(\w+)`", described["description"], re.MULTILINE)


class Journey:
    """Send requests and check each answer against the operation that served it."""

    def __init__(self, app: Flask, spec: dict[str, Any]) -> None:
        self.app = app
        self.client = app.test_client()
        self.spec = spec
        self.csrf: dict[str, str] = {}
        self.seen: set[str] = set()

    def call(self, method: str, url: str, body: Any = None) -> Any:
        response = self.client.open(url, method=method, json=body, headers=self.csrf)
        endpoint, _ = self.app.url_map.bind("localhost").match(url, method)
        meta = operation_of(self.app.view_functions[endpoint])
        assert meta is not None, url
        documented = next(
            op for _, _, op in operations(self.spec) if op["operationId"] == meta.operation_id
        )
        assert response.status_code < 300, (url, response.get_json())
        assert str(response.status_code) in documented["responses"], url
        schema = body_schema(self.spec, documented, response.status_code)
        self.seen.add(meta.operation_id)
        if schema is None:
            assert response.get_data() == b"", url
            return None
        check_body(self.spec, schema, response.get_json())
        return response.get_json()


def test_a_journey_through_every_operation_matches_the_document(
    app: Flask, spec: dict[str, Any]
) -> None:
    journey = Journey(app, spec)
    call = journey.call
    call("GET", "/api/health")
    assert call("GET", "/api/openapi.json") == spec
    session = call("GET", "/api/session")
    assert session["teacher"] is None
    journey.csrf = {"X-CSRF-Token": session["csrfToken"]}
    credentials = {"email": "journey@example.com", "password": "correct horse"}
    journey.csrf = {"X-CSRF-Token": call("POST", "/api/auth/register", credentials)["csrfToken"]}
    call("POST", "/api/auth/logout")
    journey.csrf = {"X-CSRF-Token": call("GET", "/api/session")["csrfToken"]}
    journey.csrf = {"X-CSRF-Token": call("POST", "/api/auth/login", credentials)["csrfToken"]}
    example = call("GET", "/api/example")
    url = f"/api/assessments/{uuid4()}"
    call("PUT", url, example)
    call("PUT", url, example)  # a replay answers 200
    call("GET", url)
    call("PUT", f"{url}/setup", example | {"revision": 1})
    drafts = call("POST", f"{url}/drafts", {"revision": 2, "mode": "offline"})
    approved = call("PUT", f"{url}/interview", {"revision": 2, "questions": drafts["questions"]})
    q1 = approved["questions"][0]
    call("PUT", f"{url}/answers/{q1['id']}", {"status": "answered", "text": "Nothing found."})
    call("PUT", f"{url}/completion", {"revision": 3, "confirmSkipped": True})
    report = call("GET", f"{url}/report")
    answers = {q["answer"]["status"] for goal in report["goals"] for q in goal["questions"]}
    assert answers == {"answered", "skipped"}
    assert {goal["review"]["decidedAt"] for goal in report["goals"]} == {None}  # pending
    call(
        "PUT",
        f"{url}/reviews/{q1['goalId']}",
        {"decision": "sufficient", "note": "", "citedQuestionIds": [q1["id"]]},
    )
    listed = call("GET", "/api/assessments")["assessments"]
    assert [item["decisionCount"] for item in listed] == [1]
    call("DELETE", url)
    call("POST", "/api/auth/logout")

    assert journey.seen == {op["operationId"] for _, _, op in operations(spec)}


def _request(
    client: FlaskClient,
    csrf: dict[str, str],
    assessment: dict[str, Any],
    operation_id: str,
    revision: int,
) -> TestResponse:
    """Send a schema-valid request to `operation_id` for `assessment`."""
    url = f"/api/assessments/{assessment['id']}"
    goal_id = assessment["goals"][0]["id"]
    example = client.get("/api/example").get_json()
    question = {"goalId": goal_id, "factor": "knowledge", "prompt": "Why?"}
    requests: dict[str, tuple[str, str, Any]] = {
        "putAssessment": ("PUT", f"/api/assessments/{uuid4()}", example),
        "putSetup": ("PUT", f"{url}/setup", example | {"revision": revision}),
        "postDrafts": ("POST", f"{url}/drafts", {"revision": revision, "mode": "offline"}),
        "putInterview": (
            "PUT",
            f"{url}/interview",
            {"revision": revision, "questions": [question | {"lineStart": 1, "lineEnd": 1}] * 3},
        ),
        "putAnswer": ("PUT", f"{url}/answers/{uuid4()}", {"status": "skipped", "text": ""}),
        "putCompletion": (
            "PUT",
            f"{url}/completion",
            {"revision": revision, "confirmSkipped": False},
        ),
        "getReport": ("GET", f"{url}/report", None),
        "putReview": (
            "PUT",
            f"{url}/reviews/{goal_id}",
            {"decision": "follow_up", "note": "n", "citedQuestionIds": []},
        ),
    }
    method, target, body = requests[operation_id]
    return client.open(target, method=method, json=body, headers=csrf)


def _fail_with(error: Exception) -> Callable[..., NoReturn]:
    def fail(*_args: object) -> NoReturn:
        raise error

    return fail


def _busy() -> OperationalError:
    """The error SQLite raises once its busy timeout has passed."""
    cause = sqlite3.OperationalError("database is locked")
    cause.sqlite_errorcode = sqlite3.SQLITE_BUSY
    return OperationalError("SELECT 1", {}, cause)


def _provoke(
    app: Flask,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
    method: str,
    operation_id: str,
    code: str,
) -> TestResponse:
    """Produce `code` from the operation with a real request (a fault for 500 and 503)."""
    client = app.test_client()
    csrf = start_session(client)
    url = "/api" + re.sub(r"\{\w+\}", lambda _: str(uuid4()), path)

    def send(**options: Any) -> TestResponse:
        return client.open(url, method=method.upper(), headers=csrf, **options)

    if (operation_id, code) in CONFLICTS:
        start, revision = CONFLICTS[operation_id, code]
        return _request(client, csrf, start(client, csrf), operation_id, revision)
    credentials = {"email": f"{uuid4().hex}@example.com", "password": "wrong password"}
    if code == "invalid_credentials":
        return send(json=credentials)
    if code == "too_many_attempts":
        for _ in range(5):
            send(json=credentials)
        return send(json=credentials)
    if code == "email_taken":
        other = app.test_client()
        other.post(url, json=credentials, headers=anonymous_csrf(other))
        return send(json=credentials)
    if code == "bad_request":
        return send(data="{", content_type="application/json")
    if code == "request_entity_too_large":
        return send(data=" " * (64 * 1024 + 1), content_type="application/json")
    if code == "validation_error":
        return send(json={})
    if code == "csrf_failed":
        return client.open(url, method=method.upper(), json={})
    if code == "not_found":  # a path id that is not a UUID
        bad = "/api" + re.sub(r"\{\w+\}", "not-a-uuid", path, count=1)
        return client.open(bad, method=method.upper(), headers=csrf, json={})
    if code == "not_signed_in":
        visitor = app.test_client()
        return visitor.open(url, method=method.upper(), headers=anonymous_csrf(visitor), json={})
    faults = {"internal_error": RuntimeError("boom"), "busy": _busy()}
    if code in faults:
        # Every API request first looks up its session: fail it the way the database would.
        with monkeypatch.context() as patch:
            patch.setattr("studio.routes.load_session", _fail_with(faults[code]))
            return send()
    raise AssertionError(f"No recipe for {operation_id} {code}")


def test_every_declared_error_is_produced(
    app: Flask, monkeypatch: pytest.MonkeyPatch, spec: dict[str, Any]
) -> None:
    failures = []
    checked = 0
    for path, method, operation in operations(spec):
        for status, response in operation["responses"].items():
            if int(status) < 400:
                continue
            for code in _codes(spec, response):
                checked += 1
                answer = _provoke(app, monkeypatch, path, method, operation["operationId"], code)
                body = answer.get_json(silent=True) or {}
                if (answer.status_code, body.get("code")) != (int(status), code):
                    failures.append(
                        f"{operation['operationId']} {status} {code}: "
                        f"got {answer.status_code} {body.get('code')}"
                    )
                    continue
                check_body(spec, body_schema(spec, operation, int(status)), body)
                if code == "validation_error":
                    request = operation["requestBody"]["content"]["application/json"]["schema"]
                    assert body["field"] in resolve(spec, request["$ref"])["required"]

    assert failures == []
    assert checked > 60
