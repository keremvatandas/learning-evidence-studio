"""Pure domain rules: no Flask and no database imports."""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID

from studio.errors import ApiError


class Factor(StrEnum):
    """The kind of evidence a question asks for."""

    KNOWLEDGE = "knowledge"
    APPLICATION = "application"
    PROCESS_CONTINUITY = "process_continuity"
    SELF_EVALUATION = "self_evaluation"
    SITUATED_UNDERSTANDING = "situated_understanding"


class Difficulty(StrEnum):
    """The thinking a question asks for relative to the learning goal."""

    BASIC = "basic"
    INTERMEDIATE = "intermediate"
    ADVANCED = "advanced"


REQUIRED_FACTORS = (Factor.KNOWLEDGE, Factor.APPLICATION, Factor.SELF_EVALUATION)


class AnswerStatus(StrEnum):
    """Whether the student answered or skipped a question."""

    ANSWERED = "answered"
    SKIPPED = "skipped"


class Decision(StrEnum):
    """The teacher's decision on a goal; pending means no decision is recorded."""

    SUFFICIENT = "sufficient"
    FOLLOW_UP = "follow_up"
    PENDING = "pending"


@dataclass(frozen=True)
class Draft:
    """A proposed question before it is approved."""

    goal_id: UUID
    factor: str
    prompt: str
    line_start: int
    line_end: int


def _invalid(field: str, message: str) -> ApiError:
    return ApiError(422, "validation_error", message, field)


def normalize_newlines(text: str) -> str:
    """Turn CRLF and CR line endings into LF."""
    return text.replace("\r\n", "\n").replace("\r", "\n")


def line_count(source_text: str) -> int:
    """Count source lines the way an editor shows them (a final newline adds none)."""
    text = normalize_newlines(source_text)
    return len(text.split("\n")) - (1 if text.endswith("\n") else 0)


def validate_question_set(
    drafts: Sequence[Draft], goal_ids: Sequence[UUID], source_lines: int
) -> None:
    """Check 3-5 questions on known goals and factors, valid lines, and every goal covered."""
    if not 3 <= len(drafts) <= 5:
        raise _invalid("questions", "Approve between 3 and 5 questions.")
    for index, draft in enumerate(drafts):
        path = f"questions.{index}"
        if draft.goal_id not in goal_ids:
            raise _invalid(f"{path}.goalId", "The goal does not belong to this assessment.")
        if draft.factor not in Factor:
            raise _invalid(f"{path}.factor", "Unknown factor.")
        if draft.line_start < 1:
            raise _invalid(f"{path}.lineStart", "Lines start at 1.")
        if draft.line_end < draft.line_start:
            raise _invalid(f"{path}.lineEnd", "The range must not end before it starts.")
        if draft.line_end > source_lines:
            raise _invalid(f"{path}.lineEnd", "The range goes beyond the source.")
    if set(goal_ids) - {draft.goal_id for draft in drafts}:
        raise _invalid("questions", "Every goal needs at least one question.")
    factors = {draft.factor for draft in drafts}
    missing = [
        factor.replace("_", "-").capitalize()
        for factor in REQUIRED_FACTORS
        if factor not in factors
    ]
    if missing:
        raise _invalid("questions", f"Add questions for these factors: {', '.join(missing)}.")


def validate_answer(status: AnswerStatus, text: str) -> None:
    """An answer needs non-blank text; a skip carries none."""
    if status is AnswerStatus.ANSWERED and not text.strip():
        raise _invalid("text", "An answer must not be blank.")
    if status is AnswerStatus.SKIPPED and text:
        raise _invalid("text", "A skipped question carries no text.")


def validate_decision(
    decision: Decision,
    note: str,
    cited_question_ids: Sequence[UUID],
    goal_answers: Mapping[UUID, AnswerStatus],
) -> None:
    """Check a decision against the answers to the goal's own questions."""
    if decision not in (Decision.SUFFICIENT, Decision.FOLLOW_UP):
        raise _invalid("decision", "Decide sufficient or follow_up.")
    field = "citedQuestionIds"
    if len(set(cited_question_ids)) != len(cited_question_ids):
        raise _invalid(field, "Cite each question at most once.")
    if any(qid not in goal_answers for qid in cited_question_ids):
        raise _invalid(field, "Cite only questions of this goal.")
    if decision is Decision.SUFFICIENT:
        if not any(goal_answers[qid] is AnswerStatus.ANSWERED for qid in cited_question_ids):
            raise _invalid(field, "A sufficient decision must cite an answered question.")
    elif not cited_question_ids:
        raise _invalid(field, "A follow-up decision must cite a question.")
    elif not note.strip():
        raise _invalid("note", "A follow-up decision needs a note.")


@dataclass(frozen=True)
class Coverage:
    """Which factor a question covers and what became of it."""

    question_id: UUID
    factor: Factor
    status: AnswerStatus


def factor_coverage(items: Iterable[Coverage]) -> list[Coverage]:
    """Order a goal's coverage by factor (knowledge first), keeping question order within one."""
    order = list(Factor)
    return sorted(items, key=lambda item: order.index(item.factor))
