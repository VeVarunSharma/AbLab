"""Deterministic success-signal detectors per vulnerability class.

The LLM crafts and adapts payloads; Python executes them and judges the
response. Findings therefore rest on reproducible evidence, not model opinion.
"""

from __future__ import annotations

import re

from ablab.evidence import VulnClass
from ablab.tools.http import CapturedExchange

_SQL_ERRORS = [
    r"sql syntax.*mysql", r"unclosed quotation mark", r"quoted string not properly terminated",
    r"pg::syntaxerror", r"syntax error.*postgresql", r"ora-\d{5}", r"sqlite3?\.",
    r"sqlstate", r"odbc.*driver", r"jdbc", r"nosql.*injection", r"\$where",
    r"mongodb.*error", r"cast.*failed",
]

_XSS_REFLECT_RE = re.compile(r"<script>alert\(1\)</script>|alert\(1\)", re.IGNORECASE)

_INTERNAL_MARKERS = [
    "mailhog", "smtp", "127.0.0.1", "localhost", "internal", "private",
    "<title>mailhog", "imap", "api/v2/messages",
]

_SENSITIVE_MARKERS = [
    "ref: refs/heads", "-----begin", "password", "secret", "apikey", "api_key",
    "access_token", "private key", "jdbc:", "mongodb://", "postgres://",
]


def _body(exchange: CapturedExchange) -> str:
    return exchange.response_body or ""


def detect(
    vuln_class: VulnClass, exchange: CapturedExchange, baseline_status: int | None = None
) -> str | None:
    """Return a short signal description if the exchange demonstrates the vuln, else None."""
    body = _body(exchange)
    lower = body.lower()

    if vuln_class == VulnClass.SQLI:
        for pattern in _SQL_ERRORS:
            if re.search(pattern, lower):
                return f"database error string matched /{pattern}/"
        if baseline_status and baseline_status >= 400 and exchange.status == 200 and len(body) > 200:
            return "payload flipped error response to data-bearing 200"

    elif vuln_class == VulnClass.XSS:
        if _XSS_REFLECT_RE.search(body) and "&lt;script&gt;" not in lower:
            return "payload reflected unescaped in response body"

    elif vuln_class == VulnClass.IDOR:
        if exchange.status == 200 and any(
            k in lower for k in ("user", "email", "vehicle", "order")
        ):
            return "object data returned for a resource owned by another identity"

    elif vuln_class == VulnClass.AUTH_BYPASS:
        # Only a bypass if the endpoint actually refuses unauthenticated
        # requests; a 200 baseline means the resource is public (no auth to
        # bypass), so without a 401/403 baseline there is no signal.
        if baseline_status in (401, 403) and exchange.status == 200 and (
            "token" in lower or "user" in lower or "profile" in lower
        ):
            return (f"endpoint refuses unauthenticated requests (baseline HTTP {baseline_status}) "
                    "but returned data with a forged/none-alg token")

    elif vuln_class == VulnClass.SSRF:
        if any(marker in lower for marker in _INTERNAL_MARKERS) and exchange.status == 200:
            return "response contains internal-service markers fetched via URL parameter"

    elif vuln_class == VulnClass.MISCONFIG:
        if exchange.status == 200 and any(marker in lower for marker in _SENSITIVE_MARKERS):
            return "sensitive content (config/keys/vcs metadata) exposed"

    return None
