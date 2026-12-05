"""The expected-failure type shared by every layer (no Flask import)."""


class ApiError(Exception):
    """An expected failure that is reported to the client as a JSON error."""

    def __init__(self, status: int, code: str, message: str, field: str | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.field = field
