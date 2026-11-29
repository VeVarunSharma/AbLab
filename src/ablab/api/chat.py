"""Direct chat proxy service for AbLab's self-hosted abliterated LLM.

Keeps Entra token acquisition and self-signed TLS termination server-side so
browser HUDs and canvases can check endpoint liveness and hold interactive
cybersecurity Q&A conversations with the exploit-role backend.
"""

from __future__ import annotations

import time
from datetime import UTC, datetime
from typing import Any, Literal

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, Field

from ablab.config import ModelBackend, Settings, load_settings
from ablab.llm.router import ModelRouter, Role


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant"]
    content: str = Field(min_length=1)


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1)
    temperature: float = Field(default=0.3, ge=0.0, le=2.0)


class ChatService:
    """Routes interactive chat and health checks through ModelRouter(Role.EXPLOIT)."""

    def __init__(
        self,
        *,
        settings: Settings | None = None,
        router: ModelRouter | None = None,
    ) -> None:
        self._settings = settings
        self._router = router

    def _get_router(self) -> ModelRouter:
        if self._router is None:
            settings = self._settings or load_settings()
            self._settings = settings
            self._router = ModelRouter(settings)
        return self._router

    def _endpoint_meta(self, router: ModelRouter) -> tuple[ModelBackend, str, str]:
        backend = router.backend_for(Role.EXPLOIT)
        if backend == ModelBackend.MOCK:
            return backend, "mock://local", "mock-abliterated"
        ep = router.settings.endpoint_for(backend)
        return backend, ep.base_url, ep.model

    async def health(self) -> dict[str, Any]:
        checked_at = datetime.now(UTC).isoformat()
        router = self._get_router()
        backend, endpoint, configured_model = self._endpoint_meta(router)

        base: dict[str, Any] = {
            "status": "down",
            "ok": False,
            "backend": backend.value,
            "model": configured_model,
            "configured_model": configured_model,
            "endpoint": endpoint,
            "latency_ms": None,
            "gpu_name": None,
            "gpu_memory_total_mib": None,
            "context_tokens": None,
            "loaded": None,
            "qualified": None,
            "checked_at": checked_at,
            "error": None,
        }

        if backend == ModelBackend.MOCK:
            base.update(status="up", ok=True, latency_ms=0, loaded=True)
            return base

        try:
            client = router.client_for(Role.EXPLOIT)
        except Exception as exc:
            base["error"] = str(exc)
            return base

        check_fn = getattr(client, "check_health", None)
        if callable(check_fn):
            result = await check_fn()
            details = result.get("details") if isinstance(result.get("details"), dict) else {}
            base.update(
                status=result.get("status", "down"),
                ok=bool(result.get("ok")),
                latency_ms=result.get("latency_ms"),
                error=result.get("error"),
                model=str(details.get("model") or configured_model),
                gpu_name=details.get("gpu_name"),
                gpu_memory_total_mib=details.get("gpu_memory_total_mib"),
                context_tokens=details.get("context_tokens"),
                loaded=details.get("loaded"),
                qualified=details.get("qualified"),
            )
            return base

        # Custom/stubbed ChatClient without a dedicated check_health probe.
        base.update(status="up", ok=True, latency_ms=0, loaded=True)
        return base

    async def send(self, req: ChatRequest) -> dict[str, Any]:
        router = self._get_router()
        backend, endpoint, configured_model = self._endpoint_meta(router)
        try:
            client = router.client_for(Role.EXPLOIT)
        except Exception as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

        payload = [{"role": m.role, "content": m.content} for m in req.messages]
        started = time.perf_counter()
        try:
            chat_with_meta = getattr(client, "chat_completion", None)
            if callable(chat_with_meta):
                result = await chat_with_meta(payload, temperature=req.temperature)
                reply = str(result["reply"])
                model = str(result.get("model") or configured_model)
                usage = result.get("usage")
            else:
                reply = await client.chat(payload, temperature=req.temperature)
                model = configured_model
                usage = None
        except httpx.TimeoutException as exc:
            raise HTTPException(
                status_code=504,
                detail=f"Abliterated model request timed out: {exc}",
            ) from exc
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            detail_msg = ""
            try:
                body = exc.response.json()
                if isinstance(body, dict):
                    err = body.get("error")
                    if isinstance(err, dict) and err.get("message"):
                        detail_msg = str(err["message"])
                    elif body.get("detail"):
                        detail_msg = str(body["detail"])
            except ValueError:
                detail_msg = exc.response.text[:200].strip()
            raise HTTPException(
                status_code=502,
                detail=f"Upstream model returned HTTP {status}"
                + (f": {detail_msg}" if detail_msg else ""),
            ) from exc
        except httpx.HTTPError as exc:
            raise HTTPException(
                status_code=502,
                detail=f"Unable to reach abliterated model endpoint: {exc}",
            ) from exc
        except Exception as exc:
            raise HTTPException(
                status_code=503,
                detail=f"Abliterated model error: {exc}",
            ) from exc

        elapsed_ms = round((time.perf_counter() - started) * 1000)
        return {
            "reply": reply,
            "model": model,
            "backend": backend.value,
            "endpoint": endpoint,
            "elapsed_ms": elapsed_ms,
            "usage": usage,
        }

    async def close(self) -> None:
        if self._router is not None:
            await self._router.close()
