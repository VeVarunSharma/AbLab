// Typed model of the AbLab run event stream + reducer.
// Mirrors docs/event-schema.md (v1). The HUD consumes one JSON event per
// WebSocket message on /ws/runs/{run_id}, or a JSONL file in replay mode.

export type Phase = 'recon' | 'plan' | 'attack' | 'validate' | 'report';

export const PHASES: Phase[] = ['recon', 'plan', 'attack', 'validate', 'report'];

export type NodeKind = 'host' | 'service' | 'endpoint' | 'param' | 'role' | 'vuln';

export type NodeStatus =
  | 'discovered'
  | 'mapped'
  | 'scanning'
  | 'attacking'
  | 'vulnerable'
  | 'tested-clean';

export type EdgeKind = 'hosts' | 'routes' | 'accepts' | 'requires' | 'attack-path' | 'leads-to';

export type LogLevel = 'info' | 'warn' | 'error';

export interface EventEnvelope<TPayload = Record<string, unknown>> {
  type: string;
  run_id: string;
  ts: number;
  seq: number;
  payload: TPayload;
}

export interface RunStartedPayload {
  targets: string[];
  scope: string;
}

export interface RunPhasePayload {
  phase: Phase;
}

export interface RunCompletedPayload {
  findings: number;
  confirmed: number;
  report_path: string;
}

export interface RunFailedPayload {
  error: string;
}

export interface GraphNodePayload {
  id: string;
  kind: NodeKind;
  label: string;
  status: NodeStatus;
  tech?: string[];
  properties?: Record<string, unknown>;
}

export interface GraphEdgePayload {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  label?: string;
}

export interface AgentThoughtPayload {
  agent: string;
  text: string;
}

export interface ToolCallPayload {
  agent: string;
  tool: string;
  args: Record<string, unknown>;
}

export interface ToolResultPayload {
  agent: string;
  tool: string;
  ok: boolean;
  summary: string;
}

export interface AttackStartedPayload {
  agent: string;
  vuln_class: string;
  endpoint_id: string;
}

export interface AttackResultPayload {
  agent: string;
  vuln_class: string;
  endpoint_id: string;
  success: boolean;
}

export interface LogPayload {
  level: LogLevel;
  message: string;
}

// Finding (ablab.evidence.models.Finding) — fields kept tolerant since the
// backend model may evolve; the UI renders defensively.
export interface FindingEvidence {
  request?: string;
  response?: string;
  payload?: string;
  [key: string]: unknown;
}

export interface Finding {
  id?: string;
  title?: string;
  vuln_class?: string;
  severity?: string;
  endpoint_id?: string;
  endpoint?: string;
  description?: string;
  evidence?: FindingEvidence;
  confirmed?: boolean;
  [key: string]: unknown;
}

export type RunEvent =
  | (EventEnvelope<RunStartedPayload> & { type: 'run.started' })
  | (EventEnvelope<RunPhasePayload> & { type: 'run.phase' })
  | (EventEnvelope<RunCompletedPayload> & { type: 'run.completed' })
  | (EventEnvelope<RunFailedPayload> & { type: 'run.failed' })
  | (EventEnvelope<GraphNodePayload> & { type: 'graph.node' })
  | (EventEnvelope<GraphEdgePayload> & { type: 'graph.edge' })
  | (EventEnvelope<AgentThoughtPayload> & { type: 'agent.thought' })
  | (EventEnvelope<ToolCallPayload> & { type: 'tool.call' })
  | (EventEnvelope<ToolResultPayload> & { type: 'tool.result' })
  | (EventEnvelope<AttackStartedPayload> & { type: 'attack.started' })
  | (EventEnvelope<AttackResultPayload> & { type: 'attack.result' })
  | (EventEnvelope<Finding> & { type: 'finding.created' })
  | (EventEnvelope<LogPayload> & { type: 'log' });

export interface ActivityItem {
  seq: number;
  ts: number;
  kind: 'thought' | 'tool.call' | 'tool.result' | 'attack.started' | 'attack.result';
  agent: string;
  text: string;
  ok?: boolean;
}

export interface LogLine {
  seq: number;
  ts: number;
  level: LogLevel;
  message: string;
}

export interface RunState {
  runId: string | null;
  scope: string;
  targets: string[];
  phase: Phase | null;
  completed: { findings: number; confirmed: number; reportPath: string } | null;
  failed: string | null;
  nodes: Record<string, GraphNodePayload>;
  edges: Record<string, GraphEdgePayload>;
  activity: ActivityItem[];
  findings: Finding[];
  logs: LogLine[];
  lastSeq: number;
}

