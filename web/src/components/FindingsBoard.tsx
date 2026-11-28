import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { Finding } from '../lib/events';
import { useHudStore } from '../lib/store';

const SEV_CLASSES: Record<string, string> = {
  critical: 'border-hud-red/70 bg-hud-red/15 text-hud-red',
  high: 'border-[#ff7a59]/60 bg-[#ff7a59]/10 text-[#ff7a59]',
  medium: 'border-hud-amber/60 bg-hud-amber/10 text-hud-amber',
  low: 'border-hud-green/60 bg-hud-green/10 text-hud-green',
  info: 'border-hud-cyan/60 bg-hud-cyan/10 text-hud-cyan',
};

function severityCls(sev: string | undefined): string {
  return SEV_CLASSES[(sev ?? 'info').toLowerCase()] ?? SEV_CLASSES.info;
}

function FindingCard({ finding, index }: { finding: Finding; index: number }) {
  const nodes = useHudStore((s) => s.nodes);
  const [open, setOpen] = useState(false);
  const key = finding.id ?? `finding-${index}`;
  const endpointLabel =
    finding.endpoint ??
    (finding.endpoint_id ? (nodes[finding.endpoint_id]?.label ?? finding.endpoint_id) : undefined);
  const evidenceEntries = Object.entries(finding.evidence ?? {}).filter(
    (e): e is [string, string] => typeof e[1] === 'string' && e[1].length > 0,
  );

  return (
    <motion.article
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3 }}
      className="border border-hud-line bg-hud-panel/80 px-2.5 py-2"
    >
      <div className="flex items-center gap-2">
        <span
          className={`shrink-0 border px-1.5 py-px text-[9px] font-bold uppercase tracking-[0.15em] ${severityCls(
            finding.severity,
          )}`}
        >
          {finding.severity ?? 'info'}
        </span>
        {finding.vuln_class && (
          <span className="shrink-0 border border-hud-cyan/40 px-1.5 py-px text-[9px] tracking-[0.1em] text-hud-cyan">
            {finding.vuln_class}
          </span>
        )}
        {finding.confirmed ? (
          <span className="ml-auto shrink-0 text-[10px] text-hud-green" title="validated by re-exploit">
            ✓ CONFIRMED
          </span>
        ) : (
          <span className="ml-auto shrink-0 text-[10px] text-hud-dim">UNCONFIRMED</span>
        )}
      </div>
      <div className="mt-1 text-[11px] font-medium leading-snug text-[#cfd9df]">
        {finding.title ?? key}
      </div>
      {endpointLabel && (
        <div className="mt-0.5 truncate text-[10px] text-hud-cyan/80" title={endpointLabel}>
          ▸ {endpointLabel}
        </div>
      )}
      {finding.description && (
        <div className="mt-1 text-[10px] leading-snug text-hud-dim">{finding.description}</div>
      )}
      {evidenceEntries.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="mt-1.5 text-[10px] tracking-[0.15em] text-hud-amber hover:text-hud-cyan"
        >
          {open ? '▾ EVIDENCE' : '▸ EVIDENCE'}
        </button>
      )}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            {evidenceEntries.map(([label, body]) => (
              <div key={label} className="mt-1.5">
                <div className="text-[9px] uppercase tracking-[0.2em] text-hud-dim">{label}</div>
                <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap border border-hud-line bg-black/60 p-1.5 text-[9.5px] leading-snug text-hud-green/90">
                  {body}
                </pre>
              </div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </motion.article>
  );
}

export default function FindingsBoard() {
  const findings = useHudStore((s) => s.findings);

  return (
    <section className="flex min-h-0 flex-[4] flex-col">
      <header className="panel-head">
        <span>FINDINGS BOARD</span>
        <span className="text-hud-dim/70">
          {findings.length} TOTAL · {findings.filter((f) => f.confirmed).length} CONFIRMED
        </span>
      </header>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2">
        {findings.length === 0 && (
          <div className="pt-2 text-[11px] text-hud-dim/60">// no findings yet — swarm is hunting…</div>
        )}
        {findings.map((f, i) => (
          <FindingCard key={f.id ?? i} finding={f} index={i} />
        ))}
      </div>
    </section>
  );
}
