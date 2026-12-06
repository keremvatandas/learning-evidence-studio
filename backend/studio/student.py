"""One-time student sign-in for an approved assessment."""

import hashlib
import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import Connection, delete, insert, select, update

from studio.assessments import get_assessment, load_assessment
from studio.errors import ApiError
from studio.lifecycle import Action, State
from studio.schemas import AssessmentOut, StudentCodeOut
from studio.tables import answer, assessment, question, student_access, student_session


def _code_hash(code: str) -> str:
    return hashlib.sha256(code.encode("ascii")).hexdigest()


def _revoke_access(conn: Connection, assessment_id: UUID) -> None:
    # The foreign key also removes the previous student's session binding.
    conn.execute(delete(student_access).where(student_access.c.assessment_id == assessment_id))


def start_supervised(conn: Connection, teacher_id: UUID, assessment_id: UUID) -> AssessmentOut:
    """Move the interview to the teacher's device and return the latest saved answers."""
    load_assessment(conn, teacher_id, assessment_id, Action.ANSWER, lock=True)
    _revoke_access(conn, assessment_id)
    return get_assessment(conn, teacher_id, assessment_id)


def require_supervised_write(
    conn: Connection, teacher_id: UUID, assessment_id: UUID, action: Action
) -> None:
    load_assessment(conn, teacher_id, assessment_id, action, lock=True)
    session_id = conn.execute(
        select(student_session.c.session_id).where(student_session.c.assessment_id == assessment_id)
    ).scalar_one_or_none()
    if session_id is not None:
        raise ApiError(
            409,
            "student_session_active",
            "A student session is using this interview. Continue on this device to switch.",
        )


def issue_code(conn: Connection, teacher_id: UUID, assessment_id: UUID) -> StudentCodeOut:
    load_assessment(conn, teacher_id, assessment_id, Action.ANSWER, lock=True)
    if _has_answers(conn, assessment_id):
        raise ApiError(
            409,
            "student_answers_exist",
            "This interview already has answers. Create a fresh interview for another student.",
        )
    code = secrets.token_urlsafe(16)
    expires_at = datetime.now(UTC) + timedelta(hours=1)
    _revoke_access(conn, assessment_id)
    conn.execute(
        insert(student_access).values(
            assessment_id=assessment_id,
            code_hash=_code_hash(code),
            expires_at=expires_at,
        )
    )
    return StudentCodeOut(code=code, expires_at=expires_at)


def _has_answers(conn: Connection, assessment_id: UUID) -> bool:
    return (
        conn.execute(
            select(answer.c.question_id)
            .join(question)
            .where(question.c.assessment_id == assessment_id)
            .limit(1)
        ).first()
        is not None
    )


def claim_code(conn: Connection, code: str) -> UUID:
    digest = _code_hash(code)
    lookup = (
        select(assessment.c.id, assessment.c.state)
        .join(student_access)
        .where(
            student_access.c.code_hash == digest,
            student_access.c.expires_at > datetime.now(UTC),
        )
        .with_for_update(of=assessment)
    )
    row = conn.execute(lookup).first()
    if row is not None and row.state == State.INTERVIEW and not _has_answers(conn, row.id):
        consumed = conn.execute(
            update(student_access)
            .where(
                student_access.c.assessment_id == row.id,
                student_access.c.code_hash == digest,
            )
            .values(code_hash=None)
        )
        if consumed.rowcount == 1:
            assessment_id: UUID = row.id
            return assessment_id
    raise ApiError(
        401, "invalid_student_code", "This sign-in code is invalid, expired or already used."
    )


def assessment_owner(
    conn: Connection, assessment_id: UUID, session_id: str, *, lock: bool = False
) -> UUID:
    """Resolve the owner of the assessment named by a verified student session."""
    if lock:
        # Re-read the binding after taking the lock shared with code issuance and handoff.
        conn.execute(
            select(assessment.c.id).where(assessment.c.id == assessment_id).with_for_update()
        ).first()
    owner: UUID | None = conn.execute(
        select(assessment.c.teacher_id)
        .join(student_session, student_session.c.assessment_id == assessment.c.id)
        .where(assessment.c.id == assessment_id, student_session.c.session_id == session_id)
    ).scalar_one_or_none()
    if owner is None:
        raise ApiError(401, "not_signed_in", "Sign in to continue.")
    return owner
