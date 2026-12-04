"""Flask application factory."""

import os
from collections.abc import Mapping
from pathlib import Path

from flask import Flask

from studio.db import init_db
from studio.error_handlers import register_error_handlers
from studio.routes import api


def create_app(config: Mapping[str, object] | None = None) -> Flask:
    """Create the application, optionally overriding its configuration."""
    app = Flask(__name__)
    default_url = f"sqlite:///{Path(app.instance_path) / 'studio.db'}"
    app.config.from_mapping(
        DATABASE_URL=os.environ.get("STUDIO_DATABASE_URL") or default_url,
        MAX_CONTENT_LENGTH=64 * 1024,
        SESSION_COOKIE_SECURE=False,
        SQLITE_BUSY_TIMEOUT_MS=5000,
    )
    if config is not None:
        app.config.from_mapping(config)
    if app.config["DATABASE_URL"] == default_url:
        os.makedirs(app.instance_path, exist_ok=True)
    init_db(app)
    app.register_blueprint(api)
    register_error_handlers(app)
    return app
