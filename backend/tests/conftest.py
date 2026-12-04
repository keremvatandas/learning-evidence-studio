"""Shared pytest fixtures for the API tests."""

import pytest
from flask import Flask
from flask.testing import FlaskClient

from studio.app import create_app


@pytest.fixture
def app() -> Flask:
    """Return an application configured for testing."""
    return create_app({"TESTING": True})


@pytest.fixture
def client(app: Flask) -> FlaskClient:
    """Return a test client for the application."""
    return app.test_client()
