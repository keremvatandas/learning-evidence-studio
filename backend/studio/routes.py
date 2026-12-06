"""HTTP handlers: parse, run one read or write transaction, serialize."""

from collections.abc import Iterator
from contextlib import contextmanager
from uuid import UUID

from flask import Blueprint, Response, current_app, g, request
from flask.typing import ResponseReturnValue
from pydantic import BaseModel, ValidationError
from sqlalchemy import Connection

from studio import accounts, assessments, examples, interview, questions, report
from studio.db import read_transaction, write_transaction
from studio.error_handlers import API_PREFIX
from studio.errors import ApiError
from studio.lifecycle import Action
from studio.openapi import document_response, operation
from studio.schemas import (
    AnswerIn,
    AnswerOut,
    AssessmentIn,
    AssessmentListOut,
    AssessmentOut,
    CompletionIn,
    CompletionOut,
    CredentialsIn,
    DraftsIn,
    DraftsOut,
    ExampleOut,
    GoalIn,
    HealthOut,
    InterviewIn,
    InterviewOut,
    ReportOut,
    ReviewIn,
    ReviewOut,
    SessionOut,
    SetupIn,
    TeacherOut,
    to_api_error,
)
from studio.session import (
    Session,
    create_session,
    csrf_failed,
    csrf_matches,
    delete_session,
    load_session,
    replace_session,
)
from studio.throttle import THROTTLE_KEY, LoginThrottle

COOKIE_NAME = "studio_session"
_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

api = Blueprint("api", __name__, url_prefix=API_PREFIX)


@api.before_request
def _load_session() -> None:
    with read_transaction() as conn:
        g.studio_session = load_session(conn, request.cookies.get(COOKIE_NAME))
    if request.method not in _SAFE_METHODS and not csrf_matches(
        g.studio_session, request.headers.get("X-CSRF-Token")
    ):
        raise csrf_failed()


@api.after_request
def _prevent_caching(response: Response) -> Response:
    response.cache_control.no_store = True
    return response


def _current_session() -> Session | None:
    current: Session | None = g.studio_session
    return current


def _teacher_id() -> UUID:
    """Return the signed-in teacher's id; without one, answer `401 not_signed_in`."""
    current = _current_session()
    if current is None or current.teacher_id is None:
        raise ApiError(401, "not_signed_in", "Sign in to continue.")
    return current.teacher_id


def _session_id() -> str:
    """Return the caller's session id; a write always has one, the CSRF check needs it."""
    current = _current_session()
    if current is None:
        raise csrf_failed()
    return current.id


@contextmanager
def _assessment_action(*, write: bool = True) -> Iterator[Connection]:
    with write_transaction() if write else read_transaction() as conn:
        # Body validation runs after the first CSRF check. Recheck in the action's
        # transaction in case sign-out or a password reset committed in between.
        current = load_session(conn, request.cookies.get(COOKIE_NAME), lock=write)
        if current != _current_session():
            raise csrf_failed()
        yield conn


def _parse[M: BaseModel](model: type[M]) -> M:
    try:
        return model.model_validate_json(request.get_data())
    except ValidationError as error:
        raise to_api_error(error) from None


def _json(model: BaseModel, status: int = 200) -> Response:
    return Response(model.model_dump_json(), status=status, mimetype="application/json")


def _set_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        COOKIE_NAME,
        token,
        path="/",
        httponly=True,
        samesite="Strict",
        secure=current_app.config["SESSION_COOKIE_SECURE"],
    )


def _signed_in(token: str, current: Session, teacher: TeacherOut, status: int) -> Response:
    """Answer a sign-in: the new session's token in the body, its cookie in the header."""
    body = SessionOut(csrf_token=current.csrf_token, teacher=teacher)
    response = _json(body, status)
    _set_cookie(response, token)
    return response


@api.get("/health")
@operation(tag="Service", response=HealthOut, session="none")
def health() -> dict[str, str]:
    """Report that the API is running."""
    return {"status": "ok"}


@api.get("/openapi.json")
@operation(tag="Service", session="none")
def get_openapi() -> ResponseReturnValue:
    """Return this OpenAPI document.

    The same document is committed as `docs/openapi.json`; Swagger UI for it is at
    `/api/docs`.
    """
    return document_response()


