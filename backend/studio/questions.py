"""Use cases for drafting and approving the question set."""

from dataclasses import asdict, dataclass
from uuid import UUID, uuid4

from sqlalchemy import Connection, insert, select

from studio.assessments import (
    advance,
    check_revision,
    create_assessment,
    get_assessment,
    goal_ids,
    list_questions,
    load_assessment,
)
from studio.errors import ApiError
from studio.examples import example_drafts
from studio.lifecycle import TRANSITIONS, Action
from studio.rules import REQUIRED_FACTORS, Draft, line_count, validate_question_set
from studio.schemas import (
    AssessmentIn,
    AssessmentOut,
    DraftQuestion,
    DraftsOut,
    GoalIn,
    GoalOut,
    InterviewIn,
    InterviewOut,
)
from studio.tables import assessment_copy, goal, question, question_difficulty


@dataclass(frozen=True)
class DraftSource:
    title: str
    filename: str
    text: str
    goals: tuple[GoalOut, ...]


def load_draft_source(
    conn: Connection, teacher_id: UUID, assessment_id: UUID, revision: int
) -> DraftSource:
    """Read the source and goals of the current setup as one snapshot."""
    row = load_assessment(conn, teacher_id, assessment_id, Action.DRAFT)
    check_revision(row, revision)
    goals = conn.execute(
        select(goal.c.id, goal.c.position, goal.c.text)
        .where(goal.c.assessment_id == assessment_id)
        .order_by(goal.c.position)
    ).all()
    return DraftSource(
        row.title,
        row.source_filename,
        row.source_text,
        tuple(GoalOut(id=g.id, position=g.position, text=g.text) for g in goals),
    )


def draft_questions(source: DraftSource, *, ai_available: bool) -> DraftsOut:
    """Propose the example questions that still fit; with none, ask for manual ones."""
    drafts = example_drafts(
        source.title, source.filename, source.text, [(g.id, g.text) for g in source.goals]
    )
    return DraftsOut(
        mode="offline" if drafts else "manual",
        questions=[DraftQuestion.model_validate(d, from_attributes=True) for d in drafts],
        ai_available=ai_available,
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
    ids = [uuid4() for _ in drafts]
    conn.execute(
        insert(question),
        [
            {"id": question_id, "assessment_id": assessment_id, "position": position, **asdict(d)}
            for position, (question_id, d) in enumerate(zip(ids, drafts, strict=True), start=1)
        ],
    )
    levels = [
        {"question_id": question_id, "difficulty": item.difficulty}
        for question_id, item in zip(ids, data.questions, strict=True)
        if item.difficulty is not None
    ]
    if levels:
        conn.execute(insert(question_difficulty), levels)
    return InterviewOut(
        state=TRANSITIONS[Action.APPROVE][1],
        revision=revision,
        questions=list_questions(conn, assessment_id),
    )


def copy_for_student(
    conn: Connection, teacher_id: UUID, original_id: UUID, copy_id: UUID
) -> tuple[AssessmentOut, bool]:
    """Copy the assignment and eligible questions, with fresh IDs and no learner data."""
    load_assessment(conn, teacher_id, original_id, Action.READ, lock=True)
    original = get_assessment(conn, teacher_id, original_id)
    copied, created = create_assessment(
        conn,
        teacher_id,
        copy_id,
        AssessmentIn(
            title=original.title,
            source_filename=original.source_filename,
            source_text=original.source_text,
            goals=[GoalIn(text=item.text) for item in original.goals],
        ),
    )
    if not created:
        source_id = conn.execute(
            select(assessment_copy.c.source_id).where(assessment_copy.c.assessment_id == copy_id)
        ).scalar_one_or_none()
        if source_id != original_id:
            raise ApiError(409, "copy_id_in_use", "This copy ID belongs to another assessment.")
        return copied, False
    conn.execute(insert(assessment_copy).values(assessment_id=copy_id, source_id=original_id))
    if not set(REQUIRED_FACTORS).issubset(item.factor for item in original.questions):
        return copied, True
    goal_map = {old.id: new.id for old, new in zip(original.goals, copied.goals, strict=True)}
    drafts = [
        DraftQuestion(
            goal_id=goal_map[item.goal_id],
            factor=item.factor,
            difficulty=item.difficulty,
            prompt=item.prompt,
            line_start=item.line_start,
            line_end=item.line_end,
        )
        for item in original.questions
    ]
    approve_questions(
        conn, teacher_id, copied.id, InterviewIn(revision=copied.revision, questions=drafts)
    )
    return get_assessment(conn, teacher_id, copied.id), True
