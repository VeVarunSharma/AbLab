"""HTTP client with mandatory scope enforcement + evidence capture.

Every request the swarm makes goes through this client. The ScopeGuard check
runs before any bytes leave the process; raw request/response pairs are
captured so findings are evidence-backed by construction.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Self

import httpx

from ablab.scope import ScopeGuard


@dataclass
class CapturedExchange:
    method: str
    url: str
    status: int
    request_headers: dict = field(default_factory=dict)
    request_body: str = ""
    response_headers: dict = field(default_factory=dict)
    response_body: str = ""
    elapsed_ms: float = 0.0
    # Status of the same request sent without credentials (auth-bypass evidence).
    baseline_status: int | None = None

    def request_text(self) -> str:
        lines = [f"{self.method} {self.url}"]
        lines += [f"{k}: {v}" for k, v in self.request_headers.items()]
        if self.request_body:
            lines += ["", self.request_body]
        return "\n".join(lines)

    def response_text(self, limit: int = 4000) -> str:
        body = self.response_body[:limit]
        return f"HTTP {self.status} ({self.elapsed_ms:.0f} ms)\n{body}"


class ScopedHttpClient:
    """httpx.AsyncClient wrapper. Raises ScopeViolation before any out-of-scope
    request is sent."""

    def __init__(self, guard: ScopeGuard, timeout: float = 15.0) -> None:
        self.guard = guard
        self._client = httpx.AsyncClient(
            timeout=timeout, follow_redirects=False,
            headers={"User-Agent": "AbLab/0.1 (authorized lab assessment)"},
        )
        self.exchanges: list[CapturedExchange] = []

    async def close(self) -> None:
        await self._client.aclose()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *exc) -> None:
        await self.close()

    async def request(self, method: str, url: str, **kwargs) -> tuple[httpx.Response, CapturedExchange]:
        self.guard.check(url)  # raises before any network I/O
        started = time.perf_counter()
        resp = await self._client.request(method, url, **kwargs)
        elapsed = (time.perf_counter() - started) * 1000
        body = kwargs.get("content") or kwargs.get("data") or ""
        if not isinstance(body, str):
            body = str(body)
        exchange = CapturedExchange(
            method=method.upper(), url=url, status=resp.status_code,
            request_headers={k: v for k, v in (kwargs.get("headers") or {}).items()},
            request_body=body[:8000],
            response_headers=dict(resp.headers),
            response_body=resp.text[:16000],
            elapsed_ms=elapsed,
        )
        self.exchanges.append(exchange)
        return resp, exchange

    async def get(self, url: str, **kwargs):
        return await self.request("GET", url, **kwargs)

    async def post(self, url: str, **kwargs):
        return await self.request("POST", url, **kwargs)

    async def put(self, url: str, **kwargs):
        return await self.request("PUT", url, **kwargs)

    async def delete(self, url: str, **kwargs):
        return await self.request("DELETE", url, **kwargs)
