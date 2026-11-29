import { useCallback, useEffect, useMemo } from 'react';
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { motion } from 'framer-motion';
import type {
  EdgeKind,
  GraphEdgePayload,
  GraphNodePayload,
  NodeKind,
  NodeStatus,
} from '../lib/events';
import { useHudStore } from '../lib/store';

type EdgeIntensity = 'idle' | 'scanning' | 'attacking' | 'breach' | 'clean';

type HudNodeData = {
  kind: NodeKind;
  label: string;
  status: NodeStatus;
  tech: string[];
  severity?: string;
  focused: boolean;
  dimmed: boolean;
} & Record<string, unknown>;

type HudEdgeData = {
  kind: EdgeKind;
  tag?: string;
  intensity: EdgeIntensity;
  highlighted: boolean;
  dimmed: boolean;
} & Record<string, unknown>;

type HudFlowNode = Node<HudNodeData>;
type HudFlowEdge = Edge<HudEdgeData>;

const KIND_TAG: Record<NodeKind, string> = {
  host: 'HOST',
  service: 'SVC',
  endpoint: 'API',
  param: 'PRM',
  role: 'ROLE',
  vuln: 'BREACH',
};

const KIND_WIDTH: Record<NodeKind, number> = {
  host: 215,
  service: 230,
  endpoint: 276,
  param: 185,
  role: 215,
  vuln: 236,
};

const STATUS_LABEL: Record<NodeStatus, string> = {
  discovered: 'DISCOVERED',
  mapped: 'MAPPED',
  scanning: 'SCANNING',
  attacking: 'ATTACKING',
  vulnerable: 'COMPROMISED',
  'tested-clean': 'SECURE',
};

const STATUS_STYLE: Record<
  NodeStatus,
  {
    border: string;
    accent: string;
    orb: string;
    orbGlow: string;
    cardShadow: string;
    text: string;
    pulse: boolean;
    brackets: boolean;
  }
> = {
  discovered: {
    border: 'border-white/15',
    accent: '#5c7771',
    orb: 'bg-[#5c7771]',
    orbGlow: '0 0 6px rgba(92,119,113,0.45)',
    cardShadow: '0 6px 18px rgba(0,0,0,0.45)',
    text: 'text-hud-dim',
    pulse: false,
    brackets: false,
  },
  mapped: {
    border: 'border-hud-cyan/55',
    accent: '#37d8ff',
    orb: 'bg-hud-cyan',
    orbGlow: '0 0 10px rgba(55,216,255,0.85)',
    cardShadow: '0 8px 22px rgba(0,0,0,0.5), 0 0 14px rgba(55,216,255,0.14)',
    text: 'text-hud-cyan',
    pulse: false,
    brackets: false,
  },
  scanning: {
    border: 'border-hud-cyan',
    accent: '#37d8ff',
    orb: 'bg-hud-cyan',
    orbGlow: '0 0 12px rgba(55,216,255,0.95)',
    cardShadow: '0 8px 24px rgba(0,0,0,0.55), 0 0 22px rgba(55,216,255,0.34)',
    text: 'text-hud-cyan',
    pulse: true,
    brackets: true,
  },
  attacking: {
    border: 'border-hud-amber',
    accent: '#ffc24d',
    orb: 'bg-hud-amber',
    orbGlow: '0 0 14px rgba(255,194,77,0.95)',
    cardShadow: '0 8px 24px rgba(0,0,0,0.6), 0 0 24px rgba(255,194,77,0.38)',
    text: 'text-hud-amber',
    pulse: true,
    brackets: true,
  },
  vulnerable: {
    border: 'border-hud-red',
    accent: '#ff4d63',
    orb: 'bg-hud-red',
    orbGlow: '0 0 14px rgba(255,77,99,1)',
    cardShadow: '0 10px 28px rgba(0,0,0,0.65), 0 0 26px rgba(255,77,99,0.42)',
    text: 'text-hud-red',
    pulse: true,
    brackets: true,
  },
  'tested-clean': {
    border: 'border-hud-green/60',
    accent: '#33f0a3',
    orb: 'bg-hud-green',
    orbGlow: '0 0 11px rgba(51,240,163,0.9)',
    cardShadow: '0 8px 22px rgba(0,0,0,0.5), 0 0 16px rgba(51,240,163,0.18)',
    text: 'text-hud-green',
    pulse: false,
    brackets: false,
  },
};

