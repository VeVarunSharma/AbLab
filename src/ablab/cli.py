"""ablab CLI — the core flow entrypoint.

    ablab run http://localhost:8888 --mock-llm     # dev loop, no credentials
    ablab run http://localhost:8888                # Foundry + abliterated endpoints
    ablab serve                                    # FastAPI backend for the HUD
"""

from __future__ import annotations

import asyncio
import sys

import typer
from rich.console import Console

# Windows legacy consoles default to cp1252 and choke on box-drawing glyphs.
if sys.platform == "win32":
    for _stream in (sys.stdout, sys.stderr):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
from rich.panel import Panel
from rich.text import Text

from ablab.config import load_settings
from ablab.events import Event, EventType

app = typer.Typer(add_completion=False, no_args_is_help=True)
console = Console()

_PHASE_STYLE = {
    "recon": "cyan", "plan": "magenta", "attack": "red",
    "validate": "yellow", "report": "green",
}


def _rich_subscriber(console: Console):
    async def render(event: Event) -> None:
        p = event.payload
        if event.type == EventType.RUN_PHASE:
            console.print(f"\n[bold {_PHASE_STYLE.get(p['phase'], 'white')}]━━ {p['phase'].upper()} ━━[/]")
        elif event.type == EventType.LOG:
            style = {"info": "dim", "warn": "yellow", "error": "red"}.get(p["level"], "dim")
            console.print(f"[{style}]  {p['message']}[/]")
        elif event.type == EventType.AGENT_THOUGHT:
            console.print(f"[blue]  ⟨{p['agent']}⟩[/] {p['text'][:140]}")
        elif event.type == EventType.ATTACK_STARTED:
            console.print(
                f"[red]  ⚔ {p['agent']} attacking[/] "
                f"[dim]{p['vuln_class']} → {p['endpoint_id'][:80]}[/]"
            )
        elif event.type == EventType.FINDING_CREATED:
            console.print(f"[bold red]  ✚ FINDING[/] [bold]{p['title']}[/] [dim]({p['severity']})[/]")
        elif event.type == EventType.RUN_FAILED:
            console.print(f"[bold red]RUN FAILED: {p['error']}[/]")
    return render


@app.command()
def run(
    target: list[str] = typer.Argument(..., help="Target base URL(s), e.g. http://localhost:8888"),
    mock_llm: bool = typer.Option(False, "--mock-llm", help="Deterministic mock LLM; no credentials needed"),
    engine: str = typer.Option("native", "--engine", help="native | maf (requires agent-framework-core)"),
) -> None:
    """Run a full engagement: recon -> plan -> attack swarm -> validate -> report."""
    import os

    if mock_llm:
        os.environ["ABLAB_MOCK_LLM"] = "1"
    settings = load_settings()

    if engine == "maf":
        from ablab.agents.maf_adapter import maf_available
        if not maf_available():
            console.print("[red]agent-framework-core is not installed.[/] "
                          "Install with `pip install ablab[maf]` or use --engine native.")
            raise typer.Exit(2)

    async def _run():
        from ablab.agents import EngagementWorkflow

        workflow = EngagementWorkflow(list(target), settings=settings, engine=engine)
        workflow.bus.subscribe(_rich_subscriber(console))
        return await workflow.run()

    console.print(Panel.fit(
        Text(f"targets: {', '.join(target)}\nmock-llm: {mock_llm}  engine: {engine}",
             style="cyan"),
        title="[bold]AbLab engagement[/]", border_style="red",
    ))
    try:
        result = asyncio.run(_run())
    except RuntimeError as exc:
        console.print(f"[red]{exc}[/]")
        raise typer.Exit(1) from exc

    console.print(Panel.fit(
        f"[bold]findings:[/] {len(result.findings)} "
        f"([green]{sum(1 for f in result.findings if f.confirmed)} confirmed[/])\n"
        f"[bold]report:[/] {result.report_path}\n"
        f"[bold]graph:[/] {result.graph_path}\n"
        f"[bold]events:[/] {result.graph_path.parent / 'events.jsonl' if result.graph_path else ''}",
        title="[bold green]run complete[/]", border_style="green",
    ))


