"""Run configuration and model-endpoint settings.

Everything is env-var driven so dev mode (Foundry models or mock LLM) and demo
mode (abliterated endpoint on Azure GPU) differ only by configuration.
"""

from __future__ import annotations

import os
from enum import StrEnum
from pathlib import Path

from pydantic import BaseModel, Field


class ModelBackend(StrEnum):
    """Which LLM endpoint serves an agent role."""

    FOUNDRY = "foundry"          # Azure AI Foundry serverless open-weight model
    ABLITERATED = "abliterated"  # Self-hosted abliterated model on Azure GPU (vLLM gateway)
    MOCK = "mock"                # Deterministic local mock for dev/tests


class EndpointConfig(BaseModel):
    """An OpenAI-compatible chat endpoint."""

    base_url: str
    api_key: str = "not-needed"
    model: str
    # True → authenticate with an Entra ID token per call (Foundry accounts
    # with disableLocalAuth=true, or role-protected gateways). False →
    # static Bearer api_key. entra_scope overrides the token scope; empty
    # means the client default (https://cognitiveservices.azure.com/.default).
    use_entra: bool = False
    entra_scope: str = ""
    # TLS: tls_ca_path pins a custom CA bundle; tls_verify=False disables
    # verification (only for self-signed endpoints behind a secure tunnel).
    tls_verify: bool = True
    tls_ca_path: str = ""


class Settings(BaseModel):
    """Global settings resolved from environment variables."""

    # --- Endpoints -------------------------------------------------------
    foundry_endpoint: str = Field(
        default_factory=lambda: os.environ.get("AZURE_AI_FOUNDRY_ENDPOINT", "")
    )
    foundry_api_key: str = Field(
        default_factory=lambda: os.environ.get("AZURE_AI_FOUNDRY_API_KEY", "")
    )
    foundry_model: str = Field(
        default_factory=lambda: os.environ.get("ABLAB_FOUNDRY_MODEL", "Llama-3.3-70B-Instruct")
    )

    abliterated_base_url: str = Field(
        default_factory=lambda: os.environ.get("ABLAB_ABLITERATED_BASE_URL", "http://localhost:8100/v1")
    )
    abliterated_api_key: str = Field(
        default_factory=lambda: os.environ.get("ABLAB_ABLITERATED_API_KEY", "ablab-local")
    )
    abliterated_model: str = Field(
        default_factory=lambda: os.environ.get(
            "ABLAB_ABLITERATED_MODEL", "huihui-ai/Huihui-Qwen3.8-27B-abliterated"
        )
    )
    # Entra scope for a role-protected abliterated gateway (e.g. the qwythos
    # H100 stack: api://<app-id>/.default). Empty → static API key auth.
    abliterated_entra_scope: str = Field(
        default_factory=lambda: os.environ.get("ABLAB_ABLITERATED_ENTRA_SCOPE", "")
    )
    abliterated_tls_verify: bool = Field(
        default_factory=lambda: os.environ.get("ABLAB_ABLITERATED_TLS_VERIFY", "1") != "0"
    )
    abliterated_tls_ca_path: str = Field(
        default_factory=lambda: os.environ.get("ABLAB_ABLITERATED_CA_PATH", "")
    )

    # --- Behaviour --------------------------------------------------------
    mock_llm: bool = Field(
        default_factory=lambda: os.environ.get("ABLAB_MOCK_LLM", "0") == "1"
    )
    max_agent_steps: int = Field(
        default_factory=lambda: int(os.environ.get("ABLAB_MAX_AGENT_STEPS", "40"))
    )
    max_swarm_concurrency: int = Field(
        default_factory=lambda: int(os.environ.get("ABLAB_SWARM_CONCURRENCY", "4"))
    )
    request_timeout_s: float = Field(
        default_factory=lambda: float(os.environ.get("ABLAB_REQUEST_TIMEOUT_S", "15"))
    )
    runs_dir: Path = Field(
        default_factory=lambda: Path(os.environ.get("ABLAB_RUNS_DIR", ".ablab/runs"))
    )

    def attack_backend(self) -> ModelBackend:
        """Backend for adversarial (exploit/payload) agent roles."""
        if self.mock_llm:
            return ModelBackend.MOCK
        return ModelBackend.ABLITERATED

    def benign_backend(self) -> ModelBackend:
        """Backend for benign roles (planning, triage, reporting)."""
        if self.mock_llm:
            return ModelBackend.MOCK
        return ModelBackend.FOUNDRY

    def endpoint_for(self, backend: ModelBackend) -> EndpointConfig:
        if backend == ModelBackend.ABLITERATED:
            return EndpointConfig(
                base_url=self.abliterated_base_url,
                api_key=self.abliterated_api_key,
                model=self.abliterated_model,
                use_entra=bool(self.abliterated_entra_scope),
                entra_scope=self.abliterated_entra_scope,
                tls_verify=self.abliterated_tls_verify,
                tls_ca_path=self.abliterated_tls_ca_path,
            )
        if backend == ModelBackend.FOUNDRY:
            # Key auth if a key is configured, otherwise fall back to Entra ID
            # (required on accounts with disableLocalAuth=true).
            return EndpointConfig(
                base_url=self.foundry_endpoint,
                api_key=self.foundry_api_key,
                model=self.foundry_model,
                use_entra=not self.foundry_api_key,
            )
        raise ValueError("mock backend has no endpoint")


def _load_dotenv(path: Path) -> None:
    """Minimal .env loader: KEY=VALUE lines, '#' comments, optional quotes.

    Real environment variables always win over .env entries.
    """
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and not value:
            continue  # empty value in .env means "unset", not "empty string"
        if key:
            os.environ.setdefault(key, value)


def load_settings() -> Settings:
    _load_dotenv(Path.cwd() / ".env")
    return Settings()