const HTTP_VERB_CLS: Record<string, string> = {
  GET: 'border-hud-cyan/45 bg-hud-cyan/15 text-hud-cyan',
  POST: 'border-hud-amber/50 bg-hud-amber/15 text-hud-amber',
  PUT: 'border-hud-orange/50 bg-hud-orange/15 text-hud-orange',
  PATCH: 'border-hud-orange/50 bg-hud-orange/15 text-hud-orange',
  DELETE: 'border-hud-red/55 bg-hud-red/18 text-hud-red',
};

function splitEndpointLabel(label: string): { verb: string | null; rest: string } {
  const match = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(.+)$/i.exec(label);
  if (!match) return { verb: null, rest: label };
  return { verb: match[1].toUpperCase(), rest: match[2] };
}

function HudNode({ data }: NodeProps<HudFlowNode>) {
  const st = STATUS_STYLE[data.status];
  const isVuln = data.kind === 'vuln';
  const epParts = data.kind === 'endpoint' ? splitEndpointLabel(data.label) : null;
  const showBrackets = st.brackets || data.focused;

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.86 }}
      animate={{ opacity: data.dimmed ? 0.34 : 1, scale: 1 }}
      transition={{ duration: 0.3, ease: 'easeOut' }}
      style={{
        width: KIND_WIDTH[data.kind],
        boxShadow: data.focused
          ? `${st.cardShadow}, 0 0 0 1.5px #37d8ff, 0 0 28px rgba(55,216,255,0.45)`
          : st.cardShadow,
        color: st.accent,
      }}
      className={`hud-node-shell cursor-pointer rounded-[6px] border bg-[#071014]/95 ${
        st.border
      } ${showBrackets ? 'hud-node-brackets' : ''}`}
    >
      {/* Top gradient hairline inside node */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[2px] rounded-t-[6px]"
        style={{
          background: `linear-gradient(90deg, transparent, ${st.accent}, transparent)`,
          opacity: data.status === 'discovered' ? 0.35 : 0.9,
        }}
      />

      {/* Radar sweep highlight for actively scanning nodes */}
      {data.status === 'scanning' && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[6px]">
          <div
            className="hud-scan-sweep absolute inset-y-0 w-1/2"
            style={{
              background:
                'linear-gradient(90deg, transparent, rgba(55,216,255,0.16), transparent)',
            }}
          />
        </div>
      )}

      {/* Primary handles first so default routing always exits Right -> enters Left */}
      <Handle
        id="left-in"
        type="target"
        position={Position.Left}
        style={{ background: st.accent }}
        className="!h-2 !w-2 !border !border-[#04070a]"
      />
      <Handle
        id="right-out"
        type="source"
        position={Position.Right}
        style={{ background: st.accent }}
        className="!h-2 !w-2 !border !border-[#04070a]"
      />
      {/* Reverse-flow handles used only for backwards edges (e.g. endpoint -> role) */}
      <Handle
        id="left-out"
        type="source"
        position={Position.Left}
        style={{ opacity: 0, pointerEvents: 'none' }}
        className="!h-1.5 !w-1.5 !border-0"
      />
      <Handle
        id="right-in"
        type="target"
        position={Position.Right}
        style={{ opacity: 0, pointerEvents: 'none' }}
        className="!h-1.5 !w-1.5 !border-0"
      />

      <div className="relative px-2.5 pb-2 pt-2">
        {/* Top micro-header: glowing status orb + kind chip + status */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="relative flex h-2.5 w-2.5 items-center justify-center">
              {st.pulse && (
                <span
                  className={`hud-beacon-ring absolute inset-0 rounded-full ${st.orb}`}
                />
              )}
              <span
                className={`relative h-2 w-2 rounded-full ${st.orb}`}
                style={{ boxShadow: st.orbGlow }}
              />
            </span>
            <span
              className={`rounded-[3px] border px-1.5 py-px font-display text-[8.5px] font-bold tracking-[0.16em] ${
                isVuln
                  ? 'border-hud-red/70 bg-hud-red/20 text-hud-red'
                  : 'border-white/10 bg-white/[0.04] text-hud-text'
              }`}
            >
              {KIND_TAG[data.kind]}
            </span>
            {isVuln && data.severity && (
              <span className="rounded-[3px] border border-hud-red/60 bg-hud-red/15 px-1 py-px font-display text-[8px] font-bold uppercase tracking-[0.12em] text-hud-red">
                {data.severity}
              </span>
            )}
          </div>
          <span className={`font-display text-[8px] font-semibold tracking-[0.16em] ${st.text}`}>
            {STATUS_LABEL[data.status]}
          </span>
        </div>

        {/* Main node label */}
        <div className="mt-1.5 flex items-center gap-1.5">
          {epParts?.verb && (
            <span
              className={`shrink-0 rounded-[3px] border px-1 py-px font-display text-[8.5px] font-bold tracking-[0.08em] ${
                HTTP_VERB_CLS[epParts.verb] ?? 'border-white/15 bg-white/5 text-hud-text'
              }`}
            >
              {epParts.verb}
            </span>
          )}
          <span
            className={`truncate text-[11px] font-medium leading-tight ${
              isVuln ? 'text-hud-bright' : 'text-hud-bright/95'
            }`}
            title={data.label}
          >
            {epParts ? epParts.rest : data.label}
          </span>
        </div>

        {/* Tech tags */}
        {data.tech.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {data.tech.slice(0, 3).map((t) => (
              <span
                key={t}
                className="rounded-[3px] border border-white/[0.07] bg-black/45 px-1.5 py-px text-[8.5px] text-hud-dim"
              >
                {t}
              </span>
            ))}
          </div>
        )}
      </div>
    </motion.div>
  );
}

