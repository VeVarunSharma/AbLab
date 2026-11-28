"""Findings persistence: JSONL per run (append-only, stream-friendly)."""

from __future__ import annotations

import json
from pathlib import Path

from ablab.evidence.models import Finding


class FindingStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._findings: list[Finding] = []

    def add(self, finding: Finding) -> Finding:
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
                    store._findings.append(Finding(**json.loads(line)))
        return store
