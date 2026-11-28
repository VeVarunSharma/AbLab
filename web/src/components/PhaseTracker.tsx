import { motion } from 'framer-motion';
import { PHASES } from '../lib/events';
import { useHudStore } from '../lib/store';

export default function PhaseTracker() {
  const phase = useHudStore((s) => s.phase);
  const completed = useHudStore((s) => s.completed);
  const failed = useHudStore((s) => s.failed);

  const activeIdx = phase ? PHASES.indexOf(phase) : -1;

  return (
    <section className="border-b border-hud-line">
      <header className="panel-head">
        <span>RUN PHASE</span>
        {failed && <span className="text-hud-red">✕ {failed.slice(0, 40)}</span>}
      </header>
      <div className="flex items-center px-3 py-3">
        {PHASES.map((p, i) => {
          const done = completed !== null || (activeIdx > -1 && i < activeIdx);
          const active = !completed && activeIdx === i;
          const stateCls = done
            ? 'border-hud-green/60 text-hud-green'
            : active
              ? failed
                ? 'border-hud-red text-hud-red hud-glow-red'
                : 'border-hud-cyan text-hud-cyan hud-pulse-cyan'
              : 'border-hud-dim/40 text-hud-dim/70';
          return (
            <div key={p} className="flex flex-1 items-center last:flex-none">
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                className="flex flex-col items-center gap-1"
              >
                <div
                  className={`grid h-6 w-6 place-items-center border text-[10px] ${stateCls} bg-hud-panel/80`}
                >
                  {done ? '✓' : i + 1}
                </div>
                <span
                  className={`text-[9px] uppercase tracking-[0.2em] ${
                    active ? 'text-hud-cyan' : done ? 'text-hud-green/80' : 'text-hud-dim/70'
                  }`}
                >
                  {p}
                </span>
              </motion.div>
              {i < PHASES.length - 1 && (
                <div
                  className={`mx-1 mb-4 h-px flex-1 ${
                    i < activeIdx || completed ? 'bg-hud-green/50' : 'bg-hud-line'
                  }`}
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
