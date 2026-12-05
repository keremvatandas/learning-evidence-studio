"""HTTP handlers: parse, run one read or write transaction, serialize."""

from uuid import UUID

from flask import Blueprint, Response, current_app, g, request
from flask.typing import ResponseReturnValue
from pydantic import BaseModel, ValidationError

from studio import assessments, examples, interview, questions, report
from studio.db import read_transaction, write_transaction
from studio.error_handlers import API_PREFIX
from studio.schemas import (
    AnswerIn,
    AssessmentIn,
    CompletionIn,
    DraftsIn,
    ExampleOut,
    GoalIn,
    InterviewIn,
    ReviewIn,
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
def health() -> dict[str, str]:
    """Report that the API is running."""
    return {"status": "ok"}


@api.get("/session")
def get_session() -> ResponseReturnValue:
    """Return the CSRF token and assessment, creating the session on first visit."""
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
def end_session() -> ResponseReturnValue:
    """Delete the session and everything it owns.

    The cookie is left alone: a delayed response must not expire the cookie of a
    session created since. The stale cookie names no session, so the next
    `GET /session` starts a new one and replaces it.
    """
    session_id = _session_id()
    with write_transaction() as conn:
        delete_session(conn, session_id)
    return Response(status=204)


@api.get("/example")
def get_example() -> ResponseReturnValue:
    """Return the canonical example package."""
    return _json(
        ExampleOut(
            title=examples.TITLE,
            source_filename=examples.SOURCE_FILENAME,
            source_text=examples.SOURCE_TEXT,
            goals=[GoalIn(text=text) for text in examples.GOAL_TEXTS],
        )
    )


@api.put("/assessments/<uuid:assessment_id>")
def put_assessment(assessment_id: UUID) -> ResponseReturnValue:
    """Create the session's assessment, or return it again on a replay."""
    session_id = _session_id()
    data = _parse(AssessmentIn)
    with write_transaction() as conn:
        result, created = assessments.create_assessment(conn, session_id, assessment_id, data)
    return _json(result, 201 if created else 200)


@api.get("/assessments/<uuid:assessment_id>")
def get_assessment(assessment_id: UUID) -> ResponseReturnValue:
    """Return the full assessment."""
    session_id = _session_id()
    with read_transaction() as conn:
        return _json(assessments.get_assessment(conn, session_id, assessment_id))


@api.put("/assessments/<uuid:assessment_id>/setup")
def put_setup(assessment_id: UUID) -> ResponseReturnValue:
    """Replace the setup of an assessment that has not been approved yet."""
    session_id = _session_id()
    data = _parse(SetupIn)
    with write_transaction() as conn:
        return _json(assessments.edit_setup(conn, session_id, assessment_id, data))


@api.post("/assessments/<uuid:assessment_id>/drafts")
def post_drafts(assessment_id: UUID) -> ResponseReturnValue:
    """Propose questions without storing them."""
    session_id = _session_id()
    data = _parse(DraftsIn)
    with read_transaction() as conn:
        return _json(questions.draft_questions(conn, session_id, assessment_id, data))


@api.put("/assessments/<uuid:assessment_id>/interview")
def put_interview(assessment_id: UUID) -> ResponseReturnValue:
    """Approve the question set and start the interview."""
    session_id = _session_id()
    data = _parse(InterviewIn)
    with write_transaction() as conn:
        return _json(questions.approve_questions(conn, session_id, assessment_id, data))


@api.put("/assessments/<uuid:assessment_id>/answers/<uuid:question_id>")
def put_answer(assessment_id: UUID, question_id: UUID) -> ResponseReturnValue:
    """Store or replace one answer."""
    session_id = _session_id()
    data = _parse(AnswerIn)
    with write_transaction() as conn:
        return _json(interview.save_answer(conn, session_id, assessment_id, question_id, data))


@api.put("/assessments/<uuid:assessment_id>/completion")
def put_completion(assessment_id: UUID) -> ResponseReturnValue:
    """End the interview and open the review."""
    session_id = _session_id()
    data = _parse(CompletionIn)
    with write_transaction() as conn:
        return _json(interview.complete_interview(conn, session_id, assessment_id, data))


@api.get("/assessments/<uuid:assessment_id>/report")
def get_report(assessment_id: UUID) -> ResponseReturnValue:
    """Return the evidence report."""
    session_id = _session_id()
    with read_transaction() as conn:
        return _json(report.get_report(conn, session_id, assessment_id))


@api.put("/assessments/<uuid:assessment_id>/reviews/<uuid:goal_id>")
def put_review(assessment_id: UUID, goal_id: UUID) -> ResponseReturnValue:
    """Record the teacher's decision on one goal."""
    session_id = _session_id()
    data = _parse(ReviewIn)
    with write_transaction() as conn:
        return _json(report.save_review(conn, session_id, assessment_id, goal_id, data))
