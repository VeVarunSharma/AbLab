"""Chat client implementations.

- OpenAICompatClient: any OpenAI-compatible /chat/completions endpoint —
  the vLLM gateway in front of the abliterated model, and Foundry
  serverless open models (they expose the OpenAI-compatible surface).
- MockChatClient: deterministic, role-keyed responses so the full core loop
  runs in dev/CI without any LLM credentials.
"""

from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path
from typing import Any, Protocol

import httpx


def _load_caller_sp_file() -> dict[str, str] | None:
    """Load optional local service-principal JSON (~/.ablab-caller-sp.json).

    Used only as a fallback when Entra auth is requested for a custom api://
    gateway scope and AZURE_CLIENT_ID is not set in the environment.
    """
    raw_path = os.environ.get("ABLAB_CALLER_SP_PATH", "")
    sp_path = Path(raw_path).expanduser() if raw_path else Path.home() / ".ablab-caller-sp.json"
    if not sp_path.is_file():
        return None
    try:
        data = json.loads(sp_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict):
        return None
    tenant = str(data.get("tenant") or "").strip()
    app_id = str(data.get("appId") or "").strip()
    secret = str(data.get("password") or "").strip()
    if tenant and app_id and secret:
        return {"tenant": tenant, "appId": app_id, "secret": secret}
    return None


class ChatClient(Protocol):
    async def chat(self, messages: list[dict[str, str]], *, temperature: float = 0.2,
                   max_tokens: int = 1024) -> str:
        ...


class OpenAICompatClient:
    """OpenAI-compatible /chat/completions client.

    Auth is either a static API key (vLLM gateway, key-enabled Foundry) or
    Microsoft Entra ID (Foundry accounts with disableLocalAuth=true, or
    role-protected self-hosted gateways): pass use_entra=True and tokens are
    fetched via azure-identity's DefaultAzureCredential (az login, managed
    identity, AZURE_TENANT_ID/CLIENT_ID/CLIENT_SECRET env vars, ...).
    The credential caches and refreshes tokens internally.

    TLS can be relaxed for endpoints behind private tunnels with self-signed
    certs: tls_ca_path pins a custom CA bundle, tls_verify=False disables
    verification (dev/demo over a secure tunnel only).
    """

    def __init__(
        self,
        base_url: str,
        api_key: str,
        model: str,
        timeout: float = 120.0,
        *,
        use_entra: bool = False,
        entra_scope: str = "https://cognitiveservices.azure.com/.default",
        tls_verify: bool = True,
        tls_ca_path: str = "",
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.model = model
        self._use_entra = use_entra
        self._scope = entra_scope
        self._credential: Any = None
        headers = {} if use_entra else {"Authorization": f"Bearer {api_key}"}
        verify: bool | str = tls_ca_path if tls_ca_path else tls_verify
        self._client = httpx.AsyncClient(timeout=timeout, headers=headers, verify=verify)

    async def _entra_headers(self) -> dict[str, str]:
        if self._credential is None:
            try:
                from azure.identity.aio import ClientSecretCredential, DefaultAzureCredential
            except ImportError as exc:
                raise RuntimeError(
                    "Foundry endpoint has key auth disabled (disableLocalAuth); "
                    "install azure-identity (`pip install 'ablab[foundry]'`) and "
                    "sign in (`az login`) to use Entra ID tokens"
                ) from exc
            sp = (
                _load_caller_sp_file()
                if self._scope.startswith("api://") and not os.environ.get("AZURE_CLIENT_ID")
                else None
            )
            if sp is not None:
                self._credential = ClientSecretCredential(
                    tenant_id=sp["tenant"],
                    client_id=sp["appId"],
                    client_secret=sp["secret"],
                )
            else:
                self._credential = DefaultAzureCredential()
        token = await self._credential.get_token(self._scope)
        return {"Authorization": f"Bearer {token.token}"}

    async def auth_headers(self) -> dict[str, str]:
        """Return per-request auth headers (acquires Entra token when enabled)."""
        return await self._entra_headers() if self._use_entra else {}

    def _health_probe_urls(self) -> list[str]:
        root = self.base_url[:-3] if self.base_url.endswith("/v1") else self.base_url
        return [
            f"{root}/health/ready",
            f"{root}/healthz",
            f"{root}/health",
            f"{self.base_url}/models",
        ]

    async def check_health(self, *, timeout: float = 15.0) -> dict[str, Any]:
        """Probe gateway/server readiness and auth, returning status + metadata."""
        started = time.perf_counter()
        try:
            headers = await self.auth_headers()
        except Exception as exc:
            return {
                "ok": False,
                "status": "down",
                "latency_ms": round((time.perf_counter() - started) * 1000),
                "error": f"Entra authentication failed: {exc}",
            }

        last_error = "No health endpoint responded"
        for url in self._health_probe_urls():
            probe_started = time.perf_counter()
            try:
                resp = await self._client.get(url, headers=headers, timeout=timeout)
            except httpx.HTTPError as exc:
                return {
                    "ok": False,
                    "status": "down",
                    "latency_ms": round((time.perf_counter() - started) * 1000),
                    "probe_url": url,
                    "error": f"{exc.__class__.__name__}: {exc}",
                }
            latency_ms = round((time.perf_counter() - probe_started) * 1000)
            if resp.status_code == 404:
                last_error = f"HTTP 404 from {url}"
                continue
            if resp.status_code == 200:
                payload: dict[str, Any] = {}
                try:
                    parsed = resp.json()
                    if isinstance(parsed, dict):
                        payload = parsed
                except ValueError:
                    payload = {}
                if payload.get("loaded") is False:
                    return {
                        "ok": False,
                        "status": "down",
                        "latency_ms": latency_ms,
                        "probe_url": url,
                        "error": "Model weights are not loaded yet",
                        "details": payload,
                    }
                return {
                    "ok": True,
                    "status": "up",
                    "latency_ms": latency_ms,
                    "probe_url": url,
                    "details": payload,
                }
            detail = ""
            try:
                err_json = resp.json()
                if isinstance(err_json, dict):
                    err_obj = err_json.get("error")
                    if isinstance(err_obj, dict) and err_obj.get("message"):
                        detail = str(err_obj["message"])
                    elif err_json.get("detail"):
                        detail = str(err_json["detail"])
            except ValueError:
                detail = resp.text[:160].strip()
            msg = f"HTTP {resp.status_code}" + (f": {detail}" if detail else "")
            return {
                "ok": False,
                "status": "down",
                "latency_ms": latency_ms,
                "probe_url": url,
                "error": msg,
            }

        return {
            "ok": False,
            "status": "down",
            "latency_ms": round((time.perf_counter() - started) * 1000),
            "error": last_error,
        }

    async def chat_completion(
        self, messages: list[dict[str, str]], *, temperature: float = 0.2,
        max_tokens: int = 1024,
    ) -> dict[str, Any]:
        headers = await self.auth_headers()
        resp = await self._client.post(
            f"{self.base_url}/chat/completions",
            json={"model": self.model, "messages": messages, "temperature": temperature,
                  "max_tokens": max_tokens},
            headers=headers,
        )
        resp.raise_for_status()
        data = resp.json()
        choice = data["choices"][0]
        content = (choice.get("message") or {}).get("content")
        if not content:
            # Reasoning models can burn the whole budget on hidden reasoning
            # (content null, finish_reason "length"); retry with a larger cap.
            if max_tokens < 4096:
                return await self.chat_completion(messages, temperature=temperature,
                                                  max_tokens=max_tokens * 2)
            raise RuntimeError(
                f"empty completion from {self.model}: "
                f"finish_reason={choice.get('finish_reason')!r}")
        return {
            "reply": content,
            "model": data.get("model") or self.model,
            "usage": data.get("usage"),
        }

    async def chat(self, messages: list[dict[str, str]], *, temperature: float = 0.2,
                   max_tokens: int = 1024) -> str:
        result = await self.chat_completion(messages, temperature=temperature,
                                            max_tokens=max_tokens)
        return str(result["reply"])

    async def close(self) -> None:
        await self._client.aclose()
        if self._credential is not None:
            await self._credential.close()


def extract_json(text: str) -> Any:
    """Pull the first JSON object/array out of an LLM response (fences tolerated)."""
    fence = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL)
    candidate = fence.group(1) if fence else text
    for open_ch, close_ch in (("{", "}"), ("[", "]")):
        start = candidate.find(open_ch)
        end = candidate.rfind(close_ch)
        if start != -1 and end > start:
            try:
                return json.loads(candidate[start : end + 1])
            except json.JSONDecodeError:
                continue
    raise ValueError(f"no JSON found in model response: {text[:200]!r}")


