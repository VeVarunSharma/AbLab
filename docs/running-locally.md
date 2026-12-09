# Running AbLab locally

Everything you need to go from a fresh clone to a full agentic pentest run —
with or without credentials, GPU, or even a target. Commands are Windows-first
(PowerShell); bash equivalents are given where they differ.

> ⚠️ **Authorized targets only.** AbLab's scope guard builds an explicit
> allowlist from the target URL(s) you pass to `run` (plus loopback) and
> hard-refuses traffic to any off-target host. Use it only against local lab
> apps (such as OWASP crAPI / Juice Shop) or deployed demo targets you own.

## Prerequisites

| Tool | Why | Verify |
|---|---|---|
| Python 3.11+ (verified on 3.14) | core swarm, CLI, API | `python --version` |
| Node.js 18+ and npm | React HUD | `node --version` |
| Docker Desktop | crAPI / Juice Shop lab targets | `docker version` |

## 1. Install

```powershell
git clone https://github.com/VeVarunSharma/AbLab.git
cd AbLab
pip install -e .[dev]
```

```bash
# bash equivalent (quote the extras spec so the shell doesn't glob it)
pip install -e '.[dev]'
```

This installs the `ablab` console script. **On Windows the script may land in
`%APPDATA%\Python\Python314\Scripts`, which is often not on `PATH`** — so this
guide uses the module form, which works identically everywhere:

```powershell
python -m ablab.cli --help
```

If `ablab` works on your machine, you can substitute it for
`python -m ablab.cli` in every command below.

## 2. Sanity check: tests and lint

No credentials or targets needed — the end-to-end test runs a full engagement
against an in-process vulnerable fixture:

```powershell
python -m pytest tests -q     # 24 passed
python -m ruff check src tests
```

## 3. Start a lab target (Docker)

The mock-LLM run below still does real recon over HTTP, so it needs a live
target. **Start Docker Desktop first** — if `docker version` fails with an
`npipe` error (`error during connect ... dockerDesktopLinuxEngine`), launch
Docker Desktop and wait ~60 seconds for the engine to come up.

```powershell
docker compose -f lab\docker-compose.crapi.yml up -d
```

```bash
# bash equivalent
docker compose -f lab/docker-compose.crapi.yml up -d
```

