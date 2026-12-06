"""Use cases for creating and reading an assessment, plus shared loading helpers."""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import Connection, Row, delete, func, insert, select, update
from sqlalchemy.exc import IntegrityError

from studio.errors import ApiError
from studio.lifecycle import TRANSITIONS, Action, State, require
from studio.rules import AnswerStatus
from studio.schemas import (
    AnswerOut,
    AssessmentIn,
    AssessmentListOut,
    AssessmentOut,
    AssessmentSummary,
    GoalOut,
    QuestionOut,
    SetupIn,
)
from studio.tables import answer, assessment, goal, question, question_difficulty, review


def not_found() -> ApiError:
    """Return the error for anything missing or owned by another teacher."""
    return ApiError(404, "not_found", "Not found.")


def load_assessment(
    conn: Connection, teacher_id: UUID, assessment_id: UUID, action: Action, *, lock: bool = False
) -> Row[Any]:
    """Load the teacher's assessment if `action` is allowed; `lock` it for a write."""
    query = select(assessment).where(
        assessment.c.id == assessment_id, assessment.c.teacher_id == teacher_id
    )
    row = conn.execute(query.with_for_update() if lock else query).first()
    if row is None:
        raise not_found()
    require(row.state, action)
    return row


def check_revision(row: Row[Any], revision: int) -> None:
    """Raise `stale_revision` unless the client saw the stored revision."""
    if row.revision != revision:
        raise _stale()


def advance(conn: Connection, assessment_id: UUID, revision: int, action: Action) -> int:
    """Apply the transition for `action` only if `revision` is current; return the new one."""
    source, target = TRANSITIONS[action]
    result = conn.execute(
        update(assessment)
        .where(
            assessment.c.id == assessment_id,
            assessment.c.revision == revision,
            assessment.c.state == source,
        )
        .values(state=target, revision=assessment.c.revision + 1)
    )
    if result.rowcount == 0:
        raise _stale()
    return revision + 1


def _stale() -> ApiError:
    return ApiError(409, "stale_revision", "The assessment has changed; reload it.")


def goal_ids(conn: Connection, assessment_id: UUID) -> list[UUID]:
    """Return the assessment's goal ids in position order."""
    query = select(goal.c.id).where(goal.c.assessment_id == assessment_id)
    return list(conn.execute(query.order_by(goal.c.position)).scalars())


def list_questions(conn: Connection, assessment_id: UUID) -> list[QuestionOut]:
    """Return the assessment's approved questions in position order."""
    columns = [question.c[name] for name in QuestionOut.model_fields if name != "difficulty"]
    rows = conn.execute(
        select(*columns, question_difficulty.c.difficulty)
        .outerjoin(question_difficulty)
        .where(question.c.assessment_id == assessment_id)
        .order_by(question.c.position)
    ).mappings()
    return [QuestionOut.model_validate(dict(row)) for row in rows]


def list_answers(conn: Connection, assessment_id: UUID) -> list[AnswerOut]:
    """Return the stored answers in question order."""
    rows = conn.execute(
        select(answer)
        .join(question, question.c.id == answer.c.question_id)
        .where(question.c.assessment_id == assessment_id)
        .order_by(question.c.position)
    ).mappings()
    return [AnswerOut.model_validate(dict(row)) for row in rows]


def _stored(conn: Connection, teacher_id: UUID, assessment_id: UUID) -> AssessmentOut | None:
    """Return the teacher's stored assessment for a replayed create, in any state.

    None means the id is free; another teacher's id is `not_found`.
    """
    owner = conn.execute(
        select(assessment.c.teacher_id).where(assessment.c.id == assessment_id)
    ).scalar_one_or_none()
    if owner is None:
        return None
    if owner != teacher_id:
        raise not_found()
    return get_assessment(conn, teacher_id, assessment_id)


