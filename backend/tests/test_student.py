"""Student sign-in grants a single assessment without teacher privileges."""

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from flask import Flask
from flask.testing import FlaskClient
from sqlalchemy import update

from studio.db import write_transaction
from studio.tables import student_access
from tests.conftest import anonymous_csrf, approve_example, start_session


def _issue(client: FlaskClient, csrf: dict[str, str], assessment: dict[str, Any]) -> str:
    response = client.post(f"/api/assessments/{assessment['id']}/student-code", headers=csrf)
    assert response.status_code == 200
    code: str = response.get_json()["code"]
    return code


def test_student_interview_and_teacher_permissions_remain_separate(app: Flask) -> None:
    teacher = app.test_client()
    teacher_csrf = start_session(teacher)
    approved = approve_example(teacher, teacher_csrf)
    other = approve_example(teacher, teacher_csrf)
    code = _issue(teacher, teacher_csrf, approved)
    learner = app.test_client()
    initial = anonymous_csrf(learner)
    signed_in = learner.post("/api/auth/student", json={"code": code}, headers=initial)
    assert signed_in.status_code == 200
    session = signed_in.get_json()
    assert session["teacher"] is None
    assert session["student"] == {"assessmentId": approved["id"]}
    assert session["csrfToken"] != initial["X-CSRF-Token"]
    assert learner.get("/api/session").get_json() == session
    csrf = {"X-CSRF-Token": session["csrfToken"]}
    assert learner.get("/api/student/assessment").get_json()["id"] == approved["id"]
    assert learner.get("/api/assessments").status_code == 401
    assert learner.get("/api/teacher/settings/ai").status_code == 401
    assert learner.put("/api/teacher/settings/ai", json={}, headers=csrf).status_code == 401
    assert learner.delete("/api/teacher/settings/ai", headers=csrf).status_code == 401
    assert (
        learner.post(f"/api/assessments/{approved['id']}/drafts", json={}, headers=csrf).status_code
        == 401
    )
    assert learner.get(f"/api/assessments/{approved['id']}/report").status_code == 401
    goal = approved["goals"][0]["id"]
    assert (
        learner.put(
            f"/api/assessments/{approved['id']}/reviews/{goal}", json={}, headers=csrf
        ).status_code
        == 401
    )
    foreign_question = other["questions"][0]["id"]
    answer = {"status": "answered", "text": "My evidence."}
    assert (
        learner.put(
            f"/api/student/answers/{foreign_question}", json=answer, headers=csrf
        ).status_code
        == 404
    )
    question = approved["questions"][0]["id"]
    assert (
        learner.put(f"/api/student/answers/{question}", json=answer, headers=csrf).status_code
        == 200
    )
    finished = learner.put(
        "/api/student/completion",
        json={"revision": 2, "confirmSkipped": True},
        headers=csrf,
    )
    assert finished.status_code == 200
    assert learner.get("/api/student/assessment").get_json()["state"] == "review"
    report = teacher.get(f"/api/assessments/{approved['id']}/report").get_json()
    assert report["goals"][0]["questions"][0]["answer"]["text"] == answer["text"]
    reuse = app.test_client()
    assert (
        reuse.post(
            "/api/auth/student", json={"code": code}, headers=anonymous_csrf(reuse)
        ).status_code
        == 401
    )


def test_new_code_revokes_old_student_access_and_expired_codes_fail(app: Flask) -> None:
    teacher = app.test_client()
    csrf = start_session(teacher)
    assessment = approve_example(teacher, csrf)
    learner = app.test_client()
    existing = _issue(teacher, csrf, assessment)
    signed_in = learner.post(
        "/api/auth/student", json={"code": existing}, headers=anonymous_csrf(learner)
    )
    assert signed_in.status_code == 200
    replay = app.test_client()
    assert (
        replay.post(
            "/api/auth/student", json={"code": existing}, headers=anonymous_csrf(replay)
        ).status_code
        == 401
    )

    replacement = _issue(teacher, csrf, assessment)
    assert replacement != existing
    assert learner.get("/api/student/assessment").status_code == 401
    assert "student" not in learner.get("/api/session").get_json()
    with app.app_context(), write_transaction() as conn:
        conn.execute(
            update(student_access).values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
        )
    expired = learner.post(
        "/api/auth/student", json={"code": replacement}, headers=anonymous_csrf(learner)
    )
    assert expired.get_json()["code"] == "invalid_student_code"


