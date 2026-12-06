"""Tests for the session cookie, CSRF protection and session deletion."""

import hashlib
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from flask import Flask
from flask.testing import FlaskClient
from sqlalchemy import insert, select, update

from studio.app import create_app
from studio.db import read_transaction, write_transaction
from studio.errors import ApiError
from studio.session import create_session, delete_session, load_session, replace_session
from studio.tables import session as session_table
from studio.tables import teacher
from tests.conftest import TEACHER_PASSWORD, anonymous_csrf, create_example, register


def _session_rows(app: Flask) -> list[tuple[str, str]]:
    with app.app_context(), read_transaction() as conn:
        rows = conn.execute(select(session_table.c.id, session_table.c.csrf_token)).all()
    return [(row.id, row.csrf_token) for row in rows]


def test_first_visit_creates_a_session_cookie(app: Flask, client: FlaskClient) -> None:
    response = client.get("/api/session")

    assert response.status_code == 200
    body = response.get_json()
    assert body["teacher"] is None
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


@pytest.mark.parametrize(("signed_in", "age"), [(False, 31), (True, 481)])
def test_expired_sessions_require_a_new_session(
    app: Flask, client: FlaskClient, signed_in: bool, age: int
) -> None:
    csrf = register(client, "ada@example.com") if signed_in else anonymous_csrf(client)
    with app.app_context(), write_transaction() as conn:
        conn.execute(
            update(session_table).values(created_at=datetime.now(UTC) - timedelta(minutes=age))
        )
    assert client.post("/api/auth/logout", headers=csrf).status_code == 403
    new = client.get("/api/session").get_json()
    assert new["teacher"] is None
    assert new["csrfToken"] != csrf["X-CSRF-Token"]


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

    missing = client.post("/api/auth/logout")
    wrong = client.post("/api/auth/logout", headers={"X-CSRF-Token": "wrong"})

    for response in (missing, wrong):
        assert response.status_code == 403
        assert response.get_json()["code"] == "csrf_failed"
    assert len(_session_rows(app)) == 1


def test_write_without_session_is_rejected(client: FlaskClient) -> None:
    response = client.post("/api/auth/logout", headers={"X-CSRF-Token": "anything"})

    assert response.status_code == 403
    assert response.get_json()["code"] == "csrf_failed"


def test_deleting_a_session_that_is_gone_is_a_csrf_failure(app: Flask) -> None:
    with app.app_context(), write_transaction() as conn, pytest.raises(ApiError) as caught:
        delete_session(conn, "already-deleted")

    assert (caught.value.status, caught.value.code) == (403, "csrf_failed")


def test_replacing_a_session_signs_in_with_new_tokens(app: Flask) -> None:
    teacher_id = uuid4()
    with app.app_context(), write_transaction() as conn:
        conn.execute(
            insert(teacher).values(
                id=teacher_id,
                email="ada@example.com",
                password_hash="x",
                created_at=datetime.now(UTC),
            )
        )
        old_token, old = create_session(conn)
        new_token, new = replace_session(conn, old.id, teacher_id)

    with app.app_context(), read_transaction() as conn:
        assert load_session(conn, old_token) is None
        assert load_session(conn, new_token) == new
    assert new.teacher_id == teacher_id
    assert old.teacher_id is None
    assert new.csrf_token != old.csrf_token


def test_replacing_a_session_that_is_gone_is_a_csrf_failure(app: Flask) -> None:
    with app.app_context(), write_transaction() as conn, pytest.raises(ApiError) as caught:
        replace_session(conn, "already-replaced", uuid4())

    assert (caught.value.status, caught.value.code) == (403, "csrf_failed")


def test_signing_out_keeps_the_teachers_assessments(client: FlaskClient) -> None:
    csrf = register(client, "ada@example.com")
    created = create_example(client, csrf)
    url = f"/api/assessments/{created['id']}"

    assert client.post("/api/auth/logout", headers=csrf).status_code == 204
    assert client.get(url).get_json()["code"] == "not_signed_in"
    client.post(
        "/api/auth/login",
        json={"email": "ada@example.com", "password": TEACHER_PASSWORD},
        headers=anonymous_csrf(client),
    )

    assert client.get(url).get_json() == created
