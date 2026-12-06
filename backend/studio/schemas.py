"""Request and response models: camelCase JSON, snake_case Python, field limits."""

import re
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
)
from pydantic.alias_generators import to_camel
from pydantic_core import ErrorDetails

from studio.errors import ApiError
from studio.lifecycle import State
from studio.rules import AnswerStatus, Decision, Difficulty, Factor

MAX_SOURCE_BYTES = 32 * 1024


def _not_blank(value: str) -> str:
    if not value.strip():
        raise ValueError("Enter some text, not only spaces.")
    return value


def _fits_source_limit(value: str) -> str:
    if len(value.encode()) > MAX_SOURCE_BYTES:
        raise ValueError("Keep the source text within 32 KiB.")
    return value


# The descriptions state for the OpenAPI document what JSON Schema cannot express.
_NOT_BLANK = Field(description="Not only whitespace.")
Title = Annotated[
    str, StringConstraints(min_length=1, max_length=120), AfterValidator(_not_blank), _NOT_BLANK
]
Filename = Annotated[
    str, StringConstraints(min_length=1, max_length=120), AfterValidator(_not_blank), _NOT_BLANK
]
GoalText = Annotated[
    str, StringConstraints(min_length=1, max_length=250), AfterValidator(_not_blank), _NOT_BLANK
]
Prompt = Annotated[
    str, StringConstraints(min_length=1, max_length=500), AfterValidator(_not_blank), _NOT_BLANK
]
LineNumber = Annotated[int, Field(ge=1)]
QuestionDifficulty = Annotated[
    Difficulty | None,
    Field(
        exclude_if=lambda value: value is None,
        description="Suggested or teacher-assigned difficulty for this question.",
    ),
]
SourceText = Annotated[
    str,
    Field(
        min_length=1,
        description="Not only whitespace; at most 32 KiB (32,768 bytes) encoded as UTF-8.",
    ),
    AfterValidator(_fits_source_limit),
    AfterValidator(_not_blank),
]

_EMAIL_SHAPE = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")


def _email(value: str) -> str:
    """Compare emails without case or surrounding spaces; check only the rough shape."""
    normalized = value.strip().lower()
    if not _EMAIL_SHAPE.fullmatch(normalized):
        raise ValueError("Enter an email address such as name@school.org.")
    return normalized


Email = Annotated[
    str,
    StringConstraints(max_length=254),
    AfterValidator(_email),
    Field(description="Compared without case or surrounding spaces; shaped name@domain.tld."),
]
Password = Annotated[
    str,
    StringConstraints(min_length=8, max_length=128),
    Field(description="Stored only as a scrypt hash; never returned or logged."),
]


