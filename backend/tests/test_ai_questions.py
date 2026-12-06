"""Exercise the live drafting route with a provider response at the HTTP boundary."""

import json
from pathlib import Path
from stat import S_IMODE
from typing import Any
from unittest.mock import MagicMock

import pytest
from flask import Flask
from flask.testing import FlaskClient
from sqlalchemy import select
from werkzeug.test import TestResponse

from studio import ai_questions
from studio.app import create_app
from studio.db import read_transaction
from studio.tables import teacher_ai_settings
from tests.conftest import create_example, start_session

KEY = "test-provider-key"


def _questions() -> list[dict[str, Any]]:
    return [
        {
            "goalNumber": 1,
            "factor": "knowledge",
            "prompt": "Why 404?",
            "lineStart": 3,
            "lineEnd": 4,
            "difficulty": "basic",
        },
        {
            "goalNumber": 2,
            "factor": "application",
            "prompt": "What could fail?",
            "lineStart": 2,
            "lineEnd": 2,
            "difficulty": "intermediate",
        },
        {
            "goalNumber": 2,
            "factor": "self_evaluation",
            "prompt": "What would you test?",
            "lineStart": 2,
            "lineEnd": 2,
            "difficulty": "advanced",
        },
    ]


def _completion(questions: list[dict[str, Any]]) -> bytes:
    message = {"content": json.dumps({"questions": questions})}
    return json.dumps({"choices": [{"finish_reason": "stop", "message": message}]}).encode()


@pytest.fixture
def provider(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    connection = MagicMock()
    response = connection.getresponse.return_value.__enter__.return_value
    response.status = 200
    response.read.return_value = _completion(_questions())
    constructor = MagicMock(return_value=connection)
    monkeypatch.setattr(ai_questions, "HTTPSConnection", constructor)
    return constructor


@pytest.fixture
def ai_app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, provider: MagicMock) -> Flask:
    monkeypatch.setenv("STUDIO_AI_PROVIDER", "openai")
    monkeypatch.setenv("STUDIO_AI_API_KEY", KEY)
    monkeypatch.setenv("STUDIO_AI_MODEL", "draft-test-model")
    monkeypatch.setenv("STUDIO_AI_BASE_URL", "https://provider.example/v1")
    return create_app({"TESTING": True, "DATABASE_URL": f"sqlite:///{tmp_path / 'ai.db'}"})


def _draft(
    client: FlaskClient, csrf: dict[str, str], assessment: dict[str, Any], mode: str = "ai"
) -> TestResponse:
    return client.post(
        f"/api/assessments/{assessment['id']}/drafts",
        json={"revision": assessment["revision"], "mode": mode},
        headers=csrf,
    )


def test_ai_requests_are_opt_in_and_drafts_remain_editable(
    ai_app: Flask, provider: MagicMock
) -> None:
    client = ai_app.test_client()
    csrf = start_session(client)
    assessment = create_example(client, csrf)

    offline = _draft(client, csrf, assessment, "offline")
    assert offline.get_json()["aiAvailable"] is True
    assert offline.get_json()["mode"] == "offline"
    provider.assert_not_called()

    response = _draft(client, csrf, assessment)

    assert response.status_code == 200
    body = response.get_json()
    assert body["mode"] == "ai"
    assert body["questions"][0] == {
        "goalId": assessment["goals"][0]["id"],
        "factor": "knowledge",
        "prompt": "Why 404?",
        "lineStart": 3,
        "lineEnd": 4,
        "difficulty": "basic",
    }
    url = f"/api/assessments/{assessment['id']}"
    assert client.get(url).get_json() == assessment
    body["questions"][0]["prompt"] = "Explain why you chose the 404 response."
    body["questions"][0]["difficulty"] = "intermediate"
    approved = client.put(
        f"{url}/interview", json={"revision": 1, "questions": body["questions"]}, headers=csrf
    )
    assert approved.status_code == 200
    assert approved.get_json()["questions"][0]["prompt"] == body["questions"][0]["prompt"]
    assert approved.get_json()["questions"][0]["difficulty"] == "intermediate"
    assert client.get(url).get_json()["questions"][0]["difficulty"] == "intermediate"
    completed = client.put(
        f"{url}/completion", json={"revision": 2, "confirmSkipped": True}, headers=csrf
    )
    assert completed.status_code == 200
    report = client.get(f"{url}/report").get_json()
    assert report["goals"][0]["questions"][0]["difficulty"] == "intermediate"

    provider.assert_called_once_with("provider.example", None, timeout=20)
    args, kwargs = provider.return_value.request.call_args
    assert args == ("POST", "/v1/chat/completions")
    assert kwargs["headers"]["Authorization"] == f"Bearer {KEY}"
    payload = json.loads(kwargs["body"])
    assert payload["model"] == "draft-test-model"
    assert "P-MFA" in payload["messages"][0]["content"]
    content = json.loads(payload["messages"][1]["content"])
    assert set(content) == {"learningGoals", "submission"}
    assert content["submission"].splitlines()[-1].startswith("5: ")
    assert content["learningGoals"][0] == {"number": 1, "text": assessment["goals"][0]["text"]}
    assert KEY.encode() not in response.data
    assert assessment["id"] not in payload["messages"][1]["content"]


