"""Slow down password guessing: refuse sign-in for an email after repeated failures."""

import math
import threading
import time
from collections.abc import Callable

from studio.errors import ApiError

MAX_FAILURES = 5
WINDOW_SECONDS = 15 * 60
THROTTLE_KEY = "studio.login_throttle"  # where create_app keeps the app's throttle


class LoginThrottle:
    """Failed sign-ins per email within a sliding window, in this process's memory.

    ponytail: per process and forgotten on restart, enough for the one gunicorn worker the
    image runs. More workers or servers need a shared store (a table, or Redis). check()
    and failed() are separate steps, so concurrent requests can pass a few extra attempts.
    Keyed by email only: someone who knows a teacher's email can block their sign-in for
    the window, and one password tried across many emails is not slowed; a per-address
    limit needs the client address from a trusted proxy.
    """

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._failures: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def check(self, email: str) -> None:
        """Raise `too_many_attempts` while `email` has no failures left in the window."""
        with self._lock:
            recent = self._recent(email)
            if len(recent) < MAX_FAILURES:
                return
            wait = math.ceil((recent[0] + WINDOW_SECONDS - self._clock()) / 60)
        unit = "minute" if wait == 1 else "minutes"
        raise ApiError(
            429, "too_many_attempts", f"Too many failed sign-ins. Try again in {wait} {unit}."
        )

    def failed(self, email: str) -> None:
        """Count a failed sign-in for `email`."""
        with self._lock:
            self._recent(email).append(self._clock())

    def succeeded(self, email: str) -> None:
        """Forget `email`'s failures after a successful sign-in."""
        with self._lock:
            self._failures.pop(email, None)

    def _recent(self, email: str) -> list[float]:
        """Drop every failure older than the window, then return `email`'s list."""
        cutoff = self._clock() - WINDOW_SECONDS
        for key, times in list(self._failures.items()):
            kept = [at for at in times if at > cutoff]
            if kept:
                self._failures[key] = kept
            else:
                del self._failures[key]
        return self._failures.setdefault(email, [])
