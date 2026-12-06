"""Shared pytest fixtures for the API tests."""

from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from flask import Flask
from flask.testing import FlaskClient

from studio import accounts
from studio.app import create_app

TEACHER_PASSWORD = "correct horse battery"


@pytest.fixture(autouse=True)
def allow_test_registration(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("STUDIO_TEACHER_REGISTRATION_OPEN", "true")


@pytest.fixture(autouse=True)
def fast_password_hashing(monkeypatch: pytest.MonkeyPatch) -> None:
    """Hash at a tiny scrypt cost: the default takes tens of milliseconds per teacher.

    128 is the smallest power of two OpenSSL accepts within Werkzeug's memory limit.
    """
    monkeypatch.setattr(accounts, "HASH_METHOD", "scrypt:128:8:1")


@pytest.fixture
def app(tmp_path: Path) -> Flask:
    """Return an application backed by a fresh SQLite file."""
    return create_app(
        {"TESTING": True, "AI_API_KEY": None, "DATABASE_URL": f"sqlite:///{tmp_path / 'studio.db'}"}
    )


@pytest.fixture
def client(app: Flask) -> FlaskClient:
    """Return a test client for the application."""
    return app.test_client()


def anonymous_csrf(client: FlaskClient) -> dict[str, str]:
    """Open (or reuse) `client`'s session and return the CSRF header for its writes."""
    return {"X-CSRF-Token": client.get("/api/session").get_json()["csrfToken"]}


def register(client: FlaskClient, email: str) -> dict[str, str]:
    """Create a teacher with TEACHER_PASSWORD, signed in on `client`; return its CSRF header."""
    response = client.post(
        "/api/auth/register",
        json={"email": email, "password": TEACHER_PASSWORD},
        headers=anonymous_csrf(client),
    )
    assert response.status_code == 201, response.get_json()
    return {"X-CSRF-Token": response.get_json()["csrfToken"]}


def start_session(client: FlaskClient) -> dict[str, str]:
    """Sign a new teacher in on `client` and return the CSRF header for its writes."""
    return register(client, f"{uuid4().hex}@example.com")


@pytest.fixture
def csrf(client: FlaskClient) -> dict[str, str]:
    """Return the CSRF header of a freshly opened session on `client`."""
    return start_session(client)


def create_example(client: FlaskClient, csrf: dict[str, str]) -> dict[str, Any]:
    """Create an assessment from the canonical example and return its JSON."""
    example = client.get("/api/example").get_json()
    response = client.put(f"/api/assessments/{uuid4()}", json=example, headers=csrf)
    assert response.status_code == 201, response.get_json()
    body: dict[str, Any] = response.get_json()
    return body


def approve_example(client: FlaskClient, csrf: dict[str, str]) -> dict[str, Any]:
    """Create the example, approve its offline drafts and return the assessment JSON."""
    created = create_example(client, csrf)
    url = f"/api/assessments/{created['id']}"
    drafts = client.post(f"{url}/drafts", json={"revision": 1, "mode": "offline"}, headers=csrf)
    questions = drafts.get_json()["questions"]
    approved = client.put(
        f"{url}/interview", json={"revision": 1, "questions": questions}, headers=csrf
    )
    assert approved.status_code == 200, approved.get_json()
    body: dict[str, Any] = client.get(url).get_json()
    return body


def review_example(client: FlaskClient, csrf: dict[str, str]) -> dict[str, Any]:
    """Approve the example, answer Q1 and Q2, skip Q3 and complete; return the assessment."""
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
