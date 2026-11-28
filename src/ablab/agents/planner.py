"""Attack planner: asset graph -> ordered attack tasks (benign role, Foundry)."""

from __future__ import annotations

from ablab.agents import prompts
from ablab.agents.swarm import AttackTask
from ablab.events import EventBus, EventType
from ablab.evidence import VulnClass
from ablab.graph import AssetGraph, NodeKind
from ablab.llm.clients import extract_json
from ablab.llm.router import ModelRouter, Role


def _graph_summary(graph: AssetGraph) -> str:
    lines = [f"nodes: {graph.summary()}"]
    for ep in graph.endpoints()[:60]:
        params = [
            graph.nodes[t].properties.get("name", "?")
            for t in graph.neighbors(ep.id)
            if t in graph.nodes and graph.nodes[t].kind == NodeKind.PARAM
        ]
        lines.append(
            f"- {ep.properties.get('method', 'GET')} {ep.properties.get('path', '/')} "
            f"params=[{', '.join(params)}] status={ep.properties.get('status_code', '?')}"
        )
    return "\n".join(lines)


class AttackPlanner:
    def __init__(self, router: ModelRouter, bus: EventBus) -> None:
        self.router = router
        self.bus = bus

    async def plan(self, graph: AssetGraph, base_url: str) -> list[AttackTask]:
        client = self.router.client_for(Role.PLANNER)
        summary = _graph_summary(graph)
        await self.bus.publish(EventType.AGENT_THOUGHT, agent="planner",
                               text="analyzing asset graph to select attack classes")
        raw = await client.chat([{"role": "user", "content": prompts.PLANNER.format(graph_summary=summary)}])
        data = extract_json(raw)

        endpoints = graph.endpoints()
        tasks: list[AttackTask] = []
        for t in data.get("tasks", []):
            try:
                vc = VulnClass(t["vuln_class"])
            except (KeyError, ValueError):
                continue
            selected = self._select_endpoints(vc, endpoints, int(t.get("max_endpoints", 5)))
            for ep in selected:
                params = [
                    graph.nodes[nid].properties.get("name", "")
                    for nid in graph.neighbors(ep.id)
                    if nid in graph.nodes and graph.nodes[nid].kind == NodeKind.PARAM
                ]
                if vc == VulnClass.IDOR and not any(
                    seg.isdigit() for seg in ep.properties.get("path", "").split("/")
                ):
                    continue  # IDOR needs an object id in the path
                tasks.append(AttackTask(vuln_class=vc, endpoint=ep, base_url=base_url,
                                        params=[p for p in params if p]))
            await self.bus.publish(EventType.AGENT_THOUGHT, agent="planner",
                                   text=f"{vc.value}: {len(selected)} endpoint(s) — {t.get('rationale', '')}")
        await self.bus.publish(EventType.LOG, level="info",
                               message=f"planner: {len(tasks)} attack tasks queued")
        return tasks

    @staticmethod
    def _select_endpoints(vc: VulnClass, endpoints, limit: int):
        def score(ep) -> int:
            path = ep.properties.get("path", "")
            s = 0
            if ep.properties.get("sensitive"):
                s += 2
            if any(seg.isdigit() for seg in path.split("/")):
                s += 1
            if ep.properties.get("source") == "openapi":
                s += 1
            if vc == VulnClass.MISCONFIG:
                s += 3 if ep.properties.get("sensitive") else -5
            if vc == VulnClass.AUTH_BYPASS and ep.properties.get("status_code") in (401, 403):
                s += 4
            return s

        return sorted(endpoints, key=score, reverse=True)[:limit]
