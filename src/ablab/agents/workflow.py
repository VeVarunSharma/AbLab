"""Engagement workflow: recon -> plan -> attack swarm -> validate -> report.

This is the core loop the CLI and the API both drive. Every phase publishes
events so the HUD renders the engagement live. The kill switch is checked
between phases.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from pathlib import Path

from ablab.agents.planner import AttackPlanner
from ablab.agents.swarm import Swarm
from ablab.agents.validator import EvidenceValidator
from ablab.config import Settings, load_settings
from ablab.events import EventBus, EventType
from ablab.evidence import Evidence, Finding, FindingStore, Severity, VulnClass
from ablab.graph import AssetGraph, NodeStatus
from ablab.llm.router import ModelRouter
from ablab.recon import ReconEngine
from ablab.report import ReportGenerator
from ablab.scope import ScopeGuard
from ablab.tools import ScopedHttpClient


@dataclass
class RunResult:
    run_id: str
    graph: AssetGraph
    findings: list[Finding] = field(default_factory=list)
    report_path: Path | None = None
    graph_path: Path | None = None
    findings_path: Path | None = None
    duration_s: float = 0.0


class EngagementWorkflow:
    def __init__(self, targets: list[str], settings: Settings | None = None,
                 engine: str = "native") -> None:
        self.settings = settings or load_settings()
        self.targets = targets
        self.engine = engine
        self.scope = ScopeGuard.for_targets(targets)
        run_dir = self.settings.runs_dir / time.strftime("%Y%m%d-%H%M%S")
        self.bus = EventBus(persist_path=run_dir / "events.jsonl")
        self.run_dir = run_dir
        self.findings = FindingStore(run_dir / "findings.jsonl")
        self.graph = AssetGraph()
        self._stop = False

    # -- control ------------------------------------------------------------
    def stop(self) -> None:
        """Kill switch: checked between phases and between swarm tasks."""
        self._stop = True

    def _check_stop(self) -> None:
        if self._stop:
            raise RuntimeError("run stopped by kill switch")

    # -- phases -------------------------------------------------------------
    async def run(self) -> RunResult:
        started = time.perf_counter()
        router: ModelRouter = ModelRouter(self.settings)
        if self.engine == "maf":
            from ablab.agents.maf_adapter import MafRouter
            router = MafRouter(router)  # type: ignore[assignment]
        result = RunResult(run_id=self.bus.run_id, graph=self.graph)
        try:
            async with ScopedHttpClient(self.scope, timeout=self.settings.request_timeout_s) as http:
                await self.bus.publish(EventType.RUN_STARTED, targets=self.targets,
                                       scope=self.scope.describe())

                await self._phase("recon")
                for target in self.targets:
                    await ReconEngine(http, self.bus).run(target, self.graph)
                self._check_stop()
                await self._harvest_recon_misconfigs(http)

                await self._phase("plan")
                base_url = self.targets[0].rstrip("/")
                planner = AttackPlanner(router, self.bus)
                tasks = await planner.plan(self.graph, base_url)
                self._check_stop()

                await self._phase("attack")
                swarm = Swarm(router, http, self.bus,
                              max_concurrency=self.settings.max_swarm_concurrency,
                              max_steps=3)
                for finding in await swarm.run(tasks):
                    if self.findings.add(finding) is None:
                        continue  # duplicate of an earlier finding
                    await self.bus.publish(EventType.FINDING_CREATED,
                                           **finding.model_dump(mode="json"))
                    self.graph.set_status(finding_node_id(finding), NodeStatus.VULNERABLE)
                self._check_stop()

                await self._phase("validate")
                validator = EvidenceValidator(router, http, self.bus)
                for finding in self.findings.all():
                    await validator.validate(finding)
                self._check_stop()

            await self._phase("report")
            reporter = ReportGenerator(router, self.bus)
            await reporter.enrich_remediation(self.findings.all())
            result.report_path = await reporter.write(
                self.run_dir / "report.md",
                run_id=self.bus.run_id, target=self.targets[0],
                scope=self.scope.describe(), graph_summary=self.graph.summary(),
                findings=self.findings.all(),
            )

            import json as _json
            result.graph_path = self.run_dir / "asset-graph.json"
            result.graph_path.write_text(_json.dumps(self.graph.to_dict(), indent=2))
            result.findings_path = self.findings.path
            result.findings = self.findings.all()
            result.duration_s = time.perf_counter() - started

            await self.bus.publish(EventType.RUN_COMPLETED,
                                   findings=len(result.findings),
                                   confirmed=len(self.findings.confirmed()),
                                   report_path=str(result.report_path))
            return result
        except Exception as exc:
            await self.bus.publish(EventType.RUN_FAILED, error=str(exc))
            result.duration_s = time.perf_counter() - started
            raise
        finally:
            await router.close()

    async def _phase(self, phase: str) -> None:
        await self.bus.publish(EventType.RUN_PHASE, phase=phase)

    async def _harvest_recon_misconfigs(self, http: ScopedHttpClient) -> None:
        """Recon probes double as misconfig detection: any captured exchange
        hitting a sensitive path with a positive signal becomes a finding."""
        from ablab.agents import signals

        for exchange in list(http.exchanges):
            if "/.git/" in exchange.url or "/.env" in exchange.url or "/actuator" in exchange.url:
                signal = signals.detect(VulnClass.MISCONFIG, exchange)
                if signal:
                    finding = Finding(
                        title=f"Sensitive path exposed: {exchange.url.split('.com')[-1].split('.io')[-1]}",
                        vuln_class=VulnClass.MISCONFIG, severity=Severity.MEDIUM,
                        target=self.targets[0], endpoint=f"GET {exchange.url}",
                        description=f"Recon probe hit a sensitive path. Signal: {signal}",
                        evidence=Evidence(
                            request=exchange.request_text(),
                            response=exchange.response_text(),
                            reproduction=f"curl -i {exchange.url}",
                            notes=signal,
                        ),
                        cwe="CWE-200", owasp="API8:2023 Security Misconfiguration",
                        confirmed=True,
                    )
                    if self.findings.add(finding) is None:
                        continue  # duplicate of an earlier finding
                    await self.bus.publish(EventType.FINDING_CREATED,
                                           **finding.model_dump(mode="json"))


def finding_node_id(finding: Finding) -> str:
    # endpoint node ids are "endpoint:<netloc>:<METHOD>:<path>"
    return f"endpoint:{finding.target}:{finding.endpoint.replace(' ', ':', 1)}"
