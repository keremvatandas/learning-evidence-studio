"""The canonical example package "missing-record"."""

from collections.abc import Sequence
from uuid import UUID

from studio.rules import Draft, Factor, normalize_newlines
from studio.schemas import AssessmentIn, GoalIn

TITLE = "Reservation lookup"
SOURCE_FILENAME = "reservation.py"
SOURCE_TEXT = (
    "def get_reservation(key):\n"
    "    row = store.get(key)\n"
    "    if row is None:\n"
    '        return {"error": "missing"}, 404\n'
    '    return {"id": row.id}, 200\n'
)
GOAL_TEXTS = (
    "Explain how a missing reservation is handled and justify the response.",
    "Handle a temporary store failure: propose a change and a test for the new behaviour.",
)
# (goal position, factor, prompt, first line, last line)
QUESTIONS = (
    (1, Factor.KNOWLEDGE, "Why does a missing reservation return 404?", 3, 4),
    (2, Factor.APPLICATION, "How would you handle a temporary store failure?", 2, 2),
    (2, Factor.SELF_EVALUATION, "Which assumption would your new test check?", 2, 2),
)


def example_package() -> AssessmentIn:
    """Build the same valid assessment for the setup screen and the demo installer."""
    return AssessmentIn(
        title=TITLE,
        source_filename=SOURCE_FILENAME,
        source_text=SOURCE_TEXT,
        goals=[GoalIn(text=text) for text in GOAL_TEXTS],
    )


def example_drafts(
    title: str,
    source_filename: str,
    source_text: str,
    goals: Sequence[tuple[UUID, str]],
) -> list[Draft]:
    """Return the example questions that still fit an assessment's package.

    The list is empty unless the title, file name and source text (line endings aside) are
    the example's: the questions point at its lines. Then each example goal's questions go
    to the first goal (id, text) with its exact text, so a goal added or changed, or a later
    goal repeating that text, gets none.
    """
    package = (title, source_filename, normalize_newlines(source_text))
    if package != (TITLE, SOURCE_FILENAME, SOURCE_TEXT):
        return []
    ids: dict[int, UUID] = {}
    for goal_id, text in goals:
        if text in GOAL_TEXTS:
            ids.setdefault(GOAL_TEXTS.index(text) + 1, goal_id)
    return [
        Draft(ids[position], factor, prompt, start, end)
        for position, factor, prompt, start, end in QUESTIONS
        if position in ids
    ]
