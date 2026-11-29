"""Validator: replays captured exchanges so only reproducible findings ship."""

from __future__ import annotations

from ablab.agents import prompts, signals
from ablab.events import EventBus, EventType
from ablab.evidence import Finding, VulnClass
from ablab.llm.clients import extract_json
from ablab.llm.router import ModelRouter, Role
from ablab.tools import ScopedHttpClient


async def replay_signal(finding: Finding, http: ScopedHttpClient) -> str | None:
    """Deterministic replay: re-issue the finding's captured request and
    return the detector signal if the vulnerability still reproduces.

    Used by the EvidenceValidator during a run and by `ablab verify` when
    re-testing after remediation.
    """
    first_line = finding.evidence.request.splitlines()[0] if finding.evidence.request else ""
    parts = first_line.split(" ", 1)
    if len(parts) != 2:
        return None
    method, url = parts
    if finding.vuln_class == VulnClass.AUTH_BYPASS:
        # Reproduce the bypass: unauthenticated baseline must refuse,
        # the stored forged credential must succeed.
        _, baseline = await http.request(method, url)
        _, forged = await http.request(
            method, url, headers={"Authorization": finding.evidence.payload}
        )
        return signals.detect(finding.vuln_class, forged, baseline_status=baseline.status)
    _, exchange = await http.request(method, url)
    return signals.detect(finding.vuln_class, exchange)


class EvidenceValidator:
    def __init__(self, router: ModelRouter, http: ScopedHttpClient, bus: EventBus) -> None:
        self.router = router
        self.http = http
        self.bus = bus

    async def validate(self, finding: Finding) -> Finding:
        # 1. Deterministic replay: the stored request must reproduce the signal.
        replayed_signal = None
        try:
            replayed_signal = await replay_signal(finding, self.http)
        except Exception as exc:
            await self.bus.publish(EventType.LOG, level="warn",
                                   message=f"validator replay failed: {exc}")
        # 2. LLM sanity check on the original evidence.
        llm_confirmed = False
        try:
            client = self.router.client_for(Role.VALIDATOR)
            raw = await client.chat([{"role": "user", "content": prompts.VALIDATOR.format(
                vuln_class=finding.vuln_class.value,
                request=finding.evidence.request[:2000],
                response=finding.evidence.response[:2000],
            )}])
            llm_confirmed = bool(extract_json(raw).get("confirmed"))
        except Exception:
            pass

        finding.confirmed = bool(replayed_signal) and llm_confirmed
        if replayed_signal:
            finding.evidence.notes += f" | replay: {replayed_signal}"
        await self.bus.publish(
            EventType.AGENT_THOUGHT, agent="validator",
            text=f"{finding.title}: {'CONFIRMED' if finding.confirmed else 'unconfirmed'}"
                 f" (replay={'ok' if replayed_signal else 'no'}, llm={'ok' if llm_confirmed else 'no'})")
        return finding
