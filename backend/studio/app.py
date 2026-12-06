"""Flask application factory."""

import os
from collections.abc import Mapping
from pathlib import Path

from flask import Flask, Response, send_from_directory
from sqlalchemy.engine import make_url

from studio.ai_questions import GENERATOR_KEY, GenerationLimit, QuestionGenerator, default_model
from studio.ai_settings import SETTINGS_KEY, TeacherAISettings
from studio.cli import register_commands
from studio.db import init_db
from studio.error_handlers import register_error_handlers
from studio.openapi import init_app as init_openapi
from studio.routes import api
from studio.schemas import AISettingsOut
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
    for key in ("SESSION_COOKIE_SECURE", "TEACHER_REGISTRATION_OPEN"):
        value = os.environ.get(f"STUDIO_{key}", "false").lower()
        if value not in ("true", "false"):
            raise ValueError(f"STUDIO_{key} must be 'true' or 'false'.")
        config[key] = value == "true"
    for key in (
        "AI_PROVIDER",
        "AI_API_KEY",
        "AI_BASE_URL",
        "AI_MODEL",
        "AI_SETTINGS_ENCRYPTION_KEY",
    ):
        if value := os.environ.get(f"STUDIO_{key}", "").strip():
            config[key] = value
    return config


def _register_ui(app: Flask, static_dir: str) -> None:
    """Serve the built UI: `index.html` at the UI's addresses, hashed files under `/assets/`.

    The addresses are the routes of `frontend/src/router.tsx`.
    """

    @app.get("/")
    @app.get("/login")
    @app.get("/student")
    @app.get("/teacher/settings")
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
        AI_API_KEY=None,
        AI_BASE_URL=None,
        AI_MODEL=None,
        AI_PROVIDER="openai",
        AI_SETTINGS_ENCRYPTION_KEY=None,
        DATABASE_URL=default_url,
        MAX_CONTENT_LENGTH=64 * 1024,
        SESSION_COOKIE_SECURE=False,
        SQLITE_BUSY_TIMEOUT_MS=5000,
        STATIC_DIR=None,
    )
    app.config.from_mapping(_environment_config())
    if config is not None:
        app.config.from_mapping(config)
    limit = GenerationLimit()
    provider = app.config["AI_PROVIDER"]
    fallback_model = default_model(provider)
    model = app.config["AI_MODEL"]
    api_key = app.config["AI_API_KEY"]
    if api_key:
        app.extensions[GENERATOR_KEY] = QuestionGenerator(
            provider,
            api_key,
            base_url=app.config["AI_BASE_URL"],
            model=model,
            limit=limit,
        )
    database = make_url(app.config["DATABASE_URL"])
    db_file = database.database if database.get_backend_name() == "sqlite" else None
    key_path = (
        Path(f"{db_file}.ai-key")
        if db_file and db_file != ":memory:"
        else Path(app.instance_path) / ".studio-ai-key"
    )
    app.extensions[SETTINGS_KEY] = TeacherAISettings(
        key_path,
        limit,
        AISettingsOut(
            provider=provider,
            model=model or fallback_model,
            source="server" if api_key else "disabled",
        ),
        app.config["AI_SETTINGS_ENCRYPTION_KEY"],
    )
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
