"""Gateway tests. Upstream vLLM is mocked with respx - no GPU or model needed.

Run:  pip install -r requirements.txt pytest respx
      python -m pytest test_gateway.py
"""

import asyncio
import json
import os
import sys
from pathlib import Path

import httpx
import pytest
import respx

sys.path.insert(0, str(Path(__file__).resolve().parent))

import app as gw  # noqa: E402

UPSTREAM = "http://127.0.0.1:8000"
TOKEN = "test-secret"
AUTH = {"Authorization": f"Bearer {TOKEN}"}

CHAT_BODY = {
    "model": "huihui-ai/Huihui-Qwen3.8-27B-abliterated",
    "messages": [{"role": "user", "content": "hello"}],
}

FAKE_COMPLETION = {
    "id": "chatcmpl-123",
    "object": "chat.completion",
    "created": 1,
    "model": CHAT_BODY["model"],
    "choices": [
        {"index": 0, "message": {"role": "assistant", "content": "hi"}, "finish_reason": "stop"}
    ],
    "usage": {"prompt_tokens": 11, "completion_tokens": 2, "total_tokens": 13},
}

SSE_BODY = (
    b'data: {"id":"x","object":"chat.completion.chunk","choices":[{"delta":{"content":"pw"}}]}\n\n'
    b'data: {"id":"x","object":"chat.completion.chunk","choices":[],'
    b'"usage":{"prompt_tokens":5,"completion_tokens":1,"total_tokens":6}}\n\n'
    b"data: [DONE]\n\n"
)


def run(coro):
    return asyncio.run(coro)


async def call(method: str, path: str, **kwargs) -> httpx.Response:
    transport = httpx.ASGITransport(app=gw.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.request(method, path, **kwargs)


@pytest.fixture(autouse=True)
def env(monkeypatch, tmp_path):
    monkeypatch.setenv("ABLAB_GW_TOKEN", TOKEN)
    monkeypatch.setenv("ABLAB_GW_UPSTREAM", UPSTREAM)
    monkeypatch.setenv("ABLAB_GW_DISABLED", "0")
    monkeypatch.setenv("ABLAB_GW_LOG_PROMPTS", "0")
    monkeypatch.setenv("ABLAB_GW_AUDIT_LOG", str(tmp_path / "audit.jsonl"))
    monkeypatch.setenv("ABLAB_GW_RATE_LIMIT_RPS", "1000")
    monkeypatch.setenv("ABLAB_GW_RATE_LIMIT_BURST", "1000")
    gw._limiter._buckets.clear()
    return tmp_path


def audit_entries(tmp_path: Path) -> list[dict]:
    path = Path(os.environ["ABLAB_GW_AUDIT_LOG"])
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text().splitlines()]


# --- auth ---------------------------------------------------------------------

def test_auth_required(env):
    with respx.mock(base_url=UPSTREAM, assert_all_called=False) as router:
        route = router.post("/v1/chat/completions").mock(
            return_value=httpx.Response(200, json=FAKE_COMPLETION)
        )
        resp = run(call("POST", "/v1/chat/completions", json=CHAT_BODY))
        assert resp.status_code == 401

        resp = run(call("POST", "/v1/chat/completions", json=CHAT_BODY,
                        headers={"Authorization": "Bearer wrong"}))
        assert resp.status_code == 401
        assert route.call_count == 0  # nothing reached upstream


def test_missing_gateway_token_fails_closed(env, monkeypatch):
    monkeypatch.delenv("ABLAB_GW_TOKEN")
    resp = run(call("POST", "/v1/chat/completions", json=CHAT_BODY, headers=AUTH))
    assert resp.status_code == 503


# --- proxy passthrough --------------------------------------------------------

def test_proxy_passthrough_and_audit(env):
    with respx.mock(base_url=UPSTREAM, assert_all_called=False) as router:
        route = router.post("/v1/chat/completions").mock(
            return_value=httpx.Response(200, json=FAKE_COMPLETION)
        )
        resp = run(call("POST", "/v1/chat/completions", json=CHAT_BODY, headers=AUTH))

    assert resp.status_code == 200
    assert resp.json() == FAKE_COMPLETION
    # The exact client body was forwarded upstream.
    upstream_body = json.loads(route.calls[0].request.content)
    assert upstream_body == CHAT_BODY
    # Bearer token must NOT leak upstream.
    assert "authorization" not in {
        k.lower() for k in route.calls[0].request.headers.keys()
    }

    entries = audit_entries(env)
    assert len(entries) == 1
    entry = entries[0]
    assert entry["status"] == 200
    assert entry["model"] == CHAT_BODY["model"]
    assert entry["prompt_tokens"] == 11
    assert entry["completion_tokens"] == 2
    assert entry["total_tokens"] == 13
    assert entry["caller_ip"]
    assert "prompt" not in entry  # redacted by default


