"""Planner endpoint-selection and exploit-agent resilience tests.

Regression coverage for the bugs seen against a real Next.js target where the
planner fed robots.txt/sitemap.xml to the injection classes (they were the
only `sensitive` nodes), IDOR was silently dropped for param-style object
references, and a truncated LLM response killed a task with no result event.
"""

from __future__ import annotations

import pytest

from ablab.agents.planner import AttackPlanner
from ablab.agents.swarm import AttackTask, ExploitAgent
from ablab.events import EventBus, EventType
from ablab.evidence import VulnClass
from ablab.graph import AssetGraph, EdgeKind, Node, NodeKind
from ablab.llm.clients import extract_json
from ablab.scope import ScopeGuard
from ablab.tools import ScopedHttpClient

HOST = "example.test"


def _ep(graph: AssetGraph, method: str, path: str, **props) -> Node:
    node = graph.add_node(Node(
        id=f"endpoint:{HOST}:{method}:{path}", kind=NodeKind.ENDPOINT,
        label=f"{method} {path}",
        properties={"method": method, "path": path, **props},
    ))
    graph.connect(f"host:{HOST}", node.id, EdgeKind.ROUTES)
    return node


def _param(graph: AssetGraph, ep: Node, name: str) -> None:
    p = graph.add_node(Node(id=f"param:{ep.id}:{name}", kind=NodeKind.PARAM,
                            label=name, properties={"name": name}))
    graph.connect(ep.id, p.id, EdgeKind.REQUIRES)


@pytest.fixture()
def graph() -> AssetGraph:
    g = AssetGraph()
    g.add_node(Node(id=f"host:{HOST}", kind=NodeKind.HOST, label=HOST))
    robots = _ep(g, "GET", "/robots.txt", status_code=200, source="probe", sensitive=True)
    _ = robots
    _ep(g, "GET", "/sitemap.xml", status_code=200, source="probe", sensitive=True)
    products = _ep(g, "GET", "/products", status_code=200, source="crawl")
    _param(g, products, "q")
    orders = _ep(g, "GET", "/orders", status_code=401, source="crawl")
    _param(g, orders, "orderId")
    account = _ep(g, "GET", "/account", status_code=401, source="crawl")
    _ = account
    _ep(g, "GET", "/api/users/7", status_code=200, source="crawl")
    return g


def _select(graph: AssetGraph, vc: VulnClass, limit: int = 5) -> list[str]:
    return [ep.properties["path"] for ep in
            AttackPlanner._select_endpoints(graph, vc, graph.endpoints(), limit)]


def test_injection_classes_prefer_params_over_probe_paths(graph: AssetGraph) -> None:
    for vc in (VulnClass.SQLI, VulnClass.XSS, VulnClass.SSRF):
        selected = _select(graph, vc)
        assert selected[0] == "/products", f"{vc}: {selected}"
        assert "/robots.txt" not in selected[:2] and "/sitemap.xml" not in selected[:2]


def test_misconfig_still_prefers_sensitive_paths(graph: AssetGraph) -> None:
    selected = _select(graph, VulnClass.MISCONFIG, limit=2)
    assert set(selected) == {"/robots.txt", "/sitemap.xml"}


def test_auth_bypass_prefers_401_and_authish_paths(graph: AssetGraph) -> None:
    selected = _select(graph, VulnClass.AUTH_BYPASS, limit=3)
    assert "/orders" in selected and "/account" in selected
    assert "/robots.txt" not in selected


def test_idor_accepts_param_style_object_refs(graph: AssetGraph) -> None:
    selected = _select(graph, VulnClass.IDOR)
    assert "/orders" in selected            # orderId param
    assert "/api/users/7" in selected       # numeric path segment
    assert "/robots.txt" not in selected    # no object-id surface at all


