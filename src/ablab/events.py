"""Run event bus: the single contract between the core loop, the FastAPI
backend (WebSocket stream), and the HUD.

Event shapes are versioned here; ``docs/event-schema.md`` mirrors this file.
"""

from __future__ import annotations

import asyncio
import time
import uuid
from collections.abc import Callable, Coroutine
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field


class EventType(StrEnum):
    RUN_STARTED = "run.started"
    RUN_PHASE = "run.phase"            # phase changed: recon/plan/attack/validate/report
    RUN_COMPLETED = "run.completed"
    RUN_FAILED = "run.failed"
    GRAPH_NODE = "graph.node"          # node added/updated
    GRAPH_EDGE = "graph.edge"          # edge added
    AGENT_THOUGHT = "agent.thought"    # agent reasoning excerpt
    TOOL_CALL = "tool.call"
    TOOL_RESULT = "tool.result"
    ATTACK_STARTED = "attack.started"
    ATTACK_RESULT = "attack.result"
    FINDING_CREATED = "finding.created"
    LOG = "log"


class Event(BaseModel):
    type: EventType
    run_id: str
    ts: float = Field(default_factory=time.time)
    seq: int = 0
    payload: dict[str, Any] = Field(default_factory=dict)


Subscriber = Callable[[Event], Coroutine[Any, Any, None]]


class EventBus:
    """Async fan-out. Core loop publishes; CLI renderer and WebSocket
    broadcaster subscribe. Also persists every event to events.jsonl so a run
    can be replayed by the UI after the fact."""

    def __init__(self, run_id: str | None = None, persist_path=None) -> None:
        self.run_id = run_id or uuid.uuid4().hex[:10]
        self._subs: list[Subscriber] = []
        self._background_tasks: set[asyncio.Task] = set()
        self._seq = 0
        self._persist_path = persist_path
        if persist_path:
            persist_path.parent.mkdir(parents=True, exist_ok=True)

    def subscribe(self, sub: Subscriber) -> None:
        self._subs.append(sub)

    async def publish(self, type_: EventType, **payload: Any) -> Event:
        self._seq += 1
        event = Event(type=type_, run_id=self.run_id, seq=self._seq, payload=payload)
        if self._persist_path:
            with self._persist_path.open("a", encoding="utf-8") as fh:
                fh.write(event.model_dump_json() + "\n")
        for sub in self._subs:
            try:
                await sub(event)
            except Exception:
                # Subscribers (UI sockets etc.) must never break the run.
                pass
        return event

    def publish_sync(self, type_: EventType, **payload: Any) -> None:
        """Fire-and-forget from sync code paths."""
        try:
            loop = asyncio.get_running_loop()
            task = loop.create_task(self.publish(type_, **payload))
            self._background_tasks.add(task)
            task.add_done_callback(self._background_tasks.discard)
        except RuntimeError:
            asyncio.run(self.publish(type_, **payload))
