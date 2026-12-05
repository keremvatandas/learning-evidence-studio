"""Races between requests on one real SQLite file, made deterministic with pause points."""

import sqlite3
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
import sqlalchemy
from flask import Flask, g
from flask.testing import FlaskClient
from pydantic import BaseModel
from sqlalchemy import event, func, select
from werkzeug.test import TestResponse

from studio import assessments, routes, rules
from studio.app import create_app
from studio.db import read_transaction, write_transaction
from studio.session import delete_session
from studio.tables import assessment
from tests.conftest import approve_example, create_example, review_example, start_session

FIRST = "first-request"


class Pause:
    """Hold the thread named FIRST at a seam until the test releases it."""

    def __init__(self) -> None:
        self.reached = threading.Event()
        self.release = threading.Event()

    def hold(self) -> None:
        if threading.current_thread().name == FIRST and not self.reached.is_set():
            self.reached.set()
            assert self.release.wait(10), "the test never released the paused request"

    def before[**P, R](self, func: Callable[P, R]) -> Callable[P, R]:
        """Wrap `func` so that FIRST pauses just before calling it."""

        def paused(*args: P.args, **kwargs: P.kwargs) -> R:
            self.hold()
            return func(*args, **kwargs)

        return paused


def race[A, B](pause: Pause, first: Callable[[], A], second: Callable[[], B]) -> tuple[A, B]:
    """Run `first` up to its pause, run `second` meanwhile, then let `first` finish."""
    results: dict[str, Any] = {}

    def start(name: str, work: Callable[[], object]) -> threading.Thread:
        thread = threading.Thread(target=lambda: results.update({name: work()}), name=name)
        thread.start()
        return thread

    first_thread = start(FIRST, first)
    assert pause.reached.wait(10), "the first request never reached its pause point"
    second_thread = start("second-request", second)
    # Nothing waits on this: it only gives an unblocked second request time to finish first.
    second_thread.join(0.5)
    pause.release.set()
    for thread in (first_thread, second_thread):
        thread.join(15)
        assert not thread.is_alive()
    return results[FIRST], results["second-request"]


def same_device(app: Flask, client: FlaskClient) -> FlaskClient:
    """Return a second client that shares `client`'s session cookie."""
    other = app.test_client()
    cookie = client.get_cookie("studio_session")
    assert cookie is not None
    other.set_cookie("studio_session", cookie.value)
    return other


