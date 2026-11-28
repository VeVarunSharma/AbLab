"""Report generation: findings -> markdown vulnerability report.

Structure is templated (deterministic); the reporter LLM role only writes
remediation prose per finding (benign task -> Foundry model).
"""

from __future__ import annotations

from pathlib import Path

import jinja2

from ablab.agents import prompts
from ablab.events import EventBus, EventType
from ablab.evidence import Finding, Severity
from ablab.llm.router import ModelRouter, Role

_TEMPLATE_DIR = Path(__file__).parent / "templates"


class ReportGenerator:
    def __init__(self, router: ModelRouter, bus: EventBus) -> None:
        self.router = router
        self.bus = bus
        # Markdown output (not HTML), so autoescaping would corrupt the report.
        self._env = jinja2.Environment(
            loader=jinja2.FileSystemLoader(_TEMPLATE_DIR), autoescape=False  # noqa: S701
        )

    async def enrich_remediation(self, findings: list[Finding]) -> None:
        client = self.router.client_for(Role.REPORTER)
        for f in findings:
            if f.remediation:
                continue
            try:
                raw = await client.chat([{"role": "user", "content":
                    prompts.REPORTER.format(
                        title=f.title, vuln_class=f.vuln_class.value,
                        severity=f.severity.value, endpoint=f.endpoint,
                        evidence_summary=f.evidence.notes or f.description,
                    )}])
                f.remediation = raw.strip()
            except Exception:
                f.remediation = ("Apply input validation, authorization checks, and "
                                 "hardening per the mapped CWE/OWASP references.")

    def render(self, *, run_id: str, target: str, scope: str, graph_summary: str,
               findings: list[Finding]) -> str:
        order = [Severity.CRITICAL, Severity.HIGH, Severity.MEDIUM, Severity.LOW, Severity.INFO]
        by_severity = [
            (sev.value, [f for f in findings if f.severity == sev])
            for sev in order
        ]
        by_severity = [(s, g) for s, g in by_severity if g]
        template = self._env.get_template("report.md.j2")
        return template.render(
            run_id=run_id, target=target, scope=scope, graph_summary=graph_summary,
            findings=findings, confirmed=[f for f in findings if f.confirmed],
            by_severity=by_severity,
        )

    async def write(self, path: Path, **kwargs) -> Path:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(self.render(**kwargs), encoding="utf-8")
        await self.bus.publish(EventType.LOG, level="info", message=f"report written: {path}")
        return path
