"""Recon discovery tests: JS-bundle scraping and robots/sitemap mining.

Regression coverage for the gap seen against a real Next.js target: the API
surface lived only in external JS bundles and robots.txt disclosures, so the
link/form crawl produced a graph the swarm couldn't find the seeded BOLA in.
"""

from __future__ import annotations

import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from ablab.events import EventBus
from ablab.graph import AssetGraph, Node, NodeKind
from ablab.recon.crawler import crawl
from ablab.recon.engine import ReconEngine
from ablab.scope import ScopeGuard
from ablab.tools import ScopedHttpClient

INDEX_HTML = """<!doctype html><html><head><script src="/static/app.js"></script></head>
<body><a href="/about">about</a></body></html>"""

APP_JS = """
const orders = fetch("/api/orders/ord-5001");
const cart = fetch(`/api/cart`);
"""


class SPAHandler(BaseHTTPRequestHandler):
    def log_message(self, *args) -> None:
        pass

    def _send(self, status: int, body: str, ctype: str = "text/html") -> None:
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        path = self.path.split("?")[0]
        if path == "/" or path == "/about":
            self._send(200, INDEX_HTML)
        elif path == "/static/app.js":
            self._send(200, APP_JS, "application/javascript")
        elif path == "/robots.txt":
            self._send(200, "User-agent: *\nDisallow: /internal-dash\nDisallow: /gone\n",
                       "text/plain")
        elif path == "/sitemap.xml":
            port = self.server.server_port
            self._send(200, f'<?xml version="1.0"?><urlset>'
                            f'<url><loc>http://127.0.0.1:{port}/hidden-page</loc></url>'
                            f"</urlset>", "application/xml")
        elif path == "/internal-dash":
            self._send(401, "unauthorized", "text/plain")
        elif path == "/hidden-page":
            self._send(200, INDEX_HTML)
        else:
            self._send(404, "not found", "text/plain")


@pytest.fixture()
def spa_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), SPAHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()
    thread.join(timeout=5)


def _paths(graph: AssetGraph) -> dict[str, dict]:
    return {n.properties["path"]: n.properties
            for n in graph.endpoints() if "path" in n.properties}


@pytest.mark.asyncio
async def test_crawler_scrapes_external_js_bundles(spa_server: str) -> None:
    graph = AssetGraph()
    host = f"127.0.0.1:{spa_server.rsplit(':', 1)[-1]}"
    graph.add_node(Node(id=f"host:{host}", kind=NodeKind.HOST, label=host))
    async with ScopedHttpClient(ScopeGuard.for_targets([spa_server])) as http:
        pages = await crawl(http, graph, spa_server)

    paths = _paths(graph)
    assert "/api/orders/ord-5001" in paths        # from the external bundle
    assert paths["/api/orders/ord-5001"]["source"] == "js-hint"
    assert "/api/cart" in paths                   # template literal, backtick quoted
    assert "/about" in paths                      # normal link crawl still works
    assert pages and not any(p.endswith(".js") for p in pages)  # bundles aren't pages


@pytest.mark.asyncio
async def test_engine_mines_robots_and_sitemap(spa_server: str) -> None:
    async with ScopedHttpClient(ScopeGuard.for_targets([spa_server])) as http:
        graph = await ReconEngine(http, EventBus()).run(spa_server)

    paths = _paths(graph)
    assert paths["/internal-dash"]["status_code"] == 401        # robots Disallow, kept
    assert paths["/internal-dash"]["source"] == "robots/sitemap"
    assert paths["/hidden-page"]["status_code"] == 200          # sitemap <loc>
    assert "/gone" not in paths                                 # Disallow but 404: dropped
