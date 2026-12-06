"""HTTP handlers: parse, run one read or write transaction, serialize."""

from uuid import UUID

from flask import Blueprint, Response, current_app, g, request
from flask.typing import ResponseReturnValue
from pydantic import BaseModel, ValidationError

from studio import assessments, examples, interview, questions, report
from studio.db import read_transaction, write_transaction
from studio.error_handlers import API_PREFIX
from studio.lifecycle import Action
from studio.openapi import document_response, operation
from studio.schemas import (
    AnswerIn,
    AnswerOut,
    AssessmentIn,
    AssessmentOut,
    CompletionIn,
    CompletionOut,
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
    to_api_error,
)
from studio.session import (
    Session,
    create_session,
    csrf_failed,
    csrf_matches,
    delete_session,
    load_session,
)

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


def _current_session() -> Session | None:
    current: Session | None = g.studio_session
    return current


def _session_id() -> str:
    """Return the caller's session id; without one, nothing it asks for exists."""
    current = _current_session()
    if current is None:
        raise assessments.not_found()
    return current.id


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
    """Return the CSRF token and assessment, creating the session on first visit.

    Without a cookie that names a live session, this creates an anonymous session and
    sets the `studio_session` cookie (HttpOnly, SameSite=Strict). `csrfToken` stays the
    same for the session: send it as `X-CSRF-Token` on every write. `assessment` is
    `null` until the session creates one.
    """
    current = _current_session()
    token = None
    with write_transaction() if current is None else read_transaction() as conn:
        if current is None:
            token, current = create_session(conn)
        owned = assessments.session_assessment(conn, current.id)
    response = _json(SessionOut(csrf_token=current.csrf_token, assessment=owned))
    if token is not None:
        _set_cookie(response, token)
    return response


@api.delete("/session")
@operation(tag="Session", statuses=(204,))
def end_session() -> ResponseReturnValue:
    """Delete the session and everything it owns.

    The cookie is left alone: a delayed response must not expire the cookie of a
    session created since. The stale cookie names no session, so the next
    `GET /session` starts a new one and replaces it. A second delete answers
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


@api.put("/assessments/<uuid:assessment_id>")
@operation(
    tag="Setup",
    request=AssessmentIn,
    response=AssessmentOut,
    statuses=(201, 200),
    errors=("assessment_exists",),
)
def put_assessment(assessment_id: UUID) -> ResponseReturnValue:
    """Create the session's assessment, or return it again on a replay.

    The client picks the id, a random UUID. A new assessment answers `201` in `setup` at
    revision 1. Repeating the request (same id, same session, valid body) answers `200`
    with what is stored now, in any state, whatever the body says. An id another session
    holds answers `404`.
    """
    session_id = _session_id()
    data = _parse(AssessmentIn)
    with write_transaction() as conn:
        result, created = assessments.create_assessment(conn, session_id, assessment_id, data)
    return _json(result, 201 if created else 200)


@api.get("/assessments/<uuid:assessment_id>")
@operation(tag="Setup", response=AssessmentOut, action=Action.READ)
def get_assessment(assessment_id: UUID) -> ResponseReturnValue:
    """Return the full assessment.

    Goals and questions (empty before approval) are in position order, answers in the
    order of their question's position.
    """
    session_id = _session_id()
    with read_transaction() as conn:
        return _json(assessments.get_assessment(conn, session_id, assessment_id))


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
    session_id = _session_id()
    data = _parse(SetupIn)
    with write_transaction() as conn:
        return _json(assessments.edit_setup(conn, session_id, assessment_id, data))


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
    session_id = _session_id()
    data = _parse(DraftsIn)
    with read_transaction() as conn:
        return _json(questions.draft_questions(conn, session_id, assessment_id, data))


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
    session_id = _session_id()
    data = _parse(InterviewIn)
    with write_transaction() as conn:
        return _json(questions.approve_questions(conn, session_id, assessment_id, data))


@api.put("/assessments/<uuid:assessment_id>/answers/<uuid:question_id>")
@operation(tag="Interview", request=AnswerIn, response=AnswerOut, action=Action.ANSWER)
def put_answer(assessment_id: UUID, question_id: UUID) -> ResponseReturnValue:
    """Store or replace one answer.

    An `answered` answer needs text that is not only whitespace; a `skipped` one carries
    exactly `""` (`422` on `text` otherwise). A question that is not part of the
    assessment answers `404`. The last write wins: answers carry no revision.
    """
    session_id = _session_id()
    data = _parse(AnswerIn)
    with write_transaction() as conn:
        return _json(interview.save_answer(conn, session_id, assessment_id, question_id, data))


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
    session_id = _session_id()
    data = _parse(CompletionIn)
    with write_transaction() as conn:
        return _json(interview.complete_interview(conn, session_id, assessment_id, data))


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
    session_id = _session_id()
    with read_transaction() as conn:
        return _json(report.get_report(conn, session_id, assessment_id))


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
    session_id = _session_id()
    data = _parse(ReviewIn)
    with write_transaction() as conn:
        return _json(report.save_review(conn, session_id, assessment_id, goal_id, data))
