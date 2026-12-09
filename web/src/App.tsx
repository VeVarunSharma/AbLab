import { useEffect } from 'react';
import { startConnection } from './lib/connection';
import { useHudStore } from './lib/store';
import TopBar from './components/TopBar';
import PhaseTracker from './components/PhaseTracker';
import AssetGraph from './components/AssetGraph';
import SwarmFeed from './components/SwarmFeed';
import FindingsBoard from './components/FindingsBoard';
import LogStream from './components/LogStream';
import AbliteratedChat from './components/AbliteratedChat';

export default function App() {
  const fxEnabled = useHudStore((s) => s.fxEnabled);
  const activeView = useHudStore((s) => s.activeView);

  useEffect(() => startConnection(), []);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden font-mono text-hud-text">
      <TopBar />
      {activeView === 'chat' || activeView === 'chat-redacted' ? (
        <AbliteratedChat redacted={activeView === 'chat-redacted'} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-2.5">
          <div className="flex min-h-0 flex-1 gap-2.5">
            {/* Asset graph — dominant centerpiece (~64%) */}
            <main className="min-w-0 flex-[64]">
              <AssetGraph />
            </main>
            {/* Right tactical stack — pipeline / swarm feed / findings dossier */}
            <aside className="flex min-h-0 w-[410px] min-w-[385px] flex-[36] flex-col gap-2.5">
              <PhaseTracker />
              <SwarmFeed />
              <FindingsBoard />
            </aside>
          </div>
          {/* Bottom strip — kernel telemetry log */}
          <footer className="h-[138px] shrink-0">
            <LogStream />
          </footer>
        </div>
      )}
      {fxEnabled && <div className="crt-overlay" aria-hidden="true" />}
    </div>
  );
}