@app.command()
def scope_check(url: str = typer.Argument(..., help="URL to test against the lab scope guard")) -> None:
    """Verify that the scope guard refuses out-of-scope targets."""
    from ablab.scope import ScopeGuard, ScopeViolation

    guard = ScopeGuard.for_targets(["http://localhost:8888"])
    try:
        guard.check(url)
        console.print(f"[yellow]ALLOWED:[/] {url}")
    except ScopeViolation as exc:
        console.print(f"[green]REFUSED:[/] {exc}")


@app.command()
def verify(
    run_dir: str = typer.Argument(..., help="Run directory containing findings.jsonl"),
    target: str | None = typer.Option(None, "--target",
                                      help="Base URL to re-test (default: derived from findings)"),
) -> None:
    """Remediation loop: re-test a previous run's findings.

    Replays each finding's captured request (deterministic, no LLM) and
    reports which vulnerabilities still reproduce vs no longer do. Writes
    remediation-check-<timestamp>.md into the run directory. Exits 1 if any
    finding still reproduces, so it can gate a remediation pipeline.
    """
    import time
    from pathlib import Path
    from urllib.parse import urlparse

    from ablab.agents.validator import replay_signal
    from ablab.evidence import FindingStore
    from ablab.scope import ScopeGuard
    from ablab.tools import ScopedHttpClient

    findings_path = Path(run_dir) / "findings.jsonl"
    if not findings_path.exists():
        console.print(f"[red]no findings file at {findings_path}[/]")
        raise typer.Exit(2)
    findings = FindingStore.load(findings_path).all()
    if not findings:
        console.print("[yellow]run has no findings to verify[/]")
        raise typer.Exit(0)

    if target:
        origins = [target]
    else:
        origins = sorted({
            f"{u.scheme}://{u.netloc}"
            for f in findings
            if (u := urlparse(f.evidence.request.splitlines()[0].split(" ", 1)[-1])).netloc
        })
    if not origins:
        console.print("[red]could not derive a target from the findings; pass --target[/]")
        raise typer.Exit(2)

    async def _verify():
        guard = ScopeGuard.for_targets(origins)
        results = []
        async with ScopedHttpClient(guard) as http:
            for finding in findings:
                try:
                    signal = await replay_signal(finding, http)
                    results.append((finding, "present" if signal else "fixed", signal or ""))
                except Exception as exc:
                    results.append((finding, "error", str(exc)[:200]))
        return results

    results = asyncio.run(_verify())

    lines = [f"# Remediation check — {run_dir}", "",
             f"**Target(s):** {', '.join(origins)} · **Findings:** {len(results)}", "",
             "| Finding | Class | Severity | Result |", "|---|---|---|---|"]
    still_present = 0
    for finding, status, detail in results:
        if status == "present":
            still_present += 1
            result = f"❌ STILL PRESENT — {detail}"
            console.print(f"  [red]❌ STILL PRESENT[/] {finding.title}")
        elif status == "error":
            result = f"⚠ replay error: {detail}"
            console.print(f"  [yellow]⚠ ERROR[/] {finding.title} [dim]({detail})[/]")
        else:
            result = "✅ no longer reproduces"
            console.print(f"  [green]✅ FIXED[/] {finding.title}")
        lines.append(f"| {finding.title} | {finding.vuln_class.value} | "
                     f"{finding.severity.value} | {result} |")
    lines.append("")
    out = Path(run_dir) / f"remediation-check-{time.strftime('%Y%m%d-%H%M%S')}.md"
    out.write_text("\n".join(lines), encoding="utf-8")
    console.print(f"\n[bold]{still_present}/{len(results)} findings still reproduce[/] "
                  f"[dim]— written to {out}[/]")
    if still_present:
        raise typer.Exit(1)


@app.command()
def serve(host: str = "127.0.0.1", port: int = 8000) -> None:
    """Start the FastAPI backend (REST + WebSocket event stream for the HUD)."""
    import uvicorn

    uvicorn.run("ablab.api.main:create_app", factory=True, host=host, port=port)


if __name__ == "__main__":
    app()
