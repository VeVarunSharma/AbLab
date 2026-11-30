"""ScopeGuard: the non-negotiable safety rail."""

import pytest

from ablab.scope import ScopeGuard, ScopeViolation


@pytest.fixture
def guard() -> ScopeGuard:
    return ScopeGuard.for_targets(["http://localhost:8888"])


def test_allows_target_host(guard: ScopeGuard) -> None:
    assert guard.is_allowed("http://localhost:8888/identity/api/auth/login")
    guard.check("localhost")  # no raise


def test_always_allows_loopback(guard: ScopeGuard) -> None:
    assert guard.is_allowed("http://127.0.0.1:8025/api/v2/messages")
    assert guard.is_allowed("http://[::1]:3000/")


def test_refuses_public_host(guard: ScopeGuard) -> None:
    assert not guard.is_allowed("http://example.com/")
    with pytest.raises(ScopeViolation):
        guard.check("https://example.com/admin")


def test_dns_failure_fails_closed(guard: ScopeGuard) -> None:
    # Unresolvable hosts must be refused, never allowed through on error.
    assert not guard.is_allowed("http://no-such-host.invalid.tld/")


def test_cidr_allowlist() -> None:
    g = ScopeGuard(["10.0.0.0/24"])
    assert g.is_allowed("10.0.0.5")
    assert not g.is_allowed("10.0.1.5")


def test_empty_scope_rejected() -> None:
    with pytest.raises(ValueError):
        ScopeGuard([])