@api.get("/session")
@operation(tag="Session", response=SessionOut, session="optional")
def get_session() -> ResponseReturnValue:
    """Return the CSRF token and the signed-in teacher, creating the session on first visit.

    Without a cookie that names a live session, this creates an anonymous session and
    sets the `studio_session` cookie (HttpOnly, SameSite=Strict). `csrfToken` stays the
    same for the session: send it as `X-CSRF-Token` on every write. `teacher` is `null`
    until a teacher signs in.
    """
    current = _current_session()
    token = None
    with write_transaction() if current is None else read_transaction() as conn:
        if current is None:
            token, current = create_session(conn)
        teacher = (
            None if current.teacher_id is None else accounts.get_teacher(conn, current.teacher_id)
        )
    response = _json(SessionOut(csrf_token=current.csrf_token, teacher=teacher))
    if token is not None:
        _set_cookie(response, token)
    return response


@api.post("/auth/register")
@operation(
    tag="Session",
    request=CredentialsIn,
    response=SessionOut,
    statuses=(201,),
    session="required",
    errors=("email_taken",),
)
def register() -> ResponseReturnValue:
    """Create a teacher account and sign in to it.

    The email is stored lower-cased without surrounding spaces; the password (8 to 128
    characters) only as a Werkzeug scrypt hash. Signing in replaces the session: the
    response sets a new `studio_session` cookie and carries the new `csrfToken`, and the
    old token stops working. An email that already has an account answers
    `409 email_taken`.
    """
    session_id = _session_id()
    data = _parse(CredentialsIn)
    password_hash = accounts.hash_password(data.password)  # slow: before the write lock
    with write_transaction() as conn:
        teacher_id = accounts.create_teacher(conn, data.email, password_hash)
        token, current = replace_session(conn, session_id, teacher_id)
        teacher = accounts.get_teacher(conn, teacher_id)
    return _signed_in(token, current, teacher, 201)


@api.post("/auth/login")
@operation(
    tag="Session",
    request=CredentialsIn,
    response=SessionOut,
    session="required",
    errors=("invalid_credentials", "too_many_attempts"),
)
def login() -> ResponseReturnValue:
    """Sign in as a teacher.

    A wrong password and an unknown email get the same `401 invalid_credentials`. After
    five failures for one email within 15 minutes this answers `429 too_many_attempts`,
    even for the right password, until the oldest failure is 15 minutes old; the count is
    kept in the server process's memory. Success replaces the session as
    `POST /auth/register` does.
    """
    session_id = _session_id()
    data = _parse(CredentialsIn)
    throttle: LoginThrottle = current_app.extensions[THROTTLE_KEY]
    throttle.check(data.email)
    try:
        with read_transaction() as conn:  # scrypt is slow: check outside the write lock
            teacher_id, checked = accounts.verify_password(conn, data.email, data.password)
        with write_transaction() as conn:
            # A password reset committed since the check makes the password wrong.
            accounts.confirm_password_hash(conn, teacher_id, checked)
            token, current = replace_session(conn, session_id, teacher_id)
            teacher = accounts.get_teacher(conn, teacher_id)
    except ApiError as error:
        if error.code == "invalid_credentials":
            throttle.failed(data.email)
        raise
    throttle.succeeded(data.email)
    return _signed_in(token, current, teacher, 200)


@api.post("/auth/logout")
@operation(tag="Session", statuses=(204,), session="required")
def logout() -> ResponseReturnValue:
    """Sign out: delete the session.

    The teacher's assessments stay. The cookie is left alone: a delayed response must not
    expire the cookie of a session created since. The stale cookie names no session, so
    the next `GET /session` starts a new, anonymous one. A second sign-out answers
    `403 csrf_failed`.
    """
    session_id = _session_id()
    with write_transaction() as conn:
        delete_session(conn, session_id)
    return Response(status=204)


