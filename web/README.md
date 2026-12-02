# AbLab // Ops HUD (`web/`)

Cyber-ops HUD for AbLab — the agentic penetration-testing platform that attacks a
deliberately vulnerable lab app (OWASP crAPI) with a swarm of Microsoft Agent
Framework agents and shows it live.

Near-black "blacksite" theme (#05080a), neon cyan (#00e5ff) + phosphor green
(#39ff88) accents, red (#ff3355) attack/vuln states, JetBrains Mono HUD
typography, scanline/CRT vignette overlay.

## Quick start

```powershell
cd web
npm install
npm run dev
```

- **Live mode** (default): <http://localhost:5173/?run=default> — connects to
  `ws://localhost:5173/ws/runs/{run_id}`, proxied by Vite to the FastAPI backend
  on `localhost:8000`.
- **LLM Chat views**: switch in the TopBar or deep-link directly to
  <http://localhost:5173/?view=chat> (**LLM Chat**) or
  <http://localhost:5173/?view=chat-redacted> (**LLM Chat Redacted**, which
  masks assistant replies under CIA FOIA-style blackout bars for live demos).
- **Replay mode** (no backend needed):
  <http://localhost:5173/?replay=/replay/sample-run.jsonl> or
  <http://localhost:5173/?replay=/replay/hello-goodbye-store.jsonl> — or switch
  between Live Stream and bundled examples directly from the TopBar **FEED**
  selector. Replay examples are indexed in `public/replay/manifest.json`.

Other commands:

```powershell
npm run build     # tsc --noEmit (strict) + vite production build
npm run preview   # serve the production build
```

## Architecture

```
src/
  lib/
    events.ts       Typed event model mirroring docs/event-schema.md (v1) and a
                    pure reduceEvent(): event stream -> RunState (nodes/edges
                    maps, activity feed, findings, logs, current phase).
    store.ts        Zustand store: RunState + connection status, event-rate
                    window, kill flag. ingest() applies reduceEvent per event.
    replays.ts      Replay example catalog loader (/replay/manifest.json) with
                    built-in defaults for crAPI Lab and Hello Goodbye Store.
    connection.ts   Feed driver. ?replay=<path> fetches a static JSONL file and
                    drips events scaled from their recorded timestamps;
                    otherwise opens a WebSocket to /ws/runs/{run_id} with
                    backoff reconnect. Supports live switching between Live
                    Stream and bundled replay examples. killRun() POSTs
                    /api/runs/{id}/stop in live mode and halts playback locally
                    in replay mode.
  components/
    TopBar.tsx        Logo mark, 3-view switcher (OPS HUD / LLM CHAT /
                      LLM CHAT REDACTED), run id, scope, mode badge, live ev/s
                      counter, big red KILL switch.
    AbliteratedChat.tsx Direct chat console for the self-hosted abliterated LLM
                      (health probe, telemetry sidebar, markdown rendering,
                      localStorage transcript, and FOIA blackout redaction mode).
    PhaseTracker.tsx  recon → plan → attack → validate → report step tracker,
                      lit by run.phase events.
    AssetGraph.tsx    react-flow canvas. Custom node per kind
                      (host/service/endpoint/param/role/vuln) with per-status
                      styling: discovered = dim outline, mapped = cyan,
                      scanning = pulsing cyan, attacking = pulsing amber,
                      vulnerable = glowing red, tested-clean = dim green.
                      attack-path edges get animated dashes + red glow.
                      Simple layered auto-layout (host → service → endpoint →
                      param left to right; vuln badges hover above their
                      endpoint); nodes animate in with framer-motion.
    SwarmFeed.tsx     Scrolling agent.thought / tool.call / tool.result /
                      attack.* feed with agent chips and per-type colors;
                      auto-scrolls, pauses on hover.
    FindingsBoard.tsx Card per finding.created: severity badge
                      (critical/high/medium/low/info scale), vuln_class tag,
                      resolved endpoint label, expandable request/response/
                      payload evidence, confirmed checkmark.
    LogStream.tsx     Phosphor-green terminal strip for `log` events.
public/
  replay/sample-run.jsonl   Handcrafted sample run: 1 host, 2 services,
                            8 endpoints, 4 params, 1 role, ~10 thoughts/tool
                            calls, 3 attacks (2 success), 3 findings (critical
                            IDOR, high NoSQLi, medium misconfig) with evidence,
                            phase transitions, run.completed.
```

## Data contract

Envelope: `{ type, run_id, ts, seq, payload }`. `graph.node` is upsert-by-id,
`graph.edge` is insert-if-absent, `seq` is monotonically increasing per run.
See `docs/event-schema.md` for the authoritative payload table.
