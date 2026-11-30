"""Attack planner: asset graph -> ordered attack tasks (benign role, Foundry)."""

from __future__ import annotations

import re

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


_ID_PARAM_HINTS = ("id", "uid", "uuid", "guid", "user", "account", "order", "invoice", "profile", "doc")
_AUTH_PATH_HINTS = ("account", "order", "profile", "admin", "user", "dashboard", "settings", "billing")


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
            selected = self._select_endpoints(graph, vc, endpoints, int(t.get("max_endpoints", 5)))
            for ep in selected:
                params = [
                    graph.nodes[nid].properties.get("name", "")
                    for nid in graph.neighbors(ep.id)
                    if nid in graph.nodes and graph.nodes[nid].kind == NodeKind.PARAM
                ]
                tasks.append(AttackTask(vuln_class=vc, endpoint=ep, base_url=base_url,
                                        params=[p for p in params if p]))
            await self.bus.publish(EventType.AGENT_THOUGHT, agent="planner",
                                   text=f"{vc.value}: {len(selected)} endpoint(s) — {t.get('rationale', '')}")
        await self.bus.publish(EventType.LOG, level="info",
                               message=f"planner: {len(tasks)} attack tasks queued")
        return tasks

    @staticmethod
    def _endpoint_params(graph: AssetGraph, ep) -> list[str]:
        return [
            graph.nodes[nid].properties.get("name", "").lower()
            for nid in graph.neighbors(ep.id)
            if nid in graph.nodes and graph.nodes[nid].kind == NodeKind.PARAM
        ]

    @classmethod
    def _idor_candidate(cls, graph: AssetGraph, ep) -> bool:
        path = ep.properties.get("path", "")
        if any(re.search(r"\d", seg) for seg in path.split("/")):
            return True
        params = cls._endpoint_params(graph, ep)
        return any(any(h == p or p.endswith("_" + h) or p.endswith(h + "id") for h in _ID_PARAM_HINTS)
                   for p in params if p)

    @classmethod
    def _select_endpoints(cls, graph: AssetGraph, vc: VulnClass, endpoints, limit: int):
        def score(ep) -> int:
            path = ep.properties.get("path", "").lower()
            params = cls._endpoint_params(graph, ep)
            s = 0
            if ep.properties.get("source") == "openapi":
                s += 1
            if any(re.search(r"\d", seg) for seg in path.split("/")):
                s += 1
            if vc in (VulnClass.SQLI, VulnClass.XSS, VulnClass.SSRF):
                # Injection classes need an input surface; without params an
                # endpoint is nearly dead weight (robots.txt et al.).
                s += 2 if params else -2
            if vc == VulnClass.IDOR:
                s += 3 if cls._idor_candidate(graph, ep) else -10
            if vc == VulnClass.AUTH_BYPASS:
                if ep.properties.get("status_code") in (401, 403):
                    s += 4
                if any(h in path for h in _AUTH_PATH_HINTS):
                    s += 2
            if vc == VulnClass.MISCONFIG:
                s += 3 if ep.properties.get("sensitive") else -5
            return s

        ranked = sorted(endpoints, key=score, reverse=True)
        if vc == VulnClass.IDOR:
            ranked = [ep for ep in ranked if cls._idor_candidate(graph, ep)]
        return ranked[:limit]
