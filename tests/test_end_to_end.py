"""End-to-end: full engagement against the vulnerable fixture, mock LLM.

This is the core-flow acceptance test — it must pass without docker, Foundry
credentials, or a GPU.
"""

from __future__ import annotations

import json

import pytest

from ablab.agents import EngagementWorkflow
from ablab.config import Settings
from ablab.evidence import VulnClass


@pytest.mark.asyncio
async def test_full_engagement_mock_llm(vuln_server: str, tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("ABLAB_MOCK_LLM", "1")
    monkeypatch.setenv("ABLAB_RUNS_DIR", str(tmp_path / "runs"))

    workflow = EngagementWorkflow([vuln_server], settings=Settings())
    result = await workflow.run()

    # Run artifacts all exist.
    assert result.report_path and result.report_path.exists()
    assert result.graph_path and result.graph_path.exists()
    assert result.findings_path and result.findings_path.exists()
    events_path = result.graph_path.parent / "events.jsonl"
    assert events_path.exists()

    # Event stream brackets the run.
    events = [json.loads(line) for line in events_path.read_text().splitlines() if line.strip()]
    types = [e["type"] for e in events]
    assert types[0] == "run.started"
    assert types[-1] == "run.completed"
    for phase in ("recon", "plan", "attack", "validate", "report"):
        assert {"type": "run.phase", "phase": phase} in [
            {"type": e["type"], "phase": e["payload"].get("phase")} for e in events
        ]

    # Asset graph has host + endpoints and persisted correctly.
    graph = json.loads(result.graph_path.read_text())
    assert any(n["kind"] == "host" for n in graph["nodes"])
    assert any(n["kind"] == "endpoint" for n in graph["nodes"])

    # Findings: the fixture is riddled; expect several classes and >=1 confirmed.
    classes = {f.vuln_class for f in result.findings}
    assert VulnClass.MISCONFIG in classes          # exposed /.env via recon probe
    assert classes & {VulnClass.SQLI, VulnClass.XSS, VulnClass.IDOR}
    assert any(f.confirmed for f in result.findings)

    # Every finding carries captured evidence.
    for finding in result.findings:
        assert finding.evidence.request
        assert finding.evidence.response

    # Report mentions findings and scope.
    report = result.report_path.read_text(encoding="utf-8")
    assert "127.0.0.1" in report


def test_verify_remediation_loop(vuln_server: str, tmp_path, monkeypatch) -> None:
    """`ablab verify` replays a run's findings: the fixture is never fixed,
    so every finding must still reproduce (exit code 1)."""
    import asyncio

    from typer.testing import CliRunner

    from ablab.cli import app

    monkeypatch.setenv("ABLAB_MOCK_LLM", "1")
    monkeypatch.setenv("ABLAB_RUNS_DIR", str(tmp_path / "runs"))

    workflow = EngagementWorkflow([vuln_server], settings=Settings())
    result = asyncio.run(workflow.run())
    assert result.findings  # fixture is riddled; need something to verify

    outcome = CliRunner().invoke(app, ["verify", str(result.graph_path.parent),
                                       "--target", vuln_server])
    assert outcome.exit_code == 1  # findings still present
    assert "STILL PRESENT" in outcome.output
    checks = list(result.graph_path.parent.glob("remediation-check-*.md"))
    assert len(checks) == 1


def test_verify_after_fix(vuln_server: str, tmp_path) -> None:
    """A finding whose signal no longer reproduces is reported FIXED (exit 0)."""
    from typer.testing import CliRunner

    from ablab.cli import app
    from ablab.evidence import Evidence, Finding, Severity, VulnClass

    run_dir = tmp_path / "run"
    run_dir.mkdir()
    fixed = Finding(
        title="XSS on GET /search", vuln_class=VulnClass.XSS, severity=Severity.MEDIUM,
        target=vuln_server, endpoint="GET /search",
        # The stored request lacks the payload, so replay shows escaped/safe output.
        evidence=Evidence(request=f"GET {vuln_server}/search?q=harmless"),
    )
    (run_dir / "findings.jsonl").write_text(fixed.model_dump_json() + "\n", encoding="utf-8")

    outcome = CliRunner().invoke(app, ["verify", str(run_dir)])
    assert outcome.exit_code == 0
    assert "FIXED" in outcome.output


@pytest.mark.asyncio
async def test_full_engagement_maf_engine(vuln_server: str, tmp_path, monkeypatch) -> None:
    """Same loop, but role clients run as MAF agents over the mock LLM."""
    pytest.importorskip("agent_framework")
    monkeypatch.setenv("ABLAB_MOCK_LLM", "1")
    monkeypatch.setenv("ABLAB_RUNS_DIR", str(tmp_path / "runs"))

    workflow = EngagementWorkflow([vuln_server], settings=Settings(), engine="maf")
    result = await workflow.run()

    assert result.report_path and result.report_path.exists()
    assert any(f.confirmed for f in result.findings)


@pytest.mark.asyncio
async def test_scope_guard_blocks_out_of_scope_url(vuln_server: str, tmp_path, monkeypatch) -> None:
    """Even if the LLM/crawler tried to leave scope, the HTTP client refuses."""
    from ablab.scope import ScopeGuard, ScopeViolation
    from ablab.tools import ScopedHttpClient

    guard = ScopeGuard.for_targets([vuln_server])
    async with ScopedHttpClient(guard) as http:
        with pytest.raises(ScopeViolation):
            await http.get("http://169.254.169.254/latest/meta-data")  # cloud metadata IP
        assert http.exchanges == []  # nothing was sent


def test_api_serves_bundled_replay_fixtures() -> None:
    """Single-origin FastAPI app serves manifest.json and every bundled replay fixture."""
    from fastapi.testclient import TestClient

    from ablab.api.main import create_app

    client = TestClient(create_app())
    manifest_res = client.get("/replay/manifest.json")
    assert manifest_res.status_code == 200
    manifest = manifest_res.json()
    paths = [entry["path"] for entry in manifest]
    assert "/replay/sample-run.jsonl" in paths
    assert "/replay/hello-goodbye-store.jsonl" in paths

    for entry in manifest:
        res = client.get(entry["path"])
        assert res.status_code == 200
        events = [json.loads(line) for line in res.text.splitlines() if line.strip()]
        assert events[0]["type"] == "run.started"
        assert events[-1]["type"] == "run.completed"
