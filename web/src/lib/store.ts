import { create } from 'zustand';
import { initialRunState, reduceEvent, type RunEvent, type RunState } from './events';

export type ConnectionStatus = 'idle' | 'connecting' | 'live' | 'replaying' | 'offline';
export type FeedMode = 'live' | 'replay';

export interface HudStore extends RunState {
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
