import { useEffect, useState } from 'react';
import { fetchChatHealth } from '../lib/chatApi';
import { currentMode, killRun, restartReplay } from '../lib/connection';
import { useHudStore } from '../lib/store';

function ConnectionBadge() {
  const connection = useHudStore((s) => s.connection);
  const map: Record<string, { label: string; cls: string; dot: string; glow: string }> = {
    live: {
      label: 'ONLINE · LIVE',
      cls: 'border-hud-green/40 bg-hud-green/[0.08] text-hud-green',
      dot: 'bg-hud-green',
      glow: '0 0 8px #33f0a3',
    },
    replaying: {
      label: 'REPLAY STREAM',
      cls: 'border-hud-cyan/40 bg-hud-cyan/[0.08] text-hud-cyan',
      dot: 'bg-hud-cyan',
      glow: '0 0 8px #37d8ff',
    },
    connecting: {
      label: 'HANDSHAKE…',
      cls: 'border-hud-amber/40 bg-hud-amber/[0.08] text-hud-amber',
      dot: 'bg-hud-amber',
      glow: '0 0 8px #ffc24d',
    },
    offline: {
      label: 'LINK DOWN',
      cls: 'border-hud-red/45 bg-hud-red/[0.08] text-hud-red',
      dot: 'bg-hud-red',
      glow: '0 0 8px #ff4d63',
    },
    idle: {
      label: 'STANDBY',
      cls: 'border-white/10 bg-white/[0.03] text-hud-dim',
      dot: 'bg-hud-dim',
      glow: 'none',
    },
  };
  const { label, cls, dot, glow } = map[connection];
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-[5px] border px-2.5 py-1 font-display text-[10.5px] font-semibold tracking-[0.16em] ${cls}`}
    >
      <span
        className={`h-2 w-2 rounded-full ${dot} ${
          connection === 'live' || connection === 'replaying' || connection === 'connecting'
            ? 'hud-pulse-soft'
            : ''
        }`}
        style={{ boxShadow: glow }}
      />
      {label}
    </span>
  );
}

function MissionClock() {
  const startedAt = useHudStore((s) => s.startedAt);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const d = new Date(now);
  const utc = [d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');

  let elapsed = '00:00';
  if (startedAt !== null) {
    const secs = Math.max(0, Math.floor((now - startedAt) / 1000));
    const mm = String(Math.floor(secs / 60)).padStart(2, '0');
    const ss = String(secs % 60).padStart(2, '0');
    elapsed = `${mm}:${ss}`;
  }

  return (
    <div className="hud-chip hidden 2xl:inline-flex">
      <span className="text-hud-bright">{utc} UTC</span>
      <span className="text-hud-line">|</span>
      <span className="text-hud-green/90">T+{elapsed}</span>
    </div>
  );
}

function EventRateMeter() {
  const rateWindow = useHudStore((s) => s.rateWindow);
  const eventCount = useHudStore((s) => s.eventCount);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 350);
    return () => window.clearInterval(t);
  }, []);

  // Partition the last 4s into 10 real buckets for a live activity waveform.
  const buckets = Array.from({ length: 10 }, (_, idx) => {
    const end = now - (9 - idx) * 400;
    const start = end - 400;
    return rateWindow.filter((ts) => ts >= start && ts < end).length;
  });
  const peak = Math.max(2, ...buckets);
  const rate = rateWindow.filter((ts) => now - ts < 2000).length / 2;

  return (
    <div className="hud-chip gap-2.5 py-1">
      <svg
        width="44"
        height="18"
        viewBox="0 0 44 18"
        className="shrink-0 overflow-visible"
        aria-hidden="true"
      >
        {buckets.map((count, i) => {
          const h = count === 0 ? 2 : Math.max(3, Math.round((count / peak) * 16));
          return (
            <rect
              key={i}
              x={i * 4.5}
              y={17 - h}
              width="3"
              height={h}
              rx="1"
              fill={count > 0 ? '#37d8ff' : '#15272e'}
              opacity={count > 0 ? 0.45 + (i / 10) * 0.55 : 0.7}
            />
          );
        })}
      </svg>
      <div className="text-right leading-tight">
        <div className="text-[11.5px] font-semibold text-hud-cyan">{rate.toFixed(1)} ev/s</div>
        <div className="text-[8.5px] tracking-[0.18em] text-hud-dim">{eventCount} EVT</div>
      </div>
    </div>
  );
}

export default function TopBar() {
  const activeView = useHudStore((s) => s.activeView);
  const setActiveView = useHudStore((s) => s.setActiveView);
  const chatStatus = useHudStore((s) => s.chatStatus);
  const setChatStatus = useHudStore((s) => s.setChatStatus);
  const runId = useHudStore((s) => s.runId);
  const scope = useHudStore((s) => s.scope);
  const targets = useHudStore((s) => s.targets);
  const completed = useHudStore((s) => s.completed);
  const failed = useHudStore((s) => s.failed);
  const killed = useHudStore((s) => s.killed);
  const connection = useHudStore((s) => s.connection);
  const fxEnabled = useHudStore((s) => s.fxEnabled);
  const toggleFx = useHudStore((s) => s.toggleFx);
  const [killResult, setKillResult] = useState<'sent' | 'replay' | null>(null);

  // Light background check when viewing the HUD tab so the chat dot stays live.
  useEffect(() => {
    if (activeView !== 'hud') return;
    let active = true;
    const probe = () => {
      void fetchChatHealth()
        .then((d) => {
          if (active) setChatStatus(d.ok ? 'up' : 'down');
        })
        .catch(() => {
          if (active) setChatStatus('down');
        });
    };
    probe();
    const id = window.setInterval(probe, 30_000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [activeView, setChatStatus]);

  const isReplay = connection === 'replaying' || currentMode() === 'replay';

  const onKill = () => {
    if (killed) return;
    void killRun(runId).then(setKillResult);
  };

  const onRestartReplay = () => {
    setKillResult(null);
    restartReplay();
  };

  const killLabel = !killed
    ? '■ KILL'
    : killResult === 'replay' || isReplay
      ? 'REPLAY · HALTED'
      : 'KILL SENT';

  return (
    <header className="relative z-30 flex h-[54px] shrink-0 items-center gap-3 border-b border-hud-green/20 bg-[#050a0e]/90 px-4 backdrop-blur-md">
      {/* Bottom micro-accent sheen */}
      <div
        className="pointer-events-none absolute bottom-0 left-0 right-0 h-px"
        style={{
          background:
            'linear-gradient(90deg, rgba(51,240,163,0.45) 0%, rgba(55,216,255,0.22) 38%, transparent 75%)',
        }}
      />

      {/* Rotated luminous nexus emblem */}
      <div className="flex shrink-0 items-center gap-3">
        <div className="relative h-7 w-7 shrink-0">
          <div
            className="absolute inset-0.5 rotate-45 rounded-[6px] border-[1.5px] border-hud-green"
            style={{ boxShadow: '0 0 14px rgba(51, 240, 163, 0.42)' }}
          />
          <div
            className="absolute inset-[9px] rotate-45 rounded-[2px] bg-hud-green"
            style={{ boxShadow: '0 0 10px rgba(51, 240, 163, 0.9)' }}
          />
        </div>
        <div className="leading-none">
          <div className="flex items-center gap-2">
            <span className="font-display text-[15px] font-bold tracking-[0.22em] text-hud-bright">
              ABLAB
            </span>
            <span className="font-display text-[11px] font-medium tracking-[0.2em] text-hud-green/80">
              // OPS HUD
            </span>
          </div>
          <div className="mt-0.5 text-[8.5px] uppercase tracking-[0.28em] text-hud-dim">
            Agentic Pentest Swarm
          </div>
        </div>
      </div>

      <div className="h-7 w-px shrink-0 bg-white/[0.08]" />

      {/* View switcher: OPS HUD vs ABLITERATED CHAT */}
      <nav
        aria-label="Primary view"
        className="flex shrink-0 items-center rounded-[6px] border border-white/[0.09] bg-black/40 p-0.5"
      >
        <button
          type="button"
          onClick={() => setActiveView('hud')}
          aria-pressed={activeView === 'hud'}
          className={`rounded-[4px] px-2.5 py-1 font-display text-[10px] font-semibold tracking-[0.16em] transition ${
            activeView === 'hud'
              ? 'border border-hud-cyan/45 bg-hud-cyan/12 text-hud-cyan shadow-[0_0_10px_rgba(55,216,255,0.18)]'
              : 'border border-transparent text-hud-dim hover:text-hud-bright'
          }`}
        >
          OPS HUD
        </button>
        <button
          type="button"
          onClick={() => setActiveView('chat')}
          aria-pressed={activeView === 'chat'}
          className={`inline-flex items-center gap-1.5 rounded-[4px] px-2.5 py-1 font-display text-[10px] font-semibold tracking-[0.16em] transition ${
            activeView === 'chat'
              ? 'border border-hud-green/50 bg-hud-green/12 text-hud-green shadow-[0_0_10px_rgba(51,240,163,0.22)]'
              : 'border border-transparent text-hud-dim hover:text-hud-bright'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              chatStatus === 'up'
                ? 'bg-hud-green'
                : chatStatus === 'down'
                  ? 'bg-hud-red'
                  : 'bg-hud-amber hud-pulse-soft'
            }`}
            style={{
              boxShadow:
                chatStatus === 'up'
                  ? '0 0 6px #33f0a3'
                  : chatStatus === 'down'
                    ? '0 0 6px #ff4d63'
                    : '0 0 6px #ffc24d',
            }}
          />
          LLM CHAT
        </button>
      </nav>

      {/* Run identity & scope chips (HUD view) */}
      {activeView === 'hud' && (
        <div className="flex min-w-0 items-center gap-2">
          <div className="hud-chip shrink-0">
            <span className="text-[9px] uppercase tracking-[0.18em] text-hud-dim">RUN</span>
            <span className="font-semibold text-hud-green">{runId ?? '—'}</span>
          </div>
          <div
            className="hud-chip min-w-0 max-w-[320px]"
            title={scope || targets.join(', ') || 'awaiting target scope'}
          >
            <span className="shrink-0 text-[9px] uppercase tracking-[0.18em] text-hud-dim">
              SCOPE
            </span>
            <span className="truncate text-hud-cyan/95">
              {scope || targets.join(', ') || 'awaiting run…'}
            </span>
          </div>

          {completed && (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-[5px] border border-hud-green/45 bg-hud-green/10 px-2.5 py-1 font-display text-[10px] font-semibold tracking-[0.16em] text-hud-green shadow-[0_0_12px_rgba(51,240,163,0.2)]">
              ✓ COMPLETE · {completed.confirmed}/{completed.findings} CONFIRMED
            </span>
          )}
          {failed && (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-[5px] border border-hud-red/55 bg-hud-red/15 px-2.5 py-1 font-display text-[10px] font-semibold tracking-[0.16em] text-hud-red">
              ✕ RUN FAILED
            </span>
          )}
        </div>
      )}

      <div className="flex-1" />

      {/* Live telemetry cluster */}
      <div className="flex shrink-0 items-center gap-2">
        <MissionClock />
        <EventRateMeter />
        <ConnectionBadge />

        {isReplay && (
          <button
            type="button"
            onClick={onRestartReplay}
            className="rounded-[5px] border border-hud-cyan/35 bg-hud-cyan/[0.07] px-2.5 py-1.5 font-display text-[10px] font-semibold tracking-[0.16em] text-hud-cyan transition hover:border-hud-cyan/70 hover:bg-hud-cyan/15"
            title="Restart replay stream from event 1"
          >
            ↻ REPLAY
          </button>
        )}

        <button
          type="button"
          onClick={toggleFx}
          aria-pressed={fxEnabled}
          className={`rounded-[5px] border px-2 py-1.5 font-display text-[10px] font-semibold tracking-[0.14em] transition ${
            fxEnabled
              ? 'border-hud-green/35 bg-hud-green/[0.08] text-hud-green'
              : 'border-white/10 bg-white/[0.02] text-hud-dim hover:text-hud-text'
          }`}
          title="Toggle CRT scanline & vignette overlay"
        >
          FX
        </button>

        <div className="mx-0.5 h-7 w-px bg-white/[0.08]" />

        {/* Tactical KILL abort switch */}
        <button
          type="button"
          onClick={onKill}
          disabled={killed}
          className={`rounded-[5px] border px-3.5 py-1.5 font-display text-[11.5px] font-bold tracking-[0.26em] transition-all ${
            !killed
              ? 'hud-kill-btn border-hud-red/80 text-hud-red shadow-[0_0_14px_rgba(255,77,99,0.32)]'
              : 'cursor-not-allowed border-white/10 bg-white/[0.02] text-hud-dim'
          }`}
          title={
            !killed
              ? 'POST /api/runs/{run_id}/stop — abort active engagement'
              : isReplay
                ? 'replay paused locally — click REPLAY to restart'
                : 'stop signal dispatched'
          }
        >
          {killLabel}
        </button>
      </div>
    </header>
  );
}
