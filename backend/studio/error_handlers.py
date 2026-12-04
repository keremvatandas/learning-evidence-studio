"""JSON error responses for the API."""

import json
import sqlite3

from flask import Flask, Response, current_app, jsonify, request
from flask.typing import ResponseReturnValue
from sqlalchemy.exc import OperationalError
from werkzeug.exceptions import HTTPException

from studio.errors import ApiError

API_PREFIX = "/api"


def register_error_handlers(app: Flask) -> None:
    """Render errors as `{"code", "message", "field"?}` JSON bodies."""
    app.register_error_handler(ApiError, _handle_api_error)
    app.register_error_handler(HTTPException, _handle_http_exception)
    app.register_error_handler(OperationalError, _handle_operational_error)
    app.register_error_handler(Exception, _handle_unexpected_error)


def _error_body(code: str, message: str, field: str | None = None) -> dict[str, str]:
    body = {"code": code, "message": message}
    if field is not None:
        body["field"] = field
    return body


def _handle_api_error(error: ApiError) -> tuple[Response, int]:
    return jsonify(_error_body(error.code, error.message, error.field)), error.status


def _handle_http_exception(error: HTTPException) -> ResponseReturnValue:
    if not (request.path == API_PREFIX or request.path.startswith(f"{API_PREFIX}/")):
        return error
    # Reuse Werkzeug's response so headers such as `Allow` on a 405 are kept.
    response = error.get_response()
    code = error.name.lower().replace(" ", "_")  # "Not Found" -> "not_found"
    response.data = json.dumps(_error_body(code, error.description or error.name))
    response.content_type = "application/json"
    return response


def _handle_operational_error(error: OperationalError) -> tuple[Response, int]:
    cause = error.orig
    # The primary code is the low byte; SQLITE_BUSY also covers BUSY_SNAPSHOT etc.
    if isinstance(cause, sqlite3.OperationalError) and cause.sqlite_errorcode & 0xFF in (
        sqlite3.SQLITE_BUSY,
        sqlite3.SQLITE_LOCKED,
    ):
        return jsonify(_error_body("busy", "The database is busy; try again.")), 503
    return _handle_unexpected_error(error)


def _handle_unexpected_error(error: Exception) -> tuple[Response, int]:
    current_app.logger.exception("Unhandled exception", exc_info=error)
    return jsonify(_error_body("internal_error", "An unexpected error occurred.")), 500