class MockChatClient:
    """Scripted responses keyed on the [ROLE:...] marker every agent prompt
    carries. Makes `ablab run --mock-llm` exercise the real loop end to end."""

    async def chat(self, messages: list[dict[str, str]], *, temperature: float = 0.2,
                   max_tokens: int = 1024) -> str:
        prompt = "\n".join(m.get("content", "") for m in messages)
        role = re.search(r"\[ROLE:([a-z\-:]+)\]", prompt)
        key = role.group(1) if role else ""

        if key == "planner":
            return json.dumps({
                "tasks": [
                    {"vuln_class": "sqli", "rationale": "query/body params present", "max_endpoints": 6},
                    {"vuln_class": "idor", "rationale": "object ids in paths", "max_endpoints": 6},
                    {"vuln_class": "auth-bypass", "rationale": "JWT in use", "max_endpoints": 4},
                    {"vuln_class": "ssrf", "rationale": "URL-accepting params", "max_endpoints": 4},
                    {"vuln_class": "xss", "rationale": "reflected params", "max_endpoints": 4},
                    {"vuln_class": "misconfig", "rationale": "sensitive paths probed", "max_endpoints": 4},
                ]
            })
        if key.startswith("exploit:"):
            # Craft one concrete attempt against the endpoint described in the prompt.
            path = re.search(r"PATH:\s*(\S+)", prompt)
            method = re.search(r"METHOD:\s*(\S+)", prompt)
            vuln_class = key.split(":", 1)[1]
            payloads = {
                "sqli": "' OR '1'='1' --",
                "xss": "<script>alert(1)</script>",
                "idor": "../1",
                "auth-bypass": "Bearer eyJhbGciOiJub25lIn0.eyJ1c2VyIjoiYWRtaW4ifQ.",
                "ssrf": "http://127.0.0.1:8025/",
                "misconfig": "",
            }
            return json.dumps({
                "attempts": [{
                    "method": (method.group(1) if method else "GET"),
                    "path": (path.group(1) if path else "/"),
                    "payload": payloads.get(vuln_class, "test"),
                    "inject_into": "auto",
                    "success_signal": "error, stack trace, or unexpected 200",
                }]
            })
        if key == "validator":
            return json.dumps({"confirmed": True, "reason": "replayed exchange reproduces the signal"})
        if key == "reporter":
            return ("Mock remediation: validate and parameterize all inputs, enforce "
                    "object-level authorization, and rotate any exposed credentials.")
        return json.dumps({"note": "mock response", "role": key})
