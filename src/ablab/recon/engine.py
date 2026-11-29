"""Recon engine: target URL -> populated AssetGraph.

Pipeline: host node -> service probe (tech fingerprint) -> crawl ->
OpenAPI discovery -> sensitive-path probes (misconfig surface).
Publishes graph events as it goes so the HUD renders the map live.
"""

from __future__ import annotations

import json
import re
from urllib.parse import urlparse

from ablab.events import EventBus, EventType
from ablab.graph import AssetGraph, EdgeKind, Node, NodeKind, NodeStatus, endpoint_node_id
from ablab.recon.crawler import crawl
from ablab.recon.fingerprint import fingerprint
from ablab.recon.openapi_import import COMMON_SPEC_PATHS, import_openapi
from ablab.tools import ScopedHttpClient

SENSITIVE_PATHS = [
    "/robots.txt", "/sitemap.xml", "/.git/HEAD", "/.env", "/actuator",
    "/actuator/env", "/swagger-ui.html", "/swagger-ui/", "/api-docs",
    "/.well-known/security.txt", "/server-status", "/debug/vars",
    "/console", "/admin", "/metrics",
]


class ReconEngine:
    def __init__(self, http: ScopedHttpClient, bus: EventBus) -> None:
        self.http = http
        self.bus = bus

    async def _emit_node(self, node: Node) -> None:
        await self.bus.publish(EventType.GRAPH_NODE, **node.model_dump(mode="json"))

    async def _emit_edge(self, edge) -> None:
        await self.bus.publish(EventType.GRAPH_EDGE, **edge.model_dump(mode="json"))

    async def run(self, target_url: str, graph: AssetGraph | None = None) -> AssetGraph:
        graph = graph or AssetGraph()
        parsed = urlparse(target_url)
        base_url = f"{parsed.scheme}://{parsed.netloc}"
        host_node_id = f"host:{parsed.netloc}"

        node = graph.add_node(Node(id=host_node_id, kind=NodeKind.HOST,
                                   label=parsed.netloc, status=NodeStatus.SCANNING))
        await self._emit_node(node)

        # --- service probe / fingerprint ----------------------------------
        try:
            resp, _ = await self.http.get(base_url)
            tech = fingerprint(dict(resp.headers), resp.text)
            svc_id = f"service:{parsed.netloc}"
            svc = graph.add_node(Node(
                id=svc_id, kind=NodeKind.SERVICE,
                label=f"{parsed.scheme} service", status=NodeStatus.MAPPED, tech=tech,
                properties={"base_url": base_url, "status_code": resp.status_code},
            ))
            graph.connect(host_node_id, svc_id, kind=EdgeKind.HOSTS)
            graph.nodes[host_node_id].status = NodeStatus.MAPPED
            await self._emit_node(graph.nodes[host_node_id])
            await self._emit_node(svc)
            for e in list(graph.edges.values())[-1:]:
                await self._emit_edge(e)
            await self.bus.publish(EventType.LOG, level="info",
                                   message=f"fingerprint: {', '.join(tech) or 'no banner'}")
        except Exception as exc:
            await self.bus.publish(EventType.LOG, level="error",
                                   message=f"service probe failed for {base_url}: {exc}")
            graph.nodes[host_node_id].status = NodeStatus.DISCOVERED
            return graph

        # --- crawl ----------------------------------------------------------
        before = len(graph.nodes)
        visited = await crawl(self.http, graph, base_url)
        await self.bus.publish(EventType.LOG, level="info",
                               message=f"crawl: {len(visited)} pages, "
                                       f"{len(graph.nodes) - before} nodes added")
        await self._emit_graph_delta(graph)

        # --- robots.txt / sitemap.xml mining ---------------------------------
        added = await self._mine_robots_sitemap(graph, base_url, parsed.netloc, host_node_id)
        if added:
            await self.bus.publish(EventType.LOG, level="info",
                                   message=f"robots/sitemap: {added} additional endpoints")
            await self._emit_graph_delta(graph)

        # --- OpenAPI discovery ------------------------------------------------
        for spec_path in COMMON_SPEC_PATHS:
            try:
                resp, _ = await self.http.get(f"{base_url}{spec_path}")
            except Exception:
                continue
            if resp.status_code == 200 and "json" in resp.headers.get("content-type", ""):
                try:
                    spec = json.loads(resp.text)
                except json.JSONDecodeError:
                    continue
                if "paths" in spec:
                    added = import_openapi(graph, base_url, spec)
                    await self.bus.publish(
                        EventType.LOG, level="info",
                        message=f"openapi: imported {len(added)} endpoints from {spec_path}")
                    await self._emit_graph_delta(graph)
                    break

        # --- sensitive paths (misconfig surface) ------------------------------
        for path in SENSITIVE_PATHS:
            try:
                resp, _exchange = await self.http.get(f"{base_url}{path}")
            except Exception:
                continue
            if resp.status_code in (200, 401, 403):
                ep_id = f"endpoint:{parsed.netloc}:GET:{path}"
                status = NodeStatus.MAPPED if resp.status_code == 200 else NodeStatus.DISCOVERED
                node = graph.add_node(Node(
                    id=ep_id, kind=NodeKind.ENDPOINT, label=f"GET {path}", status=status,
                    properties={"method": "GET", "path": path,
                                "status_code": resp.status_code, "source": "probe",
                                "sensitive": True},
                ))
                graph.connect(host_node_id, ep_id, EdgeKind.ROUTES, label="probe")
                await self._emit_node(node)
                if resp.status_code == 200 and path in ("/.git/HEAD", "/.env", "/actuator/env"):
                    await self.bus.publish(
                        EventType.LOG, level="warn",
                        message=f"sensitive path exposed: {path} (HTTP 200)")

        graph.nodes[host_node_id].status = NodeStatus.MAPPED
        await self._emit_node(graph.nodes[host_node_id])
        return graph

    async def _mine_robots_sitemap(
        self, graph: AssetGraph, base_url: str, netloc: str, host_node_id: str,
        *, max_probes: int = 60,
    ) -> int:
        """Mine robots.txt Disallow/Allow entries and sitemap.xml <loc> URLs for
        endpoints the link crawl can't reach (unlinked routes, /api/ roots)."""
        candidates: set[str] = set()
        try:
            resp, _ = await self.http.get(f"{base_url}/robots.txt")
            if resp.status_code == 200:
                for m in re.finditer(r"(?im)^\s*(?:disallow|allow)\s*:\s*(\S+)", resp.text):
                    path = m.group(1).split("*")[0].split("?")[0].rstrip("$").rstrip("/") or "/"
                    if path.startswith("/") and len(path) > 1:
                        candidates.add(path)
        except Exception:
            pass
        try:
            resp, _ = await self.http.get(f"{base_url}/sitemap.xml")
            if resp.status_code == 200:
                for loc in re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", resp.text):
                    u = urlparse(loc)
                    if u.netloc == netloc and u.path and u.path != "/":
                        candidates.add(u.path)
        except Exception:
            pass

        added = 0
        for path in sorted(candidates)[:max_probes]:
            if endpoint_node_id(base_url, "GET", path) in graph.nodes:
                continue
            try:
                resp, _ = await self.http.get(f"{base_url}{path}")
            except Exception:
                continue
            if resp.status_code not in (200, 401, 403):
                continue
            node = graph.add_node(Node(
                id=endpoint_node_id(base_url, "GET", path), kind=NodeKind.ENDPOINT,
                label=f"GET {path}",
                status=NodeStatus.MAPPED if resp.status_code == 200 else NodeStatus.DISCOVERED,
                properties={"method": "GET", "path": path, "status_code": resp.status_code,
                            "source": "robots/sitemap"},
            ))
            graph.connect(host_node_id, node.id, EdgeKind.ROUTES, label="robots/sitemap")
            added += 1
        return added

    async def _emit_graph_delta(self, graph: AssetGraph) -> None:
        """Emit any nodes/edges not yet published (id-based; UI dedups anyway)."""
        for n in graph.nodes.values():
            await self._emit_node(n)
        for e in graph.edges.values():
            await self._emit_edge(e)
