"""Hard target allowlist enforcement.

Every network-touching tool call goes through ScopeGuard before execution.
This is built into the core loop (not bolted on): the system must refuse
non-lab targets from day one.
"""

from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlparse


class ScopeViolation(PermissionError):
    """Raised when an action targets a host outside the engagement scope."""


class ScopeGuard:
    """Allowlist of hostnames/IPs/CIDRs the swarm is permitted to touch.

    Hostname resolution is included so DNS-rebinding-style bypasses fail
    closed: a hostname passes if it is allowlisted itself or resolves to an
    allowlisted network.
    """

    def __init__(self, allowed: list[str]) -> None:
        self._hosts: set[str] = set()
        self._networks: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []
        for entry in allowed:
            entry = entry.strip().lower()
            if not entry:
                continue
            if "/" in entry:
                self._networks.append(ipaddress.ip_network(entry, strict=False))
            else:
                self._hosts.add(entry)
        if not self._hosts and not self._networks:
            raise ValueError("ScopeGuard requires at least one allowed host/network")

    @classmethod
    def for_targets(cls, target_urls: list[str]) -> ScopeGuard:
        """Build a guard from the engagement's target URLs (plus local lab ranges)."""
        allowed = [urlparse(u).hostname or "" for u in target_urls]
        # Local lab targets (docker-compose / localhost) are always permitted.
        allowed += ["localhost", "127.0.0.0/8", "::1"]
        return cls(allowed)

    def _ip_allowed(self, ip: str) -> bool:
        try:
            addr = ipaddress.ip_address(ip)
        except ValueError:
            return False
        return any(addr in net for net in self._networks)

    def is_allowed(self, url_or_host: str) -> bool:
        host = url_or_host
        if "://" in url_or_host:
            host = urlparse(url_or_host).hostname or ""
        host = host.strip().lower().rstrip(".")
        if not host:
            return False
        if host in self._hosts:
            return True
        if self._ip_allowed(host):
            return True
        # Fail closed on DNS resolution errors.
        try:
            infos = socket.getaddrinfo(host, None)
        except socket.gaierror:
            return False
        return any(self._ip_allowed(info[4][0]) for info in infos)

    def check(self, url_or_host: str) -> None:
        """Raise ScopeViolation unless the target is in scope."""
        if not self.is_allowed(url_or_host):
            raise ScopeViolation(f"target outside engagement scope: {url_or_host!r}")

    def describe(self) -> str:
        parts = sorted(self._hosts) + [str(n) for n in self._networks]
        return ", ".join(parts)
