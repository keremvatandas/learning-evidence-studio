"""Tests for environment configuration, the built UI and the security headers."""

from pathlib import Path

import pytest
from flask import Flask
from flask.testing import FlaskClient

from studio.app import create_app

CSP = "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"


@pytest.fixture
def static_dir(tmp_path: Path) -> Path:
    """Return a fake UI build next to a file that must never be served."""
    ui = tmp_path / "ui"
    (ui / "assets").mkdir(parents=True)
    (ui / "index.html").write_text("<!doctype html><title>Studio</title>")
    (ui / "assets" / "index-abc123.js").write_text("console.log('ui')")
    (ui / "assets" / "index-abc123.css").write_text("body{}")
    (tmp_path / "secret.txt").write_text("outside the build")
    return ui


@pytest.fixture
def ui_client(tmp_path: Path, static_dir: Path) -> FlaskClient:
    """Return a client for an application that serves the fake UI build."""
    app = create_app(
        {
            "TESTING": True,
            "DATABASE_URL": f"sqlite:///{tmp_path / 'studio.db'}",
            "STATIC_DIR": str(static_dir),
        }
    )
    return app.test_client()


def assert_security_headers(headers: dict[str, str]) -> None:
    assert headers["Content-Security-Policy"] == CSP
    assert headers["X-Content-Type-Options"] == "nosniff"
    assert headers["Referrer-Policy"] == "no-referrer"


def test_index_is_served_without_caching(ui_client: FlaskClient) -> None:
    response = ui_client.get("/")

    assert response.status_code == 200
    assert response.mimetype == "text/html"
    assert b"<title>Studio</title>" in response.data
    assert response.headers["Cache-Control"] == "no-cache"
    assert_security_headers(dict(response.headers))


@pytest.mark.parametrize(
    "path",
    [
        "/login",
        "/student",
        "/teacher/settings",
        "/assessments",
        "/assessments/new",
        "/assessments/0b5c3f4e-8f9a-4d2b-9c1e-7a6b5c4d3e2f",
    ],
)
def test_the_uis_own_addresses_serve_the_index(ui_client: FlaskClient, path: str) -> None:
    response = ui_client.get(path)

    assert response.status_code == 200
    assert b"<title>Studio</title>" in response.data
    assert response.headers["Cache-Control"] == "no-cache"
    assert_security_headers(dict(response.headers))


@pytest.mark.parametrize(
    ("name", "mimetype"),
    [("index-abc123.js", "text/javascript"), ("index-abc123.css", "text/css")],
)
def test_hashed_assets_are_cached_for_a_year(
    ui_client: FlaskClient, name: str, mimetype: str
) -> None:
    response = ui_client.get(f"/assets/{name}")

    assert response.status_code == 200
    assert response.mimetype == mimetype
    assert response.headers["Cache-Control"] == "public, max-age=31536000, immutable"
    assert_security_headers(dict(response.headers))


@pytest.mark.parametrize(
    "path",
    [
        "/assets/../../secret.txt",
        "/assets/..%2f..%2fsecret.txt",
        "/assets/%2e%2e/%2e%2e/secret.txt",
        "/assets/missing.js",
        "/index.html/../../secret.txt",
        "/elsewhere",
        "/assessments/a/b",
    ],
)
def test_unknown_and_escaping_paths_are_plain_404s(ui_client: FlaskClient, path: str) -> None:
    response = ui_client.get(path)

    assert response.status_code == 404
    assert b"outside the build" not in response.data
    assert response.mimetype == "text/html"


def test_api_is_unchanged_when_the_ui_is_served(ui_client: FlaskClient) -> None:
    health = ui_client.get("/api/health")
    missing = ui_client.get("/api/nope")
    wrong_method = ui_client.post("/api/nope")

    assert health.get_json() == {"status": "ok"}
    assert_security_headers(dict(health.headers))
    assert missing.status_code == 404
    assert missing.get_json()["code"] == "not_found"
    assert_security_headers(dict(missing.headers))
    assert wrong_method.status_code == 404


def test_without_a_static_dir_only_the_api_is_served(client: FlaskClient) -> None:
    response = client.get("/")

    assert response.status_code == 404
    assert_security_headers(dict(client.get("/api/health").headers))


@pytest.mark.parametrize(
    ("value", "expected"),
    [(None, False), ("false", False), ("FALSE", False), ("true", True), ("True", True)],
)
def test_secure_cookie_flag_is_read_from_the_environment(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, value: str | None, expected: bool
) -> None:
    if value is None:
        monkeypatch.delenv("STUDIO_SESSION_COOKIE_SECURE", raising=False)
    else:
        monkeypatch.setenv("STUDIO_SESSION_COOKIE_SECURE", value)

    app = create_app({"DATABASE_URL": f"sqlite:///{tmp_path / 'studio.db'}"})

    assert app.config["SESSION_COOKIE_SECURE"] is expected
    cookie = app.test_client().get("/api/session").headers["Set-Cookie"]
    assert ("; Secure" in cookie) is expected


def test_invalid_secure_cookie_flag_is_rejected(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("STUDIO_SESSION_COOKIE_SECURE", "yes")

    with pytest.raises(ValueError, match="STUDIO_SESSION_COOKIE_SECURE"):
        create_app({"DATABASE_URL": f"sqlite:///{tmp_path / 'studio.db'}"})


def test_static_dir_is_read_from_the_environment(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, static_dir: Path
) -> None:
    monkeypatch.setenv("STUDIO_STATIC_DIR", str(static_dir))

    app = create_app({"DATABASE_URL": f"sqlite:///{tmp_path / 'studio.db'}"})

    assert app.test_client().get("/").status_code == 200


def test_explicit_config_wins_over_the_environment(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, static_dir: Path
) -> None:
    monkeypatch.setenv("STUDIO_STATIC_DIR", str(static_dir))
    monkeypatch.setenv("STUDIO_SESSION_COOKIE_SECURE", "true")

    app: Flask = create_app(
        {
            "DATABASE_URL": f"sqlite:///{tmp_path / 'studio.db'}",
            "STATIC_DIR": None,
            "SESSION_COOKIE_SECURE": False,
        }
    )

    assert app.config["SESSION_COOKIE_SECURE"] is False
    assert app.test_client().get("/").status_code == 404
