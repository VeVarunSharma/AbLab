// Connection layer: live WebSocket feed or JSONL replay, driven by URL params
// and switchable at runtime from the TopBar example selector.
//   live:   ws(s)://<host>/ws/runs/{run_id}      (vite proxies to :8000)
//   replay: ?replay=/replay/sample-run.jsonl     (static file, timed drip)

import type { RunEvent } from './events';
import { DEFAULT_REPLAY_PATH } from './replays';
import { useHudStore, type FeedMode } from './store';

export type { FeedMode };

let mode: FeedMode | null = null;
let started = false;
let activeReplayPath: string | null = null;
let activeRunId = 'default';
let stopActiveFeed: (() => void) | null = null;
let feedGeneration = 0;

export function currentMode(): FeedMode | null {
  return mode;
}

function updateUrl(nextMode: FeedMode, target: string): void {
  const url = new URL(window.location.href);
  if (nextMode === 'replay') {
    url.searchParams.set('replay', target);
    url.searchParams.delete('run');
  } else {
    url.searchParams.delete('replay');
    if (target && target !== 'default') {
      url.searchParams.set('run', target);
    } else {
      url.searchParams.delete('run');
    }
  }
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

export function startConnection(): () => void {
  // Guard against React double-effect invocation in dev.
  if (started) return () => undefined;
  started = true;

  const params = new URLSearchParams(window.location.search);
  const replay = params.get('replay');
  const runId = params.get('run');
  if (runId) activeRunId = runId;

  if (replay !== null) {
    const path = replay.trim() === '' ? DEFAULT_REPLAY_PATH : replay.trim();
    activateReplay(path, false);
  } else {
    activateLive(activeRunId, false);
  }

  return () => {
    stopActiveFeed?.();
    stopActiveFeed = null;
    started = false;
  };
}

function activateReplay(path: string, syncUrl: boolean): void {
  stopActiveFeed?.();
  feedGeneration += 1;
  const gen = feedGeneration;
  mode = 'replay';
  activeReplayPath = path;
  if (syncUrl) updateUrl('replay', path);
  const store = useHudStore.getState();
  store.reset();
  store.setAutoFit(true);
  store.setFeedSource('replay', path);
  stopActiveFeed = startReplay(path, gen);
}

function activateLive(runId: string, syncUrl: boolean): void {
  stopActiveFeed?.();
  feedGeneration += 1;
  const gen = feedGeneration;
  mode = 'live';
  activeReplayPath = null;
  activeRunId = runId || 'default';
  if (syncUrl) updateUrl('live', activeRunId);
  const store = useHudStore.getState();
  store.reset();
  store.setAutoFit(true);
  store.setFeedSource('live', null);
  stopActiveFeed = startLive(activeRunId, gen);
}

export function selectReplay(path: string): void {
  activateReplay(path.trim() || DEFAULT_REPLAY_PATH, true);
}

export function selectLive(runId?: string): void {
  activateLive(runId ?? activeRunId, true);
}

export function restartReplay(): void {
  if (mode !== 'replay' || !activeReplayPath) return;
  activateReplay(activeReplayPath, false);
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

function startReplay(path: string, gen: number): () => void {
  const { setConnection } = useHudStore.getState();
  setConnection('connecting');
  let cancelled = false;
  let timer: number | undefined;
  const controller = new AbortController();

  const stop = () => {
    cancelled = true;
    controller.abort();
    if (timer !== undefined) window.clearTimeout(timer);
    timer = undefined;
  };

  fetch(path, { signal: controller.signal })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
      return res.text();
    })
    .then((text) => {
      if (cancelled || gen !== feedGeneration) return;
      const events = parseJsonl(text);
      useHudStore.getState().setConnection('replaying');
      let idx = 0;
      const step = () => {
        if (cancelled || gen !== feedGeneration) return;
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
      if (cancelled || gen !== feedGeneration) return;
      console.error('[ablab] replay load failed', err);
      useHudStore.getState().setConnection('offline');
    });

  return stop;
}

function startLive(runId: string, gen: number): () => void {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${window.location.host}/ws/runs/${encodeURIComponent(runId)}`;
  let closed = false;
  let retries = 0;
  let socket: WebSocket | null = null;
  let retryTimer: number | undefined;

  const open = () => {
    if (closed || gen !== feedGeneration) return;
    useHudStore.getState().setConnection('connecting');
    socket = new WebSocket(url);
    socket.onopen = () => {
      if (closed || gen !== feedGeneration) return;
      retries = 0;
      useHudStore.getState().setConnection('live');
    };
    socket.onmessage = (msg) => {
      if (closed || gen !== feedGeneration) return;
      try {
        ingest(JSON.parse(msg.data as string) as RunEvent);
      } catch (err) {
        console.warn('[ablab] dropping malformed event', err);
      }
    };
    socket.onclose = () => {
      if (closed || gen !== feedGeneration) return;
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
    stopActiveFeed?.();
    return 'replay';
  }
  try {
    await fetch(`/api/runs/${encodeURIComponent(runId ?? 'default')}/stop`, { method: 'POST' });
  } catch (err) {
    console.warn('[ablab] kill request failed (backend unreachable?)', err);
  }
  return 'sent';
}