def test_answer_cannot_change_after_completion_and_review(
    app: Flask, client: FlaskClient, csrf: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    assessment = approve_example(client, csrf)
    url = f"/api/assessments/{assessment['id']}"
    q1 = assessment["questions"][0]["id"]
    g1 = assessment["goals"][0]["id"]
    saved = client.put(
        f"{url}/answers/{q1}", json={"status": "answered", "text": "First."}, headers=csrf
    )
    assert saved.status_code == 200
    pause = Pause()
    monkeypatch.setattr("studio.interview.validate_answer", pause.before(rules.validate_answer))
    other = same_device(app, client)

    def skip_q1() -> TestResponse:
        return client.put(
            f"{url}/answers/{q1}", json={"status": "skipped", "text": ""}, headers=csrf
        )

    def complete_and_decide() -> tuple[TestResponse, TestResponse]:
        done = other.put(
            f"{url}/completion", json={"revision": 2, "confirmSkipped": True}, headers=csrf
        )
        decided = other.put(
            f"{url}/reviews/{g1}",
            json={"decision": "sufficient", "note": "", "citedQuestionIds": [q1]},
            headers=csrf,
        )
        return done, decided

    answer, (done, decided) = race(pause, skip_q1, complete_and_decide)

    assert answer.status_code in (200, 409)
    if answer.status_code == 409:
        assert answer.get_json()["code"] == "invalid_state"
    assert done.status_code == 200
    goals = client.get(f"{url}/report").get_json()["goals"]
    answers = {q["id"]: q["answer"] for g in goals for q in g["questions"]}
    for goal in goals:
        if goal["review"]["decision"] == "sufficient":
            cited = [answers[qid]["status"] for qid in goal["review"]["citedQuestionIds"]]
            assert "answered" in cited, "a sufficient decision cites no answered question"
        if goal["review"]["decidedAt"] is not None:
            assert all(a["answeredAt"] < goal["review"]["decidedAt"] for a in answers.values())
    assert decided.status_code in (200, 422)


def test_concurrent_reviews_of_one_goal_store_one_whole_request(
    app: Flask, client: FlaskClient, csrf: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    assessment = review_example(client, csrf)
    url = f"/api/assessments/{assessment['id']}"
    g2 = assessment["goals"][1]["id"]
    _q1, q2, q3 = (q["id"] for q in assessment["questions"])
    bodies = [
        {"decision": "follow_up", "note": "First teacher.", "citedQuestionIds": [q2, q3]},
        {"decision": "follow_up", "note": "Second teacher.", "citedQuestionIds": [q3]},
    ]
    pause = Pause()
    monkeypatch.setattr("studio.report.validate_decision", pause.before(rules.validate_decision))
    other = same_device(app, client)

    first, second = race(
        pause,
        lambda: client.put(f"{url}/reviews/{g2}", json=bodies[0], headers=csrf),
        lambda: other.put(f"{url}/reviews/{g2}", json=bodies[1], headers=csrf),
    )

    assert first.status_code == second.status_code == 200
    stored = client.get(f"{url}/report").get_json()["goals"][1]["review"]
    stored_request = {k: stored[k] for k in ("decision", "note", "citedQuestionIds")}
    assert stored_request in bodies


def test_lock_timeout_is_a_clean_503(tmp_path: Path) -> None:
    path = tmp_path / "busy.db"
    app = create_app({"DATABASE_URL": f"sqlite:///{path}", "SQLITE_BUSY_TIMEOUT_MS": 50})
    client = app.test_client()
    csrf = start_session(client)
    example = client.get("/api/example").get_json()
    blocker = sqlite3.connect(path, isolation_level=None)
    blocker.execute("BEGIN IMMEDIATE")
    try:
        write = client.put(
            "/api/assessments/9b0f7c56-4d1e-4f0a-9d2a-0d6c1f7b8e21", json=example, headers=csrf
        )
        read = client.get("/api/session")
    finally:
        blocker.rollback()
        blocker.close()

    assert write.status_code == 503
    assert write.get_json() == {"code": "busy", "message": "The database is busy; try again."}
    assert read.status_code == 200


def _statements_touching_citations(app: Flask, on_statement: Callable[[str], None]) -> None:
    engine = app.extensions["studio.engine"]

    def listener(*args: Any) -> None:
        statement: str = args[2]
        if "review_citation" in statement and statement.lstrip().upper().startswith("SELECT"):
            on_statement(statement)

    event.listen(engine, "after_cursor_execute", listener)


def test_report_pairs_each_decision_with_its_own_citations(
    app: Flask, client: FlaskClient, csrf: dict[str, str]
) -> None:
    assessment = review_example(client, csrf)
    url = f"/api/assessments/{assessment['id']}"
    g2 = assessment["goals"][1]["id"]
    _q1, q2, q3 = (q["id"] for q in assessment["questions"])
    old = {"decision": "follow_up", "note": "Old note.", "citedQuestionIds": [q2, q3]}
    new = {"decision": "sufficient", "note": "New note.", "citedQuestionIds": [q2]}
    assert client.put(f"{url}/reviews/{g2}", json=old, headers=csrf).status_code == 200
    pause = Pause()
    _statements_touching_citations(app, lambda _statement: pause.hold())
    other = same_device(app, client)

    built, replaced = race(
        pause,
        lambda: client.get(f"{url}/report"),
        lambda: other.put(f"{url}/reviews/{g2}", json=new, headers=csrf),
    )

    assert built.status_code == replaced.status_code == 200
    review = built.get_json()["goals"][1]["review"]
    assert {k: review[k] for k in ("decision", "note", "citedQuestionIds")} in (old, new)


def test_report_reads_decisions_and_citations_in_one_select(
    app: Flask, client: FlaskClient, csrf: dict[str, str]
) -> None:
    assessment = review_example(client, csrf)
    url = f"/api/assessments/{assessment['id']}"
    q2 = assessment["questions"][1]["id"]
    body = {"decision": "sufficient", "note": "", "citedQuestionIds": [q2]}
    assert client.put(f"{url}/reviews/{assessment['goals'][1]['id']}", json=body, headers=csrf)
    statements: list[str] = []
    _statements_touching_citations(app, statements.append)

    assert client.get(f"{url}/report").status_code == 200

    assert len(statements) == 1
    assert "review.decision" in statements[0]


def test_concurrent_identical_creates_both_get_the_record(
    app: Flask, client: FlaskClient, csrf: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    example = client.get("/api/example").get_json()
    url = "/api/assessments/3f2b8c1e-5a6d-4e7f-8a9b-0c1d2e3f4a5b"
    pause = Pause()
    monkeypatch.setattr("studio.assessments.insert", pause.before(sqlalchemy.insert))
    other = same_device(app, client)

    first, second = race(
        pause,
        lambda: client.put(url, json=example, headers=csrf),
        lambda: other.put(url, json=example, headers=csrf),
    )

    assert sorted([first.status_code, second.status_code]) == [200, 201]
    assert first.get_json() == second.get_json()


def test_create_after_its_session_is_reset_is_a_csrf_failure(
    app: Flask, client: FlaskClient, csrf: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Start over in another tab deletes the session after this request has loaded it."""
    example = client.get("/api/example").get_json()
    real_parse = routes._parse

    def reset_then_parse[M: BaseModel](model: type[M]) -> M:
        with write_transaction() as conn:
            delete_session(conn, g.studio_session.id)
        return real_parse(model)

    monkeypatch.setattr(routes, "_parse", reset_then_parse)

    response = client.put(f"/api/assessments/{uuid4()}", json=example, headers=csrf)

    assert response.status_code == 403
    assert response.get_json() == {
        "code": "csrf_failed",
        "message": "Missing or invalid CSRF token.",
    }
    with app.app_context(), read_transaction() as conn:
        assert conn.execute(select(func.count()).select_from(assessment)).scalar_one() == 0


def test_second_start_over_does_not_expire_the_next_session_cookie(
    client: FlaskClient, csrf: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two tabs start over together; the first has already deleted the session."""
    real_session_id = routes._session_id

    def first_tab_wins() -> str:
        session_id = real_session_id()
        with write_transaction() as conn:
            delete_session(conn, session_id)
        return session_id

    monkeypatch.setattr(routes, "_session_id", first_tab_wins)

    response = client.delete("/api/session", headers=csrf)

    assert response.status_code == 403
    assert response.get_json()["code"] == "csrf_failed"
    assert "Set-Cookie" not in response.headers


@pytest.mark.parametrize(
    ("same_id", "status", "code"), [(True, 200, None), (False, 409, "assessment_exists")]
)
def test_create_that_loses_a_race_to_the_unique_constraint(
    client: FlaskClient,
    csrf: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
    same_id: bool,
    status: int,
    code: str | None,
) -> None:
    """Without SQLite's write lock (PostgreSQL), a create can miss a row committed meanwhile."""
    created = create_example(client, csrf)
    example = client.get("/api/example").get_json()
    real_stored = assessments._stored
    calls: list[object] = []

    def blind_first_check(*args: Any) -> object:
        calls.append(args)
        return None if len(calls) == 1 else real_stored(*args)

    monkeypatch.setattr(assessments, "_stored", blind_first_check)
    target = created["id"] if same_id else "7c4d2e1f-0a9b-4c8d-9e7f-6a5b4c3d2e1f"

    response = client.put(f"/api/assessments/{target}", json=example, headers=csrf)

    assert len(calls) == 2  # the insert failed and the stored state was read again
    assert response.status_code == status
    if code is None:
        assert response.get_json() == created
    else:
        assert response.get_json()["code"] == code
    assert client.get("/api/session").get_json()["assessment"]["id"] == created["id"]


@pytest.mark.parametrize("first", ["edit", "approve"])
def test_edit_and_approval_of_one_revision_store_exactly_one(
    app: Flask,
    client: FlaskClient,
    csrf: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
    first: str,
) -> None:
    created = create_example(client, csrf)
    url = f"/api/assessments/{created['id']}"
    questions = client.post(
        f"{url}/drafts", json={"revision": 1, "mode": "offline"}, headers=csrf
    ).get_json()["questions"]
    example = client.get("/api/example").get_json()
    pause = Pause()
    # Both requests pause just before their conditional update, holding the write lock.
    monkeypatch.setattr("studio.assessments.update", pause.before(sqlalchemy.update))
    other = same_device(app, client)
    requests = {
        "edit": lambda: client.put(
            f"{url}/setup", json={"revision": 1, **example, "title": "Edited"}, headers=csrf
        ),
        "approve": lambda: other.put(
            f"{url}/interview", json={"revision": 1, "questions": questions}, headers=csrf
        ),
    }
    second = "approve" if first == "edit" else "edit"

    winner, loser = race(pause, requests[first], requests[second])

    assert winner.status_code == 200
    assert loser.status_code == 409
    stored = client.get(url).get_json()
    if first == "edit":
        assert loser.get_json()["code"] == "stale_revision"
        assert (stored["state"], stored["revision"], stored["title"]) == ("setup", 2, "Edited")
        assert stored["questions"] == []
    else:
        assert loser.get_json()["code"] == "invalid_state"
        assert (stored["state"], stored["revision"], stored["title"]) == (
            "interview",
            2,
            created["title"],
        )
        assert stored["goals"] == created["goals"]