class ApiModel(BaseModel):
    """Base for every model: camelCase on the wire, unknown fields rejected."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        validate_by_name=True,
        serialize_by_alias=True,
        extra="forbid",
    )


class RequestModel(ApiModel):
    """Base for request bodies: no type coercion."""

    model_config = ConfigDict(strict=True)


def to_api_error(error: ValidationError) -> ApiError:
    """Report the first validation problem in plain words, without the submitted value."""
    problems = error.errors(include_url=False, include_input=False)
    if any(problem["type"] == "json_invalid" for problem in problems):
        return ApiError(400, "bad_request", "Request body is not valid JSON.")
    first = problems[0]
    field = ".".join(str(part) for part in first["loc"]) or None
    return ApiError(422, "validation_error", _plain_message(first), field)


def _plain_message(problem: ErrorDetails) -> str:
    kind = problem["type"]
    context = problem.get("ctx", {})
    name = problem["loc"][-1] if problem["loc"] else ""
    if kind == "missing":
        return "This field is required."
    if kind == "extra_forbidden":
        return "This field is not allowed."
    if kind == "string_too_short":
        minimum = context["min_length"]
        return "Enter some text." if minimum == 1 else f"Use at least {minimum} characters."
    if kind == "string_too_long":
        return f"Use at most {context['max_length']} characters."
    if kind == "string_pattern_mismatch" and name == "code":
        return "Enter the 22-character sign-in code from your teacher."
    if kind == "too_short":
        return f"Add at least {_count(context['min_length'], name)}."
    if kind == "too_long":
        return f"Keep at most {_count(context['max_length'], name)}."
    if kind == "greater_than_equal":
        return f"Use {context['ge']} or more."
    if kind.startswith("int_"):  # null, text or a fraction where a number belongs
        return "Enter a whole number."
    if kind in ("enum", "literal_error"):
        return "Choose one of the allowed values."
    if kind == "value_error":  # raised by this module's validators, in plain words
        return str(context["error"])
    if kind.endswith(("_type", "_parsing")):
        return "This value has the wrong type."
    return "This value is not valid."


def _count(number: int, name: str | int) -> str:
    """'3 questions', '1 goal'; list fields are named in the plural."""
    noun = name if isinstance(name, str) and name.endswith("s") else "items"
    return f"{number} {noun[:-1] if number == 1 else noun}"


class GoalIn(RequestModel):
    text: GoalText


class AssessmentIn(RequestModel):
    title: Title
    source_filename: Filename
    source_text: SourceText
    goals: Annotated[list[GoalIn], Field(min_length=1, max_length=3)]


class SetupIn(AssessmentIn):
    revision: int


class CredentialsIn(RequestModel):
    email: Email
    password: Password


class HealthOut(ApiModel):
    status: Literal["ok"]


class ExampleOut(ApiModel):
    title: str
    source_filename: str
    source_text: str
    goals: list[GoalIn]


class TeacherOut(ApiModel):
    id: UUID
    email: str


class SessionOut(ApiModel):
    csrf_token: str
    teacher: TeacherOut | None
    student: StudentOut | None = Field(default=None, exclude_if=lambda value: value is None)
    registration_open: bool = Field(default=True, exclude_if=bool)


class StudentOut(ApiModel):
    assessment_id: UUID


class StudentLoginIn(RequestModel):
    code: Annotated[str, StringConstraints(pattern=r"^[0-9A-Za-z_-]{22}$")]


class StudentCodeOut(ApiModel):
    code: str
    expires_at: datetime


AIProvider = Literal["openai", "anthropic", "minimax"]
AIModel = Annotated[
    str, StringConstraints(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9._:/-]+$")
]


class AISettingsIn(RequestModel):
    provider: AIProvider
    model: AIModel | None = None
    api_key: (
        Annotated[str, StringConstraints(min_length=1, max_length=512, pattern=r"^[!-~]+$")] | None
    ) = Field(default=None, repr=False, json_schema_extra={"writeOnly": True})


class AISettingsOut(ApiModel):
    provider: AIProvider
    model: str
    source: Literal["teacher", "server", "disabled"]


class GoalOut(ApiModel):
    id: UUID
    position: int
    text: str


class QuestionOut(ApiModel):
    id: UUID
    position: int
    goal_id: UUID
    factor: Factor
    prompt: str
    line_start: int
    line_end: int
    difficulty: QuestionDifficulty = None


class AnswerOut(ApiModel):
    question_id: UUID
    status: AnswerStatus
    text: str
    answered_at: datetime


class AssessmentOut(ApiModel):
    id: UUID
    title: str
    source_filename: str
    source_text: str
    state: State
    revision: int
    created_at: datetime
    goals: list[GoalOut]
    questions: list[QuestionOut]
    answers: list[AnswerOut]


class AssessmentSummary(ApiModel):
    id: UUID
    title: str
    state: State
    revision: int
    created_at: datetime
    question_count: int
    answer_count: int  # answered questions; a skip carries no answer
    decision_count: int


class AssessmentListOut(ApiModel):
    assessments: list[AssessmentSummary]


class DraftQuestion(RequestModel):
    goal_id: UUID
    factor: Factor
    prompt: Prompt
    line_start: LineNumber
    line_end: LineNumber
    difficulty: QuestionDifficulty = None


class DraftsIn(RequestModel):
    revision: int
    mode: Literal["offline", "ai"]


class DraftsOut(ApiModel):
    mode: Literal["offline", "manual", "ai"]
    questions: list[DraftQuestion]
    ai_available: bool = Field(
        default=False,
        exclude_if=lambda available: not available,
        description="True when a live question generator is configured for this server.",
    )


class InterviewIn(RequestModel):
    revision: int
    questions: Annotated[list[DraftQuestion], Field(min_length=3, max_length=5)]


class InterviewOut(ApiModel):
    state: State
    revision: int
    questions: list[QuestionOut]


class AnswerIn(RequestModel):
    status: AnswerStatus
    text: Annotated[str, Field(max_length=4000)]


class CompletionIn(RequestModel):
    revision: int
    confirm_skipped: bool


class CompletionOut(ApiModel):
    state: State
    revision: int


class ReviewIn(RequestModel):
    # `pending` is only ever reported, never recorded, so a request cannot name it.
    decision: Literal[Decision.SUFFICIENT, Decision.FOLLOW_UP]
    note: Annotated[str, Field(max_length=1000)] = ""
    cited_question_ids: list[UUID]


class ReportReview(ApiModel):
    decision: Decision
    note: str
    cited_question_ids: list[UUID]
    decided_at: datetime | None


class ReviewOut(ReportReview):
    goal_id: UUID


class ReportAssessment(ApiModel):
    id: UUID
    title: str
    source_filename: str
    source_text: str
    state: State
    revision: int


# A report exists only after completion, which records a skip for every unanswered question.
class CoverageOut(ApiModel):
    question_id: UUID
    factor: Factor
    status: AnswerStatus


class ReportAnswer(ApiModel):
    status: AnswerStatus
    text: str
    answered_at: datetime


class ReportQuestion(ApiModel):
    id: UUID
    position: int
    factor: Factor
    prompt: str
    line_start: int
    line_end: int
    answer: ReportAnswer
    difficulty: QuestionDifficulty = None


class ReportGoal(ApiModel):
    id: UUID
    position: int
    text: str
    coverage: list[CoverageOut]
    questions: list[ReportQuestion]
    review: ReportReview


class ReportOut(ApiModel):
    assessment: ReportAssessment
    goals: list[ReportGoal]
