"""Anonymous device sessions: the cookie token is only ever stored as a hash."""

import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import Connection, delete, insert, select

from studio.errors import ApiError
from studio.tables import session as session_table


@dataclass(frozen=True)
class Session:
    """A loaded session; `id` is the hash of the cookie token."""

    id: str
    csrf_token: str


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_session(conn: Connection) -> tuple[str, Session]:
    """Create a session and return the raw cookie token with it."""
    token = secrets.token_urlsafe(32)
    created = Session(id=_hash(token), csrf_token=secrets.token_urlsafe(32))
    conn.execute(
        insert(session_table).values(
            id=created.id, csrf_token=created.csrf_token, created_at=datetime.now(UTC)
        )
    )
    return token, created


def load_session(conn: Connection, token: str | None) -> Session | None:
    """Return the session for a raw cookie token, or None."""
    if not token:
        return None
    row = conn.execute(
        select(session_table.c.id, session_table.c.csrf_token).where(
            session_table.c.id == _hash(token)
        )
    ).first()
    return None if row is None else Session(id=row.id, csrf_token=row.csrf_token)


def delete_session(conn: Connection, session_id: str) -> None:
    """Delete a session; foreign keys cascade to everything it owns.

    Raise `csrf_failed` if it was already gone: a late duplicate must not expire the
    cookie of the session that replaced it.
    """
    result = conn.execute(delete(session_table).where(session_table.c.id == session_id))
    if result.rowcount == 0:
        raise csrf_failed()


def csrf_failed() -> ApiError:
    """Return the error for a write without a live session and its CSRF token."""
    return ApiError(403, "csrf_failed", "Missing or invalid CSRF token.")


def lock_session(conn: Connection, session_id: str) -> None:
    """Lock the session row for a write; raise `csrf_failed` if it was deleted meanwhile."""
    query = select(session_table.c.id).where(session_table.c.id == session_id)
    if conn.execute(query.with_for_update()).first() is None:
        raise csrf_failed()


def csrf_matches(session: Session | None, header: str | None) -> bool:
    """Compare the request's CSRF header with the session's token in constant time."""
    if session is None or header is None:
        return False
    return hmac.compare_digest(session.csrf_token.encode(), header.encode())