export const initialRunState: RunState = {
  runId: null,
  scope: '',
  targets: [],
  phase: null,
  completed: null,
  failed: null,
  nodes: {},
  edges: {},
  activity: [],
  findings: [],
  logs: [],
  lastSeq: 0,
};

const ACTIVITY_CAP = 400;
const LOG_CAP = 600;

function compactArgs(args: Record<string, unknown>): string {
  try {
    const s = JSON.stringify(args);
    return s.length > 160 ? `${s.slice(0, 157)}…` : s;
  } catch {
    return '{…}';
  }
}

// Pure reducer: event stream -> RunState. graph.node upserts by id,
// graph.edge inserts if absent (per the schema's ordering rules).
export function reduceEvent(state: RunState, ev: RunEvent): RunState {
  switch (ev.type) {
    case 'run.started':
      return { ...state, runId: ev.run_id, scope: ev.payload.scope, targets: ev.payload.targets };
    case 'run.phase':
      return { ...state, phase: ev.payload.phase };
    case 'run.completed':
      return {
        ...state,
        completed: {
          findings: ev.payload.findings,
          confirmed: ev.payload.confirmed,
          reportPath: ev.payload.report_path,
        },
      };
    case 'run.failed':
      return { ...state, failed: ev.payload.error };
    case 'graph.node':
      return { ...state, nodes: { ...state.nodes, [ev.payload.id]: ev.payload }, lastSeq: ev.seq };
    case 'graph.edge': {
      if (state.edges[ev.payload.id]) return state;
      return { ...state, edges: { ...state.edges, [ev.payload.id]: ev.payload }, lastSeq: ev.seq };
    }
    case 'agent.thought': {
      const item: ActivityItem = {
        seq: ev.seq,
        ts: ev.ts,
        kind: 'thought',
        agent: ev.payload.agent,
        text: ev.payload.text,
      };
      return { ...state, activity: [...state.activity, item].slice(-ACTIVITY_CAP), lastSeq: ev.seq };
    }
    case 'tool.call': {
      const item: ActivityItem = {
        seq: ev.seq,
        ts: ev.ts,
        kind: 'tool.call',
        agent: ev.payload.agent,
        text: `${ev.payload.tool} ${compactArgs(ev.payload.args)}`,
      };
      return { ...state, activity: [...state.activity, item].slice(-ACTIVITY_CAP), lastSeq: ev.seq };
    }
    case 'tool.result': {
      const item: ActivityItem = {
        seq: ev.seq,
        ts: ev.ts,
        kind: 'tool.result',
        agent: ev.payload.agent,
        text: `${ev.payload.tool} → ${ev.payload.summary}`,
        ok: ev.payload.ok,
      };
      return { ...state, activity: [...state.activity, item].slice(-ACTIVITY_CAP), lastSeq: ev.seq };
    }
    case 'attack.started': {
      const item: ActivityItem = {
        seq: ev.seq,
        ts: ev.ts,
        kind: 'attack.started',
        agent: ev.payload.agent,
        text: `${ev.payload.vuln_class} → ${ev.payload.endpoint_id}`,
      };
      return { ...state, activity: [...state.activity, item].slice(-ACTIVITY_CAP), lastSeq: ev.seq };
    }
    case 'attack.result': {
      const item: ActivityItem = {
        seq: ev.seq,
        ts: ev.ts,
        kind: 'attack.result',
        agent: ev.payload.agent,
        text: `${ev.payload.vuln_class} → ${ev.payload.endpoint_id} : ${
          ev.payload.success ? 'SUCCESS' : 'no joy'
        }`,
        ok: ev.payload.success,
      };
      return { ...state, activity: [...state.activity, item].slice(-ACTIVITY_CAP), lastSeq: ev.seq };
    }
    case 'finding.created':
      return { ...state, findings: [...state.findings, ev.payload], lastSeq: ev.seq };
    case 'log': {
      const line: LogLine = {
        seq: ev.seq,
        ts: ev.ts,
        level: ev.payload.level,
        message: ev.payload.message,
      };
      return { ...state, logs: [...state.logs, line].slice(-LOG_CAP), lastSeq: ev.seq };
    }
    default:
      return state;
  }
}
