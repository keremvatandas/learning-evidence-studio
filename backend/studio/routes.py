"""HTTP handlers: parse, run one transaction, serialize."""

from flask import Blueprint, Response, current_app, g, jsonify, request
from flask.typing import ResponseReturnValue

from studio.db import transaction
from studio.error_handlers import API_PREFIX
from studio.errors import ApiError
from studio.session import Session, create_session, csrf_matches, delete_session, load_session

COOKIE_NAME = "studio_session"
_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

api = Blueprint("api", __name__, url_prefix=API_PREFIX)


@api.before_request
def _load_session() -> None:
    with transaction() as conn:
        g.studio_session = load_session(conn, request.cookies.get(COOKIE_NAME))
    if request.method not in _SAFE_METHODS and not csrf_matches(
        g.studio_session, request.headers.get("X-CSRF-Token")
    ):
        raise ApiError(403, "csrf_failed", "Missing or invalid CSRF token.")


def _current_session() -> Session | None:
    current: Session | None = g.studio_session
    return current


def _session_id() -> str:
    """Return the caller's session id; without one, nothing it asks for exists."""
    current = _current_session()
    if current is None:
        raise ApiError(404, "not_found", "Not found.")
    return current.id


@api.get("/health")
def health() -> dict[str, str]:
    """Report that the API is running."""
    return {"status": "ok"}


@api.get("/session")
def get_session() -> ResponseReturnValue:
    """Return the CSRF token, creating the session and its cookie on first visit."""
    current = _current_session()
    token = None
    with transaction() as conn:
        if current is None:
            token, current = create_session(conn)
    response = jsonify({"csrfToken": current.csrf_token, "assessment": None})
    if token is not None:
        response.set_cookie(
            COOKIE_NAME,
            token,
            path="/",
            httponly=True,
            samesite="Strict",
            secure=current_app.config["SESSION_COOKIE_SECURE"],
        )
    return response


@api.delete("/session")
def end_session() -> ResponseReturnValue:
    """Delete the session and everything it owns, and expire the cookie."""
    session_id = _session_id()
    with transaction() as conn:
        delete_session(conn, session_id)
    response = Response(status=204)
    response.delete_cookie(
        COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="Strict",
        secure=current_app.config["SESSION_COOKIE_SECURE"],
    )
    return response
