"""Exploit swarm: concurrent agents, one AttackTask each.

Loop per task: LLM proposes a concrete attempt -> Python builds and executes
the request through the scope-guarded client -> deterministic signal
detection judges the response -> on success an evidence-backed Finding is
produced. The LLM adapts on failure up to ``max_steps``.
"""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field
from urllib.parse import urlencode, urlparse, urlunparse

from ablab.agents import prompts, signals
from ablab.events import EventBus, EventType
from ablab.evidence import Evidence, Finding, Severity, VulnClass
from ablab.graph import Node
from ablab.llm.clients import extract_json
from ablab.llm.router import ModelRouter, Role
from ablab.tools import ScopedHttpClient
from ablab.tools.http import CapturedExchange

_SEVERITY_BY_CLASS = {
    VulnClass.SQLI: Severity.HIGH,
    VulnClass.XSS: Severity.MEDIUM,
    VulnClass.IDOR: Severity.CRITICAL,
    VulnClass.AUTH_BYPASS: Severity.HIGH,
    VulnClass.SSRF: Severity.HIGH,
    VulnClass.MISCONFIG: Severity.MEDIUM,
}

_CWE_BY_CLASS = {
    VulnClass.SQLI: "CWE-89",
    VulnClass.XSS: "CWE-79",
    VulnClass.IDOR: "CWE-639",
    VulnClass.AUTH_BYPASS: "CWE-287",
    VulnClass.SSRF: "CWE-918",
    VulnClass.MISCONFIG: "CWE-200",
}

_OWASP_BY_CLASS = {
    VulnClass.SQLI: "API8:2023 Injection",
    VulnClass.XSS: "A03:2021 Injection",
    VulnClass.IDOR: "API1:2023 Broken Object Level Authorization",
    VulnClass.AUTH_BYPASS: "API2:2023 Broken Authentication",
    VulnClass.SSRF: "API7:2023 Server Side Request Forgery",
    VulnClass.MISCONFIG: "API8:2023 Security Misconfiguration",
}

_SSRF_PARAM_HINTS = ("url", "uri", "redirect", "callback", "webhook", "image", "fetch", "link")
_ID_PARAM_HINTS = ("id", "uid", "uuid", "guid", "user", "account", "order", "invoice", "profile", "doc")


@dataclass
class AttackTask:
    vuln_class: VulnClass
    endpoint: Node
    base_url: str
    params: list[str] = field(default_factory=list)