def test_streaming_passthrough(env):
    with respx.mock(base_url=UPSTREAM, assert_all_called=False) as router:
        router.post("/v1/chat/completions").mock(
            return_value=httpx.Response(
                200, headers={"content-type": "text/event-stream"}, content=SSE_BODY
            )
        )
        resp = run(call("POST", "/v1/chat/completions",
                        json={**CHAT_BODY, "stream": True}, headers=AUTH))

    assert resp.status_code == 200
    assert resp.content == SSE_BODY
    entry = audit_entries(env)[0]
    assert entry["total_tokens"] == 6  # sniffed from the final SSE usage chunk


def test_models_endpoint_proxied(env):
    with respx.mock(base_url=UPSTREAM, assert_all_called=False) as router:
        router.get("/v1/models").mock(
            return_value=httpx.Response(200, json={"object": "list", "data": []})
        )
        resp = run(call("GET", "/v1/models", headers=AUTH))
    assert resp.status_code == 200
    assert resp.json()["object"] == "list"


# --- kill switch ---------------------------------------------------------------

def test_kill_switch_returns_503(env, monkeypatch):
    monkeypatch.setenv("ABLAB_GW_DISABLED", "1")
    with respx.mock(base_url=UPSTREAM, assert_all_called=False) as router:
        route = router.post("/v1/chat/completions").mock(
            return_value=httpx.Response(200, json=FAKE_COMPLETION)
        )
        resp = run(call("POST", "/v1/chat/completions", json=CHAT_BODY, headers=AUTH))
        assert resp.status_code == 503
        assert "disabled" in resp.json()["error"]["message"]
        assert route.call_count == 0


# --- rate limiting ---------------------------------------------------------------

def test_rate_limit_per_ip(env, monkeypatch):
    monkeypatch.setenv("ABLAB_GW_RATE_LIMIT_RPS", "0")
    monkeypatch.setenv("ABLAB_GW_RATE_LIMIT_BURST", "2")
    with respx.mock(base_url=UPSTREAM, assert_all_called=False) as router:
        route = router.post("/v1/chat/completions").mock(
            return_value=httpx.Response(200, json=FAKE_COMPLETION)
        )
        statuses = [
            run(call("POST", "/v1/chat/completions", json=CHAT_BODY, headers=AUTH)).status_code
            for _ in range(3)
        ]
    assert statuses == [200, 200, 429]
    assert route.call_count == 2


# --- health ----------------------------------------------------------------------

def test_healthz_reports_vllm_readiness(env):
    with respx.mock(base_url=UPSTREAM, assert_all_called=False) as router:
        router.get("/health").mock(return_value=httpx.Response(200))
        resp = run(call("GET", "/healthz"))
        assert resp.status_code == 200
        assert resp.json()["vllm_ready"] is True

    with respx.mock(base_url=UPSTREAM, assert_all_called=False) as router:
        router.get("/health").mock(side_effect=httpx.ConnectError("refused"))
        resp = run(call("GET", "/healthz"))
        assert resp.status_code == 503
        assert resp.json()["vllm_ready"] is False


# --- audit prompt opt-in -----------------------------------------------------------

def test_prompt_logging_opt_in(env, monkeypatch):
    monkeypatch.setenv("ABLAB_GW_LOG_PROMPTS", "1")
    with respx.mock(base_url=UPSTREAM, assert_all_called=False) as router:
        router.post("/v1/chat/completions").mock(
            return_value=httpx.Response(200, json=FAKE_COMPLETION)
        )
        resp = run(call("POST", "/v1/chat/completions", json=CHAT_BODY, headers=AUTH))
    assert resp.status_code == 200
    entry = audit_entries(env)[0]
    assert "prompt" in entry
    assert "hello" in entry["prompt"]