def create_assessment(
    conn: Connection, teacher_id: UUID, assessment_id: UUID, data: AssessmentIn
) -> tuple[AssessmentOut, bool]:
    """Create one of the teacher's assessments; a replay returns the stored one. True if created."""
    stored = _stored(conn, teacher_id, assessment_id)
    if stored is not None:
        return stored, False
    try:
        with conn.begin_nested():  # a failed insert must not abort the whole transaction
            conn.execute(
                insert(assessment).values(
                    id=assessment_id,
                    teacher_id=teacher_id,
                    title=data.title,
                    source_filename=data.source_filename,
                    source_text=data.source_text,
                    state=State.SETUP,
                    revision=1,
                    created_at=datetime.now(UTC),
                )
            )
    except IntegrityError:
        # A concurrent create committed first (possible where no write lock is held up
        # front, e.g. PostgreSQL): answer as if this request had arrived after it.
        stored = _stored(conn, teacher_id, assessment_id)
        if stored is None:
            raise
        return stored, False
    _insert_goals(conn, assessment_id, data)
    return get_assessment(conn, teacher_id, assessment_id), True


def _insert_goals(conn: Connection, assessment_id: UUID, data: AssessmentIn) -> None:
    conn.execute(
        insert(goal),
        [
            {"id": uuid4(), "assessment_id": assessment_id, "position": index, "text": item.text}
            for index, item in enumerate(data.goals, start=1)
        ],
    )


def get_assessment(conn: Connection, teacher_id: UUID, assessment_id: UUID) -> AssessmentOut:
    """Return the full assessment owned by the teacher."""
    row = load_assessment(conn, teacher_id, assessment_id, Action.READ)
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
        questions=list_questions(conn, assessment_id),
        answers=list_answers(conn, assessment_id),
    )


def edit_setup(
    conn: Connection, teacher_id: UUID, assessment_id: UUID, data: SetupIn
) -> AssessmentOut:
    """Replace the title, submission and goals while in setup; return the stored result.

    No question exists in setup, so the goals are replaced with new ids. Drafts made
    for the old revision stop applying because the revision changes.
    """
    row = load_assessment(conn, teacher_id, assessment_id, Action.EDIT, lock=True)
    # Compared in Python first: a revision too large for SQLite cannot be bound.
    check_revision(row, data.revision)
    result = conn.execute(
        update(assessment)
        .where(
            assessment.c.id == assessment_id,
            assessment.c.revision == data.revision,
            assessment.c.state == State.SETUP,
        )
        .values(
            title=data.title,
            source_filename=data.source_filename,
            source_text=data.source_text,
            revision=assessment.c.revision + 1,
        )
    )
    if result.rowcount == 0:
        raise _stale()
    conn.execute(delete(goal).where(goal.c.assessment_id == assessment_id))
    _insert_goals(conn, assessment_id, data)
    return get_assessment(conn, teacher_id, assessment_id)


def list_assessments(conn: Connection, teacher_id: UUID) -> AssessmentListOut:
    """Return the teacher's assessments, newest first, with what deleting each removes."""
    questions = (
        select(func.count())
        .select_from(question)
        .where(question.c.assessment_id == assessment.c.id)
        .scalar_subquery()
    )
    answers = (
        select(func.count())
        .select_from(answer.join(question, question.c.id == answer.c.question_id))
        .where(
            question.c.assessment_id == assessment.c.id,
            answer.c.status == AnswerStatus.ANSWERED,
        )
        .scalar_subquery()
    )
    decisions = (
        select(func.count())
        .select_from(review.join(goal, goal.c.id == review.c.goal_id))
        .where(goal.c.assessment_id == assessment.c.id)
        .scalar_subquery()
    )
    rows = conn.execute(
        select(
            assessment.c.id,
            assessment.c.title,
            assessment.c.state,
            assessment.c.revision,
            assessment.c.created_at,
            questions.label("question_count"),
            answers.label("answer_count"),
            decisions.label("decision_count"),
        )
        .where(assessment.c.teacher_id == teacher_id)
        .order_by(assessment.c.created_at.desc(), assessment.c.id)
    ).mappings()
    return AssessmentListOut(
        assessments=[AssessmentSummary.model_validate(dict(row)) for row in rows]
    )


def delete_assessment(conn: Connection, teacher_id: UUID, assessment_id: UUID) -> None:
    """Delete one of the teacher's assessments in any state; foreign keys cascade."""
    result = conn.execute(
        delete(assessment).where(
            assessment.c.id == assessment_id, assessment.c.teacher_id == teacher_id
        )
    )
    if result.rowcount == 0:
        raise not_found()