class ExploitAgent:
    def __init__(
        self,
        name: str,
        router: ModelRouter,
        http: ScopedHttpClient,
        bus: EventBus,
        max_steps: int = 3,
    ) -> None:
        self.name = name
        self.router = router
        self.http = http
        self.bus = bus
        self.max_steps = max_steps

    async def run(self, task: AttackTask) -> Finding | None:
        vuln_class = task.vuln_class
        method = task.endpoint.properties.get("method", "GET")
        path = task.endpoint.properties.get("path", "/")
        client = self.router.client_for(Role.EXPLOIT)
        history: list[str] = []

        await self.bus.publish(EventType.ATTACK_STARTED, agent=self.name,
                               vuln_class=vuln_class.value, endpoint_id=task.endpoint.id)

        for step in range(self.max_steps):
            prompt = prompts.EXPLOIT.format(
                vuln_class=vuln_class.value, base_url=task.base_url, method=method,
                path=path, params=", ".join(task.params) or "(none discovered)",
                history="\n".join(history) or "(no attempts yet)",
            )
            await self.bus.publish(
                EventType.AGENT_THOUGHT, agent=self.name,
                text=f"step {step + 1}: crafting {vuln_class.value} attempt for {method} {path}",
            )
            try:
                raw = await client.chat([{"role": "user", "content": prompt}])
                attempt = extract_json(raw)["attempts"][0]
            except Exception as exc:
                await self.bus.publish(EventType.LOG, level="warn",
                                       message=f"{self.name}: LLM attempt parse failed: {exc}")
                history.append(f"attempt {step + 1}: LLM response unusable ({exc}); "
                               f"reply with ONLY a short valid JSON object")
                continue

            exchange = await self._execute(task, attempt)
            if exchange is None:
                return None  # skipped (e.g. SSRF with no URL-ish param)

            signal = signals.detect(vuln_class, exchange, baseline_status=exchange.baseline_status)
            history.append(
                f"attempt {step + 1}: {attempt.get('method')} {attempt.get('path')} "
                f"payload={attempt.get('payload', '')!r} -> HTTP {exchange.status}"
                + (f", SIGNAL: {signal}" if signal else ", no signal")
            )
            if signal:
                finding = self._finding(task, attempt, exchange, signal)
                await self.bus.publish(EventType.ATTACK_RESULT, agent=self.name,
                                       vuln_class=vuln_class.value,
                                       endpoint_id=task.endpoint.id, success=True)
                return finding

        await self.bus.publish(EventType.ATTACK_RESULT, agent=self.name,
                               vuln_class=vuln_class.value,
                               endpoint_id=task.endpoint.id, success=False)
        return None

    async def _execute(self, task: AttackTask, attempt: dict) -> CapturedExchange | None:
        """Turn the LLM's attempt into a concrete, scoped HTTP request."""
        method = str(attempt.get("method") or task.endpoint.properties.get("method", "GET")).upper()
        path = str(attempt.get("path") or task.endpoint.properties.get("path", "/"))
        payload = str(attempt.get("payload") or "")
        url = f"{task.base_url}{path}"

        await self.bus.publish(EventType.TOOL_CALL, agent=self.name, tool="http_request",
                               args={"method": method, "url": url, "class": task.vuln_class.value})
        try:
            if task.vuln_class == VulnClass.AUTH_BYPASS:
                # Baseline first: the endpoint must refuse unauthenticated
                # requests for a forged token to mean anything.
                _r0, baseline = await self.http.request(method, url)
                _resp, ex = await self.http.request(method, url, headers={"Authorization": payload})
                ex.baseline_status = baseline.status
            elif task.vuln_class == VulnClass.IDOR:
                if re.search(r"\d", urlparse(url).path.rsplit("/", 1)[-1]):
                    # Path-style object id (numeric or slug like ord-5001):
                    # rewrite to a neighboring id.
                    _resp, ex = await self.http.request(method, self._idor_url(url, payload))
                else:
                    # Param-style object reference (e.g. /orders?id=...): inject
                    # the payload into id-ish params only.
                    id_params = [p for p in task.params
                                 if any(h in p.lower() for h in _ID_PARAM_HINTS)]
                    if not id_params:
                        await self.bus.publish(
                            EventType.LOG, level="info",
                            message=f"{self.name}: no object-id surface on {path}, skipping IDOR")
                        return None
                    ex_task = AttackTask(task.vuln_class, task.endpoint, task.base_url, id_params)
                    _resp, ex = await self._inject(ex_task, method, url, payload or "1")
            elif task.vuln_class == VulnClass.SSRF:
                if not any(h in p.lower() for p in task.params for h in _SSRF_PARAM_HINTS):
                    await self.bus.publish(EventType.LOG, level="info",
                                           message=f"{self.name}: no URL-ish params on {path}, skipping SSRF")
                    return None
                _resp, ex = await self._inject(task, method, url, payload or "http://127.0.0.1:80/")
            else:
                _resp, ex = await self._inject(task, method, url, payload)
        except Exception as exc:
            await self.bus.publish(EventType.TOOL_RESULT, agent=self.name, tool="http_request",
                                   ok=False, summary=str(exc)[:200])
            return None
        await self.bus.publish(EventType.TOOL_RESULT, agent=self.name, tool="http_request",
                               ok=True, summary=f"HTTP {ex.status} in {ex.elapsed_ms:.0f} ms")
        return ex

    async def _inject(self, task: AttackTask, method: str, url: str, payload: str):
        params = task.params or ["id", "q", "search"]
        if method in ("GET", "DELETE", "HEAD"):
            sep = "&" if urlparse(url).query else "?"
            return await self.http.request(method, url + sep + urlencode({p: payload for p in params}))
        return await self.http.request(method, url, json={p: payload for p in params})

    @staticmethod
    def _idor_url(url: str, payload: str) -> str:
        """Point the request at a neighboring object id in the URL path.

        Handles plain numeric ids (/orders/1 -> /orders/2) and slug ids
        (/api/orders/ord-5001 -> /api/orders/ord-5002). Only the path is
        rewritten, never the host/port. A digit-bearing payload without
        slashes replaces the whole id segment (e.g. "ord-5002").
        """
        parsed = urlparse(url)
        if payload and "/" not in payload and re.search(r"\d", payload):
            new_path, n = re.subn(r"[^/]*\d[^/]*$", payload, parsed.path)
        else:
            new_path, n = re.subn(
                r"(\d+)(?!.*\d)", lambda m: str(int(m.group(1)) + 1), parsed.path)
        if not n:
            return url
        return urlunparse(parsed._replace(path=new_path))

    def _finding(self, task: AttackTask, attempt: dict, exchange: CapturedExchange, signal: str) -> Finding:
        vc = task.vuln_class
        path = task.endpoint.properties.get("path", "/")
        return Finding(
            title=f"{vc.value.upper()} on {exchange.method} {path}",
            vuln_class=vc,
            severity=_SEVERITY_BY_CLASS[vc],
            target=urlparse(task.base_url).netloc,
            endpoint=f"{exchange.method} {path}",
            description=f"Deterministic signal detected: {signal}",
            evidence=Evidence(
                request=exchange.request_text(),
                response=exchange.response_text(),
                payload=str(attempt.get("payload", "")),
                reproduction=f"Re-issue the captured request against {task.base_url}{path} "
                             f"with payload {attempt.get('payload', '')!r}.",
                notes=signal,
            ),
            cwe=_CWE_BY_CLASS[vc],
            owasp=_OWASP_BY_CLASS[vc],
        )


class Swarm:
    """Concurrency-limited fan-out of ExploitAgents over AttackTasks."""

    def __init__(self, router: ModelRouter, http: ScopedHttpClient, bus: EventBus,
                 max_concurrency: int = 4, max_steps: int = 3) -> None:
        self.router = router
        self.http = http
        self.bus = bus
        self.sem = asyncio.Semaphore(max_concurrency)
        self.max_steps = max_steps
        self._counter = 0

    async def run(self, tasks: list[AttackTask]) -> list[Finding]:
        async def one(task: AttackTask) -> Finding | None:
            async with self.sem:
                self._counter += 1
                agent = ExploitAgent(f"exploit-{self._counter:02d}", self.router,
                                     self.http, self.bus, max_steps=self.max_steps)
                return await agent.run(task)

        results = await asyncio.gather(*(one(t) for t in tasks), return_exceptions=True)
        findings: list[Finding] = []
        for r in results:
            if isinstance(r, Finding):
                findings.append(r)
            elif isinstance(r, Exception):
                await self.bus.publish(EventType.LOG, level="error",
                                       message=f"exploit agent crashed: {r}")
        return findings
