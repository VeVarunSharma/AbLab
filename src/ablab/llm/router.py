"""Model router: picks the endpoint per agent role.

Adversarial roles (exploit/payload work a filtered model would refuse) go to
the self-hosted abliterated endpoint; benign roles (planning, triage,
reporting) go to Foundry serverless open models. Dev/test mode
(ABLAB_MOCK_LLM=1) routes everything to a deterministic mock so the loop is
runnable without credentials.

MAF integration: each role's client is exposed through `as_openai_client()`,
which returns an object MAF's agents can use directly
(`agent_framework.openai.OpenAIChatClient` built on the same base_url) — see
`ablab.agents.workflow`.
"""

from __future__ import annotations

from enum import StrEnum

from ablab.config import ModelBackend, Settings, load_settings
from ablab.llm.clients import ChatClient, MockChatClient, OpenAICompatClient


class Role(StrEnum):
    PLANNER = "planner"
    EXPLOIT = "exploit"
    VALIDATOR = "validator"
    REPORTER = "reporter"
    RECON_SUMMARY = "recon-summary"


_ADVERSARIAL = {Role.EXPLOIT}


class ModelRouter:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or load_settings()
        self._clients: dict[ModelBackend, ChatClient] = {}

    def backend_for(self, role: Role) -> ModelBackend:
        if self.settings.mock_llm:
            return ModelBackend.MOCK
        return self.settings.attack_backend() if role in _ADVERSARIAL else self.settings.benign_backend()

    def client_for(self, role: Role) -> ChatClient:
        backend = self.backend_for(role)
        if backend not in self._clients:
            if backend == ModelBackend.MOCK:
                self._clients[backend] = MockChatClient()
            else:
                ep = self.settings.endpoint_for(backend)
                if not ep.base_url:
                    raise RuntimeError(
                        f"{backend.value} endpoint not configured; set the ABLAB_* / "
                        "AZURE_AI_FOUNDRY_* env vars or run with --mock-llm"
                    )
                self._clients[backend] = OpenAICompatClient(
                    base_url=ep.base_url,
                    api_key=ep.api_key,
                    model=ep.model,
                    use_entra=ep.use_entra,
                    **({"entra_scope": ep.entra_scope} if ep.entra_scope else {}),
                    tls_verify=ep.tls_verify,
                    tls_ca_path=ep.tls_ca_path,
                )
        return self._clients[backend]

    async def close(self) -> None:
        for client in self._clients.values():
            close = getattr(client, "close", None)
            if close:
                await close()
