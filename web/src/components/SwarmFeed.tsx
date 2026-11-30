import { useEffect, useMemo, useRef, useState } from 'react';
import type { ActivityItem } from '../lib/events';
import { useHudStore } from '../lib/store';

const KIND_META: Record<ActivityItem['kind'], { tag: string; okTag?: string }> = {
  thought: { tag: 'THINK' },
  'tool.call': { tag: 'CALL' },
  'tool.result': { tag: 'RSLT' },
  'attack.started': { tag: 'ATK▶' },
  'attack.result': { tag: 'MISS', okTag: 'HIT!' },
};

function fmtTime(ts: number): string {
  const d = new Date(ts * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function tagClasses(item: ActivityItem): string {
  switch (item.kind) {
    case 'thought':
      return 'border-hud-cyan/45 bg-hud-cyan/[0.08] text-hud-cyan';
    case 'tool.call':
      return 'border-hud-amber/45 bg-hud-amber/[0.08] text-hud-amber';
    case 'tool.result':
      return item.ok === false
        ? 'border-hud-red/55 bg-hud-red/[0.1] text-hud-red'
        : 'border-hud-green/45 bg-hud-green/[0.08] text-hud-green';
    case 'attack.started':
      return 'border-hud-amber/70 bg-hud-amber/15 text-hud-amber';
    case 'attack.result':
      return item.ok
        ? 'border-hud-red bg-hud-red/20 text-hud-red shadow-[0_0_10px_rgba(255,77,99,0.45)]'
        : 'border-white/15 bg-white/[0.03] text-hud-dim';
  }
}

function FeedRow({ item }: { item: ActivityItem }) {
  const meta = KIND_META[item.kind];
  const label = item.kind === 'attack.result' && item.ok && meta.okTag ? meta.okTag : meta.tag;
  const isBreachHit = item.kind === 'attack.result' && item.ok;

  return (
    <div
      className={`hud-row-in flex items-start gap-2 rounded-[4px] border px-2 py-1 text-[10.5px] leading-snug ${
        isBreachHit
          ? 'border-hud-red/30 bg-hud-red/[0.08]'
          : item.kind === 'attack.started'
            ? 'border-hud-amber/20 bg-hud-amber/[0.04]'
            : 'border-transparent hover:bg-white/[0.025]'
      }`}
    >
      <span className="mt-px shrink-0 text-[9.5px] tabular-nums text-hud-dim/75">
        {fmtTime(item.ts)}
      </span>
      <span className="mt-px shrink-0 rounded-[3px] border border-white/[0.08] bg-black/40 px-1.5 py-px text-[9px] text-hud-text/90">
        {item.agent}
      </span>
      <span
        className={`mt-px shrink-0 rounded-[3px] border px-1.5 py-px font-display text-[8.5px] font-semibold tracking-[0.12em] ${tagClasses(item)}`}
      >
        {label}
      </span>
      <span
        className={`min-w-0 break-words ${
          item.kind === 'thought'
            ? 'text-hud-bright/90'
            : isBreachHit
              ? 'font-medium text-hud-red'
              : item.kind === 'tool.result' && item.ok === false
                ? 'text-hud-red/85'
                : 'text-hud-text/80'
        }`}
      >
        {item.text}
      </span>
    </div>
  );
}

export default function SwarmFeed() {
  const activity = useHudStore((s) => s.activity);
  const connection = useHudStore((s) => s.connection);
  const completed = useHudStore((s) => s.completed);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);

  const { agents, latestAgent } = useMemo(() => {
    const seen: string[] = [];
    for (const item of activity) {
      if (!seen.includes(item.agent)) seen.push(item.agent);
    }
    const last = activity.length > 0 ? activity[activity.length - 1].agent : null;
    return { agents: seen, latestAgent: last };
  }, [activity]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && !paused) el.scrollTop = el.scrollHeight;
  }, [activity, paused]);

  const streaming = !completed && (connection === 'live' || connection === 'replaying');

  return (
    <section className="hud-card hud-card-green flex min-h-0 flex-[3] flex-col">
      <header className="panel-head">
        <span className="flex items-center gap-2">
          <span className="hud-pip" />
          SWARM · TELEMETRY
        </span>
        <span className="flex items-center gap-2 text-[9.5px] tracking-[0.15em]">
          {paused ? (
            <span className="text-hud-amber">⏸ SCROLL HELD</span>
          ) : streaming ? (
            <span className="flex items-center gap-1.5 text-hud-green">
              <span className="h-1.5 w-1.5 rounded-full bg-hud-green hud-pulse-soft" />
              STREAMING
            </span>
          ) : (
            <span className="text-hud-dim">{activity.length} MSGS</span>
          )}
        </span>
      </header>

      {/* Active agent roster strip */}
      {agents.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-white/[0.05] bg-black/25 px-3 py-1.5">
          {agents.map((agent) => {
            const isLatest = agent === latestAgent && !completed;
            return (
              <span
                key={agent}
                className={`inline-flex items-center gap-1.5 rounded-[4px] border px-1.5 py-0.5 text-[9px] tracking-[0.06em] transition-colors ${
                  isLatest
                    ? 'border-hud-green/50 bg-hud-green/12 text-hud-green shadow-[0_0_8px_rgba(51,240,163,0.22)]'
                    : 'border-white/[0.07] bg-white/[0.02] text-hud-dim'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isLatest ? 'bg-hud-green hud-pulse-soft' : 'bg-hud-dim/60'
                  }`}
                />
                {agent}
              </span>
            );
          })}
        </div>
      )}

      <div
        ref={scrollRef}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 py-2"
      >
        {activity.length === 0 && (
          <div className="px-1 pt-2 text-[11px] text-hud-dim/70">
            // awaiting swarm telemetry…
          </div>
        )}
        {activity.map((item) => (
          <FeedRow key={`${item.seq}-${item.kind}`} item={item} />
        ))}
      </div>
    </section>
  );
}