def test_fresh_interview_does_not_inherit_the_previous_students_answers(app: Flask) -> None:
    teacher = app.test_client()
    csrf = start_session(teacher)
    original = approve_example(teacher, csrf)
    base = f"/api/assessments/{original['id']}"
    first = app.test_client()
    signed_in = first.post(
        "/api/auth/student",
        json={"code": _issue(teacher, csrf, original)},
        headers=anonymous_csrf(first),
    )
    saved = first.put(
        f"/api/student/answers/{original['questions'][0]['id']}",
        json={"status": "answered", "text": "First learner evidence."},
        headers={"X-CSRF-Token": signed_in.get_json()["csrfToken"]},
    )
    assert saved.status_code == 200
    rejected = teacher.post(f"{base}/student-code", headers=csrf)
    assert rejected.status_code == 409
    assert rejected.get_json()["code"] == "student_answers_exist"
    outsider = app.test_client()
    assert outsider.post(f"{base}/copy", headers=start_session(outsider)).status_code == 404

    copy_url = f"{base}/copies/{uuid4()}"
    response = teacher.put(copy_url, headers=csrf)
    assert response.status_code == 201
    copied = response.get_json()
    assert copied["id"] != original["id"]
    assert [q["prompt"] for q in copied["questions"]] == [
        q["prompt"] for q in original["questions"]
    ]
    assert {q["id"] for q in copied["questions"]}.isdisjoint(q["id"] for q in original["questions"])
    second = app.test_client()
    result = second.post(
        "/api/auth/student",
        json={"code": _issue(teacher, csrf, copied)},
        headers=anonymous_csrf(second),
    )
    assert result.status_code == 200
    assert second.get("/api/student/assessment").get_json()["answers"] == []
    assert first.get("/api/student/assessment").get_json()["answers"][0] == saved.get_json()
    second_answer = second.put(
        f"/api/student/answers/{copied['questions'][0]['id']}",
        json={"status": "answered", "text": "Second learner evidence."},
        headers={"X-CSRF-Token": result.get_json()["csrfToken"]},
    )
    assert second_answer.status_code == 200
    replay = teacher.put(copy_url, headers=csrf)
    assert replay.status_code == 200
    assert replay.get_json()["id"] == copied["id"]
    assert replay.get_json()["answers"] == [second_answer.get_json()]
    listed = teacher.get("/api/assessments").get_json()["assessments"]
    assert {item["id"] for item in listed} == {original["id"], copied["id"]}


def test_unused_code_cannot_open_an_interview_answered_on_the_teachers_device(app: Flask) -> None:
    teacher = app.test_client()
    csrf = start_session(teacher)
    assessment = approve_example(teacher, csrf)
    code = _issue(teacher, csrf, assessment)
    question_id = assessment["questions"][0]["id"]
    assert (
        teacher.put(
            f"/api/assessments/{assessment['id']}/answers/{question_id}",
            json={"status": "skipped", "text": ""},
            headers=csrf,
        ).status_code
        == 200
    )
    visitor = app.test_client()
    assert (
        visitor.post(
            "/api/auth/student", json={"code": code}, headers=anonymous_csrf(visitor)
        ).status_code
        == 401
    )


def test_supervised_handoff_keeps_saved_answers_and_ends_separate_access(app: Flask) -> None:
    teacher = app.test_client()
    csrf = start_session(teacher)
    assessment = approve_example(teacher, csrf)
    base = f"/api/assessments/{assessment['id']}"
    learner = app.test_client()
    signed_in = learner.post(
        "/api/auth/student",
        json={"code": _issue(teacher, csrf, assessment)},
        headers=anonymous_csrf(learner),
    )
    question_id = assessment["questions"][0]["id"]
    saved = learner.put(
        f"/api/student/answers/{question_id}",
        json={"status": "answered", "text": "Saved on the student's device."},
        headers={"X-CSRF-Token": signed_in.get_json()["csrfToken"]},
    )
    assert saved.status_code == 200

    handoff = teacher.post(f"{base}/supervised-interview", headers=csrf)
    assert handoff.status_code == 200
    assert handoff.get_json()["answers"] == [saved.get_json()]
    assert learner.get("/api/student/assessment").status_code == 401
    assert (
        teacher.put(
            f"{base}/answers/{assessment['questions'][1]['id']}",
            json={"status": "skipped", "text": ""},
            headers=csrf,
        ).status_code
        == 200
    )
