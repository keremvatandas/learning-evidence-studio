"""Tests for the session cookie, CSRF protection and session deletion."""

import hashlib
from pathlib import Path

import pytest
from flask import Flask
from flask.testing import FlaskClient
from sqlalchemy import func, select

from studio.app import create_app
from studio.db import read_transaction, write_transaction
from studio.errors import ApiError
from studio.session import delete_session
from studio.tables import assessment
from studio.tables import session as session_table
from tests.conftest import create_example


def _session_rows(app: Flask) -> list[tuple[str, str]]:
    with app.app_context(), read_transaction() as conn:
        rows = conn.execute(select(session_table.c.id, session_table.c.csrf_token)).all()
    return [(row.id, row.csrf_token) for row in rows]


def test_first_visit_creates_a_session_cookie(app: Flask, client: FlaskClient) -> None:
    response = client.get("/api/session")

    assert response.status_code == 200
    body = response.get_json()
    assert body["assessment"] is None
    assert body["csrfToken"]
    header = response.headers["Set-Cookie"]
    assert header.startswith("studio_session=")
    assert "HttpOnly" in header
    assert "SameSite=Strict" in header
    assert "Path=/" in header
    assert "Secure" not in header

    cookie = client.get_cookie("studio_session")
    assert cookie is not None
    token = cookie.value
    rows = _session_rows(app)
    assert rows == [(hashlib.sha256(token.encode()).hexdigest(), body["csrfToken"])]


def test_existing_session_is_reused(app: Flask, client: FlaskClient) -> None:
    first = client.get("/api/session").get_json()
    second = client.get("/api/session")

    assert second.get_json() == first
    assert "Set-Cookie" not in second.headers
    assert len(_session_rows(app)) == 1


def test_unknown_cookie_starts_a_new_session(client: FlaskClient) -> None:
    client.set_cookie("studio_session", "forged")

    response = client.get("/api/session")

    assert response.status_code == 200
    cookie = client.get_cookie("studio_session")
    assert cookie is not None and cookie.value != "forged"


def test_cookie_is_secure_when_configured(tmp_path: Path) -> None:
    app = create_app(
        {"DATABASE_URL": f"sqlite:///{tmp_path / 's.db'}", "SESSION_COOKIE_SECURE": True}
    )

    response = app.test_client().get("/api/session")

    assert "Secure" in response.headers["Set-Cookie"]


def test_write_without_csrf_token_is_rejected(app: Flask, client: FlaskClient) -> None:
    client.get("/api/session")

    missing = client.delete("/api/session")
    wrong = client.delete("/api/session", headers={"X-CSRF-Token": "wrong"})

    for response in (missing, wrong):
        assert response.status_code == 403
        assert response.get_json()["code"] == "csrf_failed"
    assert len(_session_rows(app)) == 1


def test_write_without_session_is_rejected(client: FlaskClient) -> None:
    response = client.delete("/api/session", headers={"X-CSRF-Token": "anything"})

    assert response.status_code == 403
    assert response.get_json()["code"] == "csrf_failed"


def test_delete_session_removes_it_and_leaves_the_cookie_alone(
    app: Flask, client: FlaskClient, csrf: dict[str, str]
) -> None:
    """A delayed 204 must not expire the cookie of a session created since."""
    response = client.delete("/api/session", headers=csrf)

    assert response.status_code == 204
    assert "Set-Cookie" not in response.headers
    assert _session_rows(app) == []

    fresh = client.get("/api/session")  # the stale cookie names no session
    assert fresh.headers["Set-Cookie"].startswith("studio_session=")
    assert fresh.get_json()["csrfToken"] != csrf["X-CSRF-Token"]
    assert fresh.get_json()["assessment"] is None


def test_delete_session_cascades_to_what_it_owns(
    app: Flask, client: FlaskClient, csrf: dict[str, str]
) -> None:
    create_example(client, csrf)
    [(session_id, _csrf_token)] = _session_rows(app)

    with app.app_context(), write_transaction() as conn:
        delete_session(conn, session_id)

    assert _session_rows(app) == []
    with app.app_context(), read_transaction() as conn:
        assert conn.execute(select(func.count()).select_from(assessment)).scalar_one() == 0


def test_deleting_a_session_that_is_gone_is_a_csrf_failure(app: Flask) -> None:
    with app.app_context(), write_transaction() as conn, pytest.raises(ApiError) as caught:
        delete_session(conn, "already-deleted")

    assert (caught.value.status, caught.value.code) == (403, "csrf_failed")
