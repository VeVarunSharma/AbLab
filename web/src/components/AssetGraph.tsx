import { useMemo } from 'react';
import {
  Background,
  BackgroundVariant,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { motion } from 'framer-motion';
import type { GraphEdgePayload, GraphNodePayload, NodeKind, NodeStatus } from '../lib/events';
import { useHudStore } from '../lib/store';

type HudNodeData = {
  kind: NodeKind;
  label: string;
  status: NodeStatus;
  tech: string[];
} & Record<string, unknown>;

type HudFlowNode = Node<HudNodeData>;

const KIND_BADGE: Record<NodeKind, string> = {
  host: 'H',
  service: 'S',
  endpoint: 'E',
  param: 'p',
  role: 'R',
  vuln: '!',
};

const KIND_WIDTH: Record<NodeKind, number> = {
  host: 200,
  service: 210,
  endpoint: 250,
  param: 170,
  role: 190,
  vuln: 210,
};

const STATUS_CLASSES: Record<NodeStatus, string> = {
  discovered: 'border-hud-dim/50 text-hud-dim',
  mapped: 'border-hud-cyan/80 text-hud-cyan shadow-[0_0_8px_rgba(0,229,255,0.25)]',
  scanning: 'border-hud-cyan text-hud-cyan hud-pulse-cyan',
  attacking: 'border-hud-amber text-hud-amber hud-pulse-amber',
  vulnerable: 'border-hud-red text-hud-red hud-glow-red',
  'tested-clean': 'border-hud-green/40 text-hud-green/60',
};

function HudNode({ data }: NodeProps<HudFlowNode>) {
  const isVuln = data.kind === 'vuln';
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.6 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.35, ease: 'easeOut' }}
      style={{ width: KIND_WIDTH[data.kind] }}
      className={`rounded-[3px] border bg-hud-panel/95 px-2.5 py-1.5 ${
        isVuln ? 'text-[10px]' : 'text-[11px]'
      } ${STATUS_CLASSES[data.status]}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!h-1.5 !w-1.5 !border-0 !bg-hud-dim/70"
      />
      <div className="flex items-center gap-1.5">
        <span
          className={`grid h-3.5 w-3.5 shrink-0 place-items-center border text-[9px] ${
            isVuln ? 'border-hud-red/70 text-hud-red' : 'border-current opacity-80'
          }`}
        >
          {KIND_BADGE[data.kind]}
        </span>
        <span className="truncate font-medium leading-tight" title={data.label}>
          {data.label}
        </span>
      </div>
      {data.tech.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {data.tech.slice(0, 3).map((t) => (
            <span
              key={t}
              className="border border-hud-line bg-hud-bg/80 px-1 text-[8.5px] text-hud-dim"
            >
              {t}
            </span>
          ))}
        </div>
      )}
      <div className="mt-0.5 text-right text-[8px] uppercase tracking-[0.2em] opacity-70">
        {data.status}
      </div>
      <Handle
        type="source"
        position={Position.Right}
        className="!h-1.5 !w-1.5 !border-0 !bg-hud-dim/70"
      />
    </motion.div>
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

// Layered layout: host/role → service → endpoint → param, left to right.
// Vuln badges attach just above their attacked endpoint.
const LAYER_X: Record<Exclude<NodeKind, 'vuln'>, number> = {
  host: 0,
  role: 0,
  service: 320,
  endpoint: 660,
  param: 1000,
};

const LAYER_SPACING: Record<Exclude<NodeKind, 'vuln'>, number> = {
  host: 170,
  role: 110,
  service: 150,
  endpoint: 92,
  param: 70,
};

function buildFlow(
  nodesMap: Record<string, GraphNodePayload>,
  edgesMap: Record<string, GraphEdgePayload>,
): { flowNodes: HudFlowNode[]; flowEdges: Edge[] } {
  const all = Object.values(nodesMap);
  const edges = Object.values(edgesMap);
  const pos = new Map<string, { x: number; y: number }>();

  const placeLayer = (kind: Exclude<NodeKind, 'vuln'>, yBase: number): number => {
    const layer = all.filter((n) => n.kind === kind).sort((a, b) => a.id.localeCompare(b.id));
    layer.forEach((n, i) => {
      pos.set(n.id, { x: LAYER_X[kind], y: yBase + i * LAYER_SPACING[kind] });
    });
    return yBase + layer.length * LAYER_SPACING[kind];
  };

  const hostBottom = placeLayer('host', 40);
  placeLayer('role', hostBottom + 10);
  placeLayer('service', 40);
  placeLayer('endpoint', 40);
  placeLayer('param', 40);

  // vuln badges hover above the endpoint their attack-path edge touches
  const vulnStack = new Map<string, number>();
  const vulns = all.filter((n) => n.kind === 'vuln').sort((a, b) => a.id.localeCompare(b.id));
  for (const v of vulns) {
    const edge = edges.find(
      (e) => e.kind === 'attack-path' && (e.target === v.id || e.source === v.id),
    );
    const epId = edge ? (edge.target === v.id ? edge.source : edge.target) : undefined;
    const key = epId ?? '_floating';
    const stack = vulnStack.get(key) ?? 0;
    const epPos = epId ? pos.get(epId) : undefined;
    pos.set(
      v.id,
      epPos
        ? { x: epPos.x + 30, y: epPos.y - 62 - stack * 52 }
        : { x: LAYER_X.endpoint + 30, y: 40 + stack * 60 },
    );
    vulnStack.set(key, stack + 1);
  }

  const flowNodes: HudFlowNode[] = all.map((n) => ({
    id: n.id,
    type: n.kind,
    position: pos.get(n.id) ?? { x: 0, y: 0 },
    data: { kind: n.kind, label: n.label, status: n.status, tech: n.tech ?? [] },
  }));

  const flowEdges: Edge[] = edges.map((e) => {
    const isAttack = e.kind === 'attack-path';
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      animated: isAttack,
      className: isAttack ? 'edge-attack' : undefined,
      label: isAttack ? e.label ?? 'attack-path' : undefined,
      labelStyle: { fill: '#ff8098', fontSize: 9, letterSpacing: '0.15em' },
      labelBgStyle: { fill: '#05080a', fillOpacity: 0.9 },
      labelBgPadding: [4, 2] as [number, number],
      labelBgBorderRadius: 2,
      style: isAttack
        ? { stroke: '#ff3355', strokeWidth: 1.8 }
        : { stroke: '#1f2d36', strokeWidth: 1 },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 14,
        height: 14,
        color: isAttack ? '#ff3355' : '#1f2d36',
      },
    };
  });

  return { flowNodes, flowEdges };
}

export default function AssetGraph() {
  const nodesMap = useHudStore((s) => s.nodes);
  const edgesMap = useHudStore((s) => s.edges);

  const { flowNodes, flowEdges } = useMemo(() => buildFlow(nodesMap, edgesMap), [nodesMap, edgesMap]);

  return (
    <div className="relative h-full w-full">
      <div className="panel-head absolute left-0 right-0 top-0 z-10">
        <span>ASSET GRAPH · ATTACK SURFACE MAP</span>
        <span className="text-hud-dim/70">
          {flowNodes.length} NODES · {flowEdges.length} EDGES
        </span>
      </div>
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.15, maxZoom: 1.1 }}
        minZoom={0.15}
        maxZoom={1.8}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        zoomOnScroll
        panOnDrag
      >
        <Background variant={BackgroundVariant.Dots} gap={26} size={1} color="#101a22" />
      </ReactFlow>
    </div>
  );
}
