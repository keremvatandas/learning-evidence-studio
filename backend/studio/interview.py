"""Use cases for the student's interview: answering and completing."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Connection, delete, insert, select

from studio.assessments import advance, check_revision, load_assessment, not_found
from studio.errors import ApiError
from studio.lifecycle import TRANSITIONS, Action
from studio.rules import AnswerStatus, validate_answer
from studio.schemas import AnswerIn, AnswerOut, CompletionIn, CompletionOut
from studio.tables import answer, question


def save_answer(
    conn: Connection, teacher_id: UUID, assessment_id: UUID, question_id: UUID, data: AnswerIn
) -> AnswerOut:
    """Store or replace the answer to one of the assessment's questions."""
    load_assessment(conn, teacher_id, assessment_id, Action.ANSWER, lock=True)
    owned = conn.execute(
        select(question.c.id).where(
            question.c.id == question_id, question.c.assessment_id == assessment_id
        )
    ).first()
    if owned is None:
        raise not_found()
    validate_answer(data.status, data.text)
    saved = AnswerOut(
        question_id=question_id,
        status=data.status,
        text=data.text,
        answered_at=datetime.now(UTC),
    )
    conn.execute(delete(answer).where(answer.c.question_id == question_id))
    conn.execute(insert(answer).values(saved.model_dump(by_alias=False)))
    return saved


def complete_interview(
    conn: Connection, teacher_id: UUID, assessment_id: UUID, data: CompletionIn
) -> CompletionOut:
    """End the interview; unanswered questions become skips only when confirmed."""
    row = load_assessment(conn, teacher_id, assessment_id, Action.COMPLETE, lock=True)
    # Compared in Python first: a revision too large for SQLite cannot be bound.
    check_revision(row, data.revision)
    revision = advance(conn, assessment_id, data.revision, Action.COMPLETE)
    unanswered = list(
        conn.execute(
            select(question.c.id)
            .outerjoin(answer, answer.c.question_id == question.c.id)
            .where(question.c.assessment_id == assessment_id, answer.c.question_id.is_(None))
        ).scalars()
    )
    if unanswered and not data.confirm_skipped:
        # Raising rolls the transition back, so the interview stays open.
        raise ApiError(
            409, "unanswered_questions", f"{len(unanswered)} question(s) have no answer yet."
        )
    if unanswered:
        now = datetime.now(UTC)
        conn.execute(
            insert(answer),
            [
                {"question_id": qid, "status": AnswerStatus.SKIPPED, "text": "", "answered_at": now}
                for qid in unanswered
            ],
        )
    return CompletionOut(state=TRANSITIONS[Action.COMPLETE][1], revision=revision)
