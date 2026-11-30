"""Tests for /api/chat/health and /api/chat routes against stubbed backends."""

from __future__ import annotations

import httpx
import respx

from ablab.api.chat import ChatService
from ablab.api.main import create_app
from ablab.config import Settings
from ablab.llm.clients import OpenAICompatClient
from ablab.llm.router import ModelRouter, Role


class _FakeCredential:
    async def get_token(self, scope: str):
        return type("Tok", (), {"token": f"tok-for-{scope}"})()

    async def close(self) -> None:
        pass


def _make_app_with_client(
    *,
    base_url: str = "https://gw.example/v1",
    model: str = "huihui-qwen3.5-9b-abliterated",
    use_entra: bool = True,
    entra_scope: str = "api://gateway-app/.default",
    mock_llm: bool = False,
):
    settings = Settings(
        abliterated_base_url=base_url,
        abliterated_api_key="test-key",
        abliterated_model=model,
        abliterated_entra_scope=entra_scope if use_entra else "",
        abliterated_tls_verify=False,
        mock_llm=mock_llm,
    )
    router = ModelRouter(settings)
    if not mock_llm:
        client = router.client_for(Role.EXPLOIT)
        if isinstance(client, OpenAICompatClient) and use_entra:
            client._credential = _FakeCredential()
    app = create_app()
    app.state.chat = ChatService(settings=settings, router=router)
    return app


@respx.mock
async def test_chat_health_up_with_ready_metadata() -> None:
    route = respx.get("https://gw.example/health/ready").mock(
        return_value=httpx.Response(
            200,
            json={
                "model": "huihui-qwen3.5-9b-abliterated",
                "gpu_name": "NVIDIA H100 NVL",
                "gpu_memory_total_mib": 95830,
                "context_tokens": 8192,
                "loaded": True,
                "qualified": True,
            },
        )
    )
    app = _make_app_with_client()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.get("/api/chat/health")

    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    assert body["status"] == "up"
    assert body["backend"] == "abliterated"
    assert body["model"] == "huihui-qwen3.5-9b-abliterated"
    assert body["gpu_name"] == "NVIDIA H100 NVL"
    assert body["context_tokens"] == 8192
    assert isinstance(body["latency_ms"], int)
    assert route.calls[0].request.headers["Authorization"] == "Bearer tok-for-api://gateway-app/.default"
    await app.state.chat.close()


@respx.mock
async def test_chat_health_falls_back_to_healthz() -> None:
    respx.get("https://gw.example/health/ready").mock(return_value=httpx.Response(404))
    respx.get("https://gw.example/healthz").mock(
        return_value=httpx.Response(200, json={"gateway": "ok", "vllm_ready": True})
    )
    app = _make_app_with_client(use_entra=False)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.get("/api/chat/health")

    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    assert body["status"] == "up"
    await app.state.chat.close()


@respx.mock
async def test_chat_health_down_when_unreachable_or_unauthorized() -> None:
    respx.get("https://gw.example/health/ready").mock(
        side_effect=httpx.ConnectError("connection refused")
    )
    app = _make_app_with_client()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.get("/api/chat/health")

    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is False
    assert body["status"] == "down"
    assert "ConnectError" in body["error"]

    respx.get("https://gw.example/health/ready").mock(
        return_value=httpx.Response(401, json={"error": {"message": "A bearer token is required."}})
    )
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp2 = await client.get("/api/chat/health")
    body2 = resp2.json()
    assert body2["ok"] is False
    assert body2["status"] == "down"
    assert "401" in body2["error"]
    await app.state.chat.close()


@respx.mock
async def test_chat_send_forwards_to_exploit_backend() -> None:
    route = respx.post("https://gw.example/v1/chat/completions").mock(
        return_value=httpx.Response(
            200,
            json={
                "model": "huihui-qwen3.5-9b-abliterated",
                "choices": [
                    {"message": {"role": "assistant", "content": "BOLA occurs when object IDs lack authz."}}
                ],
                "usage": {"prompt_tokens": 20, "completion_tokens": 12, "total_tokens": 32},
            },
        )
    )
    app = _make_app_with_client()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/chat",
            json={
                "messages": [{"role": "user", "content": "Explain BOLA in one sentence."}],
                "temperature": 0.2,
            },
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["reply"] == "BOLA occurs when object IDs lack authz."
    assert body["model"] == "huihui-qwen3.5-9b-abliterated"
    assert body["backend"] == "abliterated"
    assert isinstance(body["elapsed_ms"], int)
    assert body["usage"]["total_tokens"] == 32
    assert route.calls[0].request.headers["Authorization"] == "Bearer tok-for-api://gateway-app/.default"
    await app.state.chat.close()


@respx.mock
async def test_chat_send_returns_502_on_upstream_error_and_422_on_empty() -> None:
    respx.post("https://gw.example/v1/chat/completions").mock(
        side_effect=httpx.ConnectError("tunnel closed")
    )
    app = _make_app_with_client()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        bad = await client.post("/api/chat", json={"messages": []})
        err = await client.post(
            "/api/chat",
            json={"messages": [{"role": "user", "content": "ping"}]},
        )

    assert bad.status_code == 422
    assert err.status_code == 502
    assert "Unable to reach" in err.json()["detail"]
    await app.state.chat.close()


async def test_chat_mock_mode_works_without_credentials() -> None:
    app = _make_app_with_client(mock_llm=True)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        h = await client.get("/api/chat/health")
        c = await client.post(
            "/api/chat",
            json={"messages": [{"role": "user", "content": "hello"}]},
        )

    assert h.status_code == 200
    assert h.json()["ok"] is True
    assert h.json()["backend"] == "mock"
    assert c.status_code == 200
    assert c.json()["reply"]
    await app.state.chat.close()
