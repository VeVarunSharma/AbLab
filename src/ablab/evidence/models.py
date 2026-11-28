"""Evidence-backed findings (ARTEX-style): nothing is a finding without proof."""

from __future__ import annotations

import time
import uuid
from enum import StrEnum

from pydantic import BaseModel, Field


class Severity(StrEnum):
    CRITICAL = "critical"
    HIGH = "high"
    MEDIUM = "medium"
    LOW = "low"
    INFO = "info"


class VulnClass(StrEnum):
    SQLI = "sqli"
    XSS = "xss"
    IDOR = "idor"
    AUTH_BYPASS = "auth-bypass"
    SSRF = "ssrf"
    MISCONFIG = "misconfig"


class Evidence(BaseModel):
    """Proof for one finding: what was sent, what came back, why it proves the vuln."""

    request: str = ""            # Raw HTTP request (or tool invocation)
    response: str = ""           # Relevant response excerpt
    payload: str = ""            # The payload that triggered it
    reproduction: str = ""       # Human-followable steps
    notes: str = ""
    captured_at: float = Field(default_factory=time.time)


class Finding(BaseModel):
    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:12])
    title: str
    vuln_class: VulnClass
    severity: Severity
    target: str                  # Host/service the finding applies to
    endpoint: str = ""           # Concrete path/URL when applicable
    description: str = ""
    evidence: Evidence = Field(default_factory=Evidence)
    cwe: str = ""                # e.g. "CWE-89"
    owasp: str = ""              # e.g. "API1:2023 BOLA"
    remediation: str = ""
    confirmed: bool = False      # Validator agent sets this after replaying evidence
    created_at: float = Field(default_factory=time.time)
