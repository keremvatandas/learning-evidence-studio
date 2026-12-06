"""Start-up against databases of other versions: refused, and left as found."""

import sqlite3
from contextlib import closing
from pathlib import Path

import pytest
from flask import Flask
from sqlalchemy import select

from studio.app import create_app
from studio.db import read_transaction
from studio.tables import SCHEMA_VERSION, schema_version
from tests.conftest import approve_example, start_session


def _tables(path: Path) -> set[str]:
    with closing(sqlite3.connect(path)) as conn:
        rows = conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
        return {row[0] for row in rows}


def test_a_new_database_records_its_schema_version(app: Flask) -> None:
    with app.app_context(), read_transaction() as conn:
        versions = conn.execute(select(schema_version.c.version)).scalars().all()

    assert versions == [SCHEMA_VERSION] == [2]


def test_a_database_of_this_version_opens_again(tmp_path: Path) -> None:
    url = f"sqlite:///{tmp_path / 'studio.db'}"
    create_app({"DATABASE_URL": url})

    reopened = create_app({"DATABASE_URL": url})

    with reopened.app_context(), read_transaction() as conn:
        assert conn.execute(select(schema_version.c.version)).scalars().all() == [2]


def test_existing_v2_assessments_survive_additive_upgrades(tmp_path: Path) -> None:
    path = tmp_path / "studio.db"
    config = {"DATABASE_URL": f"sqlite:///{path}", "AI_API_KEY": None}
    original = create_app(config).test_client()
    saved = approve_example(original, start_session(original))
    cookie = original.get_cookie("studio_session")
    assert cookie is not None
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.execute("DROP TABLE assessment_copy")
        conn.execute("DROP TABLE student_session")
        conn.execute("DROP TABLE student_access")
        conn.execute("DROP TABLE teacher_ai_settings")
        conn.execute("DROP TABLE question_difficulty")

    upgraded = create_app(config).test_client()
    upgraded.set_cookie("studio_session", cookie.value)

    assert upgraded.get(f"/api/assessments/{saved['id']}").get_json() == saved
    assert {
        "assessment_copy",
        "student_session",
        "student_access",
        "teacher_ai_settings",
        "question_difficulty",
    } <= _tables(path)


def test_a_v1_database_stops_start_up_and_is_left_unchanged(tmp_path: Path) -> None:
    path = tmp_path / "v1.db"
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.execute("CREATE TABLE session (id VARCHAR(64) PRIMARY KEY, csrf_token VARCHAR(64))")
        conn.execute(
            "CREATE TABLE assessment (id CHAR(32) PRIMARY KEY, session_id VARCHAR(64) UNIQUE)"
        )
        conn.execute("INSERT INTO session VALUES ('kept', 'token')")

    with pytest.raises(RuntimeError, match="version 1 of the studio") as caught:
        create_app({"DATABASE_URL": f"sqlite:///{path}"})

    assert "docker compose down -v" in str(caught.value)
    assert _tables(path) == {"session", "assessment"}
    with closing(sqlite3.connect(path)) as conn:
        assert conn.execute("SELECT id FROM session").fetchall() == [("kept",)]


@pytest.mark.parametrize(
    "schema",
    [
        ["CREATE TABLE session (id VARCHAR(64) PRIMARY KEY)"],
        [
            "CREATE TABLE session (id VARCHAR(64) PRIMARY KEY)",
            "CREATE TABLE schema_version (version INTEGER PRIMARY KEY)",
            "INSERT INTO schema_version VALUES (3)",
        ],
    ],
    ids=["v1", "other-version"],
)
def test_a_refused_database_keeps_its_journal_mode(tmp_path: Path, schema: list[str]) -> None:
    path = tmp_path / "refused.db"
    with closing(sqlite3.connect(path)) as conn, conn:
        assert conn.execute("PRAGMA journal_mode").fetchone() == ("delete",)
        for statement in schema:
            conn.execute(statement)
        conn.execute("INSERT INTO session VALUES ('kept')")

    with pytest.raises(RuntimeError):
        create_app({"DATABASE_URL": f"sqlite:///{path}"})

    with closing(sqlite3.connect(path)) as conn:
        assert conn.execute("PRAGMA journal_mode").fetchone() == ("delete",)
        assert conn.execute("SELECT id FROM session").fetchall() == [("kept",)]


def test_another_schema_version_stops_start_up(tmp_path: Path) -> None:
    path = tmp_path / "studio.db"
    create_app({"DATABASE_URL": f"sqlite:///{path}"})
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.execute("UPDATE schema_version SET version = 3")

    with pytest.raises(RuntimeError, match="schema version 3"):
        create_app({"DATABASE_URL": f"sqlite:///{path}"})
