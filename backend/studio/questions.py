"""Use cases for drafting and approving the question set."""

from dataclasses import asdict
from uuid import UUID, uuid4

from sqlalchemy import Connection, insert, select

from studio.assessments import advance, check_revision, goal_ids, list_questions, load_assessment
from studio.examples import example_drafts, matches_example
from studio.lifecycle import TRANSITIONS, Action
from studio.rules import Draft, line_count, validate_question_set
from studio.schemas import DraftQuestion, DraftsIn, DraftsOut, InterviewIn, InterviewOut
from studio.tables import goal, question


def draft_questions(
    conn: Connection, teacher_id: UUID, assessment_id: UUID, data: DraftsIn
) -> DraftsOut:
    """Propose the example questions for the example package; otherwise ask for manual ones."""
    row = load_assessment(conn, teacher_id, assessment_id, Action.DRAFT)
    check_revision(row, data.revision)
    goals = conn.execute(
        select(goal.c.id, goal.c.text)
        .where(goal.c.assessment_id == assessment_id)
        .order_by(goal.c.position)
    ).all()
    texts = [g.text for g in goals]
    if not matches_example(row.title, row.source_filename, row.source_text, texts):
        return DraftsOut(mode="manual", questions=[])
    drafts = example_drafts([g.id for g in goals])
    return DraftsOut(
        mode="offline",
        questions=[DraftQuestion.model_validate(d, from_attributes=True) for d in drafts],
    )


def approve_questions(
    conn: Connection, teacher_id: UUID, assessment_id: UUID, data: InterviewIn
) -> InterviewOut:
    """Store the approved question set and start the interview, atomically."""
    row = load_assessment(conn, teacher_id, assessment_id, Action.APPROVE, lock=True)
    # Drafts for an older revision may cite goals a setup edit has replaced: report the
    # stale revision, not their goal ids.
    check_revision(row, data.revision)
    drafts = [
        Draft(q.goal_id, q.factor, q.prompt, q.line_start, q.line_end) for q in data.questions
    ]
    validate_question_set(drafts, goal_ids(conn, assessment_id), line_count(row.source_text))
    revision = advance(conn, assessment_id, data.revision, Action.APPROVE)
    conn.execute(
        insert(question),
        [
            {"id": uuid4(), "assessment_id": assessment_id, "position": position, **asdict(d)}
            for position, d in enumerate(drafts, start=1)
        ],
    )
    return InterviewOut(
        state=TRANSITIONS[Action.APPROVE][1],
        revision=revision,
        questions=list_questions(conn, assessment_id),
    )
