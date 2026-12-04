"""Flask application factory."""

from collections.abc import Mapping

from flask import Blueprint, Flask

from studio.errors import API_PREFIX, register_error_handlers

api = Blueprint("api", __name__, url_prefix=API_PREFIX)


@api.get("/health")
def health() -> dict[str, str]:
    """Report that the API is running."""
    return {"status": "ok"}


def create_app(config: Mapping[str, object] | None = None) -> Flask:
    """Create the application, optionally overriding its configuration."""
    app = Flask(__name__)
    if config is not None:
        app.config.from_mapping(config)
    app.register_blueprint(api)
    register_error_handlers(app)
    return app
