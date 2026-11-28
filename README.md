# AbLab

Agentic penetration-testing demo platform: an AI agent swarm maps a target
application into an **asset graph**, attacks it, and produces an
**evidence-backed vulnerability report** — visualized live in a cyber-ops HUD.

> ⚠️ **Authorized lab targets only.** AbLab hard-refuses to send traffic to
> anything outside an explicit allowlist of lab hosts (localhost + the targets
> you pass on the command line). It is built for deliberately-vulnerable apps
> such as [OWASP crAPI](https://github.com/OWASP/crAPI) and
> [OWASP Juice Shop](https://owasp.org/www-project-juice-shop/).

## Architecture

```
┌────────────┐   ┌─────────────┐   ┌──────────────┐   ┌────────────┐   ┌─────────────┐
│  RECON     │──▶│  PLANNER    │──▶│ EXPLOIT      │──▶│ VALIDATOR  │──▶│  REPORTER   │
│  crawler   │   │ (benign LLM)│   │ SWARM        │   │ replay +   │   │ remediation │
│  asset graph│  │ task list   │   │ (abliterated │   │ LLM check  │   │ markdown    │
└────────────┘   └─────────────┘   │  LLM)        │   └────────────┘   └─────────────┘
                                   └──────────────┘
   LLM proposes → Python executes → deterministic signal detection judges.
   Every finding carries the captured request/response as evidence.
```

- **Benign roles** (planner, validator, reporter) run on **Azure AI Foundry**
  open-weight serverless models (e.g. Llama-3.3-70B).
- **Adversarial roles** (exploit swarm) run on a self-hosted **abliterated
  model** (`huihui-ai/Huihui-Qwen3.8-27B-abliterated`) served by **vLLM on an
  Azure NC-series GPU VM** behind a small FastAPI gateway — OpenAI-compatible,
  so it drops into the Microsoft Agent Framework chat client.
- **Asset graph + HUD**: every phase streams events over WebSocket to a React
  (react-flow) heads-up display themed like a cyber-ops console.

## Quickstart (no credentials, no GPU)

Full step-by-step guide: **[docs/running-locally.md](docs/running-locally.md)**.

```powershell
pip install -e .[dev]
python -m pytest tests -q                          # 24 tests, no target needed
docker compose -f lab/docker-compose.crapi.yml up -d   # crAPI lab on :8888
python -m ablab.cli run http://localhost:8888 --mock-llm   # deterministic mock LLM
```

The mock LLM drives the full pipeline (recon → plan → swarm → validate →
report) so the core flow is testable end-to-end offline. Run artifacts land in
`.ablab/runs/<ts>/`: `events.jsonl`, `findings.jsonl`, `asset-graph.json`,
`report.md`.

> On Windows the `ablab` script can install to a `Scripts` dir that isn't on
> `PATH`; the `python -m ablab.cli` form used here works everywhere.

## Real targets

```powershell
docker compose -f lab/docker-compose.crapi.yml up -d          # crAPI on :8888
docker compose -f lab/docker-compose.crapi.yml --profile xss up -d  # + Juice Shop :3000
python -m ablab.cli run http://localhost:8888
```

## LLM backends

Copy `.env.example` → `.env` and fill in:

| Role | Backend | Env |
|---|---|---|
| planner / validator / reporter | Azure AI Foundry serverless | `AZURE_AI_FOUNDRY_ENDPOINT`, `AZURE_AI_FOUNDRY_API_KEY` |
| exploit swarm | abliterated model, vLLM gateway | `ABLAB_ABLITERATED_BASE_URL` |
| everything (dev) | deterministic mock | `ABLAB_MOCK_LLM=1` or `--mock-llm` |

## HUD

```powershell
python -m ablab.cli serve   # API + WebSocket on :8000 (serves web/dist when built)
cd web; npm install; npm run dev   # HUD dev server on :5173
```

No backend? Replay a canned run at
`http://localhost:5173/?replay=/replay/sample-run.jsonl`.

## Microsoft Agent Framework

The swarm runs on a built-in executor by default. With `pip install ablab[maf]`
the same roles can run as MAF `ChatAgent`s against the same endpoints
(`ablab.agents.maf_adapter`); `--engine maf` selects that path.

## Layout

| Path | What |
|---|---|
| `src/ablab/scope` | ScopeGuard — allowlist, DNS fail-closed |
| `src/ablab/recon` | crawler, tech fingerprint, OpenAPI import |
| `src/ablab/graph` | asset graph model (nodes/edges/status) |
| `src/ablab/agents` | planner, exploit swarm, validator, workflow |
| `src/ablab/llm` | OpenAI-compatible client, role→backend router, mock |
| `src/ablab/evidence` | finding models + JSONL store |
| `src/ablab/report` | markdown vulnerability report |
| `src/ablab/api` | FastAPI + WebSocket event stream |
| `web/` | React HUD (react-flow asset graph, attack feed) |
| `infra/` | Bicep + cloud-init for the GPU VM + vLLM gateway |
| `lab/` | docker-compose for crAPI + Juice Shop |
| `docs/` | [local run guide](docs/running-locally.md), event schema, GPU endpoint guide |

Inspired by [ARTEX](https://github.com/BaaRai/ARTEX) (AGPL-3.0) — evidence-backed findings, scope enforcement.