@pytest.mark.parametrize("stop_reason", ["end_turn", "max_tokens", "refusal"])
def test_claude_uses_the_native_messages_api(
    provider: MagicMock,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    stop_reason: str,
) -> None:
    monkeypatch.setenv("STUDIO_AI_PROVIDER", "anthropic")
    monkeypatch.setenv("STUDIO_AI_API_KEY", KEY)
    monkeypatch.delenv("STUDIO_AI_MODEL", raising=False)
    monkeypatch.delenv("STUDIO_AI_BASE_URL", raising=False)
    app = create_app({"TESTING": True, "DATABASE_URL": f"sqlite:///{tmp_path / 'claude.db'}"})
    client = app.test_client()
    csrf = start_session(client)
    assessment = create_example(client, csrf)
    response = provider.return_value.getresponse.return_value.__enter__.return_value
    response.read.return_value = json.dumps(
        {
            "stop_reason": stop_reason,
            "content": [
                {"type": "thinking", "thinking": "provider-only text"},
                {"type": "text", "text": json.dumps({"questions": _questions()})},
            ],
        }
    ).encode()

    drafted = _draft(client, csrf, assessment)

    provider.assert_called_once_with("api.anthropic.com", None, timeout=20)
    args, kwargs = provider.return_value.request.call_args
    assert args == ("POST", "/v1/messages")
    assert kwargs["headers"] == {
        "x-api-key": KEY,
        "anthropic-version": "2026-10-21",
        "Content-Type": "application/json",
    }
    payload = json.loads(kwargs["body"])
    assert payload["model"] == "claude-haiku-5-5"
    assert payload["max_tokens"] == 2400
    assert payload["system"]
    assert [message["role"] for message in payload["messages"]] == ["user"]
    assert payload["output_config"]["effort"] == "low"
    output = payload["output_config"]["format"]
    assert output["type"] == "json_schema"
    properties = output["schema"]["$defs"]["_Question"]["properties"]
    assert set(properties) == {
        "goalNumber",
        "factor",
        "prompt",
        "lineStart",
        "lineEnd",
        "difficulty",
    }
    assert "minimum" not in properties["lineStart"]
    assert "maxLength" not in properties["prompt"]
    assert KEY.encode() not in drafted.data
    assert b"provider-only text" not in drafted.data

    if stop_reason == "end_turn":
        assert drafted.status_code == 200
        assert drafted.get_json()["questions"][0]["goalId"] == assessment["goals"][0]["id"]
    else:
        assert drafted.status_code == 503
        assert drafted.get_json()["code"] == "ai_unavailable"


@pytest.mark.parametrize(
    ("provider_name", "base_url"),
    [
        ("anthropic", "https://api.openai.com/v1"),
        ("minimax", "https://api.anthropic.com/v1"),
        ("openai", "https://api.minimax.io/v1"),
    ],
)
def test_a_provider_key_is_never_sent_to_the_other_official_endpoint(
    provider_name: str, base_url: str
) -> None:
    with pytest.raises(ValueError, match="different AI provider"):
        ai_questions.QuestionGenerator(provider_name, KEY, base_url=base_url)


