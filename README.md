# AbLab

Agentic penetration-testing demo platform: an AI agent swarm maps a target
application into an **asset graph**, attacks it, and produces an
**evidence-backed vulnerability report** — visualized live in a cyber-ops HUD.

> ⚠️ **Authorized lab targets only.** AbLab hard-refuses to send traffic to
> anything outside an explicit allowlist of lab hosts (localhost + the targets
> you pass on the command line). It is built for deliberately-vulnerable apps
> such as [OWASP crAPI](https://github.com/OWASP/crAPI) and
> [OWASP Juice Shop](https://owasp.org/www-project-juice-shop/).

## What it looks like in action

### 1. Live Attack-Surface Topology & Confirmed Breaches (OWASP crAPI)

![AbLab HUD showing OWASP crAPI attack-surface topology with confirmed BOLA and NoSQLi breaches](docs/screenshots/hud-crapi-replay.png)

*Replay of an OWASP crAPI engagement (`/?replay=/replay/sample-run.jsonl`). The React Flow topology maps hosts, services, endpoints, and parameters in real time — highlighting compromised endpoints and linked breach nodes in red alongside the Mission Pipeline, Swarm Telemetry, and Threat Dossier.*

### 2. Exploit Swarm Mid-Attack (`hello-goodbye-store`)

![AbLab HUD mid-attack during the hello-goodbye-store engagement](docs/screenshots/hud-attack-replay.png)

*Recorded 422-event engagement against a Next.js storefront (`/?replay=/replay/hello-goodbye-store.jsonl`) during `STAGE · ATTACK`. After recon discovers 47 nodes and the planner queues 20 tasks, parallel exploit workers (`exploit-01`…`exploit-20`) stream live reasoning and HTTP probes into Swarm Telemetry.*

### 3. Validated Findings & Captured HTTP Evidence

![AbLab HUD completed run with confirmed IDOR finding and expanded HTTP evidence drawer](docs/screenshots/hud-findings-confirmed.png)

*Completed run (`✓ 2/3 CONFIRMED` in the top bar) with the Threat Dossier expanded to inspect deterministic proof — the exact `GET /api/customers/acc-1002` request and `HTTP 200` cross-tenant customer payload captured by the validator.*

### 4. Direct Abliterated LLM Chat (`/?view=chat`)

![AbLab Abliterated LLM direct chat view showing H100 telemetry and BOLA exploit Q&A](docs/screenshots/llm-chat-bola.png)

*Built-in **LLM Chat** view (`/?view=chat`) wired to the self-hosted abliterated model (`huihui-qwen3.5-9b-abliterated` on an Azure NVIDIA H100 NVL). Displays live liveness/RTT status, GPU VRAM and context telemetry, quick-probe presets, and unrefused security Q&A with per-turn latency and token counts.*

## How it works

Every engagement runs through a five-stage pipeline streamed over WebSocket to the HUD:

1. **Recon** — Crawls the allowlisted target, fingerprints frameworks/servers, imports OpenAPI specs, and builds the live **Asset Graph** (hosts, services, endpoints, parameters, and roles).
2. **Plan** — A benign planner LLM inspects the asset graph and prioritizes a structured queue of attack tasks (e.g., BOLA/IDOR, auth bypass, NoSQLi/SQLi, misconfigurations).
3. **Attack** — An adversarial **exploit swarm** works tasks in parallel: the LLM proposes concrete HTTP probes, Python executes them through `ScopeGuard`, and deterministic signal detectors flag candidate vulnerabilities.
4. **Validate** — The validator independently replays each candidate with fresh requests and confirms whether the vulnerability reproduces before promoting it to `CONFIRMED`.
5. **Report** — Emits an evidence-backed Markdown vulnerability report (`report.md`) plus JSONL run artifacts (`events.jsonl`, `findings.jsonl`, `asset-graph.json`) with the captured requests and responses.

**Dual-LLM split:** Benign reasoning roles (planner, validator, reporter) run on **Azure AI Foundry** (`FW-Kimi-K3`), while the adversarial exploit swarm and direct **LLM Chat** route to a self-hosted **abliterated Qwen model** (`huihui-qwen3.5-9b-abliterated`) served by vLLM on an Azure H100 GPU VM.

**Try the HUD without running a scan:** Start `python -m ablab.cli serve` and switch between live runs, built-in recorded replays (`/?replay=/replay/hello-goodbye-store.jsonl` or `/?replay=/replay/sample-run.jsonl`), and the direct **LLM Chat** view (`/?view=chat`) from the top bar.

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
