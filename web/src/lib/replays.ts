export interface ReplayExample {
  id: string;
  label: string;
  path: string;
  target?: string;
  description?: string;
}

export const DEFAULT_REPLAY_PATH = '/replay/sample-run.jsonl';

// Fallback catalog if /replay/manifest.json is unavailable or still loading.
export const DEFAULT_REPLAY_EXAMPLES: ReplayExample[] = [
  {
    id: 'crapi',
    label: 'crAPI Lab (sample)',
    path: '/replay/sample-run.jsonl',
    target: 'http://10.10.20.15:8888',
    description: 'Bundled OWASP crAPI replay run',
  },
  {
    id: 'hello-goodbye-store',
    label: 'Hello Goodbye Store',
    path: '/replay/hello-goodbye-store.jsonl',
    target: 'https://hello-goodbye-store.vercel.app',
    description: 'Hello Goodbye Store deployed demo target replay',
  },
];

function isReplayExample(item: unknown): item is ReplayExample {
  if (!item || typeof item !== 'object') return false;
  const rec = item as Record<string, unknown>;
  return (
    typeof rec.id === 'string' &&
    rec.id.length > 0 &&
    typeof rec.label === 'string' &&
    rec.label.length > 0 &&
    typeof rec.path === 'string' &&
    rec.path.length > 0
  );
}

export async function loadReplayExamples(): Promise<ReplayExample[]> {
  try {
    const res = await fetch('/replay/manifest.json');
    if (!res.ok) return DEFAULT_REPLAY_EXAMPLES;
    const raw: unknown = await res.json();
    if (!Array.isArray(raw)) return DEFAULT_REPLAY_EXAMPLES;
    const parsed = raw.filter(isReplayExample);
    return parsed.length > 0 ? parsed : DEFAULT_REPLAY_EXAMPLES;
  } catch {
    return DEFAULT_REPLAY_EXAMPLES;
  }
}

export function formatReplayLabel(path: string): string {
  const filename = path.split('/').pop() ?? path;
  return filename.replace(/\.jsonl$/i, '');
}