@pytest.mark.parametrize(
    ("key_source", "model", "fenced", "finish_reason"),
    [
        ("teacher", None, True, "stop"),
        ("teacher", "MiniMax-M4", False, "stop"),
        ("server", None, False, "stop"),
        ("server", None, False, "length"),
    ],
)
def test_minimax_drafts_from_the_final_answer(
    app: Flask,
    provider: MagicMock,
    key_source: str,
    model: str | None,
    fenced: bool,
    finish_reason: str,
) -> None:
    if key_source == "server":
        app = create_app(
            {
                "TESTING": True,
                "DATABASE_URL": app.config["DATABASE_URL"],
                "AI_PROVIDER": "minimax",
                "AI_API_KEY": KEY,
                "AI_BASE_URL": None,
                "AI_MODEL": model,
            }
        )
    client = app.test_client()
    csrf = start_session(client)
    url = "/api/teacher/settings/ai"
    if key_source == "teacher":
        saved = client.put(
            url, json={"provider": "minimax", "model": model, "apiKey": KEY}, headers=csrf
        )
        assert saved.status_code == 200
    expected_model = model or "MiniMax-M3.1-Flash"
    settings = client.get(url)
    assert settings.get_json() == {
        "provider": "minimax",
        "model": expected_model,
        "source": key_source,
    }
    assert KEY.encode() not in settings.data

    content = json.dumps({"questions": _questions()})
    if fenced:
        content = f"```json\n{content}\n```"
    response = provider.return_value.getresponse.return_value.__enter__.return_value
    response.read.return_value = json.dumps(
        {
            "choices": [
                {
                    "finish_reason": finish_reason,
                    "message": {"content": content, "reasoning_content": "provider-only text"},
                }
            ]
        }
    ).encode()
    assessment = create_example(client, csrf)
    drafted = _draft(client, csrf, assessment)

    provider.assert_called_once_with("api.minimax.io", None, timeout=20)
    args, kwargs = provider.return_value.request.call_args
    assert args == ("POST", "/v1/chat/completions")
    assert kwargs["headers"]["Authorization"] == f"Bearer {KEY}"
    payload = json.loads(kwargs["body"])
    assert payload["model"] == expected_model
    assert payload["reasoning_split"] is True
    assert payload["reasoning_effort"] == "low"
    assert payload["max_completion_tokens"] == 2400
    assert "response_format" not in payload
    assert "tools" not in payload
    assert b"provider-only text" not in drafted.data

    if finish_reason == "stop":
        assert drafted.status_code == 200
        assert drafted.get_json()["questions"][0]["goalId"] == assessment["goals"][0]["id"]
    else:
        assert drafted.status_code == 503
        assert drafted.get_json()["code"] == "ai_unavailable"


def test_ai_does_not_send_foreign_or_unapproved_requests(
    ai_app: Flask, provider: MagicMock
) -> None:
    owner = ai_app.test_client()
    assessment = create_example(owner, start_session(owner))
    other = ai_app.test_client()
    other_csrf = start_session(other)

    assert _draft(other, other_csrf, assessment).status_code == 404
    assert _draft(owner, {}, assessment).status_code == 403
    provider.assert_not_called()


def test_ai_accepts_additional_pmfa_factors(ai_app: Flask, provider: MagicMock) -> None:
    client = ai_app.test_client()
    csrf = start_session(client)
    assessment = create_example(client, csrf)
    example = client.get("/api/example").get_json()
    example["sourceText"] += "# First version let temporary store errors propagate.\n"
    url = f"/api/assessments/{assessment['id']}"
    saved = client.put(f"{url}/setup", json={**example, "revision": 1}, headers=csrf)
    assert saved.status_code == 200
    extra = [
        {
            "goalNumber": 2,
            "factor": "process_continuity",
            "prompt": "The comment describes an earlier error path. How did your approach develop?",
            "lineStart": 2,
            "lineEnd": 6,
            "difficulty": "intermediate",
        },
        {
            "goalNumber": 2,
            "factor": "situated_understanding",
            "prompt": "At a busy booking desk, when would you return an error instead of retrying?",
            "lineStart": 2,
            "lineEnd": 2,
            "difficulty": "advanced",
        },
    ]
    response = provider.return_value.getresponse.return_value.__enter__.return_value
    response.read.return_value = _completion(_questions() + extra)

    drafted = _draft(client, csrf, saved.get_json())

    assert drafted.status_code == 200
    assert [q["factor"] for q in drafted.get_json()["questions"][-2:]] == [
        "process_continuity",
        "situated_understanding",
    ]


@pytest.mark.parametrize(
    "problem",
    [
        "goal",
        "range",
        "coverage",
        "factor",
        "missing_level",
        "invalid_level",
        "long_prompt",
        "duplicate",
        "provider",
        "timeout",
        "redirect",
    ],
)
def test_bad_provider_results_leave_offline_drafting_available(
    ai_app: Flask, provider: MagicMock, problem: str
) -> None:
    client = ai_app.test_client()
    csrf = start_session(client)
    assessment = create_example(client, csrf)
    response = provider.return_value.getresponse.return_value.__enter__.return_value
    questions = _questions()
    if problem == "goal":
        questions[0]["goalNumber"] = 100
    elif problem == "range":
        questions[0]["lineEnd"] = 100
    elif problem == "coverage":
        questions[0]["goalNumber"] = 2
    elif problem == "factor":
        questions[2]["factor"] = "application"
    elif problem == "missing_level":
        del questions[0]["difficulty"]
    elif problem == "invalid_level":
        questions[0]["difficulty"] = "expert"
    elif problem == "long_prompt":
        questions[0]["prompt"] = "Explain this behavior. " * 12
    elif problem == "duplicate":
        questions[0]["prompt"] = questions[1]["prompt"]
    elif problem == "provider":
        response.status = 401
    elif problem == "timeout":
        response.read.side_effect = TimeoutError(KEY)
    else:
        response.status = 302
    response.read.return_value = _completion(questions)

    failed = _draft(client, csrf, assessment)

    assert failed.status_code == 503
    expected_error = "ai_auth_failed" if problem == "provider" else "ai_unavailable"
    assert failed.get_json()["code"] == expected_error
    assert KEY.encode() not in failed.data
    assert client.get(f"/api/assessments/{assessment['id']}").get_json() == assessment
    assert _draft(client, csrf, assessment, "offline").status_code == 200
    provider.assert_called_once()


