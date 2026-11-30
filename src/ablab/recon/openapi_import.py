"""Import an OpenAPI/Swagger document into the asset graph."""

from __future__ import annotations

from typing import Any

from ablab.graph import AssetGraph, EdgeKind, Node, NodeKind, NodeStatus, endpoint_node_id

COMMON_SPEC_PATHS = [
    "/openapi.json", "/openapi.yaml", "/swagger.json", "/v2/api-docs",
    "/v3/api-docs", "/api-docs", "/swagger/v1/swagger.json",
    "/identity/swagger.json", "/identity/openapi.json",
]


def import_openapi(graph: AssetGraph, base_url: str, spec: dict[str, Any]) -> list[Node]:
    """Add endpoint + param nodes from an OpenAPI v2/v3 document. Returns new endpoints."""
    added: list[Node] = []
    host_node_id = f"host:{base_url.split('://', 1)[-1].split('/')[0]}"

    paths = spec.get("paths", {})
    for path, ops in paths.items():
        if not isinstance(ops, dict):
            continue
        for method, op in ops.items():
            if method.lower() not in {"get", "post", "put", "patch", "delete", "head", "options"}:
                continue
            node_id = endpoint_node_id(base_url, method, path)
            summary = (op or {}).get("summary") or ""
            node = graph.add_node(Node(
                id=node_id, kind=NodeKind.ENDPOINT,
                label=f"{method.upper()} {path}",
                status=NodeStatus.MAPPED,
                properties={"method": method.upper(), "path": path, "summary": summary,
                            "source": "openapi"},
            ))
            added.append(node)
            graph.connect(host_node_id, node_id, EdgeKind.ROUTES, label=method.upper())

            for param in (op or {}).get("parameters", []) or []:
                if not isinstance(param, dict):
                    continue
                pname = param.get("name", "")
                where = param.get("in", "query")
                if not pname:
                    continue
                param_id = f"param:{node_id}:{where}:{pname}"
                graph.add_node(Node(
                    id=param_id, kind=NodeKind.PARAM, label=f"{pname} ({where})",
                    status=NodeStatus.MAPPED,
                    properties={"name": pname, "in": where,
                                "required": bool(param.get("required"))},
                ))
                graph.connect(node_id, param_id, EdgeKind.ACCEPTS, label=where)

            # Body params (v3 requestBody)
            body = (op or {}).get("requestBody", {})
            props = (
                body.get("content", {}).get("application/json", {})
                .get("schema", {}).get("properties", {})
            )
            for pname in props:
                param_id = f"param:{node_id}:body:{pname}"
                graph.add_node(Node(
                    id=param_id, kind=NodeKind.PARAM, label=f"{pname} (body)",
                    status=NodeStatus.MAPPED,
                    properties={"name": pname, "in": "body"},
                ))
                graph.connect(node_id, param_id, EdgeKind.ACCEPTS, label="body")

            # Auth signal
            if (op or {}).get("security") or spec.get("security"):
                role_id = f"role:{host_node_id}:authenticated"
                graph.add_node(Node(id=role_id, kind=NodeKind.ROLE, label="authenticated",
                                    status=NodeStatus.MAPPED))
                graph.connect(node_id, role_id, EdgeKind.REQUIRES, label="auth")
    return added
