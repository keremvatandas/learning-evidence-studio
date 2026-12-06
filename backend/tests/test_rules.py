"""Unit tests for the pure rules; this module imports neither Flask nor the database."""

import subprocess
import sys
from typing import Any
from uuid import UUID, uuid4

import pytest

from studio import examples
from studio.errors import ApiError
from studio.lifecycle import ALLOWED_ACTIONS, Action, State, require
from studio.rules import (
    AnswerStatus,
    Coverage,
    Decision,
    Draft,
    Factor,
    factor_coverage,
    line_count,
    validate_answer,
    validate_decision,
    validate_question_set,
)

EXPECTED_ACTIONS = {
    State.SETUP: {Action.CREATE, Action.READ, Action.EDIT, Action.DRAFT, Action.APPROVE},
    State.INTERVIEW: {Action.READ, Action.ANSWER, Action.COMPLETE},
    State.REVIEW: {Action.READ, Action.REPORT, Action.REVIEW},
}


def test_pure_modules_import_neither_flask_nor_the_database() -> None:
    code = (
        "import sys, studio.lifecycle, studio.examples, studio.errors, studio.rules;"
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


def test_example_source_has_five_lines() -> None:
    assert len(examples.SOURCE_TEXT.splitlines()) == 5
    assert examples.SOURCE_TEXT.splitlines()[1] == "    row = store.get(key)"


GOAL_A, GOAL_B, FOREIGN = uuid4(), uuid4(), uuid4()


def _draft(goal_id: UUID = GOAL_A, **overrides: Any) -> Draft:
    fields: dict[str, Any] = {
        "goal_id": goal_id,
        "factor": "knowledge",
        "prompt": "Why?",
        "line_start": 1,
        "line_end": 2,
    }
    return Draft(**(fields | overrides))


def _question_set_error(drafts: list[Draft]) -> ApiError:
    with pytest.raises(ApiError) as caught:
        validate_question_set(drafts, [GOAL_A, GOAL_B], 5)
    assert (caught.value.status, caught.value.code) == (422, "validation_error")
    return caught.value


def test_valid_question_set_passes() -> None:
    validate_question_set(
        [
            _draft(),
            _draft(GOAL_B, factor="application"),
            _draft(factor="self_evaluation", line_start=5, line_end=5),
        ],
        [GOAL_A, GOAL_B],
        5,
    )


def test_question_set_requires_all_three_base_factors() -> None:
    error = _question_set_error([_draft(), _draft(GOAL_B), _draft()])
    assert error.field == "questions"
    assert "Application, Self-evaluation" in error.message


@pytest.mark.parametrize("count", [2, 6])
def test_question_set_needs_three_to_five_questions(count: int) -> None:
    drafts = [_draft(), _draft(GOAL_B)] + [_draft() for _ in range(count - 2)]
    assert _question_set_error(drafts).field == "questions"


@pytest.mark.parametrize(
    ("bad", "field"),
    [
        (_draft(FOREIGN), "questions.2.goalId"),
        (_draft(factor="opinion"), "questions.2.factor"),
        (_draft(line_start=0, line_end=1), "questions.2.lineStart"),
        (_draft(line_start=3, line_end=2), "questions.2.lineEnd"),
        (_draft(line_start=5, line_end=6), "questions.2.lineEnd"),
    ],
)
def test_question_set_rejects_a_bad_question(bad: Draft, field: str) -> None:
    assert _question_set_error([_draft(), _draft(GOAL_B), bad]).field == field


def test_question_set_must_cover_every_goal() -> None:
    assert _question_set_error([_draft(), _draft(), _draft()]).field == "questions"


@pytest.mark.parametrize(
    ("text", "count"), [("a", 1), ("a\n", 1), ("a\nb", 2), ("a\r\nb\r\n", 2), ("\n", 1)]
)
def test_line_count(text: str, count: int) -> None:
    assert line_count(text) == count


@pytest.mark.parametrize(
    ("status", "text"), [(AnswerStatus.ANSWERED, " \n"), (AnswerStatus.SKIPPED, "x")]
)
def test_answer_text_must_fit_its_status(status: AnswerStatus, text: str) -> None:
    with pytest.raises(ApiError) as caught:
        validate_answer(status, text)
    assert (caught.value.status, caught.value.field) == (422, "text")


EXAMPLE_GOALS = [(GOAL_A, examples.GOAL_TEXTS[0]), (GOAL_B, examples.GOAL_TEXTS[1])]


def _example_drafts(**overrides: Any) -> list[Draft]:
    args: dict[str, Any] = {
        "title": examples.TITLE,
        "source_filename": examples.SOURCE_FILENAME,
        "source_text": examples.SOURCE_TEXT,
        "goals": EXAMPLE_GOALS,
    }
    return examples.example_drafts(**(args | overrides))


def _placed(drafts: list[Draft]) -> list[tuple[UUID, str]]:
    return [(d.goal_id, d.factor) for d in drafts]


def test_example_drafts_fit_the_example_and_its_crlf_variant() -> None:
    drafts = _example_drafts()

    assert [(d.goal_id, d.factor, d.line_start, d.line_end) for d in drafts] == [
        (GOAL_A, Factor.KNOWLEDGE, 3, 4),
        (GOAL_B, Factor.APPLICATION, 2, 2),
        (GOAL_B, Factor.SELF_EVALUATION, 2, 2),
    ]
    assert drafts[0].prompt == "Why does a missing reservation return 404?"
    validate_question_set(drafts, [GOAL_A, GOAL_B], line_count(examples.SOURCE_TEXT))
    crlf = _example_drafts(source_text=examples.SOURCE_TEXT.replace("\n", "\r\n"))
    assert crlf == drafts


@pytest.mark.parametrize(
    "change",
    [
        {"title": "Other"},
        {"source_filename": "other.py"},
        {"source_text": examples.SOURCE_TEXT.replace("404", "410")},
    ],
)
def test_no_example_draft_fits_another_package(change: dict[str, Any]) -> None:
    assert _example_drafts(**change) == []


def test_example_drafts_keep_the_questions_of_unchanged_goals() -> None:
    added = [*EXAMPLE_GOALS, (FOREIGN, "Explain the status codes.")]
    edited = [EXAMPLE_GOALS[0], (GOAL_B, "Handle a store timeout.")]

    # The question set is checked at approval: a new goal still needs one of its own.
    assert _placed(_example_drafts(goals=added)) == _placed(_example_drafts())
    assert _placed(_example_drafts(goals=edited)) == [(GOAL_A, Factor.KNOWLEDGE)]
    assert _example_drafts(goals=[(GOAL_A, "Something else.")]) == []


def test_example_drafts_follow_the_goal_text_not_its_position() -> None:
    swapped = [(GOAL_B, examples.GOAL_TEXTS[1]), (GOAL_A, examples.GOAL_TEXTS[0])]
    twice = [*EXAMPLE_GOALS, (FOREIGN, examples.GOAL_TEXTS[0])]

    assert _placed(_example_drafts(goals=swapped)) == _placed(_example_drafts())
    # A repeated goal text does not repeat its questions: the first goal takes them.
    assert _placed(_example_drafts(goals=twice)) == _placed(_example_drafts())


ANSWERED_Q, SKIPPED_Q, OTHER_GOAL_Q = uuid4(), uuid4(), uuid4()
GOAL_ANSWERS = {ANSWERED_Q: AnswerStatus.ANSWERED, SKIPPED_Q: AnswerStatus.SKIPPED}


@pytest.mark.parametrize(
    ("decision", "note", "cited"),
    [
        (Decision.SUFFICIENT, "", [ANSWERED_Q]),
        (Decision.SUFFICIENT, "", [ANSWERED_Q, SKIPPED_Q]),
        (Decision.FOLLOW_UP, "Ask again.", [SKIPPED_Q]),
        (Decision.FOLLOW_UP, "Ask again.", [ANSWERED_Q]),
    ],
)
def test_valid_decisions_pass(decision: Decision, note: str, cited: list[UUID]) -> None:
    validate_decision(decision, note, cited, GOAL_ANSWERS)


@pytest.mark.parametrize(
    ("decision", "note", "cited", "field"),
    [
        (Decision.PENDING, "", [ANSWERED_Q], "decision"),
        (Decision.SUFFICIENT, "", [], "citedQuestionIds"),
        (Decision.SUFFICIENT, "fine", [SKIPPED_Q], "citedQuestionIds"),
        (Decision.FOLLOW_UP, "Ask again.", [], "citedQuestionIds"),
        (Decision.FOLLOW_UP, "  ", [SKIPPED_Q], "note"),
        (Decision.SUFFICIENT, "", [ANSWERED_Q, OTHER_GOAL_Q], "citedQuestionIds"),
        (Decision.SUFFICIENT, "", [ANSWERED_Q, ANSWERED_Q], "citedQuestionIds"),
    ],
)
def test_invalid_decisions_are_rejected(
    decision: Decision, note: str, cited: list[UUID], field: str
) -> None:
    with pytest.raises(ApiError) as caught:
        validate_decision(decision, note, cited, GOAL_ANSWERS)
    assert (caught.value.status, caught.value.code, caught.value.field) == (
        422,
        "validation_error",
        field,
    )


def test_factor_coverage_orders_by_factor_then_position() -> None:
    q1, q2, q3 = uuid4(), uuid4(), uuid4()
    coverage = factor_coverage(
        [
            Coverage(q1, Factor.SELF_EVALUATION, AnswerStatus.SKIPPED),
            Coverage(q2, Factor.APPLICATION, AnswerStatus.ANSWERED),
            Coverage(q3, Factor.SELF_EVALUATION, AnswerStatus.ANSWERED),
        ]
    )

    assert [(c.question_id, c.factor) for c in coverage] == [
        (q2, Factor.APPLICATION),
        (q1, Factor.SELF_EVALUATION),
        (q3, Factor.SELF_EVALUATION),
    ]
