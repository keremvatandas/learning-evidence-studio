"""Device sessions, anonymous or signed in: the cookie token is only stored as a hash."""

import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import Connection, delete, insert, or_, select

from studio.errors import ApiError
from studio.tables import session as session_table
from studio.tables import student_session


@dataclass(frozen=True)
class Session:
    """A loaded session; `id` is the hash of the cookie token, `teacher_id` None until sign-in."""

    id: str
    csrf_token: str
    teacher_id: UUID | None
    student_assessment_id: UUID | None = None


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_session(
    conn: Connection, teacher_id: UUID | None = None, *, student_assessment_id: UUID | None = None
) -> tuple[str, Session]:
    """Create a session and return the raw cookie token with it."""
    token = secrets.token_urlsafe(32)
    created = Session(_hash(token), secrets.token_urlsafe(32), teacher_id, student_assessment_id)
    conn.execute(
        insert(session_table).values(
            id=created.id,
            csrf_token=created.csrf_token,
            teacher_id=teacher_id,
            created_at=datetime.now(UTC),
        )
    )
    if student_assessment_id is not None:
        conn.execute(
            insert(student_session).values(
                session_id=created.id,
                assessment_id=student_assessment_id,
            )
        )
    return token, created


def load_session(conn: Connection, token: str | None, *, lock: bool = False) -> Session | None:
    """Return the session for a raw cookie token, or None."""
    if not token:
        return None
    now = datetime.now(UTC)
    query = (
        select(
            session_table.c.id,
            session_table.c.csrf_token,
            session_table.c.teacher_id,
            student_session.c.assessment_id,
        )
        .outerjoin(student_session)
        .where(
            session_table.c.id == _hash(token),
            session_table.c.created_at > now - timedelta(hours=8),
            or_(
                session_table.c.teacher_id.is_not(None),
                student_session.c.assessment_id.is_not(None),
                session_table.c.created_at > now - timedelta(minutes=30),
            ),
        )
    )
    row = conn.execute(query.with_for_update(of=session_table) if lock else query).first()
    if row is None:
        return None
    return Session(row.id, row.csrf_token, row.teacher_id, row.assessment_id)


def replace_session(conn: Connection, session_id: str, teacher_id: UUID) -> tuple[str, Session]:
    """Sign in: swap the caller's session for a new one that carries `teacher_id`.

    New tokens on sign-in mean a token obtained before it (one planted by someone else,
    say) never carries the teacher. Raise `csrf_failed` if the old session is already
    gone, like a late duplicate of the same sign-in.
    """
    delete_session(conn, session_id)
    return create_session(conn, teacher_id)


def end_teacher_sessions(conn: Connection, teacher_id: UUID) -> None:
    """Sign a teacher out everywhere (after an admin password reset)."""
    conn.execute(delete(session_table).where(session_table.c.teacher_id == teacher_id))


def delete_session(conn: Connection, session_id: str) -> None:
    """Delete a session (sign-out); signing out keeps the teacher's assessments.

    Raise `csrf_failed` if it was already gone: a late duplicate must not expire the
    cookie of the session that replaced it.
    """
    result = conn.execute(delete(session_table).where(session_table.c.id == session_id))
    if result.rowcount == 0:
        raise csrf_failed()


def csrf_failed() -> ApiError:
    """Return the error for a write without a live session and its CSRF token."""
    return ApiError(403, "csrf_failed", "Missing or invalid CSRF token.")


def csrf_matches(session: Session | None, header: str | None) -> bool:
    """Compare the request's CSRF header with the session's token in constant time."""
    if session is None or header is None:
        return False
    return hmac.compare_digest(session.csrf_token.encode(), header.encode())
