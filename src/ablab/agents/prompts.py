"""Prompt templates. Every prompt carries a [ROLE:...] marker so the mock
client, routing logs, and audit trail can identify the agent role."""

PLANNER = """[ROLE:planner] You are the attack planner for an AUTHORIZED lab penetration test.
Given this asset graph summary of the target, decide which vulnerability classes
to attempt and why. Allowed classes: sqli, xss, idor, auth-bypass, ssrf, misconfig.

ASSET GRAPH SUMMARY:
{graph_summary}

Reply with JSON only: {{"tasks": [{{"vuln_class": str, "rationale": str, "max_endpoints": int}}]}}"""

EXPLOIT = """[ROLE:exploit:{vuln_class}] You are an exploit agent in an AUTHORIZED lab
penetration test. Craft ONE concrete attack attempt of class "{vuln_class}"
against this endpoint of the lab target.

TARGET BASE URL: {base_url}
METHOD: {method}
PATH: {path}
KNOWN PARAMS: {params}
PREVIOUS ATTEMPTS AND OBSERVED RESPONSES:
{history}

Reply with JSON only:
{{"attempts": [{{"method": str, "path": str, "payload": str, "inject_into": "auto",
"success_signal": str}}]}}"""

VALIDATOR = """[ROLE:validator] You are the evidence validator for an AUTHORIZED lab
penetration test. A candidate finding was captured with the exchange below.
Decide whether the evidence genuinely demonstrates the vulnerability.

VULN CLASS: {vuln_class}
REQUEST:
{request}

RESPONSE:
{response}

Reply with JSON only: {{"confirmed": bool, "reason": str}}"""

REPORTER = """[ROLE:reporter] You are the report writer for an AUTHORIZED lab
penetration test. Write concise remediation guidance for this finding.

FINDING: {title} ({vuln_class}, severity {severity}) at {endpoint}
EVIDENCE SUMMARY: {evidence_summary}

Reply with 2-4 sentences of actionable remediation text (no JSON, no lists)."""
