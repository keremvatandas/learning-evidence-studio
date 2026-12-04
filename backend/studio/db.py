"""Engine setup and the per-request transaction helper."""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from flask import Flask, current_app
from sqlalchemy import Connection, Engine, create_engine, event

from studio.tables import metadata

_ENGINE_KEY = "studio.engine"


def init_db(app: Flask) -> None:
    """Create the engine for `DATABASE_URL`, store it on the app and create the tables."""
    engine = create_engine(app.config["DATABASE_URL"])
    if engine.dialect.name == "sqlite":
        event.listen(engine, "connect", _configure_sqlite)
    metadata.create_all(engine)
    app.extensions[_ENGINE_KEY] = engine


def _configure_sqlite(dbapi_connection: Any, _record: object) -> None:
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.close()


@contextmanager
def transaction() -> Iterator[Connection]:
    """Yield a connection inside one transaction; commit on success, roll back on error."""
    engine: Engine = current_app.extensions[_ENGINE_KEY]
    with engine.begin() as conn:
        yield conn