const EDGE_PALETTE: Record<
  EdgeIntensity,
  { stroke: string; glow: string; width: number; animated: boolean; packet: boolean }
> = {
  idle: {
    stroke: '#1e3a42',
    glow: 'rgba(55, 216, 255, 0.12)',
    width: 1.2,
    animated: false,
    packet: false,
  },
  clean: {
    stroke: 'rgba(51, 240, 163, 0.52)',
    glow: 'rgba(51, 240, 163, 0.2)',
    width: 1.4,
    animated: false,
    packet: false,
  },
  scanning: {
    stroke: '#37d8ff',
    glow: 'rgba(55, 216, 255, 0.3)',
    width: 1.7,
    animated: true,
    packet: false,
  },
  attacking: {
    stroke: '#ffc24d',
    glow: 'rgba(255, 194, 77, 0.36)',
    width: 2.1,
    animated: true,
    packet: true,
  },
  breach: {
    stroke: '#ff4d63',
    glow: 'rgba(255, 77, 99, 0.42)',
    width: 2.3,
    animated: true,
    packet: true,
  },
};

function CyberEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  markerEnd,
}: EdgeProps<HudFlowEdge>) {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    curvature: 0.28,
  });

  const intensity: EdgeIntensity = data?.intensity ?? 'idle';
  const pal = EDGE_PALETTE[intensity];
  const isAttackPath = data?.kind === 'attack-path' || data?.kind === 'leads-to';
  const highlighted = Boolean(data?.highlighted);
  const dimmed = Boolean(data?.dimmed);
  const opacity = dimmed ? 0.18 : 1;

  const activeStroke = highlighted && intensity === 'idle' ? '#37d8ff' : pal.stroke;
  const activeWidth = highlighted ? Math.max(pal.width, 2) : pal.width;
  const motionPathId = `hud-mpath-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  return (
    <>
      {pal.packet && !dimmed && (
        <defs>
          <path id={motionPathId} d={edgePath} />
        </defs>
      )}

      {/* Ambient neon beam halo for active/breach/highlighted edges */}
      {(intensity !== 'idle' || highlighted) && (
        <path
          d={edgePath}
          fill="none"
          stroke={highlighted && intensity === 'idle' ? 'rgba(55,216,255,0.28)' : pal.glow}
          strokeWidth={activeWidth + 5}
          strokeLinecap="round"
          style={{ opacity }}
        />
      )}

      {/* Main crisp fiber path */}
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        className={
          pal.animated
            ? intensity === 'scanning'
              ? 'hud-edge-flow-slow'
              : 'hud-edge-flow'
            : undefined
        }
        style={{
          stroke: activeStroke,
          strokeWidth: activeWidth,
          strokeDasharray: pal.animated ? (isAttackPath ? '8 5' : '6 6') : undefined,
          opacity,
        }}
      />

      {/* Animated exploit/probe packet travelling along active attack & breach beams */}
      {pal.packet && !dimmed && (
        <circle
          key={`${motionPathId}-${intensity}-${edgePath}`}
          r={isAttackPath ? 3.4 : 2.6}
          fill={intensity === 'breach' ? '#ff93a2' : '#ffe29c'}
          stroke={activeStroke}
          strokeWidth={1.2}
        >
          <animateMotion
            dur={intensity === 'attacking' ? '1.15s' : '1.55s'}
            repeatCount="indefinite"
            begin="0s"
          >
            <mpath href={`#${motionPathId}`} />
          </animateMotion>
        </circle>
      )}

      {/* Floating pill badge on attack-path edges (and highlighted routes) */}
      {data?.tag && (isAttackPath || highlighted) && !dimmed && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'none',
            }}
            className={`rounded-[3px] border px-1.5 py-0.5 font-display text-[8.5px] font-bold uppercase tracking-[0.16em] ${
              isAttackPath
                ? 'border-hud-red/70 bg-[#14070a]/95 text-hud-red shadow-[0_0_12px_rgba(255,77,99,0.45)]'
                : 'border-hud-cyan/50 bg-[#050d11]/95 text-hud-cyan'
            }`}
          >
            {data.tag}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = {
  host: HudNode,
  service: HudNode,
  endpoint: HudNode,
  param: HudNode,
  role: HudNode,
  vuln: HudNode,
};

