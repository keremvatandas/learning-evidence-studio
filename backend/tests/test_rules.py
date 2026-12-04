"""Unit tests for the pure rules; this module imports neither Flask nor the database."""

import subprocess
import sys
from typing import Any

import pytest

from studio import examples
from studio.errors import ApiError
from studio.lifecycle import ALLOWED_ACTIONS, Action, State, require

EXPECTED_ACTIONS = {
    State.SETUP: {Action.CREATE, Action.READ, Action.DRAFT, Action.APPROVE},
    State.INTERVIEW: {Action.READ, Action.ANSWER, Action.COMPLETE},
    State.REVIEW: {Action.READ, Action.REPORT, Action.REVIEW},
}


def test_pure_modules_import_neither_flask_nor_the_database() -> None:
    code = (
        "import sys, studio.lifecycle, studio.examples, studio.errors;"
        "assert not {'flask', 'sqlalchemy'} & set(sys.modules), sorted(sys.modules)"
    )
    subprocess.run([sys.executable, "-c", code], check=True)


def test_lifecycle_table_matches_the_contract() -> None:
    assert {state: set(actions) for state, actions in ALLOWED_ACTIONS.items()} == EXPECTED_ACTIONS


@pytest.mark.parametrize("state", list(State))
@pytest.mark.parametrize("action", list(Action))
def test_require_allows_exactly_the_listed_actions(state: State, action: Action) -> None:
    if action in EXPECTED_ACTIONS[state]:
        require(state.value, action)
        return
    with pytest.raises(ApiError) as caught:
        require(state.value, action)
    assert (caught.value.status, caught.value.code) == (409, "invalid_state")


def _matches(**overrides: Any) -> bool:
    args: dict[str, Any] = {
        "title": examples.TITLE,
        "source_filename": examples.SOURCE_FILENAME,
        "source_text": examples.SOURCE_TEXT,
        "goal_texts": list(examples.GOAL_TEXTS),
    }
    return examples.matches_example(**(args | overrides))


def test_example_source_has_five_lines() -> None:
    assert len(examples.SOURCE_TEXT.splitlines()) == 5
    assert examples.SOURCE_TEXT.splitlines()[1] == "    row = store.get(key)"


def test_example_matches_itself_and_its_crlf_variant() -> None:
    assert _matches()
    assert _matches(source_text=examples.SOURCE_TEXT.replace("\n", "\r\n"))


@pytest.mark.parametrize(
    "change",
    [
        {"title": "Other"},
        {"source_filename": "other.py"},
        {"source_text": examples.SOURCE_TEXT.replace("404", "410")},
        {"goal_texts": [examples.GOAL_TEXTS[0]]},
        {"goal_texts": [examples.GOAL_TEXTS[1], examples.GOAL_TEXTS[0]]},
    ],
)
def test_example_does_not_match_a_changed_package(change: dict[str, Any]) -> None:
    assert not _matches(**change)