def test_idor_accepts_slug_style_object_ids(graph: AssetGraph) -> None:
    _ep(graph, "GET", "/api/orders/ord-5001", status_code=200, source="js-hint")
    assert "/api/orders/ord-5001" in _select(graph, VulnClass.IDOR)


def test_idor_url_rewrites_slug_ids_and_preserves_port() -> None:
    url = "http://127.0.0.1:8888/api/orders/ord-5001"
    rewritten = ExploitAgent._idor_url(url, "")
    assert rewritten == "http://127.0.0.1:8888/api/orders/ord-5002"

    # A digit-bearing payload without slashes replaces the id segment outright.
    assert ExploitAgent._idor_url(url, "ord-9009").endswith("/api/orders/ord-9009")
    # Path-traversal-ish payloads are ignored in favor of incrementing.
    assert ExploitAgent._idor_url(url, "../1").endswith("/api/orders/ord-5002")
    # Plain numeric ids still work.
    assert ExploitAgent._idor_url("http://h/api/users/1", "").endswith("/api/users/2")


class _GarbageClient:
    """LLM that never returns parseable JSON."""

    async def chat(self, messages, **kwargs) -> str:
        return "sure! let me think about that out loud..."


class _GarbageRouter:
    def client_for(self, role):
        return _GarbageClient()


@pytest.mark.asyncio
async def test_parse_failure_emits_result_and_does_not_crash() -> None:
    bus = EventBus()
    results = []
    async def collect(event):
        if event.type == EventType.ATTACK_RESULT:
            results.append(event)
    bus.subscribe(collect)

    graph = AssetGraph()
    graph.add_node(Node(id=f"host:{HOST}", kind=NodeKind.HOST, label=HOST))
    ep = _ep(graph, "GET", "/products", status_code=200)
    task = AttackTask(vuln_class=VulnClass.SQLI, endpoint=ep,
                      base_url="http://127.0.0.1:1", params=["q"])

    agent = ExploitAgent("exploit-t", _GarbageRouter(),
                         ScopedHttpClient(ScopeGuard.for_targets(["http://127.0.0.1"])),
                         bus, max_steps=3)
    finding = await agent.run(task)

    assert finding is None
    assert len(results) == 1 and results[0].payload["success"] is False


class _TruncatedThenValidClient:
    """First response is truncated mid-JSON (max-tokens), second is clean."""

    def __init__(self) -> None:
        self.calls = 0

    async def chat(self, messages, **kwargs) -> str:
        self.calls += 1
        if self.calls == 1:
            return '{"attempts": [{"method": "GET", "path": "/products", "payload": "1 OR 1'
        return '{"attempts": [{"method": "GET", "path": "/", "payload": "x"}]}'


class _TruncatedRouter:
    def __init__(self) -> None:
        self.client = _TruncatedThenValidClient()

    def client_for(self, role):
        return self.client


@pytest.mark.asyncio
async def test_truncated_llm_response_retries_next_step() -> None:
    bus = EventBus()
    router = _TruncatedRouter()
    graph = AssetGraph()
    graph.add_node(Node(id=f"host:{HOST}", kind=NodeKind.HOST, label=HOST))
    ep = _ep(graph, "GET", "/products", status_code=200)
    task = AttackTask(vuln_class=VulnClass.SQLI, endpoint=ep,
                      base_url="http://127.0.0.1:1", params=["q"])

    agent = ExploitAgent("exploit-t", router,
                         ScopedHttpClient(ScopeGuard.for_targets(["http://127.0.0.1"])),
                         bus, max_steps=3)
    finding = await agent.run(task)

    assert finding is None          # request itself fails (nothing listening) — fine
    assert router.client.calls == 2  # the truncation cost one step, not the whole task


def test_extract_json_tolerates_fences() -> None:
    assert extract_json('```json\n{"a": 1}\n```') == {"a": 1}
    with pytest.raises(ValueError):
        extract_json('{"a": 1')  # truncated responses raise, agents handle it