@api.get("/example")
@operation(tag="Setup", response=ExampleOut, session="none")
def get_example() -> ResponseReturnValue:
    """Return the canonical example package.

    It has the shape of a create body, so it can be sent to
    `PUT /assessments/{assessmentId}` as is.
    """
    return _json(
        ExampleOut(
            title=examples.TITLE,
            source_filename=examples.SOURCE_FILENAME,
            source_text=examples.SOURCE_TEXT,
            goals=[GoalIn(text=text) for text in examples.GOAL_TEXTS],
        )
    )


@api.get("/assessments")
@operation(tag="Assessments", response=AssessmentListOut)
def list_assessments() -> ResponseReturnValue:
    """List the signed-in teacher's assessments, newest first.

    Each carries what deleting it would remove: its questions, the answered ones among
    them (a skip carries no answer) and the recorded decisions.
    """
    teacher_id = _teacher_id()
    with read_transaction() as conn:
        return _json(assessments.list_assessments(conn, teacher_id))


@api.delete("/assessments/<uuid:assessment_id>")
@operation(tag="Assessments", statuses=(204,))
def delete_assessment(assessment_id: UUID) -> ResponseReturnValue:
    """Delete an assessment with its goals, questions, answers and decisions, in any state.

    An id that does not exist or belongs to another teacher answers `404`, so a repeated
    delete does too.
    """
    teacher_id = _teacher_id()
    with _assessment_action() as conn:
        assessments.delete_assessment(conn, teacher_id, assessment_id)
    return Response(status=204)


@api.put("/assessments/<uuid:assessment_id>")
@operation(
    tag="Setup",
    request=AssessmentIn,
    response=AssessmentOut,
    statuses=(201, 200),
)
def put_assessment(assessment_id: UUID) -> ResponseReturnValue:
    """Create one of the teacher's assessments, or return it again on a replay.

    The client picks the id, a random UUID. A new assessment answers `201` in `setup` at
    revision 1. Repeating the request (same id, same teacher, valid body) answers `200`
    with what is stored now, in any state, whatever the body says. An id another teacher
    holds answers `404`.
    """
    teacher_id = _teacher_id()
    data = _parse(AssessmentIn)
    with _assessment_action() as conn:
        result, created = assessments.create_assessment(conn, teacher_id, assessment_id, data)
    return _json(result, 201 if created else 200)


@api.get("/assessments/<uuid:assessment_id>")
@operation(tag="Setup", response=AssessmentOut, action=Action.READ)
def get_assessment(assessment_id: UUID) -> ResponseReturnValue:
    """Return the full assessment.

    Goals and questions (empty before approval) are in position order, answers in the
    order of their question's position.
    """
    teacher_id = _teacher_id()
    with read_transaction() as conn:
        return _json(assessments.get_assessment(conn, teacher_id, assessment_id))


@api.put("/assessments/<uuid:assessment_id>/setup")
@operation(
    tag="Setup",
    request=SetupIn,
    response=AssessmentOut,
    action=Action.EDIT,
    errors=("stale_revision",),
)
def put_setup(assessment_id: UUID) -> ResponseReturnValue:
    """Replace the setup of an assessment that has not been approved yet.

    Replaces the title, file name, source text and all goals. The revision goes up by one
    and the goals get new ids, so drafts made earlier no longer apply.
    """
    teacher_id = _teacher_id()
    data = _parse(SetupIn)
    with _assessment_action() as conn:
        return _json(assessments.edit_setup(conn, teacher_id, assessment_id, data))


@api.post("/assessments/<uuid:assessment_id>/drafts")
@operation(
    tag="Setup",
    request=DraftsIn,
    response=DraftsOut,
    action=Action.DRAFT,
    errors=("stale_revision",),
)
def post_drafts(assessment_id: UUID) -> ResponseReturnValue:
    """Propose questions without storing them.

    The example's questions fit only its title, file name and source text (after CRLF
    and CR are turned into LF). Then the first goal with each of the example's goal texts
    gets that goal's questions, so a goal added or changed, or a later one repeating a
    text, gets none; the mode is `offline` when at least one question fits. Otherwise
    the mode is `manual` with no questions: there is no live question generation, so the
    client writes them.
    """
    teacher_id = _teacher_id()
    data = _parse(DraftsIn)
    with _assessment_action(write=False) as conn:
        return _json(questions.draft_questions(conn, teacher_id, assessment_id, data))


