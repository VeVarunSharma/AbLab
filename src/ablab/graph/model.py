"""Asset graph: the living map of the target that the swarm attacks.

Built during recon (crawl, probes, OpenAPI import) and mutated as the attack
phases learn things (e.g. an endpoint flips to ``vulnerable``). Rendered in
the HUD with react-flow.
"""

from __future__ import annotations

import time
from enum import StrEnum
from urllib.parse import urlparse

from pydantic import BaseModel, Field


class NodeKind(StrEnum):
    HOST = "host"
    SERVICE = "service"      # A distinct app/API on a host:port
    ENDPOINT = "endpoint"    # A route/URL
    PARAM = "param"          # An input parameter
    ROLE = "role"            # An auth role / identity context
    VULN = "vuln"            # A confirmed finding anchored in the graph


class NodeStatus(StrEnum):
    DISCOVERED = "discovered"
    MAPPED = "mapped"
    SCANNING = "scanning"
    ATTACKING = "attacking"
    VULNERABLE = "vulnerable"
    TESTED_CLEAN = "tested-clean"


class Node(BaseModel):
    id: str
    kind: NodeKind
    label: str
    status: NodeStatus = NodeStatus.DISCOVERED
    tech: list[str] = Field(default_factory=list)
    properties: dict = Field(default_factory=dict)
    first_seen: float = Field(default_factory=time.time)


class EdgeKind(StrEnum):
    HOSTS = "hosts"              # host -> service
    ROUTES = "routes"            # service -> endpoint
    ACCEPTS = "accepts"          # endpoint -> param
    REQUIRES = "requires"        # endpoint -> role
    ATTACK_PATH = "attack-path"  # swarm-highlighted path through the graph
    LEADS_TO = "leads-to"        # endpoint -> endpoint (discovered link)


class Edge(BaseModel):
    id: str
    source: str
    target: str
    kind: EdgeKind
    label: str = ""


def endpoint_node_id(base_url: str, method: str, path: str) -> str:
    host = urlparse(base_url).netloc
    return f"endpoint:{host}:{method.upper()}:{path}"


class AssetGraph:
    """In-memory graph with JSON persistence. Small by design; swap for
    Neo4j later if targets outgrow it."""

    def __init__(self) -> None:
        self.nodes: dict[str, Node] = {}
        self.edges: dict[str, Edge] = {}

    # -- mutation ---------------------------------------------------------
    def add_node(self, node: Node) -> Node:
        existing = self.nodes.get(node.id)
        if existing:
            # Merge: keep earliest first_seen, update mutable fields.
            existing.status = node.status if node.status != NodeStatus.DISCOVERED else existing.status
            existing.tech = sorted(set(existing.tech) | set(node.tech))
            existing.properties.update(node.properties)
            return existing
        self.nodes[node.id] = node
        return node

    def add_edge(self, edge: Edge) -> Edge:
        self.edges.setdefault(edge.id, edge)
        return self.edges[edge.id]

    def connect(self, source_id: str, target_id: str, kind: EdgeKind, label: str = "") -> Edge:
        return self.add_edge(Edge(id=f"{kind}:{source_id}->{target_id}", source=source_id,
                                  target=target_id, kind=kind, label=label))

    def set_status(self, node_id: str, status: NodeStatus) -> None:
        if node_id in self.nodes:
            self.nodes[node_id].status = status

    # -- queries ----------------------------------------------------------
    def endpoints(self) -> list[Node]:
        return [n for n in self.nodes.values() if n.kind == NodeKind.ENDPOINT]

    def by_kind(self, kind: NodeKind) -> list[Node]:
        return [n for n in self.nodes.values() if n.kind == kind]

    def neighbors(self, node_id: str) -> list[str]:
        out = [e.target for e in self.edges.values() if e.source == node_id]
        out += [e.source for e in self.edges.values() if e.target == node_id]
        return out

    def attack_path_edges(self) -> list[Edge]:
        return [e for e in self.edges.values() if e.kind == EdgeKind.ATTACK_PATH]

    # -- serialization ------------------------------------------------------
    def to_dict(self) -> dict:
        return {
            "nodes": [n.model_dump(mode="json") for n in self.nodes.values()],
            "edges": [e.model_dump(mode="json") for e in self.edges.values()],
        }

    @classmethod
    def from_dict(cls, data: dict) -> AssetGraph:
        g = cls()
        for n in data.get("nodes", []):
            g.nodes[n["id"]] = Node(**n)
        for e in data.get("edges", []):
            g.edges[e["id"]] = Edge(**e)
        return g

    def summary(self) -> str:
        counts: dict[str, int] = {}
        for n in self.nodes.values():
            counts[n.kind.value] = counts.get(n.kind.value, 0) + 1
        return ", ".join(f"{k}={v}" for k, v in sorted(counts.items())) or "empty"
