"""Cheap tech fingerprinting from headers and HTML."""

from __future__ import annotations

import re

HEADER_HINTS = {
    "server": "server",
    "x-powered-by": "framework",
    "x-aspnet-version": "aspnet",
    "x-generator": "generator",
}

_HTML_HINTS: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"wp-content|wordpress", re.IGNORECASE), "wordpress"),
    (re.compile(r"react", re.IGNORECASE), "react"),
    (re.compile(r"ng-version|angular", re.IGNORECASE), "angular"),
    (re.compile(r"__NEXT_DATA__", re.IGNORECASE), "nextjs"),
    (re.compile(r"vue", re.IGNORECASE), "vue"),
    (re.compile(r"spring", re.IGNORECASE), "spring"),
    (re.compile(r"laravel", re.IGNORECASE), "laravel"),
    (re.compile(r"express", re.IGNORECASE), "express"),
]


def fingerprint(headers: dict, body: str = "") -> list[str]:
    tech: set[str] = set()
    lower_headers = {k.lower(): v for k, v in headers.items()}
    for header, label in HEADER_HINTS.items():
        if header in lower_headers:
            value = lower_headers[header].strip()
            tech.add(f"{label}:{value}" if value else label)
    for pattern, label in _HTML_HINTS:
        if pattern.search(body):
            tech.add(label)
    return sorted(tech)
