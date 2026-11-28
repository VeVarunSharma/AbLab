import { create } from 'zustand';
import { initialRunState, reduceEvent, type RunEvent, type RunState } from './events';

export type ConnectionStatus = 'idle' | 'connecting' | 'live' | 'replaying' | 'offline';

export interface HudStore extends RunState {
  connection: ConnectionStatus;
  eventCount: number;
  // timestamps (ms) of recently ingested events, for the rate counter
  rateWindow: number[];
  killed: boolean;
  ingest: (ev: RunEvent) => void;
  setConnection: (c: ConnectionStatus) => void;
  setKilled: () => void;
  reset: () => void;
}

export const useHudStore = create<HudStore>()((set) => ({
  ...initialRunState,
  connection: 'idle',
  eventCount: 0,
  rateWindow: [],
  killed: false,
  ingest: (ev) =>
    set((s) => {
      const next = reduceEvent(s, ev);
      const now = Date.now();
      const rateWindow = [...s.rateWindow.filter((t) => now - t < 3000), now];
      return { ...next, eventCount: s.eventCount + 1, rateWindow };
    }),
  setConnection: (connection) => set({ connection }),
  setKilled: () => set({ killed: true }),
  reset: () => set({ ...initialRunState, eventCount: 0, rateWindow: [], killed: false }),
}));
