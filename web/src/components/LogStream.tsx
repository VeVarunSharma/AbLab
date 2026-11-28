import { useEffect, useRef, useState } from 'react';
import type { LogLevel } from '../lib/events';
import { useHudStore } from '../lib/store';

const LEVEL_CLS: Record<LogLevel, string> = {
  info: 'text-hud-green/80',
  warn: 'text-hud-amber',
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
  const scrollRef = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && !paused) el.scrollTop = el.scrollHeight;
  }, [logs, paused]);

  return (
    <div className="flex h-full flex-col bg-black/40">
      <header className="panel-head">
        <span>LOG STREAM · KERNEL</span>
        <span className={paused ? 'text-hud-amber' : 'text-hud-dim/70'}>
          {paused ? '⏸ HELD' : `${logs.length} LINES`}
        </span>
      </header>
      <div
        ref={scrollRef}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-1.5 font-mono text-[11px] leading-relaxed"
      >
        {logs.length === 0 && <div className="text-hud-green/40">// log bus quiet…</div>}
        {logs.map((l) => (
          <div key={l.seq} className="whitespace-pre-wrap">
            <span className="text-hud-dim/60">[{fmtTs(l.ts)}]</span>{' '}
            <span className={LEVEL_CLS[l.level]}>{l.level.toUpperCase().padEnd(5)}</span>{' '}
            <span className={l.level === 'info' ? 'text-hud-green/70' : LEVEL_CLS[l.level]}>
              {l.message}
            </span>
          </div>
        ))}
        <span className="inline-block h-3 w-2 animate-pulse bg-hud-green/70" />
      </div>
    </div>
  );
}
