"""Use cases for teacher accounts: register, check a password, the admin reset."""

import secrets
from datetime import UTC, datetime
from uuid import UUID, uuid4

from sqlalchemy import Connection, insert, select, update
from sqlalchemy.exc import IntegrityError
from werkzeug.security import check_password_hash, generate_password_hash

from studio.errors import ApiError
from studio.schemas import TeacherOut
from studio.session import end_teacher_sessions
from studio.tables import teacher

# Werkzeug's scrypt at its default cost; the tests lower it (conftest.py).
HASH_METHOD = "scrypt"
# Checked when the email is unknown, so both failures cost one hash check.
_UNKNOWN_EMAIL_HASH = generate_password_hash(secrets.token_urlsafe(16), method=HASH_METHOD)


def hash_password(password: str) -> str:
    """Hash a password. Call it outside a write transaction: scrypt is slow on purpose."""
    return generate_password_hash(password, method=HASH_METHOD)


def create_teacher(conn: Connection, email: str, password_hash: str) -> UUID:
    """Store a new teacher; answer `email_taken` if the email has an account."""
    teacher_id = uuid4()
    try:
        with conn.begin_nested():  # a failed insert must not abort the whole transaction
            conn.execute(
                insert(teacher).values(
                    id=teacher_id,
                    email=email,
                    password_hash=password_hash,
                    created_at=datetime.now(UTC),
                )
            )
    except IntegrityError:
        raise ApiError(
            409, "email_taken", "An account with this email already exists.", "email"
        ) from None
    return teacher_id


def _invalid_credentials() -> ApiError:
    return ApiError(401, "invalid_credentials", "Email or password is incorrect.")


def verify_password(conn: Connection, email: str, password: str) -> tuple[UUID, str]:
    """Return the teacher's id and the hash `password` matched; one error for every failure."""
    row = conn.execute(
        select(teacher.c.id, teacher.c.password_hash).where(teacher.c.email == email)
    ).first()
    stored = _UNKNOWN_EMAIL_HASH if row is None else row.password_hash
    if not check_password_hash(stored, password) or row is None:
        raise _invalid_credentials()
    teacher_id: UUID = row.id
    return teacher_id, stored


def confirm_password_hash(conn: Connection, teacher_id: UUID, checked: str) -> None:
    """Refuse a sign-in whose password was reset since `verify_password` checked it."""
    current = conn.execute(
        select(teacher.c.password_hash).where(teacher.c.id == teacher_id).with_for_update()
    ).scalar_one_or_none()
    if current != checked:
        raise _invalid_credentials()


def get_teacher(conn: Connection, teacher_id: UUID) -> TeacherOut:
    """Return the teacher a session carries."""
    row = conn.execute(
        select(teacher.c.id, teacher.c.email).where(teacher.c.id == teacher_id)
    ).one()
    return TeacherOut(id=row.id, email=row.email)


def reset_password(conn: Connection, email: str, password_hash: str) -> bool:
    """Replace a teacher's password and end their sessions; False if no such teacher."""
    teacher_id = conn.execute(
        select(teacher.c.id).where(teacher.c.email == email)
    ).scalar_one_or_none()
    if teacher_id is None:
        return False
    conn.execute(
        update(teacher).where(teacher.c.id == teacher_id).values(password_hash=password_hash)
    )
    end_teacher_sessions(conn, teacher_id)
    return True
