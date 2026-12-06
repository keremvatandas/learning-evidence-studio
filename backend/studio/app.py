"""Flask application factory."""

import os
from collections.abc import Mapping
from pathlib import Path

from flask import Flask, Response, send_from_directory

from studio.cli import register_commands
from studio.db import init_db
from studio.error_handlers import register_error_handlers
from studio.openapi import init_app as init_openapi
from studio.routes import api
from studio.throttle import THROTTLE_KEY, LoginThrottle

SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
    ),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
}
_ASSET_MAX_AGE = 365 * 24 * 60 * 60


def _environment_config() -> dict[str, object]:
    """Read every `STUDIO_*` setting; unset variables leave the defaults alone."""
    config: dict[str, object] = {}
    if database_url := os.environ.get("STUDIO_DATABASE_URL"):
        config["DATABASE_URL"] = database_url
    if static_dir := os.environ.get("STUDIO_STATIC_DIR"):
        config["STATIC_DIR"] = static_dir
    secure = os.environ.get("STUDIO_SESSION_COOKIE_SECURE", "false").lower()
    if secure not in ("true", "false"):
        raise ValueError("STUDIO_SESSION_COOKIE_SECURE must be 'true' or 'false'.")
    config["SESSION_COOKIE_SECURE"] = secure == "true"
    return config


def _register_ui(app: Flask, static_dir: str) -> None:
    """Serve the built UI: `index.html` at the UI's addresses, hashed files under `/assets/`.

    The addresses are the routes of `frontend/src/router.tsx`.
    """

    @app.get("/")
    @app.get("/login")
    @app.get("/assessments")
    @app.get("/assessments/<page>")
    def index(page: str | None = None) -> Response:
        response = send_from_directory(static_dir, "index.html")
        response.cache_control.no_cache = True
        return response

    @app.get("/assets/<path:filename>")
    def asset(filename: str) -> Response:
        # send_from_directory rejects any path that would leave the directory.
        response = send_from_directory(
            Path(static_dir) / "assets", filename, max_age=_ASSET_MAX_AGE
        )
        response.cache_control.immutable = True
        return response


def _add_security_headers(response: Response) -> Response:
    # Defaults: the API docs set their own, relaxed Content-Security-Policy.
    for name, value in SECURITY_HEADERS.items():
        response.headers.setdefault(name, value)
    return response


def create_app(config: Mapping[str, object] | None = None) -> Flask:
    """Create the application, optionally overriding its configuration."""
    app = Flask(__name__, static_folder=None)
    default_url = f"sqlite:///{Path(app.instance_path) / 'studio.db'}"
    app.config.from_mapping(
        DATABASE_URL=default_url,
        MAX_CONTENT_LENGTH=64 * 1024,
        SESSION_COOKIE_SECURE=False,
        SQLITE_BUSY_TIMEOUT_MS=5000,
        STATIC_DIR=None,
    )
    app.config.from_mapping(_environment_config())
    if config is not None:
        app.config.from_mapping(config)
    if app.config["DATABASE_URL"] == default_url:
        os.makedirs(app.instance_path, exist_ok=True)
    init_db(app)
    app.extensions[THROTTLE_KEY] = LoginThrottle()
    register_commands(app)
    app.register_blueprint(api)
    init_openapi(app)
    if app.config["STATIC_DIR"]:
        _register_ui(app, app.config["STATIC_DIR"])
    app.after_request(_add_security_headers)
    register_error_handlers(app)
    return app