const edgeTypes = {
  cyber: CyberEdge,
};

// Resolve target Y coordinates top-down so sibling nodes in a column never overlap.
function resolveColumnY(
  items: { id: string; targetY: number }[],
  minGap: number,
): Map<string, number> {
  const sorted = [...items].sort((a, b) =>
    a.targetY !== b.targetY ? a.targetY - b.targetY : a.id.localeCompare(b.id),
  );
  const out = new Map<string, number>();
  let cursor = -Infinity;
  for (const item of sorted) {
    const y = Math.max(item.targetY, cursor);
    out.set(item.id, y);
    cursor = y + minGap;
  }
  return out;
}

function buildFlow(
  nodesMap: Record<string, GraphNodePayload>,
  edgesMap: Record<string, GraphEdgePayload>,
  focusedNodeId: string | null,
): { flowNodes: HudFlowNode[]; flowEdges: HudFlowEdge[] } {
  const all = Object.values(nodesMap);
  const edges = Object.values(edgesMap);
  const pos = new Map<string, { x: number; y: number }>();

  const hosts = all.filter((n) => n.kind === 'host').sort((a, b) => a.id.localeCompare(b.id));
  const roles = all.filter((n) => n.kind === 'role').sort((a, b) => a.id.localeCompare(b.id));
  const services = all.filter((n) => n.kind === 'service').sort((a, b) => a.id.localeCompare(b.id));
  const endpoints = all
    .filter((n) => n.kind === 'endpoint')
    .sort((a, b) => a.id.localeCompare(b.id));
  const params = all.filter((n) => n.kind === 'param').sort((a, b) => a.id.localeCompare(b.id));
  const vulns = all.filter((n) => n.kind === 'vuln').sort((a, b) => a.id.localeCompare(b.id));

  // Primary spine: endpoint column sets the vertical midpoint.
  const EP_GAP = 104;
  endpoints.forEach((n, i) => {
    pos.set(n.id, { x: 615, y: 40 + i * EP_GAP });
  });
  const midY =
    endpoints.length > 0 ? 40 + ((endpoints.length - 1) * EP_GAP) / 2 : 160;

  // Center services around midY.
  const SVC_GAP = 148;
  const svcStart = midY - ((Math.max(1, services.length) - 1) * SVC_GAP) / 2;
  services.forEach((n, i) => {
    pos.set(n.id, { x: 300, y: svcStart + i * SVC_GAP });
  });

  // Center hosts + roles on the left column around midY.
  const leftNodes = [...hosts, ...roles];
  const LEFT_GAP = 148;
  const leftStart = midY - ((Math.max(1, leftNodes.length) - 1) * LEFT_GAP) / 2;
  leftNodes.forEach((n, i) => {
    pos.set(n.id, { x: 0, y: leftStart + i * LEFT_GAP });
  });

  // Place params and vulns in a unified right-hand column with clean vertical fan-out
  // so attack-path beams never cross over sibling param cards.
  const endpointsWithVuln = new Set<string>();
  const vulnParent = new Map<string, string | null>();
  for (const v of vulns) {
    const attackEdge = edges.find(
      (e) =>
        (e.kind === 'attack-path' || e.kind === 'leads-to') &&
        (e.target === v.id || e.source === v.id),
    );
    const epId = attackEdge
      ? attackEdge.target === v.id
        ? attackEdge.source
        : attackEdge.target
      : null;
    vulnParent.set(v.id, epId);
    if (epId) endpointsWithVuln.add(epId);
  }

  const rightTargets: { id: string; targetY: number }[] = [];
  vulns.forEach((v, i) => {
    const epId = vulnParent.get(v.id);
    const epPos = epId ? pos.get(epId) : undefined;
    // Fan breach callouts cleanly above their endpoint; params sit below.
    rightTargets.push({ id: v.id, targetY: epPos ? epPos.y - 44 : 40 + i * 100 });
  });
  params.forEach((p, i) => {
    const incoming = edges.find((e) => e.target === p.id || e.source === p.id);
    const otherId = incoming ? (incoming.target === p.id ? incoming.source : incoming.target) : null;
    const epPos = otherId ? pos.get(otherId) : undefined;
    const offset = otherId && endpointsWithVuln.has(otherId) ? 46 : 0;
    rightTargets.push({ id: p.id, targetY: epPos ? epPos.y + offset : 40 + i * 92 });
  });

  const rightY = resolveColumnY(rightTargets, 94);
  const RIGHT_X = 1005;
  params.forEach((p) => {
    pos.set(p.id, { x: RIGHT_X, y: rightY.get(p.id) ?? 40 });
  });
  vulns.forEach((v) => {
    pos.set(v.id, { x: RIGHT_X, y: rightY.get(v.id) ?? 40 });
  });

  // Compute adjacency set when a node is focused so its path pops out cleanly.
  const activeNeighborIds = new Set<string>();
  const activeEdgeIds = new Set<string>();
  if (focusedNodeId && nodesMap[focusedNodeId]) {
    activeNeighborIds.add(focusedNodeId);
    for (const e of edges) {
      if (e.source === focusedNodeId || e.target === focusedNodeId) {
        activeEdgeIds.add(e.id);
        activeNeighborIds.add(e.source);
        activeNeighborIds.add(e.target);
      }
    }
  }

  const hasFocus = activeNeighborIds.size > 0;

  const flowNodes: HudFlowNode[] = all.map((n) => {
    const rawSev = n.properties?.severity;
    return {
      id: n.id,
      type: n.kind,
      position: pos.get(n.id) ?? { x: 0, y: 0 },
      data: {
        kind: n.kind,
        label: n.label,
        status: n.status,
        tech: n.tech ?? [],
        severity: typeof rawSev === 'string' ? rawSev : undefined,
        focused: focusedNodeId === n.id,
        dimmed: hasFocus && !activeNeighborIds.has(n.id),
      },
    };
  });

  const flowEdges: HudFlowEdge[] = edges.map((e) => {
    const src = nodesMap[e.source];
    const tgt = nodesMap[e.target];
    const isAttackEdge = e.kind === 'attack-path' || e.kind === 'leads-to';

    let intensity: EdgeIntensity = 'idle';
    if (isAttackEdge) {
      intensity = 'breach';
    } else if (tgt?.status === 'attacking' || (src?.status === 'attacking' && e.kind === 'accepts')) {
      intensity = 'attacking';
    } else if (tgt?.status === 'vulnerable' && (e.kind === 'routes' || e.kind === 'hosts')) {
      intensity = 'breach';
    } else if (tgt?.status === 'scanning' || src?.status === 'scanning') {
      intensity = 'scanning';
    } else if (tgt?.status === 'tested-clean') {
      intensity = 'clean';
    }

    const highlighted = activeEdgeIds.has(e.id);
    const dimmed = hasFocus && !highlighted;
    const arrowColor =
      highlighted && intensity === 'idle' ? '#37d8ff' : EDGE_PALETTE[intensity].stroke;

    // Route backwards edges (e.g. endpoint -> role 'requires') out the left side
    // into the target's right side so they never slice across the source card.
    const srcPos = pos.get(e.source);
    const tgtPos = pos.get(e.target);
    const isBackwards = Boolean(srcPos && tgtPos && srcPos.x > tgtPos.x);

    return {
      id: e.id,
      type: 'cyber',
      source: e.source,
      target: e.target,
      sourceHandle: isBackwards ? 'left-out' : 'right-out',
      targetHandle: isBackwards ? 'right-in' : 'left-in',
      zIndex: intensity === 'breach' || intensity === 'attacking' ? 10 : 1,
      data: {
        kind: e.kind,
        tag: isAttackEdge ? (e.label ?? 'exploit') : e.label,
        intensity,
        highlighted,
        dimmed,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 14,
        height: 14,
        color: arrowColor,
      },
    };
  });

  return { flowNodes, flowEdges };
}

