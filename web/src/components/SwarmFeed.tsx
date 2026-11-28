import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import type { ActivityItem } from '../lib/events';
import { useHudStore } from '../lib/store';

const KIND_TAG: Record<ActivityItem['kind'], string> = {
  thought: 'THINK',
  'tool.call': 'CALL',
  'tool.result': 'RSLT',
  'attack.started': 'ATK▶',
  'attack.result': 'ATK■',
};

function tagClasses(item: ActivityItem): string {
  switch (item.kind) {
    case 'thought':
      return 'border-hud-cyan/50 text-hud-cyan';
    case 'tool.call':
      return 'border-hud-amber/50 text-hud-amber';
    case 'tool.result':
      return item.ok === false
        ? 'border-hud-red/60 text-hud-red'
        : 'border-hud-green/50 text-hud-green';
    case 'attack.started':
      return 'border-hud-amber/70 text-hud-amber';
    case 'attack.result':
      return item.ok ? 'border-hud-red text-hud-red hud-glow-red' : 'border-hud-dim/50 text-hud-dim';
  }
}

function FeedRow({ item }: { item: ActivityItem }) {
  return (
    <motion.div
      initial={{ opacity: 0, x: -10 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.25 }}
      className="flex items-start gap-2 text-[11px] leading-snug"
    >
      <span className="mt-px shrink-0 border border-hud-line bg-hud-panel px-1 py-px text-[9px] text-hud-dim">
        {item.agent}
      </span>
      <span
        className={`mt-px shrink-0 border bg-hud-bg px-1 py-px text-[9px] tracking-[0.1em] ${tagClasses(item)}`}
      >
        {KIND_TAG[item.kind]}
      </span>
      <span
        className={`min-w-0 break-words ${
          item.kind === 'thought'
            ? 'text-[#b8c6cf]'
            : item.kind === 'attack.result' && item.ok
              ? 'text-hud-red'
              : 'text-hud-dim'
        }`}
      >
        {item.text}
      </span>
    </motion.div>
  );
}

export default function SwarmFeed() {
  const activity = useHudStore((s) => s.activity);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && !paused) el.scrollTop = el.scrollHeight;
  }, [activity, paused]);

  return (
    <section className="flex min-h-0 flex-[3] flex-col border-b border-hud-line">
      <header className="panel-head">
        <span>SWARM FEED · AGENT CHATTER</span>
        <span className={paused ? 'text-hud-amber' : 'text-hud-dim/70'}>
          {paused ? '⏸ SCROLL HELD' : `${activity.length} MSGS`}
        </span>
      </header>
      <div
        ref={scrollRef}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 py-2"
      >
        {activity.length === 0 && (
          <div className="pt-2 text-[11px] text-hud-dim/60">// awaiting swarm telemetry…</div>
        )}
        {activity.map((item) => (
          <FeedRow key={`${item.seq}-${item.kind}`} item={item} />
        ))}
      </div>
    </section>
  );
}
