"""Integration tests for drafting, approving, answering and completing."""

from typing import Any
from uuid import uuid4

from flask import Flask
from flask.testing import FlaskClient

from tests.conftest import approve_example, create_example, start_session


def _url(assessment: dict[str, Any], suffix: str = "") -> str:
    return f"/api/assessments/{assessment['id']}{suffix}"


def _drafts(client: FlaskClient, csrf: dict[str, str], assessment: dict[str, Any]) -> Any:
    return client.post(
        _url(assessment, "/drafts"), json={"revision": 1, "mode": "offline"}, headers=csrf
    )


def test_drafts_for_the_example_are_offline_and_not_stored(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    created = create_example(client, csrf)
    goal_1, goal_2 = (goal["id"] for goal in created["goals"])

    response = _drafts(client, csrf, created)

    assert response.status_code == 200
    body = response.get_json()
    assert body["mode"] == "offline"
    assert [
        (q["goalId"], q["factor"], q["lineStart"], q["lineEnd"]) for q in body["questions"]
    ] == [
        (goal_1, "knowledge", 3, 4),
        (goal_2, "application", 2, 2),
        (goal_2, "self_evaluation", 2, 2),
    ]
    assert client.get(_url(created)).get_json() == created


def test_drafts_for_other_material_are_manual(client: FlaskClient, csrf: dict[str, str]) -> None:
    example = client.get("/api/example").get_json()
    example["title"] = "My own lesson"
    created = client.put(f"/api/assessments/{uuid4()}", json=example, headers=csrf).get_json()

    response = _drafts(client, csrf, created)

    assert response.get_json() == {"mode": "manual", "questions": []}


def test_drafts_with_a_stale_revision_conflict(client: FlaskClient, csrf: dict[str, str]) -> None:
    created = create_example(client, csrf)

    response = client.post(
        _url(created, "/drafts"), json={"revision": 0, "mode": "offline"}, headers=csrf
    )

    assert response.status_code == 409
    assert response.get_json()["code"] == "stale_revision"


def test_approving_moves_to_interview(client: FlaskClient, csrf: dict[str, str]) -> None:
    created = create_example(client, csrf)
    questions = _drafts(client, csrf, created).get_json()["questions"]

    response = client.put(
        _url(created, "/interview"), json={"revision": 1, "questions": questions}, headers=csrf
    )

    assert response.status_code == 200
    body = response.get_json()
    assert (body["state"], body["revision"]) == ("interview", 2)
    assert [q["position"] for q in body["questions"]] == [1, 2, 3]
    stored = client.get(_url(created)).get_json()
    assert stored["questions"] == body["questions"]
    assert (stored["state"], stored["revision"]) == ("interview", 2)
    again = client.put(
        _url(created, "/interview"), json={"revision": 2, "questions": questions}, headers=csrf
    )
    assert (again.status_code, again.get_json()["code"]) == (409, "invalid_state")
    assert _drafts(client, csrf, created).get_json()["code"] == "invalid_state"


def test_stale_approval_changes_nothing(client: FlaskClient, csrf: dict[str, str]) -> None:
    created = create_example(client, csrf)
    questions = _drafts(client, csrf, created).get_json()["questions"]

    response = client.put(
        _url(created, "/interview"), json={"revision": 7, "questions": questions}, headers=csrf
    )

    assert (response.status_code, response.get_json()["code"]) == (409, "stale_revision")
    assert client.get(_url(created)).get_json() == created


def test_an_edited_set_of_three_starts_the_interview(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    created = create_example(client, csrf)
    q1, q2, q3 = _drafts(client, csrf, created).get_json()["questions"]
    added = q1 | {"factor": "application", "prompt": "Change line 4.", "lineStart": 4}
    edited = [q2 | {"prompt": "What would you retry?"}, q3, added]  # four, Q1 removed

    response = client.put(
        _url(created, "/interview"), json={"revision": 1, "questions": edited}, headers=csrf
    )

    assert response.status_code == 200
    stored = client.get(_url(created)).get_json()
    assert stored["state"] == "interview"
    assert [
        (q["position"], q["goalId"], q["factor"], q["prompt"], q["lineStart"], q["lineEnd"])
        for q in stored["questions"]
    ] == [
        (i, q["goalId"], q["factor"], q["prompt"], q["lineStart"], q["lineEnd"])
        for i, q in enumerate(edited, start=1)
    ]


def test_hand_written_questions_start_an_edited_assignment(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    example = client.get("/api/example").get_json()
    created = client.put(
        f"/api/assessments/{uuid4()}", json=example | {"title": "My own lesson"}, headers=csrf
    ).get_json()
    assert _drafts(client, csrf, created).get_json() == {"mode": "manual", "questions": []}
    g1, g2 = (goal["id"] for goal in created["goals"])
    written = [
        {"goalId": g1, "factor": "knowledge", "prompt": "Why 404?", "lineStart": 3, "lineEnd": 4},
        {"goalId": g2, "factor": "application", "prompt": "Retry?", "lineStart": 2, "lineEnd": 2},
        {
            "goalId": g2,
            "factor": "self_evaluation",
            "prompt": "Test?",
            "lineStart": 1,
            "lineEnd": 5,
        },
    ]

    response = client.put(
        _url(created, "/interview"), json={"revision": 1, "questions": written}, headers=csrf
    )

    assert (response.status_code, response.get_json()["state"]) == (200, "interview")


def test_invalid_question_sets_are_rejected(client: FlaskClient, csrf: dict[str, str]) -> None:
    created = create_example(client, csrf)
    questions = _drafts(client, csrf, created).get_json()["questions"]
    q1, q2, q3 = questions
    cases = [
        ([q1 | {"goalId": str(uuid4())}, q2, q3], "questions.0.goalId", None),
        ([q2, q2, q3], "questions", "Every goal needs at least one question."),
        ([q1 | {"lineEnd": 6}, q2, q3], "questions.0.lineEnd", "The range goes beyond the source."),
        ([q1 | {"lineStart": 0}, q2, q3], "questions.0.lineStart", "Use 1 or more."),
        ([q1 | {"lineStart": None}, q2, q3], "questions.0.lineStart", "Enter a whole number."),
        ([q1, q2 | {"lineEnd": 2.5}, q3], "questions.1.lineEnd", "Enter a whole number."),
        ([q1, q2 | {"factor": "opinion"}, q3], "questions.1.factor", None),
        (
            [q1, q2 | {"prompt": "   "}, q3],
            "questions.1.prompt",
            "Enter some text, not only spaces.",
        ),
        ([q1, q2, q3 | {"prompt": "x" * 501}], "questions.2.prompt", "Use at most 500 characters."),
        ([q1, q2], "questions", "Add at least 3 questions."),
        ([q1, q2, q3, q1, q2, q3], "questions", "Keep at most 5 questions."),
    ]

    for submitted, field, message in cases:
        response = client.put(
            _url(created, "/interview"),
            json={"revision": 1, "questions": submitted},
            headers=csrf,
        )
        body = response.get_json()
        assert (response.status_code, body.get("field")) == (422, field)
        if message is not None:
            assert body["message"] == message
    assert client.get(_url(created)).get_json() == created


def test_answers_are_upserted_and_validated(client: FlaskClient, csrf: dict[str, str]) -> None:
    assessment = approve_example(client, csrf)
    q1 = assessment["questions"][0]["id"]
    url = _url(assessment, f"/answers/{q1}")

    first = client.put(url, json={"status": "answered", "text": "draft"}, headers=csrf)
    second = client.put(url, json={"status": "answered", "text": "Because..."}, headers=csrf)
    blank = client.put(url, json={"status": "answered", "text": "  "}, headers=csrf)
    skipped_with_text = client.put(url, json={"status": "skipped", "text": "x"}, headers=csrf)
    unknown = client.put(
        _url(assessment, f"/answers/{uuid4()}"),
        json={"status": "skipped", "text": ""},
        headers=csrf,
    )

    assert first.status_code == second.status_code == 200
    body = second.get_json()
    assert (body["questionId"], body["status"], body["text"]) == (q1, "answered", "Because...")
    assert client.get(_url(assessment)).get_json()["answers"] == [body]
    assert (blank.status_code, blank.get_json()["field"]) == (422, "text")
    assert (skipped_with_text.status_code, skipped_with_text.get_json()["field"]) == (422, "text")
    assert unknown.status_code == 404


def test_answering_before_the_interview_is_rejected(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    created = create_example(client, csrf)

    response = client.put(
        _url(created, f"/answers/{uuid4()}"), json={"status": "skipped", "text": ""}, headers=csrf
    )

    assert (response.status_code, response.get_json()["code"]) == (409, "invalid_state")


def test_completion_requires_confirming_skips(client: FlaskClient, csrf: dict[str, str]) -> None:
    assessment = approve_example(client, csrf)
    q1, q2, q3 = (q["id"] for q in assessment["questions"])
    client.put(
        _url(assessment, f"/answers/{q1}"), json={"status": "answered", "text": "A"}, headers=csrf
    )

    refused = client.put(
        _url(assessment, "/completion"),
        json={"revision": 2, "confirmSkipped": False},
        headers=csrf,
    )
    stale = client.put(
        _url(assessment, "/completion"),
        json={"revision": 1, "confirmSkipped": True},
        headers=csrf,
    )

    assert (refused.status_code, refused.get_json()["code"]) == (409, "unanswered_questions")
    assert (stale.status_code, stale.get_json()["code"]) == (409, "stale_revision")
    unchanged = client.get(_url(assessment)).get_json()
    assert (unchanged["state"], unchanged["revision"], len(unchanged["answers"])) == (
        "interview",
        2,
        1,
    )

    done = client.put(
        _url(assessment, "/completion"),
        json={"revision": 2, "confirmSkipped": True},
        headers=csrf,
    )

    assert done.status_code == 200
    assert done.get_json() == {"state": "review", "revision": 3}
    answers = client.get(_url(assessment)).get_json()["answers"]
    assert [(a["questionId"], a["status"], a["text"]) for a in answers] == [
        (q1, "answered", "A"),
        (q2, "skipped", ""),
        (q3, "skipped", ""),
    ]
    late = client.put(
        _url(assessment, f"/answers/{q2}"), json={"status": "answered", "text": "B"}, headers=csrf
    )
    assert (late.status_code, late.get_json()["code"]) == (409, "invalid_state")


def test_completion_with_an_out_of_range_revision_is_stale(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    assessment = approve_example(client, csrf)

    # 2**63 does not fit an SQLite integer: it must read as stale, not crash.
    response = client.put(
        _url(assessment, "/completion"),
        json={"revision": 2**63, "confirmSkipped": True},
        headers=csrf,
    )

    assert (response.status_code, response.get_json()["code"]) == (409, "stale_revision")
    unchanged = client.get(_url(assessment)).get_json()
    assert (unchanged["state"], unchanged["revision"]) == ("interview", 2)


def test_other_session_cannot_answer(app: Flask, client: FlaskClient, csrf: dict[str, str]) -> None:
    assessment = approve_example(client, csrf)
    other = app.test_client()
    q1 = assessment["questions"][0]["id"]

    response = other.put(
        _url(assessment, f"/answers/{q1}"),
        json={"status": "answered", "text": "mine"},
        headers=start_session(other),
    )

    assert response.status_code == 404
    assert client.get(_url(assessment)).get_json()["answers"] == []


def _report_answers(client: FlaskClient, assessment: dict[str, Any]) -> list[tuple[str, Any]]:
    """Each question's answer as the report shows it; a duplicate shows twice."""
    report = client.get(_url(assessment, "/report")).get_json()
    return [(q["id"], q["answer"]) for g in report["goals"] for q in g["questions"]]


def test_a_repeated_completion_conflicts_and_skips_nothing_again(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    assessment = approve_example(client, csrf)
    q1, q2, q3 = (q["id"] for q in assessment["questions"])
    client.put(
        _url(assessment, f"/answers/{q1}"), json={"status": "answered", "text": "A"}, headers=csrf
    )
    completion = {"revision": 2, "confirmSkipped": True}
    first = client.put(_url(assessment, "/completion"), json=completion, headers=csrf)
    assert first.status_code == 200
    before = _report_answers(client, assessment)

    # A retry whose first answer was lost resends the same request.
    again = client.put(_url(assessment, "/completion"), json=completion, headers=csrf)

    assert (again.status_code, again.get_json()["code"]) == (409, "invalid_state")
    after = _report_answers(client, assessment)
    assert after == before
    assert [(qid, answer["status"]) for qid, answer in after] == [
        (q1, "answered"),
        (q2, "skipped"),
        (q3, "skipped"),
    ]


def test_answering_after_completion_keeps_the_stored_answer(
    client: FlaskClient, csrf: dict[str, str]
) -> None:
    assessment = approve_example(client, csrf)
    q1 = assessment["questions"][0]["id"]
    url = _url(assessment, f"/answers/{q1}")
    client.put(url, json={"status": "answered", "text": "A"}, headers=csrf)
    client.put(
        _url(assessment, "/completion"), json={"revision": 2, "confirmSkipped": True}, headers=csrf
    )
    before = _report_answers(client, assessment)

    late = client.put(url, json={"status": "answered", "text": "Changed"}, headers=csrf)

    assert (late.status_code, late.get_json()["code"]) == (409, "invalid_state")
    assert _report_answers(client, assessment) == before
    assert before[0][1]["text"] == "A"
