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
