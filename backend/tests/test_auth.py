"""Teacher accounts over HTTP: register, sign in, sign out, CSRF and throttling."""

import pytest
from flask import Flask
from flask.testing import FlaskClient
from sqlalchemy import func, select
from werkzeug import security
from werkzeug.test import TestResponse

from studio import accounts
from studio.db import read_transaction, write_transaction
from studio.tables import session as session_table
from studio.tables import teacher
from studio.throttle import THROTTLE_KEY, LoginThrottle
from tests.conftest import TEACHER_PASSWORD, anonymous_csrf, register, review_example

WRONG = {"code": "invalid_credentials", "message": "Email or password is incorrect."}


def _login(
    client: FlaskClient, email: str, password: str, csrf: dict[str, str] | None = None
) -> TestResponse:
    return client.post(
        "/api/auth/login",
        json={"email": email, "password": password},
        headers=csrf if csrf is not None else anonymous_csrf(client),
    )


def _teachers(app: Flask) -> list[tuple[str, str]]:
    with app.app_context(), read_transaction() as conn:
        rows = conn.execute(select(teacher.c.email, teacher.c.password_hash)).all()
    return [(row.email, row.password_hash) for row in rows]


def _session_count(app: Flask) -> int:
    with app.app_context(), read_transaction() as conn:
        return conn.execute(select(func.count()).select_from(session_table)).scalar_one()


def test_register_signs_in_with_a_new_session(app: Flask, client: FlaskClient) -> None:
    anonymous = anonymous_csrf(client)
    old_cookie = client.get_cookie("studio_session")
    assert old_cookie is not None

    response = client.post(
        "/api/auth/register",
        json={"email": "  Ada@Example.COM ", "password": TEACHER_PASSWORD},
        headers=anonymous,
    )

    assert response.status_code == 201
    body = response.get_json()
    assert body["teacher"]["email"] == "ada@example.com"
    assert body["csrfToken"] != anonymous["X-CSRF-Token"]
    assert response.headers["Set-Cookie"].startswith("studio_session=")
    new_cookie = client.get_cookie("studio_session")
    assert new_cookie is not None and new_cookie.value != old_cookie.value
    assert _session_count(app) == 1  # the anonymous session is gone
    assert client.get("/api/session").get_json()["teacher"] == body["teacher"]
    [(email, stored)] = _teachers(app)
    assert email == "ada@example.com"
    assert stored.startswith("scrypt:")
    assert TEACHER_PASSWORD not in stored


