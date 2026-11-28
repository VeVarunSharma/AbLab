"""Microsoft Agent Framework (MAF) integration.

When `agent-framework-core` is installed, the swarm's LLM-backed roles run as
MAF ``ChatAgent``s with our OpenAI-compatible clients — the abliterated vLLM
gateway and Foundry serverless endpoints plug in through
``agent_framework.openai.OpenAIChatClient(base_url=...)``.

The native executor (`ablab.agents.swarm`) remains the reference
implementation and the fallback when MAF is not installed; both share the
same prompts, scope guard, tools, signal detection, and event bus, so
behaviour is identical apart from the agent runtime.
"""

from __future__ import annotations

from typing import Any

from ablab.config import Settings, load_settings
from ablab.llm.router import ModelRouter, Role


def maf_available() -> bool:
    try:
        import agent_framework  # noqa: F401
        return True
    except ImportError:
        return False


def build_chat_agent(role: Role, instructions: str, router: ModelRouter,
                     settings: Settings | None = None) -> Any:
    """Create a MAF ChatAgent for one role backed by the routed endpoint.

    Requires the ``maf`` extra: pip install ablab[maf]
    """
    from agent_framework import ChatAgent
    from agent_framework.openai import OpenAIChatClient

    settings = settings or load_settings()
    backend = router.backend_for(role)
    ep = settings.endpoint_for(backend)
    client = OpenAIChatClient(base_url=ep.base_url, api_key=ep.api_key, model_id=ep.model)
    return ChatAgent(
        chat_client=client,
        name=f"ablab-{role.value}",
        instructions=instructions,
    )
