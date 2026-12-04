"""The canonical example package "missing-record"."""

from collections.abc import Sequence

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


def normalize_newlines(text: str) -> str:
    """Turn CRLF and CR line endings into LF."""
    return text.replace("\r\n", "\n").replace("\r", "\n")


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
