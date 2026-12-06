"""Engine setup, the schema-version check and the two explicit transaction entry points."""

from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager
from typing import Any

from flask import Flask, current_app
from sqlalchemy import Connection, Engine, create_engine, event, insert, inspect, select

from studio.tables import SCHEMA_VERSION, metadata, schema_version

_ENGINE_KEY = "studio.engine"
_MODE = "studio_transaction"  # execution option: "read" or "write"
_V1_DATABASE = (
    "This database was written by version 1 of the studio, which had no teacher accounts. "
    "Version 2 does not migrate it and has not changed it. Keep a copy if you need one, "
    "then remove it (with Compose: `docker compose down -v`) or set STUDIO_DATABASE_URL "
    "to a new file, and start again."
)


def init_db(app: Flask) -> None:
    """Create the engine for `DATABASE_URL`, store it on the app and create the tables."""
    # Statement parameters carry submitted text; keep them out of error messages and logs.
    # Check first on a bare engine: the configured one's connect hook switches SQLite to WAL,
    # which would change a database that is then refused.
    probe = create_engine(app.config["DATABASE_URL"], hide_parameters=True)
    try:
        with probe.connect() as conn:
            _check_schema(conn)
    finally:
        probe.dispose()
    engine = create_engine(app.config["DATABASE_URL"], hide_parameters=True)
    if engine.dialect.name == "sqlite":
        busy_timeout_ms = int(app.config["SQLITE_BUSY_TIMEOUT_MS"])

        def configure(dbapi_connection: Any, _record: object) -> None:
            # SQLAlchemy's recipe "Using SQLAlchemy to emit BEGIN in lieu of SQLite's
            # transaction control": the driver stops issuing its own (legacy) BEGIN.
            dbapi_connection.isolation_level = None
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute(f"PRAGMA busy_timeout={busy_timeout_ms}")
            cursor.close()

        event.listen(engine, "connect", configure)
        event.listen(engine, "begin", _begin_sqlite)
    app.extensions[_ENGINE_KEY] = engine
    with _transaction(engine, write=True) as conn:
        metadata.create_all(conn)
        if conn.execute(select(schema_version.c.version)).first() is None:
            conn.execute(insert(schema_version).values(version=SCHEMA_VERSION))


def _check_schema(conn: Connection) -> None:
    """Refuse a database another version wrote, before anything is created in it.

    Its tables and rows are never changed: the operator decides what happens to them.
    """
    tables = set(inspect(conn).get_table_names())
    if "schema_version" in tables:
        found = conn.execute(select(schema_version.c.version)).scalar_one_or_none()
        if found != SCHEMA_VERSION:
            raise RuntimeError(
                f"The database has schema version {found}; this studio reads schema version "
                f"{SCHEMA_VERSION}. Set STUDIO_DATABASE_URL to a database of that version."
            )
    elif tables:
        raise RuntimeError(_V1_DATABASE)


def _begin_sqlite(conn: Connection) -> None:
    mode = conn.get_execution_options().get(_MODE)
    if mode is None:
        raise RuntimeError("Open transactions with read_transaction() or write_transaction().")
    # IMMEDIATE takes the write lock before the first read, so a write's checks and its
    # writes cannot interleave with another writer. A read sees one snapshot (WAL).
    conn.exec_driver_sql("BEGIN IMMEDIATE" if mode == "write" else "BEGIN")


@contextmanager
def _transaction(engine: Engine, *, write: bool) -> Iterator[Connection]:
    options: dict[str, Any] = {_MODE: "write" if write else "read"}
    if not write and engine.dialect.name != "sqlite":
        options["isolation_level"] = "REPEATABLE READ"  # one snapshot for every read
    with engine.connect() as conn:
        conn.execution_options(**options)
        with conn.begin():
            yield conn


def read_transaction() -> AbstractContextManager[Connection]:
    """Open a read-only transaction whose statements all see one snapshot."""
    return _transaction(current_app.extensions[_ENGINE_KEY], write=False)


def write_transaction() -> AbstractContextManager[Connection]:
    """Open a transaction that holds the write lock from its first statement."""
    return _transaction(current_app.extensions[_ENGINE_KEY], write=True)
