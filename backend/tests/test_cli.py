"""The admin command that sets a teacher's password."""

from flask import Flask
from flask.testing import FlaskClient

from tests.conftest import TEACHER_PASSWORD, anonymous_csrf, register

NEW_PASSWORD = "a new password"


def _login_status(app: Flask, password: str) -> int:
    client = app.test_client()
    response = client.post(
        "/api/auth/login",
        json={"email": "ada@example.com", "password": password},
        headers=anonymous_csrf(client),
    )
    return response.status_code


def test_reset_password_replaces_it_and_signs_the_teacher_out(
    app: Flask, client: FlaskClient
) -> None:
    register(client, "ada@example.com")

    result = app.test_cli_runner().invoke(
        args=["reset-password", " Ada@Example.com"], input=f"{NEW_PASSWORD}\n{NEW_PASSWORD}\n"
    )

    assert result.exit_code == 0, result.output
    assert "Password changed for ada@example.com" in result.output
    assert NEW_PASSWORD not in result.output
    assert client.get("/api/assessments").get_json()["code"] == "not_signed_in"
    assert _login_status(app, TEACHER_PASSWORD) == 401
    assert _login_status(app, NEW_PASSWORD) == 200


def test_reset_password_for_an_unknown_email_fails(app: Flask) -> None:
    result = app.test_cli_runner().invoke(
        args=["reset-password", "nobody@example.com"], input=f"{NEW_PASSWORD}\n{NEW_PASSWORD}\n"
    )

    assert result.exit_code == 1
    assert "No teacher has the email nobody@example.com." in result.output


def test_reset_password_refuses_a_short_password(app: Flask, client: FlaskClient) -> None:
    register(client, "ada@example.com")

    result = app.test_cli_runner().invoke(
        args=["reset-password", "ada@example.com"], input="short\nshort\n"
    )

    assert result.exit_code == 1
    assert "Use at least 8 characters." in result.output
    assert client.get("/api/assessments").status_code == 200
