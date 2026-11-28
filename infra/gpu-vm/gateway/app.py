"""AbLab GPU gateway.

Thin FastAPI front-end for the local vLLM server on an AbLab GPU VM. Adds the
controls the raw vLLM OpenAI-compatible server does not have:

* Bearer-token auth via the ``ABLAB_GW_TOKEN`` env var (fail-closed when unset).
* Per-caller-IP token-bucket rate limiting.
* JSONL audit log: timestamp, caller IP, model, token counts, status, latency.
  Full prompt bodies are logged only when ``ABLAB_GW_LOG_PROMPTS=1``.
* Kill switch: ``ABLAB_GW_DISABLED=1`` makes every ``/v1/*`` call return 503.
* ``/healthz`` reports vLLM readiness for smoke tests and LB probes.

Runs either as plain uvicorn (systemd ``ablab-gateway.service``) or in Docker
(see Dockerfile). Binds to loopback only; Caddy terminates TLS on :443.

Environment variables:
    ABLAB_GW_TOKEN              Required. Bearer token clients must present.
    ABLAB_GW_UPSTREAM           vLLM base URL. Default http://127.0.0.1:8000.
    ABLAB_GW_DISABLED           "1" -> all /v1/* calls return 503 (kill switch).
    ABLAB_GW_LOG_PROMPTS        "1" -> include full prompt bodies in audit log.
    ABLAB_GW_AUDIT_LOG          Audit JSONL path. Default /var/log/ablab/audit.jsonl.
    ABLAB_GW_RATE_LIMIT_RPS     Token-bucket refill rate per caller IP. Default 2.
    ABLAB_GW_RATE_LIMIT_BURST   Token-bucket capacity per caller IP. Default 10.
    ABLAB_GW_HOST / ABLAB_GW_PORT  Bind address for `python app.py`. Default 127.0.0.1:8100.
"""

from __future__ import annotations

import hmac
import json
import logging
import os
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, AsyncIterator

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

logger = logging.getLogger("ablab.gateway")

LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost"}
# Headers we deliberately do NOT forward upstream (hop-by-hop or local secrets).
DROP_REQUEST_HEADERS = {"host", "connection", "content-length", "authorization"}
FORWARD_RESPONSE_HEADERS = {"content-type"}


# ---------------------------------------------------------------------------
# Configuration. Read per-request where a hot toggle is useful (kill switch,
# prompt logging); everything else is cheap enough to read on demand too.
# ---------------------------------------------------------------------------

def _upstream_base() -> str:
    return os.environ.get("ABLAB_GW_UPSTREAM", "http://127.0.0.1:8000").rstrip("/")


def _token() -> str:
    return os.environ.get("ABLAB_GW_TOKEN", "")


def _disabled() -> bool:
    return os.environ.get("ABLAB_GW_DISABLED", "0") == "1"


def _log_prompts() -> bool:
    return os.environ.get("ABLAB_GW_LOG_PROMPTS", "0") == "1"


def _audit_path() -> Path:
    return Path(os.environ.get("ABLAB_GW_AUDIT_LOG", "/var/log/ablab/audit.jsonl"))


def _rate_limits() -> tuple[float, float]:
    rps = float(os.environ.get("ABLAB_GW_RATE_LIMIT_RPS", "2"))
    burst = float(os.environ.get("ABLAB_GW_RATE_LIMIT_BURST", "10"))
    return rps, burst


# ---------------------------------------------------------------------------
# Per-IP token-bucket rate limiter
# ---------------------------------------------------------------------------

