"""Microsoft Agent Framework (MAF) integration.

When `agent-framework-core` is installed and the workflow runs with
``engine="maf"``, every LLM-backed role (planner, exploit agents, validator,
reporter) runs as a MAF ``Agent`` whose chat client is a thin bridge back onto
AbLab's routed ``ChatClient`` — so Entra auth, custom TLS, and the
benign/adversarial model split all still apply; only the agent runtime
changes (MAF sessions, middleware, telemetry).

The native executor (`ablab.agents.swarm`) remains the reference
implementation and the fallback when MAF is not installed; both share the
same prompts, scope guard, tools, signal detection, and event bus, so
behaviour is identical apart from the agent runtime.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ablab.llm.clients import ChatClient
from ablab.llm.router import Role

if TYPE_CHECKING:
    from ablab.llm.router import ModelRouter


def maf_available() -> bool:
    try:
        import agent_framework  # noqa: F401
        return True
    except ImportError:
        return False


def _ablab_chat_client(inner: ChatClient, model_id: str) -> Any:
    """Wrap an AbLab ChatClient as a MAF BaseChatClient (lazy import)."""
    from agent_framework import BaseChatClient, ChatResponse, Message

    class AbLabChatClient(BaseChatClient):
        async def _inner_get_response(self, *, messages, stream, options, **kwargs):
            ours = [{"role": str(m.role), "content": m.text} for m in messages]
            text = await inner.chat(ours)
            return ChatResponse(messages=[Message(role="assistant", contents=[text])],
                                model=model_id)

    return AbLabChatClient()


class MafRoleClient(ChatClient):
    """AbLab ChatClient protocol, but each call runs through a MAF Agent."""

    def __init__(self, role: Role, inner: ChatClient, model_id: str) -> None:
        self._agent = _ablab_chat_client(inner, model_id).as_agent(name=f"ablab-{role.value}")
        self._inner = inner

    async def chat(self, messages: list[dict[str, str]], **kwargs: Any) -> str:
        from agent_framework import Message

        maf_messages = [Message(role=m["role"], contents=[m["content"]]) for m in messages]
        response = await self._agent.run(maf_messages)
        return response.text

    async def close(self) -> None:
        close = getattr(self._inner, "close", None)
        if close:
            await close()


class MafRouter:
    """ModelRouter decorator: role clients run as MAF agents.

    Same routing decisions (backend per role), same underlying clients —
    ``client_for`` simply returns the MAF-wrapped variant.
    """

    def __init__(self, inner: ModelRouter) -> None:
        self.inner = inner
        self._clients: dict[Role, MafRoleClient] = {}

    def backend_for(self, role: Role):
        return self.inner.backend_for(role)

    def client_for(self, role: Role) -> ChatClient:
        if role not in self._clients:
            inner_client = self.inner.client_for(role)
            backend = self.inner.backend_for(role)
            try:
                model_id = self.inner.settings.endpoint_for(backend).model
            except ValueError:  # mock backend has no endpoint
                model_id = backend.value
            self._clients[role] = MafRoleClient(role, inner_client, model_id)
        return self._clients[role]

    async def close(self) -> None:
        await self.inner.close()