@pytest.mark.parametrize(
    ("provider_status", "status", "code"),
    [
        (200, 204, None),
        (401, 503, "ai_auth_failed"),
        (429, 503, "ai_quota_exceeded"),
        (404, 503, "ai_model_unavailable"),
    ],
)
def test_ai_connection_uses_saved_configuration_and_only_synthetic_data(
    app: Flask,
    provider: MagicMock,
    provider_status: int,
    status: int,
    code: str | None,
) -> None:
    client = app.test_client()
    csrf = start_session(client)
    created = create_example(client, csrf)
    example = client.get("/api/example").get_json()
    client.put(
        f"/api/assessments/{created['id']}/setup",
        headers=csrf,
        json=example | {"sourceText": "private submission", "revision": 1},
    )
    saved = client.put(
        "/api/teacher/settings/ai",
        headers=csrf,
        json={"provider": "minimax", "apiKey": KEY},
    )
    assert saved.status_code == 200
    provider.return_value.getresponse.return_value.__enter__.return_value.status = provider_status

    tested = client.post("/api/teacher/settings/ai/test", headers=csrf)

    assert tested.status_code == status
    if code is not None:
        assert tested.get_json()["code"] == code
    assert KEY.encode() not in tested.data
    sent = json.loads(provider.return_value.request.call_args.kwargs["body"])
    assert "private submission" not in sent["messages"][1]["content"]


def test_model_result_is_discarded_when_setup_changes(ai_app: Flask, provider: MagicMock) -> None:
    client = ai_app.test_client()
    csrf = start_session(client)
    assessment = create_example(client, csrf)
    other = ai_app.test_client()
    cookie = client.get_cookie("studio_session")
    assert cookie is not None
    other.set_cookie("studio_session", cookie.value)
    example = other.get("/api/example").get_json()

    def update_setup(*_: object) -> bytes:
        edited = other.put(
            f"/api/assessments/{assessment['id']}/setup",
            json={**example, "title": "New title", "revision": 1},
            headers=csrf,
        )
        assert edited.status_code == 200
        return _completion(_questions())

    provider.return_value.getresponse.return_value.__enter__.return_value.read.side_effect = (
        update_setup
    )

    result = _draft(client, csrf, assessment)

    assert result.status_code == 409
    assert result.get_json()["code"] == "stale_revision"


def test_teacher_key_is_private_persistent_and_used_for_generation(
    app: Flask,
    provider: MagicMock,
) -> None:
    client = app.test_client()
    csrf = start_session(client)
    url = "/api/teacher/settings/ai"
    saved = client.put(
        url, json={"provider": "openai", "model": "gpt-test", "apiKey": KEY}, headers=csrf
    )
    assert saved.status_code == 200 and saved.cache_control.no_store
    assert saved.get_json() == {"provider": "openai", "model": "gpt-test", "source": "teacher"}
    assert KEY.encode() not in saved.data
    with app.app_context(), read_transaction() as conn:
        encrypted = conn.execute(select(teacher_ai_settings.c.encrypted_key)).scalar_one()
        assert encrypted != KEY
    key_path = Path(app.config["DATABASE_URL"].removeprefix("sqlite:///"))
    assert S_IMODE(Path(f"{key_path}.ai-key").stat().st_mode) == 0o600

    changed = client.put(url, json={"provider": "anthropic"}, headers=csrf)
    assert changed.status_code == 422 and changed.get_json()["code"] == "api_key_required"
    updated = client.put(url, json={"provider": "openai", "model": "gpt-other"}, headers=csrf)
    assert updated.get_json()["model"] == "gpt-other"
    other = app.test_client()
    start_session(other)
    assert other.get(url).get_json()["source"] == "disabled"

    assessment = create_example(client, csrf)
    restarted_app = create_app({"DATABASE_URL": app.config["DATABASE_URL"], "AI_API_KEY": None})
    restarted = restarted_app.test_client()
    cookie = client.get_cookie("studio_session")
    assert cookie is not None
    restarted.set_cookie("studio_session", cookie.value)
    assert restarted.get(url).get_json() == updated.get_json()
    assert _draft(restarted, csrf, assessment).status_code == 200
    assert (
        provider.return_value.request.call_args.kwargs["headers"]["Authorization"]
        == f"Bearer {KEY}"
    )
    assert restarted.delete(url, headers=csrf).get_json()["source"] == "disabled"
    assert _draft(restarted, csrf, assessment).status_code == 503
