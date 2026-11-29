export interface ChatHealthResponse {
  status: 'up' | 'down';
  ok: boolean;
  backend: string;
  model: string;
  configured_model?: string;
  endpoint: string;
  latency_ms: number | null;
  gpu_name?: string | null;
  gpu_memory_total_mib?: number | null;
  context_tokens?: number | null;
  loaded?: boolean | null;
  qualified?: boolean | null;
  checked_at?: string;
  error?: string | null;
}

export interface ChatTurnMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export interface ChatReplyResponse {
  reply: string;
  model: string;
  backend: string;
  endpoint: string;
  elapsed_ms: number;
  usage?: ChatUsage | null;
}

export async function fetchChatHealth(signal?: AbortSignal): Promise<ChatHealthResponse> {
  const res = await fetch('/api/chat/health', {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });
  if (!res.ok) {
    throw new Error(`Health probe failed (HTTP ${res.status})`);
  }
  return (await res.json()) as ChatHealthResponse;
}

export async function sendChatMessages(
  messages: ChatTurnMessage[],
  temperature: number,
  signal?: AbortSignal,
): Promise<ChatReplyResponse> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ messages, temperature }),
    signal,
  });

  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const payload = (await res.json()) as { detail?: string };
      if (payload?.detail) detail = payload.detail;
    } catch {
      const text = await res.text().catch(() => '');
      if (text) detail = text.slice(0, 220);
    }
    throw new Error(detail);
  }

  return (await res.json()) as ChatReplyResponse;
}
