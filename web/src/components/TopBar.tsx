import { useEffect, useState } from 'react';
import { killRun } from '../lib/connection';
import { useHudStore } from '../lib/store';

function ConnectionBadge() {
  const connection = useHudStore((s) => s.connection);
  const map: Record<string, { label: string; cls: string; dot: string }> = {
    live: { label: 'LIVE', cls: 'border-hud-green/60 text-hud-green', dot: 'bg-hud-green' },
    replaying: { label: 'REPLAY', cls: 'border-hud-cyan/60 text-hud-cyan', dot: 'bg-hud-cyan' },
    connecting: { label: 'LINK…', cls: 'border-hud-amber/60 text-hud-amber', dot: 'bg-hud-amber' },
    offline: { label: 'OFFLINE', cls: 'border-hud-red/60 text-hud-red', dot: 'bg-hud-red' },
    idle: { label: 'IDLE', cls: 'border-hud-dim/60 text-hud-dim', dot: 'bg-hud-dim' },
  };
  const { label, cls, dot } = map[connection];
  return (
    <span
      className={`flex items-center gap-1.5 border px-2 py-0.5 text-[10px] tracking-[0.2em] ${cls}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot} hud-blink`} />
      {label}
    </span>
  );
}

function EventRate() {
  const rateWindow = useHudStore((s) => s.rateWindow);
  const eventCount = useHudStore((s) => s.eventCount);
  const [, setTick] = useState(0);

  useEffect(() => {
    const t = window.setInterval(() => setTick((x) => x + 1), 500);
    return () => window.clearInterval(t);
  }, []);

  const now = Date.now();
  const rate = rateWindow.filter((t) => now - t < 2000).length / 2;
  return (
    <div className="text-right leading-tight">
      <div className="text-[13px] text-hud-cyan">{rate.toFixed(1)} ev/s</div>
      <div className="text-[9px] tracking-[0.2em] text-hud-dim">{eventCount} EVENTS</div>
    </div>
  );
}

export default function TopBar() {
  const runId = useHudStore((s) => s.runId);
  const scope = useHudStore((s) => s.scope);
  const targets = useHudStore((s) => s.targets);
  const completed = useHudStore((s) => s.completed);
  const failed = useHudStore((s) => s.failed);
  const [killState, setKillState] = useState<'idle' | 'sent' | 'replay'>('idle');

  const onKill = () => {
    if (killState !== 'idle') return;
    void killRun(runId).then(setKillState);
  };

  return (
    <header className="flex h-12 items-center gap-4 border-b border-hud-line bg-hud-panel/70 px-4">
      {/* logo mark */}
      <div className="flex items-center gap-2.5">
        <div className="grid h-6 w-6 place-items-center border border-hud-cyan/70 text-[13px] text-hud-cyan shadow-[0_0_10px_rgba(0,229,255,0.4)]">
          ⌖
        </div>
        <span className="text-sm font-bold tracking-[0.35em] text-hud-cyan">ABLAB</span>
        <span className="text-[10px] tracking-[0.25em] text-hud-dim">// OPS HUD</span>
      </div>

      <div className="h-6 w-px bg-hud-line" />

      {/* run identity */}
      <div className="flex min-w-0 items-center gap-4 text-[11px]">
        <span className="whitespace-nowrap text-hud-dim">
          RUN <span className="text-hud-green">{runId ?? '—'}</span>
        </span>
        <span className="truncate text-hud-dim">
          SCOPE{' '}
          <span className="text-hud-cyan/90">{scope || targets.join(', ') || 'awaiting run…'}</span>
        </span>
        {completed && (
          <span className="whitespace-nowrap border border-hud-green/50 px-2 py-0.5 text-[10px] tracking-[0.15em] text-hud-green">
            COMPLETE · {completed.confirmed}/{completed.findings} CONFIRMED
          </span>
        )}
        {failed && (
          <span className="whitespace-nowrap border border-hud-red/60 px-2 py-0.5 text-[10px] tracking-[0.15em] text-hud-red">
            FAILED
          </span>
        )}
      </div>

      <div className="flex-1" />

      <ConnectionBadge />
      <EventRate />

      <div className="h-6 w-px bg-hud-line" />

      {/* KILL switch */}
      <button
        type="button"
        onClick={onKill}
        disabled={killState !== 'idle'}
        className={`border px-4 py-1.5 text-[12px] font-bold tracking-[0.3em] transition-colors ${
          killState === 'idle'
            ? 'border-hud-red/80 bg-hud-red/15 text-hud-red shadow-[0_0_12px_rgba(255,51,85,0.35)] hover:bg-hud-red/30'
            : 'cursor-not-allowed border-hud-dim/50 bg-transparent text-hud-dim'
        }`}
        title={
          killState === 'idle'
            ? 'POST /api/runs/{run_id}/stop'
            : killState === 'replay'
              ? 'replay mode — no backend to stop'
              : 'stop requested'
        }
      >
        {killState === 'idle' ? '■ KILL' : killState === 'replay' ? 'NO-OP·REPLAY' : 'KILL SENT'}
      </button>
    </header>
  );
}
