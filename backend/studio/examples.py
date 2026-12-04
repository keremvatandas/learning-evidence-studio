"""The canonical example package "missing-record"."""

from collections.abc import Sequence
from uuid import UUID

from studio.rules import Draft, Factor, normalize_newlines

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


def matches_example(
    title: str, source_filename: str, source_text: str, goal_texts: Sequence[str]
) -> bool:
    """Tell whether an assessment is exactly the canonical example (line endings aside)."""
    return (
        title == TITLE
        and source_filename == SOURCE_FILENAME
        and normalize_newlines(source_text) == SOURCE_TEXT
        and tuple(goal_texts) == GOAL_TEXTS
    )


def example_drafts(goal_ids: Sequence[UUID]) -> list[Draft]:
    """Return the example questions mapped to `goal_ids` (in goal position order)."""
    return [
        Draft(goal_ids[position - 1], factor, prompt, start, end)
        for position, factor, prompt, start, end in QUESTIONS
    ]