This brings up the [OWASP crAPI](https://github.com/OWASP/crAPI) stack —
`lab/docker-compose.crapi.yml` follows the official upstream deployment,
trimmed for a lab demo (chatbot / chromadb / API-gateway services dropped):

| Service | Host port | What |
|---|---|---|
| `crapi-web` | **8888** | crAPI web app + nginx API gateway — **the target** |
| `mailhog` | 8025 | captured email UI |
| `crapi-identity` | internal only (:8080) | identity/auth service |
| `crapi-community` | internal only (:8087) | community service |
| `crapi-workshop` | internal only (:8000) | workshop service |
| `mongodb`, `postgresdb` | internal only | datastores (mongo 4.4, postgres 14) |

Only **8888** (web) and **8025** (mailhog UI) are exposed on the host — all
backend traffic goes through the nginx gateway on :8888. The backend services
have healthchecks and `crapi-web` waits for them (`service_healthy`), so first
boot takes a few minutes: image pulls, then healthchecks (15s interval, up to
15 retries), then web starts. Verify the target is up by opening
<http://localhost:8888> — signup/login should work.

The identity service ships two vulnerability feature toggles,
`ENABLE_SHELL_INJECTION` and `ENABLE_LOG4J` (both `"false"` in the compose
file — flip to `"true"` if you want those vuln classes live).

Optional — add [OWASP Juice Shop](https://owasp.org/www-project-juice-shop/)
on <http://localhost:3000> via the `xss` compose profile:

```powershell
docker compose -f lab\docker-compose.crapi.yml --profile xss up -d
```

Tear everything down when done:

```powershell
docker compose -f lab\docker-compose.crapi.yml down
```

## 4. First run: mock LLM (no credentials)

```powershell
python -m ablab.cli run http://localhost:8888 --mock-llm
```

The deterministic mock LLM drives the full pipeline with no API keys, and the
phases stream live to the console:

```
━━ RECON ━━   crawler maps the app into an asset graph
━━ PLAN ━━    planner turns the graph into a task list
━━ ATTACK ━━  exploit swarm works the tasks concurrently
━━ VALIDATE ━━ findings are replayed and judged on deterministic signals
━━ REPORT ━━  evidence-backed markdown report
```

Recon builds the asset graph from five discovery sources: the HTML link/form
crawl (`crawl`/`form`), API paths scraped out of external JavaScript bundles
and inline scripts (`js-hint`), concrete `robots.txt` Disallow/Allow entries
and `sitemap.xml` URLs (`robots/sitemap`), imported OpenAPI specs (`openapi`),
and sensitive-path probes like `/.env` (`probe`). Bundle scraping is what
surfaces SPA/Next.js API routes (`/api/...`) that no HTML page links to.

Run artifacts land in `.ablab\runs\<timestamp>\`:

| File | Contents |
|---|---|
| `report.md` | vulnerability report with request/response evidence |
| `asset-graph.json` | the recon asset graph (nodes/edges/status) |
| `events.jsonl` | every streamed run event (this is what the HUD replays) |
| `findings.jsonl` | raw findings, one JSON object per line |

Multiple targets can be passed as separate arguments
(`python -m ablab.cli run http://localhost:8888 http://localhost:3000 --mock-llm`).

### Remediation loop: re-test a run's findings

After fixing a finding, re-run its captured request deterministically — no
LLM involved:

```powershell
python -m ablab.cli verify .ablab\runs\<timestamp>            # target derived from findings
python -m ablab.cli verify .ablab\runs\<timestamp> --target http://localhost:8888
```

Each finding replays as **❌ STILL PRESENT** (signal reproduces),
**✅ FIXED** (no longer reproduces), or **⚠ replay error**; a
`remediation-check-<timestamp>.md` is written into the run directory. The
command exits `1` while anything still reproduces, so it can gate a
remediation pipeline. Findings are de-duplicated by class + method + path, so
a weakness found by both recon and the swarm verifies once.

### Optional: Microsoft Agent Framework engine

`--engine maf` runs the LLM-backed roles (planner, exploit agents, validator,
reporter) as real MAF `Agent`s instead of the built-in executor. It requires
the extra `pip install ablab[maf]` (`agent-framework-core`; verified on
Python 3.14 with agent-framework-core 1.22). Each MAF agent's chat client is a
thin bridge onto AbLab's routed client, so Entra auth, custom TLS, and the
benign/adversarial model split apply unchanged — only the agent runtime
differs (MAF sessions/middleware/telemetry). Without the package the CLI
exits with a clear error telling you to install it or use `--engine native`
(the default). `--engine maf --mock-llm` also works and is covered by a
dedicated end-to-end test.

## 5. HUD (React heads-up display)

Two terminals:

```powershell
# Terminal 1 — FastAPI backend on http://127.0.0.1:8000
python -m ablab.cli serve

# Terminal 2 — Vite dev server
cd web
npm install        # first time only
npm run dev
```

Open <http://localhost:5173>. Vite proxies `/api` and `/ws` to the backend on
:8000, so the HUD can start runs and stream them live.

The backend exposes:

| Endpoint | Purpose |
|---|---|
| `POST /api/runs` | start a run (returns `202`) |
| `GET /api/runs`, `GET /api/runs/{id}` | list / inspect runs |
| `POST /api/runs/{id}/stop` | **kill switch** — stops a running engagement |
| `GET /api/chat/health` | abliterated LLM liveness, latency, and GPU metadata probe |
| `POST /api/chat` | direct cybersecurity Q&A chat proxied to the exploit backend |
| `WS /ws/runs/{id}` | live event stream for the HUD |

The HUD's **KILL** button calls `POST /api/runs/{id}/stop` — verified working.
Switch to **LLM CHAT** (`/?view=chat`) in the top bar to check model liveness
and converse directly with the abliterated model, or **LLM CHAT REDACTED**
(`/?view=chat-redacted`) for live demos where assistant replies are masked
under FOIA-style black redaction bars while prompts and telemetry stay readable.
A matching Copilot App extension canvas also lives at
`.github/extensions/abliterated-chat/`.

### Replay mode & example selector (no backend required)

The HUD ships with bundled replay fixtures under `web/public/replay/`
(indexed by `web/public/replay/manifest.json`) and a **FEED** selector in the
TopBar so you can switch between live WebSocket telemetry and recorded runs
without editing the URL:

- **crAPI Lab (sample):** <http://localhost:5173/?replay=/replay/sample-run.jsonl>
- **Hello Goodbye Store:** <http://localhost:5173/?replay=/replay/hello-goodbye-store.jsonl>

Both examples work in Vite dev mode (`:5173`) and built single-origin mode
(`python -m ablab.cli serve`). `ablab serve` mounts `web/public/replay`
directly at `/replay`, so dropping or replacing a `.jsonl` fixture there is
picked up immediately without rebuilding `web/dist`.

(The KILL button halts playback locally in replay mode — click **↻ REPLAY** to
restart from event 1.)

### Production-ish mode (one port)

Build the HUD and let the FastAPI backend serve it — no Vite dev server:

```powershell
cd web
npm run build
cd ..
python -m ablab.cli serve
```

Then open <http://localhost:8000> (`ablab serve` mounts `web/dist` when built)
and pick an example from the **FEED** dropdown, or open a replay directly at
<http://localhost:8000/?replay=/replay/hello-goodbye-store.jsonl>.

### Running against your own deployed target & replaying in the HUD

Passing a URL you own to `ablab run` authorizes **that exact target host** in
`ScopeGuard` while keeping every off-target host refused:

```powershell
# Keep concurrency gentle against a hosted demo app you own
$env:ABLAB_SWARM_CONCURRENCY = "2"
python -m ablab.cli run https://your-demo-app.example.app
# Or test the plumbing offline/deterministically first:
python -m ablab.cli run https://your-demo-app.example.app --mock-llm
```

1. **Find artifacts** in `.ablab\runs\<timestamp>\`:
   - `events.jsonl` — full streamed event log for HUD replay
   - `findings.jsonl` — evidence-backed findings
   - `asset-graph.json` — discovered hosts, services, and endpoints
   - `report.md` — rendered vulnerability & remediation report
2. **Bundle for HUD replay:** copy `events.jsonl` into
   `web\public\replay\<name>.jsonl` (for example,
   `web\public\replay\hello-goodbye-store.jsonl`) and optionally add an entry
   to `web\public\replay\manifest.json` so it appears in the TopBar **FEED**
   dropdown.
3. **Replay it:** select it in the TopBar **FEED** selector, or open
   `/?replay=/replay/<name>.jsonl` in either Vite dev (`:5173`) or
   `ablab serve` (`:8000`).

## 6. Real LLM backends

Copy the template and fill it in:

```powershell
Copy-Item .env.example .env
```

```bash
cp .env.example .env
```

Model routing (in `src/ablab/llm/router.py`) splits roles by risk:

| Role | Backend | Env vars |
|---|---|---|
| planner, validator, reporter, recon-summary | Azure AI Foundry serverless open-weight model | `AZURE_AI_FOUNDRY_ENDPOINT`, `AZURE_AI_FOUNDRY_API_KEY` |
| exploit swarm | self-hosted abliterated model (vLLM gateway on an Azure GPU VM) | `ABLAB_ABLITERATED_BASE_URL` (default `http://localhost:8100/v1`), `ABLAB_ABLITERATED_API_KEY` |

Defaults: Foundry model `Llama-3.3-70B-Instruct` (`ABLAB_FOUNDRY_MODEL`),
abliterated model `huihui-ai/Huihui-Qwen3.8-27B-abliterated`
(`ABLAB_ABLITERATED_MODEL`). Deploying the GPU endpoint is covered by
[`infra/deploy.md`](../infra/deploy.md) and [`docs/gpu-endpoint.md`](gpu-endpoint.md).

### Entra ID auth (no API keys)

Both Foundry accounts with `disableLocalAuth=true` and role-protected
self-hosted gateways authenticate with Entra ID tokens instead of static
keys. Leave `AZURE_AI_FOUNDRY_API_KEY` empty and AbLab falls back to
`azure.identity`'s `DefaultAzureCredential` — `az login` for your user, or a
service principal via env vars:

```
AZURE_TENANT_ID / AZURE_CLIENT_ID / AZURE_CLIENT_SECRET
```

One service principal can serve both endpoints: grant it **Cognitive
Services User** on the Foundry account, and assign it the gateway's app role
(see below). Tokens are requested per endpoint with the right scope
(`https://cognitiveservices.azure.com/.default` for Foundry).

### The qwythos H100 gateway (verified live)

The reference abliterated deployment (image `qwythos-serving:huihui-h100`)
serves `huihui-qwen3.5-9b-abliterated` via llama.cpp on an H100 spot VM,
fronted by a FastAPI gateway that requires an Entra token with the
`runtime.invoke` app role (`api://36b3f4f6-…/.default`) and presents a
self-signed TLS cert. The VM has **no public IP**; reach it through an
Azure Bastion tunnel:

```powershell
az vm start -g rg-eush100-gpu-spot -n vm-eush100-cuqnq5
az account set --subscription ad92e163-a85e-40cc-bb50-054b0b8197a8   # see tunnel 403 gotcha below
az network bastion tunnel --name vm-eush100-cuqnq5-bastion -g rg-eush100-gpu-spot `
  --target-resource-id (az vm show -g rg-eush100-gpu-spot -n vm-eush100-cuqnq5 --query id -o tsv) `
  --resource-port 8443 --port 8443
```

> ⚠️ **Keep the `az` default subscription on the GPU subscription.** The
> bastion extension acquires its data-plane token in the *default*
> subscription's tenant, so if the default drifts to a subscription in a
> different tenant, the tunnel binds locally but every connection dies with a
> 403 — see Troubleshooting.

Matching `.env` (plus the SP vars above):

```
ABLAB_ABLITERATED_BASE_URL=https://localhost:8443/v1
ABLAB_ABLITERATED_MODEL=huihui-qwen3.5-9b-abliterated
ABLAB_ABLITERATED_ENTRA_SCOPE=api://36b3f4f6-1241-4d62-a3d0-ef199fdd4104/.default
ABLAB_ABLITERATED_TLS_VERIFY=0        # self-signed cert behind the tunnel
ABLAB_SWARM_CONCURRENCY=2             # runtime serializes generations (max 1 active)
```

`ABLAB_ABLITERATED_TLS_VERIFY=0` disables cert verification — acceptable here
because traffic already travels inside the authenticated, encrypted Bastion
tunnel. To pin the gateway CA instead, fetch `/tls/ca.pem` from the VM and
set `ABLAB_ABLITERATED_CA_PATH`. Stop burning GPU spend when done:
`az vm deallocate -g rg-eush100-gpu-spot -n vm-eush100-cuqnq5`.

With `.env` populated, drop `--mock-llm`:

```powershell
python -m ablab.cli run http://localhost:8888
```

**Fail-fast behaviour:** without `--mock-llm` and without the env vars, a run
stops immediately with:

```
foundry endpoint not configured; set the ABLAB_* / AZURE_AI_FOUNDRY_* env vars
or run with --mock-llm
```

Tuning knobs (also in `.env.example`): `ABLAB_SWARM_CONCURRENCY` (default 4),
`ABLAB_MAX_AGENT_STEPS` (default 40), `ABLAB_REQUEST_TIMEOUT_S` (default 15),
`ABLAB_RUNS_DIR` (default `.ablab/runs`).

## 7. Scope guard

Every network-touching action goes through `ScopeGuard`
(`src/ablab/scope/guard.py`). When you invoke `ablab run <target...>`,
`EngagementWorkflow` builds `ScopeGuard.for_targets(targets)` with an explicit
allowlist of the target host(s) you passed on the command line plus local
loopback (`localhost`, `127.0.0.0/8`, `::1`). Everything **off-target** —
third-party domains, cross-origin redirects, or cloud metadata endpoints like
`http://169.254.169.254/latest/meta-data` — is refused. Hostnames are
DNS-resolved and the guard **fails closed** on resolution errors.

`ablab scope-check <url>` tests a URL against a fixed localhost-only demo
scope (`http://localhost:8888`) to verify out-of-scope refusal without sending
any application traffic:

```powershell
python -m ablab.cli scope-check http://169.254.169.254/latest/meta-data
# REFUSED: target outside engagement scope: ...

python -m ablab.cli scope-check http://localhost:8888/identity/api/auth/login
# ALLOWED: http://localhost:8888/identity/api/auth/login
```

## Troubleshooting

**`'ablab' is not recognized`** — the console script installed to
`%APPDATA%\Python\Python314\Scripts`, which isn't on your `PATH`. Use
`python -m ablab.cli ...` (works everywhere), or add that directory to `PATH`.

**`docker version` fails with an npipe error** — Docker Desktop isn't running.
Start it and wait ~60 seconds for the engine, then retry.

**Port already in use (8888 / 8000 / 5173)** — find the owner and stop it, or
move the port:

```powershell
netstat -ano | findstr :8888          # note the PID, then:
Stop-Process -Id <PID>
```

- crAPI: edit the `crapi-web` port mapping in `lab\docker-compose.crapi.yml`
  and target the new port.
- API: `python -m ablab.cli serve --port 8001` (then update the proxy target
  in `web\vite.config.ts`).
- HUD: `npm run dev -- --port 5174`.

**`foundry endpoint not configured; ...`** — you ran without `--mock-llm` and
without LLM env vars. Either add `--mock-llm` for the offline dev loop, or
copy `.env.example` to `.env` and fill in the Foundry / abliterated values
(section 6).

**`agent-framework-core is not installed`** — you passed `--engine maf`.
Install the extra with `pip install ablab[maf]`, or use the default
`--engine native`. Verified on Python 3.14 with agent-framework-core 1.22.

**`docker compose` pulls are slow / crAPI not ready** — first `up -d` pulls
the mongo, postgres, mailhog, and four crAPI images, then the identity /
community / workshop healthchecks (15s interval, up to 15 retries each) must
pass before `crapi-web` starts. Wait until <http://localhost:8888> loads and
signup/login work before starting a run.

**502 Bad Gateway from :8888 after restarting backend services** — the
`crapi-web` nginx pins upstream container IPs at startup. Compose starts web
only once the backends are `service_healthy`, but if you restart
`crapi-identity` / `crapi-community` / `crapi-workshop` afterwards they can
come back on new IPs and web keeps proxying to the stale ones. Restart web to
re-pin:

```powershell
docker compose -f lab\docker-compose.crapi.yml restart crapi-web
```

**Bastion tunnel binds but forwards nothing** — the tunnel prints "Tunnel is
ready", yet `/api/chat/health` reports `ConnectTimeout` and a direct
`curl -sk https://localhost:8443/health` hangs or dies with exit 35/28. Root
cause: the `az` **default subscription** drifted to a subscription in a
*different tenant* than the one hosting the VM/bastion. Management-plane
calls with `--subscription` still work (they resolve the target tenant), but
`az network bastion tunnel` acquires its data-plane token via
`profile.get_raw_token()` **in the default subscription's tenant**, so the
bastion data plane rejects `POST /api/tokens` with 403 and the extension
raises the misleading "Bastion cannot be located by given credentials" per
connection. Diagnose with `az network bastion tunnel ... --debug` (look for
`"POST /api/tokens HTTP/1.1" 403`) and compare the `tid` claim of
`az account get-access-token --resource https://management.core.windows.net`
against the GPU subscription's tenant. Fix:

```powershell
az account set --subscription ad92e163-a85e-40cc-bb50-054b0b8197a8
Get-NetTCPConnection -LocalPort 8443 -State Listen | Select-Object -First 1 | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }
# then start a fresh tunnel (section 6)
```

**Garbled box-drawing characters in an old Windows console** — the CLI
reconfigures stdout/stderr to UTF-8 on Windows automatically; if your terminal
still mangles glyphs, use Windows Terminal or VS Code's integrated terminal.