@api.put("/assessments/<uuid:assessment_id>/interview")
@operation(
    tag="Setup",
    request=InterviewIn,
    response=InterviewOut,
    action=Action.APPROVE,
    errors=("stale_revision",),
)
def put_interview(assessment_id: UUID) -> ResponseReturnValue:
    """Approve the question set and start the interview.

    Stores the questions and moves to `interview` atomically; the response lists them
    with new ids in request order. The revision is checked after the body's schema, the
    ownership of the assessment and its state, and before the question-set rules, so
    drafts whose goals a setup edit replaced answer `stale_revision`. Those rules then
    answer `422` with `field`: each `goalId` is a goal of this assessment, `lineEnd` is
    neither before `lineStart` nor beyond the last source line, and every goal has at
    least one question. Source lines are counted after turning CRLF and CR into LF; a
    final newline adds none.
    """
    teacher_id = _teacher_id()
    data = _parse(InterviewIn)
    with _assessment_action() as conn:
        return _json(questions.approve_questions(conn, teacher_id, assessment_id, data))


@api.put("/assessments/<uuid:assessment_id>/answers/<uuid:question_id>")
@operation(tag="Interview", request=AnswerIn, response=AnswerOut, action=Action.ANSWER)
def put_answer(assessment_id: UUID, question_id: UUID) -> ResponseReturnValue:
    """Store or replace one answer.

    An `answered` answer needs text that is not only whitespace; a `skipped` one carries
    exactly `""` (`422` on `text` otherwise). A question that is not part of the
    assessment answers `404`. The last write wins: answers carry no revision.
    """
    teacher_id = _teacher_id()
    data = _parse(AnswerIn)
    with _assessment_action() as conn:
        return _json(interview.save_answer(conn, teacher_id, assessment_id, question_id, data))


@api.put("/assessments/<uuid:assessment_id>/completion")
@operation(
    tag="Interview",
    request=CompletionIn,
    response=CompletionOut,
    action=Action.COMPLETE,
    errors=("stale_revision", "unanswered_questions"),
)
def put_completion(assessment_id: UUID) -> ResponseReturnValue:
    """End the interview and open the review.

    With `confirmSkipped: true` every unanswered question is recorded as skipped. With
    `false` while questions have no answer, it answers `409 unanswered_questions` and
    changes nothing.
    """
    teacher_id = _teacher_id()
    data = _parse(CompletionIn)
    with _assessment_action() as conn:
        return _json(interview.complete_interview(conn, teacher_id, assessment_id, data))


@api.get("/assessments/<uuid:assessment_id>/report")
@operation(tag="Report", response=ReportOut, action=Action.REPORT)
def get_report(assessment_id: UUID) -> ResponseReturnValue:
    """Return the evidence report.

    Goals are in position order. Each carries its questions by position with their
    answers, the coverage by factor (`knowledge`, `application`, `self_evaluation`), then
    position, and its review: `pending` with an empty note, no citations and
    `decidedAt: null` until a decision is recorded. Citations are in the order of their
    question's position. The report exists only after completion, when every question
    has an answer (answered or skipped).
    """
    teacher_id = _teacher_id()
    with read_transaction() as conn:
        return _json(report.get_report(conn, teacher_id, assessment_id))


@api.put("/assessments/<uuid:assessment_id>/reviews/<uuid:goal_id>")
@operation(tag="Report", request=ReviewIn, response=ReviewOut, action=Action.REVIEW)
def put_review(assessment_id: UUID, goal_id: UUID) -> ResponseReturnValue:
    """Record the teacher's decision on one goal.

    Replaces the goal's decision and citations; a rejected request changes nothing. These
    rules answer `422` with `field`: the decision is `sufficient` or `follow_up` (not
    `pending`); each cited question belongs to this goal and is cited once; `sufficient`
    cites at least one answered question; `follow_up` cites at least one question and has
    a note that is not only whitespace. A goal that is not part of the assessment answers
    `404`. The response lists the citations in the order of their question's position.
    """
    teacher_id = _teacher_id()
    data = _parse(ReviewIn)
    with _assessment_action() as conn:
        return _json(report.save_review(conn, teacher_id, assessment_id, goal_id, data))
