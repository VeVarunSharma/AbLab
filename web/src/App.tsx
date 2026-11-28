import { useEffect } from 'react';
import { startConnection } from './lib/connection';
import TopBar from './components/TopBar';
import PhaseTracker from './components/PhaseTracker';
import AssetGraph from './components/AssetGraph';
import SwarmFeed from './components/SwarmFeed';
import FindingsBoard from './components/FindingsBoard';
import LogStream from './components/LogStream';

export default function App() {
  useEffect(() => startConnection(), []);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-hud-bg font-mono text-hud-cyan">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        {/* Asset graph — dominant pane (~65%) */}
        <main className="min-w-0 flex-[65] border-r border-hud-line">
          <AssetGraph />
        </main>
        {/* Right column — phase tracker / swarm feed / findings */}
        <aside className="flex min-h-0 w-[380px] min-w-[380px] flex-[35] flex-col">
          <PhaseTracker />
          <SwarmFeed />
          <FindingsBoard />
        </aside>
      </div>
      {/* Bottom strip — kernel log */}
      <footer className="h-36 border-t border-hud-line">
        <LogStream />
      </footer>
      <div className="crt-overlay" />
    </div>
  );
}