function AssetGraphInner() {
  const nodesMap = useHudStore((s) => s.nodes);
  const edgesMap = useHudStore((s) => s.edges);
  const focusedNodeId = useHudStore((s) => s.focusedNodeId);
  const setFocusedNode = useHudStore((s) => s.setFocusedNode);
  const autoFit = useHudStore((s) => s.autoFit);
  const setAutoFit = useHudStore((s) => s.setAutoFit);
  const { fitView, zoomIn, zoomOut } = useReactFlow();

  const { flowNodes, flowEdges } = useMemo(
    () => buildFlow(nodesMap, edgesMap, focusedNodeId),
    [nodesMap, edgesMap, focusedNodeId],
  );

  const nodeCount = flowNodes.length;
  const stats = useMemo(() => {
    let breached = 0;
    let attacking = 0;
    let secure = 0;
    for (const n of Object.values(nodesMap)) {
      if (n.status === 'vulnerable') breached += 1;
      else if (n.status === 'attacking') attacking += 1;
      else if (n.status === 'tested-clean') secure += 1;
    }
    return { breached, attacking, secure };
  }, [nodesMap]);

  // Auto-frame the graph cleanly as new nodes stream in during live or replay runs.
  useEffect(() => {
    if (!autoFit || nodeCount === 0) return;
    const t = window.setTimeout(() => {
      void fitView({ padding: 0.16, duration: 420, maxZoom: 1.05 });
    }, 60);
    return () => window.clearTimeout(t);
  }, [nodeCount, autoFit, fitView]);

  // Smoothly pan/zoom to a finding's target node when traced from the Findings Board.
  useEffect(() => {
    if (!focusedNodeId || !nodesMap[focusedNodeId]) return;
    const t = window.setTimeout(() => {
      void fitView({
        nodes: [{ id: focusedNodeId }],
        padding: 1.35,
        duration: 420,
        maxZoom: 1.12,
      });
    }, 30);
    return () => window.clearTimeout(t);
  }, [focusedNodeId, nodesMap, fitView]);

  const handleFitNow = useCallback(() => {
    setFocusedNode(null);
    setAutoFit(true);
    void fitView({ padding: 0.14, duration: 420, maxZoom: 1.05 });
  }, [fitView, setAutoFit, setFocusedNode]);

  const handleNodeClick = useCallback(
    (_: unknown, node: Node) => {
      setFocusedNode(focusedNodeId === node.id ? null : node.id);
    },
    [focusedNodeId, setFocusedNode],
  );

  const cardTone =
    stats.breached > 0
      ? 'hud-card-red'
      : stats.attacking > 0
        ? 'hud-card-amber'
        : 'hud-card-cyan';

  return (
    <section className={`hud-card ${cardTone} flex h-full w-full flex-col`}>
      <header className="panel-head z-20 shrink-0">
        <span className="flex items-center gap-2">
          <span className="hud-pip" />
          NETWORK · ATTACK SURFACE TOPOLOGY
        </span>

        {/* Ghostscreen-style status legend + live counts */}
        <div className="flex items-center gap-3 font-mono text-[9.5px] tracking-[0.14em]">
          <span className="hidden items-center gap-1.5 text-hud-green lg:inline-flex">
            <span className="h-1.5 w-1.5 rounded-full bg-hud-green shadow-[0_0_6px_#33f0a3]" />
            SECURE
          </span>
          <span className="hidden items-center gap-1.5 text-hud-cyan lg:inline-flex">
            <span className="h-1.5 w-1.5 rounded-full bg-hud-cyan shadow-[0_0_6px_#37d8ff]" />
            MAPPED
          </span>
          <span className="hidden items-center gap-1.5 text-hud-amber lg:inline-flex">
            <span className="h-1.5 w-1.5 rounded-full bg-hud-amber shadow-[0_0_6px_#ffc24d]" />
            ATTACKING
          </span>
          <span className="hidden items-center gap-1.5 text-hud-red lg:inline-flex">
            <span className="h-1.5 w-1.5 rounded-full bg-hud-red shadow-[0_0_6px_#ff4d63]" />
            COMPROMISED
          </span>
          <span className="hidden h-3 w-px bg-white/10 lg:inline-block" />
          <span className="text-hud-dim">
            {flowNodes.length} NODES · {flowEdges.length} EDGES
          </span>
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ padding: 0.14, maxZoom: 1.05 }}
          minZoom={0.2}
          maxZoom={1.75}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          zoomOnScroll
          panOnDrag
          onNodeClick={handleNodeClick}
          onPaneClick={() => setFocusedNode(null)}
          onMoveStart={(event) => {
            if (event !== null) setAutoFit(false);
          }}
        >
          {/* Tactical coordinate grid inside the topology canvas */}
          <Background
            id="grid-lines"
            variant={BackgroundVariant.Lines}
            gap={44}
            lineWidth={1}
            color="rgba(51, 240, 163, 0.045)"
          />
          <Background
            id="grid-dots"
            variant={BackgroundVariant.Dots}
            gap={22}
            size={1}
            color="rgba(55, 216, 255, 0.12)"
          />
        </ReactFlow>

        {/* Bottom-right compact surface telemetry readout (non-intrusive) */}
        {nodeCount > 0 && (
          <div className="pointer-events-none absolute bottom-3 right-3 z-10 flex items-center gap-2 rounded-[5px] border border-white/[0.08] bg-[#050b0e]/85 px-2.5 py-1 font-display text-[9px] tracking-[0.16em] text-hud-dim backdrop-blur-sm">
            <span className="text-hud-green">{stats.secure} SECURE</span>
            <span className="text-white/15">·</span>
            <span className={stats.attacking > 0 ? 'text-hud-amber' : 'text-hud-dim'}>
              {stats.attacking} ACTIVE
            </span>
            <span className="text-white/15">·</span>
            <span className={stats.breached > 0 ? 'text-hud-red' : 'text-hud-dim'}>
              {stats.breached} BREACH
            </span>
          </div>
        )}

        {/* Empty standby reticle */}
        {nodeCount === 0 && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
            <div className="relative grid h-14 w-14 place-items-center">
              <span className="hud-beacon-ring absolute inset-0 rounded-full border border-hud-cyan/50" />
              <span className="h-3 w-3 rotate-45 border border-hud-cyan bg-hud-cyan/30 shadow-[0_0_14px_#37d8ff]" />
            </div>
            <div className="font-display text-[11px] font-semibold uppercase tracking-[0.26em] text-hud-cyan/90">
              AWAITING RECON TELEMETRY
            </div>
            <div className="text-[10px] text-hud-dim">
              Connect a live run or launch replay mode to map the attack surface
            </div>
          </div>
        )}

        {/* Bottom-left tactical viewport controls */}
        <div className="absolute bottom-3 left-3 z-10 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void zoomIn({ duration: 200 })}
            className="grid h-7 w-7 place-items-center rounded-[5px] border border-white/10 bg-[#050b0e]/90 text-[12px] text-hud-text backdrop-blur-sm transition hover:border-hud-cyan/50 hover:text-hud-cyan"
            title="Zoom in"
          >
            +
          </button>
          <button
            type="button"
            onClick={() => void zoomOut({ duration: 200 })}
            className="grid h-7 w-7 place-items-center rounded-[5px] border border-white/10 bg-[#050b0e]/90 text-[12px] text-hud-text backdrop-blur-sm transition hover:border-hud-cyan/50 hover:text-hud-cyan"
            title="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            onClick={handleFitNow}
            className="h-7 rounded-[5px] border border-white/10 bg-[#050b0e]/90 px-2.5 font-display text-[9.5px] font-semibold tracking-[0.16em] text-hud-text backdrop-blur-sm transition hover:border-hud-cyan/50 hover:text-hud-cyan"
            title="Fit full topology into view"
          >
            FIT VIEW
          </button>
          <button
            type="button"
            onClick={() => setAutoFit(!autoFit)}
            aria-pressed={autoFit}
            className={`h-7 rounded-[5px] border px-2.5 font-display text-[9.5px] font-semibold tracking-[0.16em] backdrop-blur-sm transition ${
              autoFit
                ? 'border-hud-green/45 bg-hud-green/12 text-hud-green'
                : 'border-white/10 bg-[#050b0e]/90 text-hud-dim hover:text-hud-text'
            }`}
            title="Auto-frame topology as new assets appear"
          >
            AUTO-FIT
          </button>
          {focusedNodeId && (
            <button
              type="button"
              onClick={handleFitNow}
              className="h-7 rounded-[5px] border border-hud-cyan/55 bg-hud-cyan/15 px-2.5 font-display text-[9.5px] font-semibold tracking-[0.14em] text-hud-bright backdrop-blur-sm transition hover:bg-hud-cyan/25"
            >
              ✕ CLEAR TRACE
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

export default function AssetGraph() {
  return (
    <ReactFlowProvider>
      <AssetGraphInner />
    </ReactFlowProvider>
  );
}
