import { motion } from 'framer-motion';
import { PHASES } from '../lib/events';
import { useHudStore } from '../lib/store';

function computeThreat(
  findings: { severity?: string; confirmed?: boolean }[],
  vulnerableCount: number,
): { score: number; label: string; tone: 'green' | 'amber' | 'red' } {
  let pts = vulnerableCount * 15;
  for (const f of findings) {
    const sev = (f.severity ?? 'info').toLowerCase();
    const mult = f.confirmed ? 1 : 0.6;
    if (sev === 'critical') pts += 38 * mult;
    else if (sev === 'high') pts += 24 * mult;
    else if (sev === 'medium') pts += 12 * mult;
    else if (sev === 'low') pts += 6 * mult;
  }
  const score = Math.min(100, Math.round(pts));
  if (score >= 65) return { score, label: 'CRITICAL', tone: 'red' };
  if (score >= 25) return { score, label: 'ELEVATED', tone: 'amber' };
  return { score, label: 'NOMINAL', tone: 'green' };
}

export default function PhaseTracker() {
  const phase = useHudStore((s) => s.phase);
  const completed = useHudStore((s) => s.completed);
  const failed = useHudStore((s) => s.failed);
  const nodes = useHudStore((s) => s.nodes);
  const findings = useHudStore((s) => s.findings);

  const activeIdx = phase ? PHASES.indexOf(phase) : -1;
  const nodeList = Object.values(nodes);
  const endpointCount = nodeList.filter((n) => n.kind === 'endpoint').length;
  const breachedCount = nodeList.filter(
    (n) => n.kind === 'endpoint' && n.status === 'vulnerable',
  ).length;
  const confirmedCount = findings.filter((f) => f.confirmed).length;

  const threat = computeThreat(findings, breachedCount);
  const filledSegments = Math.max(threat.score > 0 ? 1 : 0, Math.round(threat.score / 10));

  const cardTone = failed
    ? 'hud-card-red'
    : completed
      ? 'hud-card-green'
      : phase === 'attack'
        ? 'hud-card-amber'
        : 'hud-card-cyan';

  const threatTextCls =
    threat.tone === 'red'
      ? 'text-hud-red'
      : threat.tone === 'amber'
        ? 'text-hud-amber'
        : 'text-hud-green';

  const threatSegCls =
    threat.tone === 'red'
      ? 'bg-hud-red shadow-[0_0_8px_rgba(255,77,99,0.75)]'
      : threat.tone === 'amber'
        ? 'bg-hud-amber shadow-[0_0_8px_rgba(255,194,77,0.7)]'
        : 'bg-hud-green shadow-[0_0_8px_rgba(51,240,163,0.65)]';

  return (
    <section className={`hud-card ${cardTone} shrink-0`}>
      <header className="panel-head">
        <span className="flex items-center gap-2">
          <span className="hud-pip" />
          MISSION · PIPELINE
        </span>
        {failed ? (
          <span className="truncate text-[10px] tracking-[0.14em] text-hud-red" title={failed}>
            ✕ {failed.slice(0, 28)}
          </span>
        ) : completed ? (
          <span className="rounded border border-hud-green/40 bg-hud-green/10 px-1.5 py-0.5 text-[9px] tracking-[0.16em] text-hud-green">
            COMPLETE
          </span>
        ) : phase ? (
          <span className="rounded border border-hud-cyan/40 bg-hud-cyan/10 px-1.5 py-0.5 text-[9px] tracking-[0.16em] text-hud-cyan">
            STAGE · {phase.toUpperCase()}
          </span>
        ) : (
          <span className="text-[9.5px] tracking-[0.16em] text-hud-dim">STANDBY</span>
        )}
      </header>

      {/* 5-stage animated kill-chain pipeline */}
      <div className="px-3.5 pb-2.5 pt-3">
        <div className="flex items-center">
          {PHASES.map((p, i) => {
            const done = completed !== null || (activeIdx > -1 && i < activeIdx);
            const active = !completed && activeIdx === i;
            const isFailedActive = active && Boolean(failed);
            const isAttackActive = active && p === 'attack' && !failed;

            const boxCls = done
              ? 'border-hud-green/70 bg-hud-green/15 text-hud-green shadow-[0_0_12px_rgba(51,240,163,0.3)]'
              : isFailedActive
                ? 'border-hud-red bg-hud-red/20 text-hud-red shadow-[0_0_16px_rgba(255,77,99,0.55)]'
                : isAttackActive
                  ? 'border-hud-amber bg-hud-amber/15 text-hud-amber shadow-[0_0_16px_rgba(255,194,77,0.45)]'
                  : active
                    ? 'border-hud-cyan bg-hud-cyan/15 text-hud-cyan shadow-[0_0_16px_rgba(55,216,255,0.45)]'
                    : 'border-white/10 bg-hud-deep/90 text-hud-dim/70';

            const connectorFilled = completed !== null || (activeIdx > -1 && i < activeIdx);
            const connectorActive = !completed && activeIdx === i;

            return (
              <div key={p} className="flex flex-1 items-center last:flex-none">
                <div className="flex flex-col items-center gap-1.5">
                  <div className="relative">
                    {active && !failed && (
                      <span
                        className={`hud-beacon-ring pointer-events-none absolute inset-0 rounded-[5px] border ${
                          isAttackActive ? 'border-hud-amber/80' : 'border-hud-cyan/80'
                        }`}
                      />
                    )}
                    <motion.div
                      animate={{ scale: active ? 1.06 : 1 }}
                      transition={{ duration: 0.28, ease: 'easeOut' }}
                      className={`relative grid h-7 w-7 place-items-center rounded-[5px] border font-display text-[11px] font-bold transition-colors ${boxCls}`}
                    >
                      {done ? '✓' : `0${i + 1}`}
                    </motion.div>
                  </div>
                  <span
                    className={`font-display text-[9px] font-semibold uppercase tracking-[0.18em] transition-colors ${
                      isFailedActive
                        ? 'text-hud-red'
                        : isAttackActive
                          ? 'text-hud-amber'
                          : active
                            ? 'text-hud-cyan'
                            : done
                              ? 'text-hud-green/90'
                              : 'text-hud-dim/70'
                    }`}
                  >
                    {p}
                  </span>
                </div>

                {i < PHASES.length - 1 && (
                  <div className="relative mx-1.5 mb-4 h-[2px] flex-1 overflow-hidden rounded-full bg-white/[0.07]">
                    <motion.div
                      initial={false}
                      animate={{
                        scaleX: connectorFilled ? 1 : connectorActive ? 0.5 : 0,
                      }}
                      transition={{ duration: 0.45, ease: 'easeOut' }}
                      style={{ transformOrigin: 'left center' }}
                      className={`h-full w-full ${
                        connectorFilled
                          ? 'bg-hud-green shadow-[0_0_8px_rgba(51,240,163,0.75)]'
                          : isAttackActive
                            ? 'bg-hud-amber'
                            : 'bg-hud-cyan'
                      }`}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Real-time threat & surface telemetry bar */}
        <div className="mt-3 grid grid-cols-12 gap-2 border-t border-white/[0.06] pt-2.5">
          <div className="col-span-6 rounded-[5px] border border-white/[0.06] bg-black/30 px-2.5 py-1.5">
            <div className="flex items-center justify-between text-[8.5px] uppercase tracking-[0.18em]">
              <span className="text-hud-dim">THREAT INDEX</span>
              <span className={`font-display font-bold ${threatTextCls}`}>
                {threat.label} · {threat.score}
              </span>
            </div>
            <div className="mt-1.5 grid grid-cols-10 gap-1">
              {Array.from({ length: 10 }, (_, idx) => (
                <div
                  key={idx}
                  className={`h-1.5 rounded-[1px] transition-colors duration-300 ${
                    idx < filledSegments ? threatSegCls : 'bg-white/[0.07]'
                  }`}
                />
              ))}
            </div>
          </div>

          <div className="col-span-2 rounded-[5px] border border-white/[0.06] bg-black/30 px-2 py-1.5 text-center">
            <div className="font-display text-[13px] font-bold leading-none text-hud-cyan">
              {endpointCount}
            </div>
            <div className="mt-1 text-[8px] uppercase tracking-[0.15em] text-hud-dim">APIS</div>
          </div>

          <div className="col-span-2 rounded-[5px] border border-white/[0.06] bg-black/30 px-2 py-1.5 text-center">
            <div
              className={`font-display text-[13px] font-bold leading-none ${
                breachedCount > 0 ? 'text-hud-red' : 'text-hud-dim'
              }`}
            >
              {breachedCount}
            </div>
            <div className="mt-1 text-[8px] uppercase tracking-[0.15em] text-hud-dim">PWNED</div>
          </div>

          <div className="col-span-2 rounded-[5px] border border-white/[0.06] bg-black/30 px-2 py-1.5 text-center">
            <div
              className={`font-display text-[13px] font-bold leading-none ${
                confirmedCount > 0 ? 'text-hud-green' : 'text-hud-dim'
              }`}
            >
              {confirmedCount}
            </div>
            <div className="mt-1 text-[8px] uppercase tracking-[0.15em] text-hud-dim">VERIF</div>
          </div>
        </div>
      </div>
    </section>
  );
}
