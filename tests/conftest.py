"""Shared fixtures: a deliberately-vulnerable local HTTP app.

Exercises the whole core loop (recon -> plan -> swarm -> validate -> report)
without docker, Foundry credentials, or a GPU. Mirrors crAPI/Juice-Shop-style
weaknesses: SQLi error strings, unescaped reflection, IDOR, JWT auth-bypass,
SSRF-ish fetch, and an exposed /.env.
"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import pytest

INDEX_HTML = """<!doctype html><html><body>
<form action="/search" method="get"><input name="q"></form>
<form action="/fetch" method="get"><input name="url"></form>
<script>fetch("/api/users/1");</script>
<a href="/admin">admin</a>
</body></html>"""


class VulnHandler(BaseHTTPRequestHandler):
    def log_message(self, *args) -> None:  # keep test output quiet
        pass

    def _send(self, status: int, body: str, ctype: str = "text/html") -> None:
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/":
            self._send(200, INDEX_HTML)
        elif path == "/search":
            q = qs.get("q", [""])[0]
            if "'" in q:
                self._send(500, "You have an error in your SQL syntax; check the manual "
                                "that corresponds to your MySQL server version")
            else:
                self._send(200, f"<div>results for {q}</div>")  # unescaped reflection
        elif path.startswith("/api/users/"):
            uid = path.rsplit("/", 1)[-1]
            self._send(200, json.dumps({"user": {"id": uid, "email": f"user{uid}@example.com"}}),
                       "application/json")
        elif path == "/admin":
            if self.headers.get("Authorization"):
                self._send(200, json.dumps({"user": "admin", "profile": {"role": "root"}}),
                           "application/json")
            else:
                self._send(403, "<html>forbidden</html>")
        elif path == "/fetch":
            self._send(200, "<title>MailHog</title> api/v2/messages 127.0.0.1")
        elif path == "/.env":
            self._send(200, "DB_PASSWORD=hunter2\nAPI_KEY=t0psecret", "text/plain")
        else:
            self._send(404, "not found", "text/plain")

    def do_POST(self) -> None:
        self.do_GET()


@pytest.fixture()
def vuln_server():
    server = ThreadingHTTPServer(("127.0.0.1", 0), VulnHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()
    thread.join(timeout=5)
