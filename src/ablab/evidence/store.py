"""Findings persistence: JSONL per run (append-only, stream-friendly)."""

from __future__ import annotations

import json
from pathlib import Path
from urllib.parse import urlparse

from ablab.evidence.models import Finding


def dedupe_key(finding: Finding) -> tuple[str, str, str]:
    """(class, method, path) — the same weakness found by recon and again by
    the swarm is one finding, not two. Query strings and host are dropped so
    e.g. `GET http://host:8888/.env` and `GET /.env?id=...` collapse."""
    endpoint = finding.endpoint
    method, _, path = endpoint.partition(" ")
    if path.startswith("http"):
        path = urlparse(path).path
    else:
        path = path.split("?", 1)[0]
    return (finding.vuln_class.value, method.upper(), path)


class FindingStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._findings: list[Finding] = []
        self._keys: set[tuple[str, str, str]] = set()

    def add(self, finding: Finding) -> Finding | None:
        """Store a finding; returns None (and skips) if it is a duplicate of
        one already stored (same class + method + normalized path)."""
        key = dedupe_key(finding)
        if key in self._keys:
            return None
        self._keys.add(key)
        self._findings.append(finding)
        with self.path.open("a", encoding="utf-8") as fh:
            fh.write(finding.model_dump_json() + "\n")
        return finding

    def all(self) -> list[Finding]:
        return list(self._findings)

    def confirmed(self) -> list[Finding]:
        return [f for f in self._findings if f.confirmed]

    @classmethod
    def load(cls, path: Path) -> FindingStore:
        store = cls(path)
        if path.exists():
            for line in path.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    finding = Finding(**json.loads(line))
                    key = dedupe_key(finding)
                    if key not in store._keys:
                        store._keys.add(key)
                        store._findings.append(finding)
        return store
