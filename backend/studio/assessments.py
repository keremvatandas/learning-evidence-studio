"""Use cases for creating and reading an assessment, plus shared loading helpers."""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import Connection, Row, insert, or_, select
from sqlalchemy.exc import IntegrityError

from studio.errors import ApiError
from studio.lifecycle import Action, State, require
from studio.schemas import AssessmentIn, AssessmentOut, AssessmentRef, GoalOut
from studio.tables import assessment, goal


def not_found() -> ApiError:
    """Return the error for anything missing or owned by another session."""
    return ApiError(404, "not_found", "Not found.")


def load_assessment(
    conn: Connection, session_id: str, assessment_id: UUID, action: Action, *, lock: bool = False
) -> Row[Any]:
    """Load the session's assessment if `action` is allowed; `lock` it for a write."""
    query = select(assessment).where(
        assessment.c.id == assessment_id, assessment.c.session_id == session_id
    )
    row = conn.execute(query.with_for_update() if lock else query).first()
    if row is None:
        raise not_found()
    require(row.state, action)
    return row


def session_assessment(conn: Connection, session_id: str) -> AssessmentRef | None:
    """Return the id, state and revision of the session's assessment, if any."""
    row = conn.execute(
        select(assessment.c.id, assessment.c.state, assessment.c.revision).where(
            assessment.c.session_id == session_id
        )
    ).first()
    return None if row is None else AssessmentRef(id=row.id, state=row.state, revision=row.revision)


def create_assessment(
    conn: Connection, session_id: str, assessment_id: UUID, data: AssessmentIn
) -> tuple[AssessmentOut, bool]:
    """Create the session's assessment; a replay returns the stored one. True if created."""
    existing = conn.execute(
        select(assessment.c.id, assessment.c.session_id).where(
            or_(assessment.c.id == assessment_id, assessment.c.session_id == session_id)
        )
    ).all()
    mine = next((row for row in existing if row.session_id == session_id), None)
    if mine is not None and mine.id == assessment_id:  # idempotent replay
        load_assessment(conn, session_id, assessment_id, Action.CREATE)
        return get_assessment(conn, session_id, assessment_id), False
    if any(row.id == assessment_id for row in existing):  # another session's id
        raise not_found()
    if mine is not None:
        raise ApiError(409, "assessment_exists", "This session already has an assessment.")
    try:
        conn.execute(
            insert(assessment).values(
                id=assessment_id,
                session_id=session_id,
                title=data.title,
                source_filename=data.source_filename,
                source_text=data.source_text,
                state=State.SETUP,
                revision=1,
                created_at=datetime.now(UTC),
            )
        )
    except IntegrityError:  # a concurrent create won the race
        raise ApiError(
            409, "assessment_exists", "This session already has an assessment."
        ) from None
    conn.execute(
        insert(goal),
        [
            {"id": uuid4(), "assessment_id": assessment_id, "position": index, "text": item.text}
            for index, item in enumerate(data.goals, start=1)
        ],
    )
    return get_assessment(conn, session_id, assessment_id), True


def get_assessment(conn: Connection, session_id: str, assessment_id: UUID) -> AssessmentOut:
    """Return the full assessment owned by the session."""
    row = load_assessment(conn, session_id, assessment_id, Action.READ)
    goals = conn.execute(
        select(goal.c.id, goal.c.position, goal.c.text)
        .where(goal.c.assessment_id == assessment_id)
        .order_by(goal.c.position)
    ).all()
    return AssessmentOut(
        id=row.id,
        title=row.title,
        source_filename=row.source_filename,
        source_text=row.source_text,
        state=row.state,
        revision=row.revision,
        created_at=row.created_at,
        goals=[GoalOut(id=g.id, position=g.position, text=g.text) for g in goals],
        questions=[],
        answers=[],
    )
