"""Tests for the session cookie, CSRF protection and session deletion."""

import hashlib
from pathlib import Path

from flask import Flask
from flask.testing import FlaskClient
from sqlalchemy import select

from studio.app import create_app
from studio.db import read_transaction
from studio.tables import session as session_table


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


def test_delete_session_removes_it_and_expires_the_cookie(
    app: Flask, client: FlaskClient, csrf: dict[str, str]
) -> None:
    response = client.delete("/api/session", headers=csrf)

    assert response.status_code == 204
    assert "studio_session=;" in response.headers["Set-Cookie"]
    assert client.get_cookie("studio_session") is None
    assert _session_rows(app) == []

    fresh = client.get("/api/session").get_json()
    assert fresh["csrfToken"] != csrf["X-CSRF-Token"]
    assert fresh["assessment"] is None
