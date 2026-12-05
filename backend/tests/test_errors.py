"""Tests for the JSON error contract."""

import logging
from datetime import UTC, datetime
from typing import NoReturn
from uuid import uuid4

import pytest
from flask import Flask
from flask.testing import FlaskClient
from sqlalchemy import insert

from studio.db import write_transaction
from studio.errors import ApiError
from studio.tables import assessment


def test_unknown_api_path_returns_json_404(client: FlaskClient) -> None:
    response = client.get("/api/nope")

    assert response.status_code == 404
    body = response.get_json()
    assert body["code"] == "not_found"
    assert set(body) == {"code", "message"}


def test_wrong_method_returns_json_405(client: FlaskClient) -> None:
    response = client.post("/api/health")

    assert response.status_code == 405
    assert response.headers["Allow"]
    body = response.get_json()
    assert body["code"] == "method_not_allowed"
    assert set(body) == {"code", "message"}


def test_api_error_is_rendered_with_its_fields(app: Flask) -> None:
    @app.get("/api/test-api-error")
    def raise_api_error() -> NoReturn:
        raise ApiError(422, "invalid_title", "Title is required.", field="title")

    response = app.test_client().get("/api/test-api-error")

    assert response.status_code == 422
    assert response.get_json() == {
        "code": "invalid_title",
        "message": "Title is required.",
        "field": "title",
    }


def test_unexpected_error_returns_generic_500(app: Flask) -> None:
    @app.get("/api/test-crash")
    def crash() -> NoReturn:
        raise RuntimeError("secret database password")

    response = app.test_client().get("/api/test-crash")

    assert response.status_code == 500
    assert response.get_json() == {
        "code": "internal_error",
        "message": "An unexpected error occurred.",
    }
    assert "secret" not in response.get_data(as_text=True)


def test_database_error_log_leaves_out_statement_parameters(
    app: Flask, caplog: pytest.LogCaptureFixture
) -> None:
    marker = "private-source-text-marker"

    @app.get("/api/test-db-error")
    def insert_orphan() -> NoReturn:
        with write_transaction() as conn:  # no session row: the foreign key fails
            conn.execute(
                insert(assessment).values(
                    id=uuid4(),
                    session_id="missing",
                    title="Title",
                    source_filename="notes.txt",
                    source_text=marker,
                    state="setup",
                    revision=1,
                    created_at=datetime.now(UTC),
                )
            )
        raise AssertionError("the insert should have failed")

    with caplog.at_level(logging.ERROR):
        response = app.test_client().get("/api/test-db-error")

    assert response.status_code == 500
    assert "IntegrityError" in caplog.text
    assert marker not in caplog.text
