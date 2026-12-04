"""Pure domain rules: no Flask and no database imports."""

from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID

from studio.errors import ApiError


class Factor(StrEnum):
    """The kind of evidence a question asks for."""

    KNOWLEDGE = "knowledge"
    APPLICATION = "application"
    SELF_EVALUATION = "self_evaluation"


class AnswerStatus(StrEnum):
    """Whether the student answered or skipped a question."""

    ANSWERED = "answered"
    SKIPPED = "skipped"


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


def validate_answer(status: AnswerStatus, text: str) -> None:
    """An answer needs non-blank text; a skip carries none."""
    if status is AnswerStatus.ANSWERED and not text.strip():
        raise _invalid("text", "An answer must not be blank.")
    if status is AnswerStatus.SKIPPED and text:
        raise _invalid("text", "A skipped question carries no text.")
