"""Pure domain rules: no Flask and no database imports."""

from enum import StrEnum


class Factor(StrEnum):
    """The kind of evidence a question asks for."""

    KNOWLEDGE = "knowledge"
    APPLICATION = "application"
    SELF_EVALUATION = "self_evaluation"


class AnswerStatus(StrEnum):
    """Whether the student answered or skipped a question."""

    ANSWERED = "answered"
    SKIPPED = "skipped"
