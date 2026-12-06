"""Use cases for the teacher's report and per-goal reviews."""

from collections import defaultdict
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Connection, delete, insert, select

from studio.assessments import load_assessment, not_found
from studio.lifecycle import Action
from studio.rules import AnswerStatus, Coverage, Decision, factor_coverage, validate_decision
from studio.schemas import (
    CoverageOut,
    ReportAnswer,
    ReportAssessment,
    ReportGoal,
    ReportOut,
    ReportQuestion,
    ReportReview,
    ReviewIn,
    ReviewOut,
)
from studio.tables import answer, goal, question, question_difficulty, review, review_citation

PENDING = ReportReview(decision=Decision.PENDING, note="", cited_question_ids=[], decided_at=None)


def _reviews(conn: Connection, assessment_id: UUID) -> dict[UUID, ReportReview]:
    """Return the recorded reviews by goal id, citations in question order.

    Each decision and its citations come from one statement, so they always belong together.
    """
    rows = conn.execute(
        select(
            review.c.goal_id,
            review.c.decision,
            review.c.note,
            review.c.decided_at,
            review_citation.c.question_id,
        )
        .select_from(
            review.join(goal, goal.c.id == review.c.goal_id)
            .outerjoin(review_citation, review_citation.c.goal_id == review.c.goal_id)
            .outerjoin(question, question.c.id == review_citation.c.question_id)
        )
        .where(goal.c.assessment_id == assessment_id)
        .order_by(question.c.position)
    )
    reviews: dict[UUID, ReportReview] = {}
    for row in rows:
        found = reviews.setdefault(
            row.goal_id,
            ReportReview(
                decision=row.decision,
                note=row.note,
                cited_question_ids=[],
                decided_at=row.decided_at,
            ),
        )
        if row.question_id is not None:
            found.cited_question_ids.append(row.question_id)
    return reviews


def get_report(conn: Connection, teacher_id: UUID, assessment_id: UUID) -> ReportOut:
    """Return every goal with its questions, the original answers, coverage and review."""
    row = load_assessment(conn, teacher_id, assessment_id, Action.REPORT)
    questions: defaultdict[UUID, list[ReportQuestion]] = defaultdict(list)
    coverage: defaultdict[UUID, list[Coverage]] = defaultdict(list)
    for q in conn.execute(
        select(
            question,
            question_difficulty.c.difficulty,
            answer.c.status,
            answer.c.text,
            answer.c.answered_at,
        )
        .outerjoin(question_difficulty)
        .outerjoin(answer, answer.c.question_id == question.c.id)
        .where(question.c.assessment_id == assessment_id)
        .order_by(question.c.position)
    ):
        # Completion recorded a skip for every unanswered question, so a missing one fails loudly.
        status = AnswerStatus(q.status)
        questions[q.goal_id].append(
            ReportQuestion(
                id=q.id,
                position=q.position,
                factor=q.factor,
                prompt=q.prompt,
                line_start=q.line_start,
                line_end=q.line_end,
                difficulty=q.difficulty,
                answer=ReportAnswer(status=status, text=q.text, answered_at=q.answered_at),
            )
        )
        coverage[q.goal_id].append(Coverage(q.id, q.factor, status))
    reviews = _reviews(conn, assessment_id)
    goals = conn.execute(
        select(goal).where(goal.c.assessment_id == assessment_id).order_by(goal.c.position)
    )
    return ReportOut(
        assessment=ReportAssessment.model_validate(row, from_attributes=True),
        goals=[
            ReportGoal(
                id=g.id,
                position=g.position,
                text=g.text,
                coverage=[
                    CoverageOut(question_id=c.question_id, factor=c.factor, status=c.status)
                    for c in factor_coverage(coverage[g.id])
                ],
                questions=questions[g.id],
                review=reviews.get(g.id, PENDING),
            )
            for g in goals
        ],
    )


def save_review(
    conn: Connection, teacher_id: UUID, assessment_id: UUID, goal_id: UUID, data: ReviewIn
) -> ReviewOut:
    """Replace a goal's decision and citations in one step; a rejection changes nothing."""
    load_assessment(conn, teacher_id, assessment_id, Action.REVIEW, lock=True)
    owned = conn.execute(
        select(goal.c.id).where(goal.c.id == goal_id, goal.c.assessment_id == assessment_id)
    ).first()
    if owned is None:
        raise not_found()
    goal_answers = {
        row.id: AnswerStatus(row.status)
        for row in conn.execute(
            select(question.c.id, answer.c.status)
            .join(answer, answer.c.question_id == question.c.id)
            .where(question.c.goal_id == goal_id)
        )
    }
    validate_decision(data.decision, data.note, data.cited_question_ids, goal_answers)
    conn.execute(delete(review_citation).where(review_citation.c.goal_id == goal_id))
    conn.execute(delete(review).where(review.c.goal_id == goal_id))
    conn.execute(
        insert(review).values(
            goal_id=goal_id, decision=data.decision, note=data.note, decided_at=datetime.now(UTC)
        )
    )
    if data.cited_question_ids:
        conn.execute(
            insert(review_citation),
            [{"goal_id": goal_id, "question_id": qid} for qid in data.cited_question_ids],
        )
    saved = _reviews(conn, assessment_id)[goal_id]
    return ReviewOut(goal_id=goal_id, **saved.model_dump(by_alias=False))
