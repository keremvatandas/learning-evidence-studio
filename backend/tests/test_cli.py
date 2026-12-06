"""Operator commands for password recovery and demo setup."""

from pathlib import Path

import pytest
from flask import Flask
from flask.testing import FlaskClient

from studio.app import create_app
from studio.cli import DEMO_TEACHER_EMAIL
from tests.conftest import TEACHER_PASSWORD, anonymous_csrf, register

NEW_PASSWORD = "a new password"


def test_teacher_registration_is_closed_by_default_and_operator_can_provision(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("STUDIO_TEACHER_REGISTRATION_OPEN")
    app = create_app({"DATABASE_URL": f"sqlite:///{tmp_path / 'restricted.db'}"})
    visitor = app.test_client()
    denied = visitor.post(
        "/api/auth/register",
        headers=anonymous_csrf(visitor),
        json={"email": "ada@example.com", "password": NEW_PASSWORD},
    )
    assert denied.status_code == 403
    assert denied.get_json()["code"] == "registration_closed"
    assert visitor.get("/api/session").get_json()["registrationOpen"] is False
    result = app.test_cli_runner().invoke(
        args=["create-teacher", " Ada@Example.com "], input=f"{NEW_PASSWORD}\n{NEW_PASSWORD}\n"
    )
    assert result.exit_code == 0
    assert NEW_PASSWORD not in result.output
    assert _login_status(app, NEW_PASSWORD) == 200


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


def test_seed_demo_provisions_two_sign_ins_and_keeps_them_on_retry(app: Flask) -> None:
    runner = app.test_cli_runner()
    result = runner.invoke(args=["seed-demo"])
    assert result.exit_code == 0, result.output
    credentials = dict(line.split(": ", 1) for line in result.output.splitlines())
    assert credentials["Teacher email"] == DEMO_TEACHER_EMAIL

    retry = runner.invoke(args=["seed-demo"])
    assert retry.exit_code == 0, retry.output
    assert "already exists" in retry.output
    assert "Teacher password:" not in retry.output
    assert "Student sign-in code:" not in retry.output

    teacher = app.test_client()
    response = teacher.post(
        "/api/auth/login",
        json={"email": credentials["Teacher email"], "password": credentials["Teacher password"]},
        headers=anonymous_csrf(teacher),
    )
    assert response.status_code == 200
    (assessment,) = teacher.get("/api/assessments").get_json()["assessments"]
    assert assessment["state"] == "interview"
    assert assessment["questionCount"] == 3

    student = app.test_client()
    code = {"code": credentials["Student sign-in code"]}
    response = student.post("/api/auth/student", json=code, headers=anonymous_csrf(student))
    assert response.status_code == 200
    assert response.get_json()["student"]["assessmentId"] == assessment["id"]
    assert student.get("/api/student/assessment").status_code == 200
    assert student.get("/api/assessments").status_code == 401

    another_browser = app.test_client()
    reused = another_browser.post(
        "/api/auth/student", json=code, headers=anonymous_csrf(another_browser)
    )
    assert reused.status_code == 401
    assert reused.get_json()["code"] == "invalid_student_code"


def test_seed_demo_keeps_a_preexisting_account_with_the_demo_email(
    app: Flask, client: FlaskClient
) -> None:
    register(client, DEMO_TEACHER_EMAIL)
    result = app.test_cli_runner().invoke(args=["seed-demo"])

    assert result.exit_code == 0, result.output
    assert "already exists" in result.output
    assert client.get("/api/assessments").get_json()["assessments"] == []
    existing_teacher = app.test_client()
    response = existing_teacher.post(
        "/api/auth/login",
        json={"email": DEMO_TEACHER_EMAIL, "password": TEACHER_PASSWORD},
        headers=anonymous_csrf(existing_teacher),
    )
    assert response.status_code == 200
