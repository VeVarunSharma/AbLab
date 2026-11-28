# AbLab run event schema (v1)

The core loop publishes events on `ablab.events.EventBus`. The FastAPI backend
forwards them on `GET /ws/runs/{run_id}` (WebSocket, one JSON event per
message). The HUD consumes them. Every run also persists them to
`.ablab/runs/<run_id>/events.jsonl` for replay.

Envelope (`ablab.events.Event`):

```json
{ "type": "graph.node", "run_id": "a1b2c3d4e5", "ts": 1732800000.0, "seq": 42, "payload": { } }
```

## Event types and payloads

| type | payload |
|---|---|
| `run.started` | `{ "targets": [string], "scope": string }` |
| `run.phase` | `{ "phase": "recon" \| "plan" \| "attack" \| "validate" \| "report" }` |
| `run.completed` | `{ "findings": int, "confirmed": int, "report_path": string }` |
| `run.failed` | `{ "error": string }` |
| `graph.node` | `{ "id": string, "kind": "host"\|"service"\|"endpoint"\|"param"\|"role"\|"vuln", "label": string, "status": "discovered"\|"mapped"\|"scanning"\|"attacking"\|"vulnerable"\|"tested-clean", "tech": [string], "properties": object }` |
| `graph.edge` | `{ "id": string, "source": string, "target": string, "kind": "hosts"\|"routes"\|"accepts"\|"requires"\|"attack-path"\|"leads-to", "label": string }` |
| `agent.thought` | `{ "agent": string, "text": string }` |
| `tool.call` | `{ "agent": string, "tool": string, "args": object }` |
| `tool.result` | `{ "agent": string, "tool": string, "ok": bool, "summary": string }` |
| `attack.started` | `{ "agent": string, "vuln_class": string, "endpoint_id": string }` |
| `attack.result` | `{ "agent": string, "vuln_class": string, "endpoint_id": string, "success": bool }` |
| `finding.created` | Finding model (`ablab.evidence.models.Finding`) as JSON |
| `log` | `{ "level": "info"\|"warn"\|"error", "message": string }` |

Ordering: `seq` is monotonically increasing per run. Consumers should treat
`graph.node` as upsert-by-id and `graph.edge` as insert-if-absent.