class TokenBucketLimiter:
    """Simple in-process token bucket keyed by caller IP.

    Good enough for a single-gateway VM; state resets on restart, which is
    acceptable for a rate limiter (not a quota system).
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._buckets: dict[str, tuple[float, float]] = {}  # ip -> (tokens, last_refill)

    def allow(self, key: str) -> bool:
        rps, burst = _rate_limits()
        now = time.monotonic()
        with self._lock:
            tokens, last = self._buckets.get(key, (burst, now))
            tokens = min(burst, tokens + (now - last) * rps)
            if tokens >= 1.0:
                self._buckets[key] = (tokens - 1.0, now)
                return True
            self._buckets[key] = (tokens, now)
            return False


_limiter = TokenBucketLimiter()


# ---------------------------------------------------------------------------
# Audit log (JSONL, append-only). Never let an audit failure break a request.
# ---------------------------------------------------------------------------

_audit_lock = threading.Lock()


def _audit(
    *,
    request_id: str,
    request: Request,
    model: str | None,
    status: int,
    started: float,
    usage: dict[str, Any] | None = None,
    note: str | None = None,
    prompt_body: str | None = None,
) -> None:
    entry: dict[str, Any] = {
        "ts": datetime.now(timezone.utc).isoformat(),
        "request_id": request_id,
        "caller_ip": _client_ip(request),
        "method": request.method,
        "path": request.url.path,
        "model": model,
        "status": status,
        "latency_ms": round((time.perf_counter() - started) * 1000, 2),
        "prompt_tokens": usage.get("prompt_tokens") if usage else None,
        "completion_tokens": usage.get("completion_tokens") if usage else None,
        "total_tokens": usage.get("total_tokens") if usage else None,
    }
    if note:
        entry["note"] = note
    if prompt_body is not None and _log_prompts():
        entry["prompt"] = prompt_body
    try:
        path = _audit_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        line = json.dumps(entry, separators=(",", ":"))
        with _audit_lock, path.open("a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    except OSError:
        logger.exception("failed to write audit log entry")


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _client_ip(request: Request) -> str:
    """Real caller IP. Trust X-Forwarded-For only when the peer is loopback
    (i.e. Caddy on the same host), never from the open internet."""
    peer = request.client.host if request.client else "unknown"
    if peer in LOOPBACK_HOSTS:
        fwd = request.headers.get("x-forwarded-for")
        if fwd:
            return fwd.split(",")[0].strip()
    return peer


def _error(status: int, message: str) -> JSONResponse:
    # OpenAI-style error envelope so MAF's OpenAIChatClient parses failures sanely.
    return JSONResponse(
        status_code=status,
        content={"error": {"message": message, "type": "ablab_gateway_error", "code": status}},
    )


def _config_error() -> JSONResponse | None:
    if not _token():
        # Fail closed: an unconfigured gateway must never proxy anonymously.
        return _error(503, "Gateway misconfigured: ABLAB_GW_TOKEN is not set.")
    return None


def _check_bearer(request: Request) -> JSONResponse | None:
    header = request.headers.get("authorization", "")
    if not header.startswith("Bearer "):
        return _error(401, "Missing bearer token.")
    if not hmac.compare_digest(header[7:], _token()):
        return _error(401, "Invalid bearer token.")
    return None


def _sniff_usage(chunk: bytes, usage: dict[str, Any] | None) -> dict[str, Any] | None:
    """Best-effort capture of the `usage` object vLLM appends to the final SSE
    chunk when the client sets stream_options.include_usage=true."""
    if b'"usage"' not in chunk:
        return usage
    for line in chunk.splitlines():
        line = line.strip()
        if not line.startswith(b"data:"):
            continue
        data = line[5:].strip()
        if not data or data == b"[DONE]":
            continue
        try:
            parsed = json.loads(data)
        except ValueError:
            continue
        if isinstance(parsed, dict) and parsed.get("usage"):
            usage = parsed["usage"]
    return usage


# ---------------------------------------------------------------------------
# App
# ---------------------------------------------------------------------------

app = FastAPI(title="AbLab GPU Gateway", version="1.0.0")


@app.get("/")
async def root() -> dict[str, str]:
    return {"service": "ablab-gpu-gateway", "status": "ok"}


@app.get("/healthz")
async def healthz() -> JSONResponse:
    """Readiness probe: 200 only when vLLM answers /health and the kill switch
    is off. Unauthenticated by design (LB probes); leaks nothing sensitive."""
    upstream = _upstream_base()
    body: dict[str, Any] = {"gateway": "ok", "kill_switch": _disabled(), "upstream": upstream}
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(f"{upstream}/health")
        body["vllm_ready"] = resp.status_code == 200
        body["vllm_status"] = resp.status_code
    except httpx.HTTPError as exc:
        body["vllm_ready"] = False
        body["vllm_status"] = f"unreachable:{exc.__class__.__name__}"
    ready = bool(body["vllm_ready"]) and not body["kill_switch"]
    return JSONResponse(body, status_code=200 if ready else 503)


async def _proxy(request: Request) -> Response:
    request_id = uuid.uuid4().hex[:12]
    started = time.perf_counter()

    # 1. Kill switch first: cheapest possible 503, no upstream traffic.
    if _disabled():
        _audit(request_id=request_id, request=request, model=None, status=503,
               started=started, note="kill_switch")
        return _error(503, "AbLab gateway is disabled (ABLAB_GW_DISABLED=1).")

    # 2. Configuration / auth.
    if err := _config_error():
        _audit(request_id=request_id, request=request, model=None, status=503,
               started=started, note="misconfigured_no_token")
        return err
    if err := _check_bearer(request):
        _audit(request_id=request_id, request=request, model=None, status=401,
               started=started, note="auth_failed")
        return err

    # 3. Rate limit per caller IP.
    if not _limiter.allow(_client_ip(request)):
        _audit(request_id=request_id, request=request, model=None, status=429,
               started=started, note="rate_limited")
        return _error(429, "Rate limit exceeded.")

    raw_body = await request.body()
    model: str | None = None
    wants_stream = False
    prompt_body: str | None = None
    try:
        payload = json.loads(raw_body) if raw_body else {}
        if isinstance(payload, dict):
            model = payload.get("model")
            wants_stream = bool(payload.get("stream"))
    except ValueError:
        payload = {}
    if raw_body:
        prompt_body = raw_body.decode("utf-8", errors="replace")

    upstream = httpx.AsyncClient(
        base_url=_upstream_base(),
        timeout=httpx.Timeout(600.0, connect=10.0),
    )
    fwd_headers = {
        k: v for k, v in request.headers.items()
        if k.lower() not in DROP_REQUEST_HEADERS
    }
    upstream_req = upstream.build_request(
        request.method,
        request.url.path,
        params=request.query_params,
        content=raw_body,
        headers=fwd_headers,
    )
    try:
        upstream_resp = await upstream.send(upstream_req, stream=True)
    except httpx.HTTPError:
        await upstream.aclose()
        _audit(request_id=request_id, request=request, model=model, status=502,
               started=started, note="upstream_unreachable", prompt_body=prompt_body)
        return _error(502, "Upstream vLLM is unreachable.")

    resp_headers = {
        k: v for k, v in upstream_resp.headers.items()
        if k.lower() in FORWARD_RESPONSE_HEADERS
    }

    if wants_stream:
        return StreamingResponse(
            _stream_and_audit(upstream, upstream_resp, request_id=request_id,
                              request=request, model=model, started=started,
                              prompt_body=prompt_body),
            status_code=upstream_resp.status_code,
            headers=resp_headers,
        )

    # Buffered path: read the whole body so we can record token usage.
    body = await upstream_resp.aread()
    status = upstream_resp.status_code
    await upstream_resp.aclose()
    await upstream.aclose()
    usage = None
    try:
        usage = json.loads(body).get("usage")
    except (ValueError, AttributeError):
        pass
    _audit(request_id=request_id, request=request, model=model, status=status,
           started=started, usage=usage, prompt_body=prompt_body)
    return Response(content=body, status_code=status, headers=resp_headers)


async def _stream_and_audit(
    upstream: httpx.AsyncClient,
    upstream_resp: httpx.Response,
    *,
    request_id: str,
    request: Request,
    model: str | None,
    started: float,
    prompt_body: str | None,
) -> AsyncIterator[bytes]:
    usage: dict[str, Any] | None = None
    try:
        async for chunk in upstream_resp.aiter_raw():
            usage = _sniff_usage(chunk, usage)
            yield chunk
    finally:
        status = upstream_resp.status_code
        await upstream_resp.aclose()
        await upstream.aclose()
        _audit(request_id=request_id, request=request, model=model, status=status,
               started=started, usage=usage, prompt_body=prompt_body)


@app.post("/v1/chat/completions")
@app.post("/v1/completions")
@app.get("/v1/models")
async def proxy(request: Request) -> Response:
    return await _proxy(request)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app:app",
        host=os.environ.get("ABLAB_GW_HOST", "127.0.0.1"),
        port=int(os.environ.get("ABLAB_GW_PORT", "8100")),
    )
