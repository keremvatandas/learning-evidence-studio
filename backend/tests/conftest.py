"""Shared pytest fixtures for the API tests."""

from pathlib import Path

import pytest
from flask import Flask
from flask.testing import FlaskClient

from studio.app import create_app


@pytest.fixture
def app(tmp_path: Path) -> Flask:
    """Return an application backed by a fresh SQLite file."""
    return create_app({"TESTING": True, "DATABASE_URL": f"sqlite:///{tmp_path / 'studio.db'}"})


@pytest.fixture
def client(app: Flask) -> FlaskClient:
    """Return a test client for the application."""
    return app.test_client()


def start_session(client: FlaskClient) -> dict[str, str]:
    """Open a session for `client` and return the CSRF header for its writes."""
    return {"X-CSRF-Token": client.get("/api/session").get_json()["csrfToken"]}


@pytest.fixture
def csrf(client: FlaskClient) -> dict[str, str]:
    """Return the CSRF header of a freshly opened session on `client`."""
    return start_session(client)
