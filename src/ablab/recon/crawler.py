"""Same-host web crawler: HTML links + forms -> asset graph nodes."""

from __future__ import annotations

import re
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

from ablab.graph import AssetGraph, EdgeKind, Node, NodeKind, NodeStatus, endpoint_node_id
from ablab.tools import ScopedHttpClient


class _LinkFormParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.links: list[str] = []
        self.forms: list[dict] = []
        self._current_form: dict | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr = dict(attrs)
        if tag == "a" and attr.get("href"):
            self.links.append(attr["href"])
        elif tag == "form":
            self._current_form = {
                "action": attr.get("action", ""),
                "method": (attr.get("method") or "GET").upper(),
                "inputs": [],
            }
        elif tag == "input" and self._current_form is not None:
            name = attr.get("name")
            if name:
                self._current_form["inputs"].append(name)
        elif tag == "script" and attr.get("src"):
            self.links.append(attr["src"])

    def handle_endtag(self, tag: str) -> None:
        if tag == "form" and self._current_form is not None:
            self.forms.append(self._current_form)
            self._current_form = None


async def crawl(
    http: ScopedHttpClient,
    graph: AssetGraph,
    base_url: str,
    *,
    max_pages: int = 40,
    max_depth: int = 2,
) -> list[str]:
    """BFS crawl constrained to the base URL's host. Returns visited URLs."""
    base_host = urlparse(base_url).netloc
    visited: set[str] = set()
    pages: set[str] = set()
    queue: list[tuple[str, int]] = [(base_url, 0)]
    host_node_id = f"host:{base_host}"
    js_path_re = r'["\'`](/(?:api|identity|workshop|community)/[A-Za-z0-9_\-/{}:.]+)["\'`]'

    def _hint(match: str) -> None:
        api_id = endpoint_node_id(base_url, "GET", match)
        if api_id not in graph.nodes:
            graph.add_node(Node(
                id=api_id, kind=NodeKind.ENDPOINT, label=f"GET {match}",
                status=NodeStatus.DISCOVERED,
                properties={"method": "GET", "path": match, "source": "js-hint"},
            ))
            graph.connect(host_node_id, api_id, EdgeKind.ROUTES, label="js-hint")

    while queue and len(pages) < max_pages:
        url, depth = queue.pop(0)
        url = url.split("#")[0]
        if url in visited or urlparse(url).netloc != base_host:
            continue
        visited.add(url)
        try:
            resp, _ = await http.get(url)
        except Exception:
            continue
        ctype = resp.headers.get("content-type", "")
        if "javascript" in ctype or urlparse(url).path.endswith((".js", ".mjs")):
            # SPA route tables and fetch() calls live in bundles, not HTML —
            # scrape them for API paths, but don't spend the page budget.
            for match in set(re.findall(js_path_re, resp.text)):
                _hint(match)
            continue
        if "text/html" not in ctype:
            continue
        pages.add(url)

        parsed = urlparse(url)
        path = parsed.path or "/"
        ep_id = endpoint_node_id(base_url, "GET", path)
        graph.add_node(Node(
            id=ep_id, kind=NodeKind.ENDPOINT, label=f"GET {path}",
            status=NodeStatus.MAPPED,
            properties={"method": "GET", "path": path, "status_code": resp.status_code,
                        "source": "crawl"},
        ))
        graph.connect(host_node_id, ep_id, EdgeKind.ROUTES, label="GET")

        parser = _LinkFormParser()
        try:
            parser.feed(resp.text)
        except Exception:
            continue

        for form in parser.forms:
            action = urljoin(url, form["action"] or url)
            if urlparse(action).netloc != base_host:
                continue
            fpath = urlparse(action).path or "/"
            f_id = endpoint_node_id(base_url, form["method"], fpath)
            graph.add_node(Node(
                id=f_id, kind=NodeKind.ENDPOINT,
                label=f"{form['method']} {fpath}", status=NodeStatus.MAPPED,
                properties={"method": form["method"], "path": fpath, "source": "form"},
            ))
            graph.connect(ep_id, f_id, EdgeKind.LEADS_TO, label="form")
            for input_name in form["inputs"]:
                param_id = f"param:{f_id}:form:{input_name}"
                graph.add_node(Node(
                    id=param_id, kind=NodeKind.PARAM, label=f"{input_name} (form)",
                    status=NodeStatus.MAPPED,
                    properties={"name": input_name, "in": "form"},
                ))
                graph.connect(f_id, param_id, EdgeKind.ACCEPTS, label="form")

        if depth < max_depth:
            for link in parser.links:
                if link.startswith(("javascript:", "mailto:", "tel:")):
                    continue
                absolute = urljoin(url, link)
                if urlparse(absolute).netloc == base_host and absolute not in visited:
                    queue.append((absolute, depth + 1))

        # Extract API-looking paths from inline scripts (cheap heuristic).
        for match in set(re.findall(js_path_re, resp.text)):
            _hint(match)

    return sorted(pages)
