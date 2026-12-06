"""The in-memory sign-in throttle, with a clock the test moves."""

import pytest

from studio.errors import ApiError
from studio.throttle import MAX_FAILURES, WINDOW_SECONDS, LoginThrottle


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def _fail(throttle: LoginThrottle, email: str, times: int) -> None:
    for _ in range(times):
        throttle.check(email)
        throttle.failed(email)


def _refusal(throttle: LoginThrottle, email: str) -> ApiError:
    with pytest.raises(ApiError) as caught:
        throttle.check(email)
    return caught.value


def test_the_attempt_after_five_failures_is_refused_for_that_email_only() -> None:
    throttle = LoginThrottle(Clock())
    _fail(throttle, "ada@example.com", MAX_FAILURES)

    refusal = _refusal(throttle, "ada@example.com")

    assert (refusal.status, refusal.code) == (429, "too_many_attempts")
    assert refusal.message == "Too many failed sign-ins. Try again in 15 minutes."
    throttle.check("grace@example.com")


def test_the_wait_counts_down_from_the_oldest_failure() -> None:
    clock = Clock()
    throttle = LoginThrottle(clock)
    _fail(throttle, "ada@example.com", 1)
    clock.now += 14 * 60 + 30
    _fail(throttle, "ada@example.com", MAX_FAILURES - 1)

    assert _refusal(throttle, "ada@example.com").message == (
        "Too many failed sign-ins. Try again in 1 minute."
    )
    clock.now += 31  # the oldest failure leaves the window
    throttle.check("ada@example.com")


def test_a_success_forgets_the_failures() -> None:
    throttle = LoginThrottle(Clock())
    _fail(throttle, "ada@example.com", MAX_FAILURES - 1)
    throttle.succeeded("ada@example.com")

    _fail(throttle, "ada@example.com", MAX_FAILURES - 1)

    throttle.check("ada@example.com")


def test_expired_failures_are_dropped_from_memory() -> None:
    clock = Clock()
    throttle = LoginThrottle(clock)
    _fail(throttle, "ada@example.com", 2)
    clock.now += WINDOW_SECONDS + 1

    throttle.check("grace@example.com")

    assert "ada@example.com" not in throttle._failures  # memory holds only the window
