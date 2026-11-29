import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { Finding } from '../lib/events';
import { useHudStore } from '../lib/store';

interface SeverityStyle {
  badge: string;
  rail: string;
  glow: string;
}

const SEV_STYLES: Record<string, SeverityStyle> = {
  critical: {
    badge: 'border-hud-red/75 bg-hud-red/18 text-hud-red',
    rail: 'bg-hud-red',
    glow: '0 0 12px rgba(255, 77, 99, 0.55)',
  },
  high: {
    badge: 'border-hud-orange/70 bg-hud-orange/15 text-hud-orange',
    rail: 'bg-hud-orange',
    glow: '0 0 10px rgba(255, 122, 89, 0.45)',
  },
  medium: {
    badge: 'border-hud-amber/65 bg-hud-amber/15 text-hud-amber',
    rail: 'bg-hud-amber',
    glow: '0 0 10px rgba(255, 194, 77, 0.4)',
  },
  low: {
    badge: 'border-hud-green/60 bg-hud-green/12 text-hud-green',
    rail: 'bg-hud-green',
    glow: '0 0 8px rgba(51, 240, 163, 0.35)',
  },
  info: {
    badge: 'border-hud-cyan/60 bg-hud-cyan/12 text-hud-cyan',
    rail: 'bg-hud-cyan',
    glow: '0 0 8px rgba(55, 216, 255, 0.35)',
  },
};

function severityStyle(sev: string | undefined): SeverityStyle {
  return SEV_STYLES[(sev ?? 'info').toLowerCase()] ?? SEV_STYLES.info;
}

