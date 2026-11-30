import { useEffect, useRef, useState } from 'react';
import type { LogLevel } from '../lib/events';
import { useHudStore } from '../lib/store';

const LEVEL_BADGE: Record<LogLevel, string> = {
  info: 'border-hud-green/35 bg-hud-green/[0.08] text-hud-green',
  warn: 'border-hud-amber/45 bg-hud-amber/[0.1] text-hud-amber',
  error: 'border-hud-red/55 bg-hud-red/[0.12] text-hud-red',
};

const LEVEL_MSG: Record<LogLevel, string> = {
  info: 'text-hud-text/90',
  warn: 'text-hud-amber/95',
  error: 'text-hud-red',
};

function fmtTs(ts: number): string {
  const d = new Date(ts * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export default function LogStream() {
  const logs = useHudStore((s) => s.logs);
  const runId = useHudStore((s) => s.runId);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && !paused) el.scrollTop = el.scrollHeight;
  }, [logs, paused]);

  return (
    <section className="hud-card hud-card-green flex h-full flex-col">
      <header className="panel-head py-1.5">
        <span className="flex items-center gap-2">
          <span className="hud-pip" />
          KERNEL · EVENT STREAM
        </span>
        <span className="flex items-center gap-3 text-[9.5px] tracking-[0.16em]">
          <span className="hidden text-hud-dim sm:inline">
            ablab@swarm:{runId ?? 'idle'}
          </span>
          <span className={paused ? 'text-hud-amber' : 'text-hud-dim'}>
            {paused ? '⏸ HELD' : `${logs.length} LINES`}
          </span>
        </span>
      </header>
      <div
        ref={scrollRef}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        className="min-h-0 flex-1 overflow-y-auto bg-[#030709]/80 px-3.5 py-1.5 font-mono text-[11px] leading-relaxed"
      >
        {logs.length === 0 && (
          <div className="text-hud-dim/70">
            <span className="text-hud-green/80">ablab@swarm:~$</span> awaiting event bus frames…
          </div>
        )}
        {logs.map((l) => (
          <div key={l.seq} className="flex items-baseline gap-2 whitespace-pre-wrap">
            <span className="shrink-0 text-[10px] tabular-nums text-hud-dim/70">
              {fmtTs(l.ts)}
            </span>
            <span
              className={`shrink-0 rounded-[3px] border px-1.5 py-0 font-display text-[8.5px] font-semibold tracking-[0.14em] ${LEVEL_BADGE[l.level]}`}
            >
              {l.level.toUpperCase()}
            </span>
            <span className={`min-w-0 break-words ${LEVEL_MSG[l.level]}`}>{l.message}</span>
          </div>
        ))}
        <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-hud-green/80">
          <span>ablab@swarm:~$</span>
          <span className="inline-block h-3 w-2 bg-hud-green/85 hud-blink" />
        </div>
      </div>
    </section>
  );
}
