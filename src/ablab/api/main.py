"""AbLab FastAPI backend.

REST:   POST /api/runs            start an engagement
        GET  /api/runs            list runs
        GET  /api/runs/{id}       run detail (graph + findings snapshot)
        POST /api/runs/{id}/stop  kill switch
        GET  /api/chat/health     abliterated LLM liveness + metadata probe
        POST /api/chat            direct chat with abliterated exploit backend
WS:     /ws/runs/{id}             live event stream (replays persisted events first)

Static: serves web/dist when built, so the HUD and API share one origin.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from ablab.agents import EngagementWorkflow
from ablab.api.chat import ChatRequest, ChatService
from ablab.config import load_settings
from ablab.events import Event


class RunRequest(BaseModel):
    targets: list[str]
    mock_llm: bool = False


class RunHandle:
    def __init__(self, workflow: EngagementWorkflow, task: asyncio.Task) -> None:
        self.workflow = workflow
        self.task = task

    @property
    def run_id(self) -> str:
        return self.workflow.bus.run_id


class RunManager:
    def __init__(self) -> None:
        self._runs: dict[str, RunHandle] = {}
        self._subscribers: dict[str, set[asyncio.Queue]] = {}
        self._history: dict[str, list[Event]] = {}

    async def start(self, targets: list[str], mock_llm: bool) -> str:
        import os

        if mock_llm:
            os.environ["ABLAB_MOCK_LLM"] = "1"
        workflow = EngagementWorkflow(targets, settings=load_settings())
        bus = workflow.bus
        self._history[bus.run_id] = []

        async def fan_out(event: Event) -> None:
            self._history[bus.run_id].append(event)
            for q in self._subscribers.get(bus.run_id, set()):
                await q.put(event)

        bus.subscribe(fan_out)
        task = asyncio.create_task(self._safe_run(workflow))
        self._runs[bus.run_id] = RunHandle(workflow, task)
        return bus.run_id

    @staticmethod
    async def _safe_run(workflow: EngagementWorkflow) -> None:
        try:
            await workflow.run()
        except Exception:
            pass  # run.failed already published on the bus

    def stop(self, run_id: str) -> bool:
        handle = self._runs.get(run_id)
        if handle:
            handle.workflow.stop()
            return True
        return False

    def subscribe(self, run_id: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=1000)
        self._subscribers.setdefault(run_id, set()).add(q)
        return q

    def unsubscribe(self, run_id: str, q: asyncio.Queue) -> None:
        self._subscribers.get(run_id, set()).discard(q)

    def history(self, run_id: str) -> list[Event]:
        return self._history.get(run_id, [])

    def list_runs(self) -> list[dict]:
        out = []
        for run_id, handle in self._runs.items():
            out.append({
                "run_id": run_id,
                "targets": handle.workflow.targets,
                "done": handle.task.done(),
                "run_dir": str(handle.workflow.run_dir),
            })
        return out

    def snapshot(self, run_id: str) -> dict | None:
        handle = self._runs.get(run_id)
        if not handle:
            return None
        wf = handle.workflow
        return {
            "run_id": run_id,
            "targets": wf.targets,
            "graph": wf.graph.to_dict(),
            "findings": [f.model_dump(mode="json") for f in wf.findings.all()],
            "done": handle.task.done(),
        }


def create_app() -> FastAPI:
    chat_service = ChatService()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        try:
            yield
        finally:
            await chat_service.close()

    app = FastAPI(title="AbLab API", version="0.1.0", lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173"],
        allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
        allow_methods=["*"],
        allow_headers=["*"],
    )
    manager = RunManager()
    app.state.runs = manager
    app.state.chat = chat_service

    @app.get("/api/chat/health")
    async def chat_health() -> dict:
        return await app.state.chat.health()

    @app.post("/api/chat")
    async def chat_send(req: ChatRequest) -> dict:
        return await app.state.chat.send(req)

    @app.post("/api/runs", status_code=202)
    async def start_run(req: RunRequest) -> dict:
        run_id = await manager.start(req.targets, req.mock_llm)
        return {"run_id": run_id}

    @app.get("/api/runs")
    async def list_runs() -> list[dict]:
        return manager.list_runs()

    @app.get("/api/runs/{run_id}")
    async def get_run(run_id: str) -> dict:
        snap = manager.snapshot(run_id)
        if snap is None:
            return {"error": "unknown run_id"}
        return snap

    @app.post("/api/runs/{run_id}/stop")
    async def stop_run(run_id: str) -> dict:
        return {"stopped": manager.stop(run_id)}

    @app.websocket("/ws/runs/{run_id}")
    async def run_events(ws: WebSocket, run_id: str) -> None:
        await ws.accept()
        # Replay persisted events so late joiners catch up.
        for event in manager.history(run_id):
            await ws.send_text(event.model_dump_json())
        queue = manager.subscribe(run_id)
        try:
            while True:
                event = await queue.get()
                await ws.send_text(event.model_dump_json())
        except (WebSocketDisconnect, asyncio.CancelledError):
            pass
        finally:
            manager.unsubscribe(run_id, queue)

    # Serve replay fixtures directly from web/public/replay when present so
    # newly dropped events.jsonl files work immediately without rebuilding dist.
    web_root = Path(__file__).parents[3] / "web"
    replay_dir = web_root / "public" / "replay"
    if replay_dir.exists():
        from fastapi.staticfiles import StaticFiles

        app.mount("/replay", StaticFiles(directory=replay_dir), name="replay")

    # Serve the built HUD when present (single-origin demo mode).
    dist = web_root / "dist"
    if dist.exists():
        from fastapi.staticfiles import StaticFiles

        app.mount("/", StaticFiles(directory=dist, html=True), name="hud")

    return app
