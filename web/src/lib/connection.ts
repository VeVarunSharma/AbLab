// Connection layer: live WebSocket feed or JSONL replay, driven by URL params.
//   live:   ws(s)://<host>/ws/runs/{run_id}      (vite proxies to :8000)
//   replay: ?replay=/replay/sample-run.jsonl     (static file, timed drip)

import type { RunEvent } from './events';
import { useHudStore } from './store';

export type FeedMode = 'live' | 'replay';

let mode: FeedMode | null = null;
let started = false;
let activeReplayPath: string | null = null;
let stopReplayFeed: (() => void) | null = null;

export function currentMode(): FeedMode | null {
  return mode;
}

export function startConnection(): () => void {
  // Guard against React double-effect invocation in dev.
  if (started) return () => undefined;
  started = true;

  const params = new URLSearchParams(window.location.search);
  const replay = params.get('replay');
  if (replay !== null) {
    mode = 'replay';
    activeReplayPath = replay.trim() === '' ? '/replay/sample-run.jsonl' : replay;
    return startReplay(activeReplayPath);
  }
  mode = 'live';
  const runId = params.get('run') ?? 'default';
  return startLive(runId);
}

export function restartReplay(): void {
  if (mode !== 'replay' || !activeReplayPath) return;
  stopReplayFeed?.();
  useHudStore.getState().reset();
  useHudStore.getState().setAutoFit(true);
  startReplay(activeReplayPath);
}

function ingest(ev: RunEvent): void {
  useHudStore.getState().ingest(ev);
}

function parseJsonl(text: string): RunEvent[] {
  const events: RunEvent[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      events.push(JSON.parse(trimmed) as RunEvent);
    } catch (err) {
      console.warn(`[ablab] replay: skipping malformed line ${i + 1}`, err);
    }
  });
  events.sort((a, b) => a.seq - b.seq);
  return events;
}

function startReplay(path: string): () => void {
  const { setConnection } = useHudStore.getState();
  setConnection('connecting');
  let cancelled = false;
  let timer: number | undefined;

  stopReplayFeed = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };

  fetch(path)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
      return res.text();
    })
    .then((text) => {
      if (cancelled) return;
      const events = parseJsonl(text);
      useHudStore.getState().setConnection('replaying');
      let idx = 0;
      const step = () => {
        if (cancelled) return;
        if (idx >= events.length) return;
        const ev = events[idx];
        ingest(ev);
        idx += 1;
        const next = events[idx];
        // Drip events proportional to recorded timestamps, clamped so the
        // replay feels alive but never stalls.
        const delta = next ? (next.ts - ev.ts) * 1000 * 0.35 : 0;
        const wait = Math.min(450, Math.max(50, delta));
        timer = window.setTimeout(step, wait);
      };
      step();
    })
    .catch((err: unknown) => {
      console.error('[ablab] replay load failed', err);
      if (!cancelled) useHudStore.getState().setConnection('offline');
    });

  return () => {
    cancelled = true;
    if (timer !== undefined) window.clearTimeout(timer);
  };
}

function startLive(runId: string): () => void {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${window.location.host}/ws/runs/${encodeURIComponent(runId)}`;
  let closed = false;
  let retries = 0;
  let socket: WebSocket | null = null;
  let retryTimer: number | undefined;

  const open = () => {
    if (closed) return;
    useHudStore.getState().setConnection('connecting');
    socket = new WebSocket(url);
    socket.onopen = () => {
      retries = 0;
      useHudStore.getState().setConnection('live');
    };
    socket.onmessage = (msg) => {
      try {
        ingest(JSON.parse(msg.data as string) as RunEvent);
      } catch (err) {
        console.warn('[ablab] dropping malformed event', err);
      }
    };
    socket.onclose = () => {
      if (closed) return;
      useHudStore.getState().setConnection('offline');
      if (retries < 5) {
        retries += 1;
        retryTimer = window.setTimeout(open, 1000 * retries);
      }
    };
    socket.onerror = () => {
      socket?.close();
    };
  };

  open();

  return () => {
    closed = true;
    if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    socket?.close();
  };
}

export async function killRun(runId: string | null): Promise<'sent' | 'replay'> {
  useHudStore.getState().setKilled();
  if (mode === 'replay') {
    stopReplayFeed?.();
    return 'replay';
  }
  try {
    await fetch(`/api/runs/${encodeURIComponent(runId ?? 'default')}/stop`, { method: 'POST' });
  } catch (err) {
    console.warn('[ablab] kill request failed (backend unreachable?)', err);
  }
  return 'sent';
}