def test_passwords_use_werkzeugs_default_scrypt_cost(
    app: Flask, client: FlaskClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.undo()  # the suite lowers the cost to stay fast

    register(client, "ada@example.com")

    [(_email, stored)] = _teachers(app)
    assert stored.startswith("scrypt:32768:8:1$")


def test_an_email_has_one_account_whatever_its_case(app: Flask) -> None:
    register(app.test_client(), "ada@example.com")
    other = app.test_client()

    response = other.post(
        "/api/auth/register",
        json={"email": "ADA@example.com", "password": TEACHER_PASSWORD},
        headers=anonymous_csrf(other),
    )

    assert response.status_code == 409
    assert response.get_json() == {
        "code": "email_taken",
        "message": "An account with this email already exists.",
        "field": "email",
    }
    assert len(_teachers(app)) == 1


@pytest.mark.parametrize(
    ("body", "field", "message"),
    [
        (
            {"email": "not-an-email", "password": TEACHER_PASSWORD},
            "email",
            "Enter an email address such as name@school.org.",
        ),
        (
            {"email": "ada@example.com", "password": "short"},
            "password",
            "Use at least 8 characters.",
        ),
        (
            {"email": "ada@example.com", "password": "x" * 129},
            "password",
            "Use at most 128 characters.",
        ),
    ],
)
def test_a_malformed_email_or_password_is_a_field_error_without_the_value(
    app: Flask, client: FlaskClient, body: dict[str, str], field: str, message: str
) -> None:
    response = client.post("/api/auth/register", json=body, headers=anonymous_csrf(client))

    assert response.status_code == 422
    assert response.get_json() == {"code": "validation_error", "message": message, "field": field}
    assert body["password"] not in response.get_data(as_text=True)
    assert _teachers(app) == []


def test_login_signs_in_with_a_new_session(app: Flask, client: FlaskClient) -> None:
    csrf = register(client, "ada@example.com")
    assert client.post("/api/auth/logout", headers=csrf).status_code == 204
    anonymous = anonymous_csrf(client)

    response = _login(client, " ADA@example.com", TEACHER_PASSWORD, anonymous)

    assert response.status_code == 200
    body = response.get_json()
    assert body["teacher"]["email"] == "ada@example.com"
    # The replaced session's token no longer works.
    assert client.post("/api/auth/logout", headers=anonymous).status_code == 403
    assert client.get("/api/session").get_json()["csrfToken"] == body["csrfToken"]


@pytest.mark.parametrize("email", ["ada@example.com", "nobody@example.com"])
def test_a_wrong_password_and_an_unknown_email_get_one_answer(
    app: Flask, client: FlaskClient, monkeypatch: pytest.MonkeyPatch, email: str
) -> None:
    register(app.test_client(), "ada@example.com")
    checked: list[str] = []
    real_check = security.check_password_hash

    def counting(stored: str, password: str) -> bool:
        checked.append(stored)
        return real_check(stored, password)

    monkeypatch.setattr(accounts, "check_password_hash", counting)

    response = _login(client, email, "wrong password")

    assert (response.status_code, response.get_json()) == (401, WRONG)
    assert len(checked) == 1  # an unknown email is checked against a hash too
    assert "wrong password" not in response.get_data(as_text=True)
    assert client.get("/api/session").get_json()["teacher"] is None


def test_session_and_assessment_data_are_not_cacheable(client: FlaskClient) -> None:
    sign_in = client.post(
        "/api/auth/register",
        json={"email": "ada@example.com", "password": TEACHER_PASSWORD},
        headers=anonymous_csrf(client),
    )
    assert sign_in.status_code == 201 and sign_in.cache_control.no_store
    csrf = {"X-CSRF-Token": sign_in.get_json()["csrfToken"]}
    assessment = review_example(client, csrf)
    url = f"/api/assessments/{assessment['id']}"

    for path in ("/api/session", "/api/assessments", url, f"{url}/report"):
        response = client.get(path)
        assert response.status_code == 200 and response.cache_control.no_store

    assert client.post("/api/auth/logout", headers=csrf).status_code == 204
    denied = client.get(url)
    assert denied.status_code == 401 and denied.cache_control.no_store


def test_a_password_reset_during_sign_in_refuses_the_old_password(
    app: Flask, client: FlaskClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An admin reset commits after the hash check but before the session is issued."""
    register(app.test_client(), "ada@example.com")
    real_check = security.check_password_hash

    def reset_right_after(stored: str, password: str) -> bool:
        matched = real_check(stored, password)
        monkeypatch.setattr(accounts, "check_password_hash", real_check)  # once
        with write_transaction() as conn:
            new_hash = accounts.hash_password("brand new password")
            assert accounts.reset_password(conn, "ada@example.com", new_hash)
        return matched

    monkeypatch.setattr(accounts, "check_password_hash", reset_right_after)

    response = _login(client, "ada@example.com", TEACHER_PASSWORD)

    assert (response.status_code, response.get_json()) == (401, WRONG)
    assert client.get("/api/session").get_json()["teacher"] is None
    assert _login(client, "ada@example.com", "brand new password").status_code == 200


@pytest.mark.parametrize("path", ["/api/auth/register", "/api/auth/login", "/api/auth/logout"])
@pytest.mark.parametrize("headers", [{}, {"X-CSRF-Token": "wrong"}])
def test_account_writes_need_the_sessions_csrf_token(
    app: Flask, client: FlaskClient, path: str, headers: dict[str, str]
) -> None:
    anonymous_csrf(client)

    response = client.post(
        path, json={"email": "ada@example.com", "password": TEACHER_PASSWORD}, headers=headers
    )

    assert (response.status_code, response.get_json()["code"]) == (403, "csrf_failed")
    assert _teachers(app) == []
    assert _session_count(app) == 1


def test_account_writes_without_a_session_are_rejected(app: Flask, client: FlaskClient) -> None:
    response = _login(client, "ada@example.com", TEACHER_PASSWORD, {"X-CSRF-Token": "anything"})

    assert (response.status_code, response.get_json()["code"]) == (403, "csrf_failed")
    assert _session_count(app) == 0


def test_logout_deletes_the_session_and_leaves_the_cookie_alone(
    app: Flask, client: FlaskClient
) -> None:
    csrf = register(client, "ada@example.com")

    response = client.post("/api/auth/logout", headers=csrf)

    assert response.status_code == 204
    assert "Set-Cookie" not in response.headers  # a delayed answer must not expire a newer one
    assert _session_count(app) == 0
    assert client.post("/api/auth/logout", headers=csrf).status_code == 403  # a second time
    fresh = client.get("/api/session")
    assert fresh.headers["Set-Cookie"].startswith("studio_session=")
    assert fresh.get_json()["teacher"] is None


def test_five_failures_lock_the_email_for_15_minutes(app: Flask, client: FlaskClient) -> None:
    now = [0.0]
    app.extensions[THROTTLE_KEY] = LoginThrottle(lambda: now[0])
    register(app.test_client(), "ada@example.com")
    for _ in range(5):
        assert _login(client, "ada@example.com", "wrong password").status_code == 401

    locked = _login(client, "Ada@example.com", TEACHER_PASSWORD)

    assert (locked.status_code, locked.get_json()) == (
        429,
        {
            "code": "too_many_attempts",
            "message": "Too many failed sign-ins. Try again in 15 minutes.",
        },
    )
    now[0] = 15 * 60 + 1
    assert _login(client, "ada@example.com", TEACHER_PASSWORD).status_code == 200


def test_unknown_emails_are_throttled_the_same_way(client: FlaskClient) -> None:
    for _ in range(5):
        assert _login(client, "nobody@example.com", "wrong password").status_code == 401

    assert _login(client, "nobody@example.com", "wrong password").status_code == 429
