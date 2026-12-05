"""The assessment lifecycle: which actions each state allows, and the two transitions."""

from collections.abc import Mapping
from enum import StrEnum

from studio.errors import ApiError


class State(StrEnum):
    """Where an assessment is in its lifecycle."""

    SETUP = "setup"
    INTERVIEW = "interview"
    REVIEW = "review"


class Action(StrEnum):
    """Something a client asks to do with an assessment."""

    CREATE = "create"
    READ = "read"
    EDIT = "edit"
    DRAFT = "draft"
    APPROVE = "approve"
    ANSWER = "answer"
    COMPLETE = "complete"
    REPORT = "report"
    REVIEW = "review"


ALLOWED_ACTIONS: Mapping[State, frozenset[Action]] = {
    State.SETUP: frozenset({Action.CREATE, Action.READ, Action.EDIT, Action.DRAFT, Action.APPROVE}),
    State.INTERVIEW: frozenset({Action.READ, Action.ANSWER, Action.COMPLETE}),
    State.REVIEW: frozenset({Action.READ, Action.REPORT, Action.REVIEW}),
}

TRANSITIONS: Mapping[Action, tuple[State, State]] = {
    Action.APPROVE: (State.SETUP, State.INTERVIEW),
    Action.COMPLETE: (State.INTERVIEW, State.REVIEW),
}


def require(state: str, action: Action) -> None:
    """Raise `invalid_state` unless `action` is allowed in `state`."""
    if action not in ALLOWED_ACTIONS[State(state)]:
        raise ApiError(409, "invalid_state", f"Cannot {action} while the assessment is in {state}.")