function FindingCard({ finding, index }: { finding: Finding; index: number }) {
  const nodes = useHudStore((s) => s.nodes);
  const focusedNodeId = useHudStore((s) => s.focusedNodeId);
  const setFocusedNode = useHudStore((s) => s.setFocusedNode);
  const [open, setOpen] = useState(false);

  const key = finding.id ?? `finding-${index}`;
  const style = severityStyle(finding.severity);
  const endpointNodeId = finding.endpoint_id && nodes[finding.endpoint_id] ? finding.endpoint_id : null;
  const endpointLabel =
    finding.endpoint ??
    (finding.endpoint_id ? (nodes[finding.endpoint_id]?.label ?? finding.endpoint_id) : undefined);
  const evidenceEntries = Object.entries(finding.evidence ?? {}).filter(
    (e): e is [string, string] => typeof e[1] === 'string' && e[1].length > 0,
  );
  const isFocused = endpointNodeId !== null && focusedNodeId === endpointNodeId;

  const toggleFocus = () => {
    if (!endpointNodeId) return;
    setFocusedNode(isFocused ? null : endpointNodeId);
  };

  return (
    <motion.article
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, ease: 'easeOut' }}
      className={`relative overflow-hidden rounded-[6px] border bg-black/35 py-2 pl-3.5 pr-2.5 transition-colors ${
        isFocused
          ? 'border-hud-cyan/65 bg-hud-cyan/[0.06] shadow-[0_0_16px_rgba(55,216,255,0.2)]'
          : 'border-white/[0.08] hover:border-white/[0.15]'
      }`}
    >
      {/* Left glowing severity rail */}
      <span
        className={`absolute bottom-0 left-0 top-0 w-[3px] ${style.rail}`}
        style={{ boxShadow: style.glow }}
        aria-hidden="true"
      />

      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={`shrink-0 rounded-[3px] border px-1.5 py-px font-display text-[9px] font-bold uppercase tracking-[0.14em] ${style.badge}`}
        >
          {finding.severity ?? 'info'}
        </span>
        {finding.vuln_class && (
          <span className="shrink-0 rounded-[3px] border border-hud-cyan/35 bg-hud-cyan/[0.07] px-1.5 py-px text-[9px] tracking-[0.08em] text-hud-cyan">
            {finding.vuln_class}
          </span>
        )}
        {finding.id && (
          <span className="text-[9px] tracking-[0.12em] text-hud-dim">{finding.id}</span>
        )}
        {finding.confirmed ? (
          <span
            className="ml-auto shrink-0 rounded-[3px] border border-hud-green/45 bg-hud-green/10 px-1.5 py-px font-display text-[8.5px] font-semibold tracking-[0.14em] text-hud-green"
            title="Validated by deterministic replay"
          >
            ✓ CONFIRMED
          </span>
        ) : (
          <span className="ml-auto shrink-0 rounded-[3px] border border-hud-amber/35 bg-hud-amber/[0.08] px-1.5 py-px font-display text-[8.5px] tracking-[0.14em] text-hud-amber">
            CANDIDATE
          </span>
        )}
      </div>

      <div className="mt-1.5 text-[11px] font-medium leading-snug text-hud-bright">
        {finding.title ?? key}
      </div>

      {endpointLabel && (
        <div className="mt-1 flex items-center justify-between gap-2">
          <span className="truncate text-[10px] text-hud-cyan/90" title={endpointLabel}>
            ▸ {endpointLabel}
          </span>
          {endpointNodeId && (
            <button
              type="button"
              onClick={toggleFocus}
              className={`shrink-0 rounded-[3px] border px-1.5 py-px font-display text-[8.5px] font-semibold tracking-[0.14em] transition ${
                isFocused
                  ? 'border-hud-cyan bg-hud-cyan/20 text-hud-bright'
                  : 'border-white/10 bg-white/[0.03] text-hud-dim hover:border-hud-cyan/50 hover:text-hud-cyan'
              }`}
              title="Highlight and focus this endpoint on the Asset Graph"
            >
              {isFocused ? '⌖ LOCKED' : '⌖ TRACE'}
            </button>
          )}
        </div>
      )}

      {finding.description && (
        <div className="mt-1 text-[10px] leading-snug text-hud-text/75">{finding.description}</div>
      )}

      {evidenceEntries.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="mt-1.5 inline-flex items-center gap-1 font-display text-[9.5px] font-semibold tracking-[0.16em] text-hud-amber transition hover:text-hud-cyan"
        >
          <span>{open ? '▾ HIDE EVIDENCE' : '▸ INSPECT EVIDENCE'}</span>
          <span className="text-[8.5px] text-hud-dim">({evidenceEntries.length})</span>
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
              <div key={label} className="mt-2">
                <div className="font-display text-[8.5px] font-semibold uppercase tracking-[0.2em] text-hud-dim">
                  {label}
                </div>
                <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap rounded-[4px] border border-hud-green/20 bg-[#030608] p-2 text-[9.5px] leading-snug text-hud-green/90">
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

  const counts = useMemo(() => {
    let crit = 0;
    let high = 0;
    let med = 0;
    let confirmed = 0;
    for (const f of findings) {
      const s = (f.severity ?? 'info').toLowerCase();
      if (s === 'critical') crit += 1;
      else if (s === 'high') high += 1;
      else if (s === 'medium') med += 1;
      if (f.confirmed) confirmed += 1;
    }
    return { crit, high, med, confirmed };
  }, [findings]);

  const cardTone =
    counts.crit > 0 || counts.high > 0
      ? 'hud-card-red'
      : findings.length > 0
        ? 'hud-card-amber'
        : 'hud-card-amber';

  return (
    <section className={`hud-card ${cardTone} flex min-h-0 flex-[4] flex-col`}>
      <header className="panel-head">
        <span className="flex items-center gap-2">
          <span className="hud-pip" />
          THREAT · DOSSIER
        </span>
        <div className="flex items-center gap-1.5 text-[9px] tracking-[0.12em]">
          {counts.crit > 0 && (
            <span className="rounded border border-hud-red/50 bg-hud-red/15 px-1.5 py-px text-hud-red">
              {counts.crit} CRIT
            </span>
          )}
          {counts.high > 0 && (
            <span className="rounded border border-hud-orange/50 bg-hud-orange/15 px-1.5 py-px text-hud-orange">
              {counts.high} HIGH
            </span>
          )}
          {counts.med > 0 && (
            <span className="rounded border border-hud-amber/45 bg-hud-amber/12 px-1.5 py-px text-hud-amber">
              {counts.med} MED
            </span>
          )}
          {findings.length === 0 && (
            <span className="text-hud-dim">0 CONFIRMED</span>
          )}
        </div>
      </header>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2.5">
        {findings.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 py-4 text-center">
            <div className="font-display text-[10px] uppercase tracking-[0.22em] text-hud-dim">
              // NO EXPLOITS CONFIRMED YET
            </div>
            <div className="text-[10px] text-hud-dim/65">
              Swarm probes & deterministic replay verdicts stream here live.
            </div>
          </div>
        )}
        {findings.map((f, i) => (
          <FindingCard key={f.id ?? i} finding={f} index={i} />
        ))}
      </div>
    </section>
  );
}
