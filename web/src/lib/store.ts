import { create } from 'zustand';
import { initialRunState, reduceEvent, type RunEvent, type RunState } from './events';

export type ConnectionStatus = 'idle' | 'connecting' | 'live' | 'replaying' | 'offline';
export type FeedMode = 'live' | 'replay';
export type ActiveView = 'hud' | 'chat' | 'chat-redacted';
export type ChatHealthStatus = 'probing' | 'up' | 'down';

function initialView(): ActiveView {
  if (typeof window === 'undefined') return 'hud';
  const params = new URLSearchParams(window.location.search);
  const viewParam = params.get('view');
  if (viewParam === 'chat-redacted' || window.location.hash === '#chat-redacted') {
    return 'chat-redacted';
  }
  if (viewParam === 'chat' || window.location.hash === '#chat') {
    return 'chat';
  }
  return 'hud';
}

function syncViewUrl(view: ActiveView): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (view === 'hud') {
      url.searchParams.delete('view');
    } else {
      url.searchParams.set('view', view);
    }
    if (url.hash === '#chat' || url.hash === '#chat-redacted') {
      url.hash = '';
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // ignore history errors in non-standard contexts
  }
}

export interface HudStore extends RunState {
  activeView: ActiveView;
  chatStatus: ChatHealthStatus;
  connection: ConnectionStatus;
  feedMode: FeedMode;
  replayPath: string | null;
  eventCount: number;
  // timestamps (ms) of recently ingested events, for the rate counter + sparkline
  rateWindow: number[];
  startedAt: number | null;
  killed: boolean;
  focusedNodeId: string | null;
  fxEnabled: boolean;
  autoFit: boolean;
  setActiveView: (view: ActiveView) => void;
  setChatStatus: (status: ChatHealthStatus) => void;
  ingest: (ev: RunEvent) => void;
  setConnection: (c: ConnectionStatus) => void;
  setFeedSource: (mode: FeedMode, replayPath: string | null) => void;
  setKilled: () => void;
  setFocusedNode: (id: string | null) => void;
  toggleFx: () => void;
  setAutoFit: (enabled: boolean) => void;
  reset: () => void;
}

export const useHudStore = create<HudStore>()((set) => ({
  ...initialRunState,
  activeView: initialView(),
  chatStatus: 'probing',
  connection: 'idle',
  feedMode: 'live',
  replayPath: null,
  eventCount: 0,
  rateWindow: [],
  startedAt: null,
  killed: false,
  focusedNodeId: null,
  fxEnabled: true,
  autoFit: true,
  setActiveView: (activeView) => {
    syncViewUrl(activeView);
    set({ activeView });
  },
  setChatStatus: (chatStatus) => set({ chatStatus }),
  ingest: (ev) =>
    set((s) => {
      const next = reduceEvent(s, ev);
      const now = Date.now();
      const rateWindow = [...s.rateWindow.filter((t) => now - t < 4000), now];
      return {
        ...next,
        eventCount: s.eventCount + 1,
        rateWindow,
        startedAt: s.startedAt ?? now,
      };
    }),
  setConnection: (connection) => set({ connection }),
  setFeedSource: (feedMode, replayPath) => set({ feedMode, replayPath }),
  setKilled: () => set({ killed: true }),
  setFocusedNode: (focusedNodeId) => set({ focusedNodeId }),
  toggleFx: () => set((s) => ({ fxEnabled: !s.fxEnabled })),
  setAutoFit: (autoFit) => set({ autoFit }),
  reset: () =>
    set({
      ...initialRunState,
      eventCount: 0,
      rateWindow: [],
      startedAt: null,
      killed: false,
      focusedNodeId: null,
    }),
}));
