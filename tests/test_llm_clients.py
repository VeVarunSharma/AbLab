"""LLM client auth behaviour: static key vs Entra ID token."""

from __future__ import annotations

import httpx
import pytest
import respx

from ablab.config import ModelBackend, Settings
from ablab.llm.clients import OpenAICompatClient


def _settings(**env: str) -> Settings:
    import os

    for key, value in env.items():
        os.environ[key] = value
    try:
        return Settings()
    finally:
        for key in env:
            os.environ.pop(key, None)


def test_foundry_endpoint_uses_static_key_when_configured() -> None:
    s = _settings(
        AZURE_AI_FOUNDRY_ENDPOINT="https://x.services.ai.azure.com/models",
        AZURE_AI_FOUNDRY_API_KEY="secret",
        ABLAB_FOUNDRY_MODEL="FW-Kimi-K3",
    )
    ep = s.endpoint_for(ModelBackend.FOUNDRY)
    assert ep.use_entra is False
    assert ep.api_key == "secret"


def test_foundry_endpoint_falls_back_to_entra_without_key() -> None:
    s = _settings(
        AZURE_AI_FOUNDRY_ENDPOINT="https://x.services.ai.azure.com/models",
        AZURE_AI_FOUNDRY_API_KEY="",
        ABLAB_FOUNDRY_MODEL="FW-Kimi-K3",
    )
    ep = s.endpoint_for(ModelBackend.FOUNDRY)
    assert ep.use_entra is True


class _FakeCredential:
    def __init__(self) -> None:
        self.calls = 0

    async def get_token(self, scope: str):
        self.calls += 1
        assert scope == "https://cognitiveservices.azure.com/.default"
        return type("Tok", (), {"token": f"entra-token-{self.calls}"})()

    async def close(self) -> None:
        pass


@respx.mock
async def test_entra_client_sends_bearer_token(monkeypatch: pytest.MonkeyPatch) -> None:
    route = respx.post("https://foundry.example/chat/completions").mock(
        return_value=httpx.Response(
            200, json={"choices": [{"message": {"content": "PONG"}}]}
        )
    )
    client = OpenAICompatClient(
        base_url="https://foundry.example", api_key="", model="FW-Kimi-K3", use_entra=True
    )
    cred = _FakeCredential()
    client._credential = cred  # inject fake; skips azure-identity import

    out = await client.chat([{"role": "user", "content": "ping"}])
    await client.close()

    assert out == "PONG"
    assert route.calls[0].request.headers["Authorization"] == "Bearer entra-token-1"


def test_abliterated_endpoint_entra_scope_and_tls_from_env() -> None:
    s = _settings(
        ABLAB_ABLITERATED_BASE_URL="https://localhost:8443/v1",
        ABLAB_ABLITERATED_ENTRA_SCOPE="api://36b3f4f6-1241-4d62-a3d0-ef199fdd4104/.default",
        ABLAB_ABLITERATED_TLS_VERIFY="0",
    )
    ep = s.endpoint_for(ModelBackend.ABLITERATED)
    assert ep.use_entra is True
    assert ep.entra_scope == "api://36b3f4f6-1241-4d62-a3d0-ef199fdd4104/.default"
    assert ep.tls_verify is False


def test_abliterated_endpoint_defaults_to_static_key_and_tls_on() -> None:
    s = _settings(
        ABLAB_ABLITERATED_BASE_URL="http://localhost:8100/v1",
        ABLAB_ABLITERATED_ENTRA_SCOPE="",
        ABLAB_ABLITERATED_TLS_VERIFY="",
        ABLAB_ABLITERATED_CA_PATH="",
    )
    ep = s.endpoint_for(ModelBackend.ABLITERATED)
    assert ep.use_entra is False
    assert ep.entra_scope == ""
    assert ep.tls_verify is True
    assert ep.tls_ca_path == ""


class _ScopeRecordingCredential:
    def __init__(self) -> None:
        self.scopes: list[str] = []

    async def get_token(self, scope: str):
        self.scopes.append(scope)
        return type("Tok", (), {"token": "tok"})()

    async def close(self) -> None:
        pass


@respx.mock
async def test_entra_client_uses_custom_scope() -> None:
    respx.post("https://gw.example/v1/chat/completions").mock(
        return_value=httpx.Response(
            200, json={"choices": [{"message": {"content": "PONG"}}]}
        )
    )
    client = OpenAICompatClient(
        base_url="https://gw.example/v1",
        api_key="",
        model="huihui",
        use_entra=True,
        entra_scope="api://custom/.default",
        tls_verify=False,
    )
    cred = _ScopeRecordingCredential()
    client._credential = cred  # inject fake; skips azure-identity import

    out = await client.chat([{"role": "user", "content": "ping"}])
    await client.close()

    assert out == "PONG"
    assert cred.scopes == ["api://custom/.default"]


@respx.mock
async def test_empty_content_retries_with_larger_budget() -> None:
    """Reasoning models can return content=null when max_tokens is consumed by
    hidden reasoning; the client retries with a doubled cap instead of
    returning None (which crashed the planner in extract_json)."""
    route = respx.post("https://foundry.example/chat/completions").mock(
        side_effect=[
            httpx.Response(200, json={"choices": [
                {"message": {"content": None}, "finish_reason": "length"}]}),
            httpx.Response(200, json={"choices": [
                {"message": {"content": "PONG"}, "finish_reason": "stop"}]}),
        ]
    )
    client = OpenAICompatClient(
        base_url="https://foundry.example", api_key="k", model="FW-Kimi-K3"
    )
    out = await client.chat([{"role": "user", "content": "ping"}])
    await client.close()

    assert out == "PONG"
    assert route.call_count == 2
    assert b'"max_tokens":2048' in route.calls[1].request.read()


@respx.mock
async def test_persistently_empty_content_raises_clear_error() -> None:
    respx.post("https://foundry.example/chat/completions").mock(
        return_value=httpx.Response(200, json={"choices": [
            {"message": {"content": ""}, "finish_reason": "content_filter"}]})
    )
    client = OpenAICompatClient(
        base_url="https://foundry.example", api_key="k", model="FW-Kimi-K3"
    )
    with pytest.raises(RuntimeError, match="content_filter"):
        await client.chat([{"role": "user", "content": "ping"}], max_tokens=4096)
    await client.close()


@respx.mock
async def test_static_key_client_sends_configured_key() -> None:
    route = respx.post("https://vllm.example/v1/chat/completions").mock(
        return_value=httpx.Response(
            200, json={"choices": [{"message": {"content": "PONG"}}]}
        )
    )
    client = OpenAICompatClient(
        base_url="https://vllm.example/v1", api_key="local", model="some-abliterated"
    )
    out = await client.chat([{"role": "user", "content": "ping"}])
    await client.close()

    assert out == "PONG"
    assert route.calls[0].request.headers["Authorization"] == "Bearer local"
