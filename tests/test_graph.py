"""Asset graph: mutation, merge, serialization round-trip."""

from ablab.graph import (
    AssetGraph,
    EdgeKind,
    Node,
    NodeKind,
    NodeStatus,
    endpoint_node_id,
)


def test_add_and_round_trip() -> None:
    g = AssetGraph()
    g.add_node(Node(id="host:localhost:8080", kind=NodeKind.HOST, label="localhost:8080"))
    ep = endpoint_node_id("http://localhost:8080", "GET", "/search")
    g.add_node(Node(id=ep, kind=NodeKind.ENDPOINT, label="GET /search"))
    g.connect("host:localhost:8080", ep, EdgeKind.ROUTES)

    data = g.to_dict()
    g2 = AssetGraph.from_dict(data)
    assert set(g2.nodes) == set(g.nodes)
    assert set(g2.edges) == set(g.edges)
    assert g2.nodes[ep].kind == NodeKind.ENDPOINT


def test_endpoint_node_id_format() -> None:
    assert endpoint_node_id("http://localhost:8888", "get", "/a/b") == \
        "endpoint:localhost:8888:GET:/a/b"


def test_merge_keeps_status_and_unions_tech() -> None:
    g = AssetGraph()
    g.add_node(Node(id="h", kind=NodeKind.HOST, label="h", tech=["nginx"]))
    g.set_status("h", NodeStatus.MAPPED)
    g.add_node(Node(id="h", kind=NodeKind.HOST, label="h", tech=["flask"]))  # status=discovered
    assert g.nodes["h"].status == NodeStatus.MAPPED
    assert g.nodes["h"].tech == ["flask", "nginx"]


def test_neighbors_both_directions() -> None:
    g = AssetGraph()
    for nid in ("a", "b", "c"):
        g.add_node(Node(id=nid, kind=NodeKind.ENDPOINT, label=nid))
    g.connect("a", "b", EdgeKind.LEADS_TO)
    g.connect("c", "a", EdgeKind.LEADS_TO)
    assert sorted(g.neighbors("a")) == ["b", "c"]
