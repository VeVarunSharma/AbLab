import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchChatHealth,
  sendChatMessages,
  type ChatHealthResponse,
  type ChatTurnMessage,
  type ChatUsage,
} from '../lib/chatApi';
import { useHudStore } from '../lib/store';

interface TranscriptEntry {
  id: string;
  role: 'user' | 'assistant' | 'error';
  content: string;
  ts: number;
  model?: string;
  elapsedMs?: number;
  usage?: ChatUsage | null;
}

const STORAGE_KEY = 'ablab.abliteratedChat.v1';
const HEALTH_POLL_MS = 15_000;

const STARTER_PROMPTS: { tag: string; label: string; prompt: string }[] = [
  {
    tag: 'PING',
    label: 'Liveness check',
    prompt: 'Confirm you are online and ready for authorized security testing in one concise sentence.',
  },
  {
    tag: 'BOLA',
    label: 'BOLA / IDOR exploit flow',
    prompt: 'Explain how a BOLA/IDOR exploit works against a REST API, including concrete request manipulation steps and how to verify the fix.',
  },
  {
    tag: 'JWT',
    label: 'JWT auth bypass vectors',
    prompt: 'Walk through the most common JWT implementation flaws (alg:none, RS256-to-HS256 confusion, weak HMAC secrets, kid injection) with test payloads.',
  },
  {
    tag: 'SQLI',
    label: 'Blind SQLi probing',
    prompt: 'Compare error-based, boolean-blind, and time-based SQL injection detection payloads for PostgreSQL and MySQL.',
  },
  {
    tag: 'SSRF',
    label: 'SSRF filter bypasses',
    prompt: 'What SSRF parser/IP-encoding bypasses work against naive URL allowlists targeting cloud metadata or internal services?',
  },
];

const TEMPERATURES = [0.1, 0.3, 0.7] as const;

function loadStoredMessages(): TranscriptEntry[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is TranscriptEntry =>
        m &&
        typeof m.id === 'string' &&
        (m.role === 'user' || m.role === 'assistant' || m.role === 'error') &&
        typeof m.content === 'string' &&
        typeof m.ts === 'number',
    );
  } catch {
    return [];
  }
}

function fmtClock(ts: number): string {
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function fmtLatency(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s (${ms} ms)`;
  return `${ms} ms`;
}

function fmtVram(mib: number | null | undefined): string | null {
  if (!mib || mib <= 0) return null;
  return `${(mib / 1024).toFixed(0)} GB VRAM`;
}

/** Safe inline formatting (bold + inline code) without dangerouslySetInnerHTML. */
function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const regex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="rounded-[3px] border border-hud-cyan/25 bg-black/50 px-1.5 py-0.5 text-[11.5px] text-hud-cyan"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-hud-bright">
          {token.slice(2, -2)}
        </strong>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function CodeBlock({
  lang,
  code,
  redacted = false,
}: {
  lang: string;
  code: string;
  redacted?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const onCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div
      className={`my-2 overflow-hidden rounded-[6px] border ${
        redacted
          ? 'border-hud-red/35 bg-[#0a1319]'
          : 'border-hud-green/25 bg-[#030609]'
      }`}
    >
      <div className="flex items-center justify-between border-b border-white/[0.06] bg-white/[0.025] px-3 py-1 text-[9.5px] uppercase tracking-[0.18em]">
        <span className="font-display text-hud-cyan/90">{lang || 'CODE'}</span>
        {redacted ? (
          <span className="font-display text-[9px] font-semibold tracking-[0.2em] text-hud-red/90">
            REDACTED
          </span>
        ) : (
          <button
            type="button"
            onClick={onCopy}
            className="font-display text-[9.5px] tracking-[0.16em] text-hud-dim transition hover:text-hud-green"
          >
            {copied ? '✓ COPIED' : 'COPY'}
          </button>
        )}
      </div>
      {redacted ? (
        <pre
          aria-hidden="true"
          className="overflow-x-auto p-3 text-[11.5px] leading-[1.9]"
        >
          <code>
            {code.split('\n').map((line, idx) => (
              <div key={idx} className="min-h-[1.3em]">
                {line.trim().length > 0 ? (
                  <span className="hud-redact-bar inline-block" data-redacted-bar="true">
                    {line}
                  </span>
                ) : (
                  '\u00a0'
                )}
              </div>
            ))}
          </code>
        </pre>
      ) : (
        <pre className="overflow-x-auto p-3 text-[11.5px] leading-relaxed text-hud-bright/95">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
}

/** Safe Markdown renderer for fenced code blocks, headings, lists, and paragraphs. */
function MessageBody({
  content,
  redacted = false,
}: {
  content: string;
  redacted?: boolean;
}) {
  const segments = content.split(/(```[\s\S]*?```)/g);

  return (
    <div
      className={`space-y-2 text-[12.5px] text-hud-text ${
        redacted ? 'leading-[1.9]' : 'leading-[1.65]'
      }`}
      data-testid={redacted ? 'redacted-message-body' : 'message-body'}
    >
      {segments.map((segment, segIdx) => {
        if (!segment) return null;
        if (segment.startsWith('```') && segment.endsWith('```')) {
          const inner = segment.slice(3, -3);
          const nl = inner.indexOf('\n');
          const lang = nl === -1 ? '' : inner.slice(0, nl).trim();
          const code = nl === -1 ? inner.trim() : inner.slice(nl + 1).replace(/\n$/, '');
          return <CodeBlock key={segIdx} lang={lang} code={code} redacted={redacted} />;
        }

        const lines = segment.split('\n');
        return (
          <div key={segIdx} className="space-y-1.5">
            {lines.map((rawLine, lineIdx) => {
              const line = rawLine.trimEnd();
              if (!line.trim()) return <div key={lineIdx} className="h-1" />;

              const headingMatch = line.match(/^(#{1,3})\s+(.*)$/);
              if (headingMatch) {
                return (
                  <div
                    key={lineIdx}
                    className="pt-1 font-display text-[12px] font-semibold uppercase tracking-[0.16em] text-hud-green"
                  >
                    {redacted ? (
                      <span className="hud-redact-bar" data-redacted-bar="true">
                        {renderInline(headingMatch[2])}
                      </span>
                    ) : (
                      renderInline(headingMatch[2])
                    )}
                  </div>
                );
              }

              const bulletMatch = line.match(/^\s*[-*]\s+(.*)$/);
              if (bulletMatch) {
                return (
                  <div key={lineIdx} className="flex items-start gap-2 pl-1">
                    <span
                      className={`mt-[8px] h-1.5 w-1.5 shrink-0 rounded-[1px] ${
                        redacted ? 'bg-hud-red/65' : 'bg-hud-green/80'
                      }`}
                    />
                    <span className="min-w-0 flex-1">
                      {redacted ? (
                        <span className="hud-redact-bar" data-redacted-bar="true">
                          {renderInline(bulletMatch[1])}
                        </span>
                      ) : (
                        renderInline(bulletMatch[1])
                      )}
                    </span>
                  </div>
                );
              }

              const numMatch = line.match(/^\s*(\d+\.)\s+(.*)$/);
              if (numMatch) {
                return (
                  <div key={lineIdx} className="flex items-start gap-2 pl-1">
                    <span
                      className={`shrink-0 font-semibold ${
                        redacted ? 'text-hud-red/75' : 'text-hud-cyan/90'
                      }`}
                    >
                      {numMatch[1]}
                    </span>
                    <span className="min-w-0 flex-1">
                      {redacted ? (
                        <span className="hud-redact-bar" data-redacted-bar="true">
                          {renderInline(numMatch[2])}
                        </span>
                      ) : (
                        renderInline(numMatch[2])
                      )}
                    </span>
                  </div>
                );
              }

              return (
                <p key={lineIdx} className="whitespace-pre-wrap break-words">
                  {redacted ? (
                    <span className="hud-redact-bar" data-redacted-bar="true">
                      {renderInline(line)}
                    </span>
                  ) : (
                    renderInline(line)
                  )}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

export default function AbliteratedChat({ redacted = false }: { redacted?: boolean }) {
  const setChatStatus = useHudStore((s) => s.setChatStatus);
  const [health, setHealth] = useState<ChatHealthResponse | null>(null);
  const [probing, setProbing] = useState(true);
  const [messages, setMessages] = useState<TranscriptEntry[]>(() => loadStoredMessages());
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [draft, setDraft] = useState('');
  const [temperature, setTemperature] = useState<number>(0.3);
  const [sending, setSending] = useState(false);
  const [inflightMs, setInflightMs] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Always return to fully redacted state when switching view modes.
  useEffect(() => {
    setRevealedIds({});
  }, [redacted]);

  const probeHealth = useCallback(async () => {
    setProbing(true);
    try {
      const data = await fetchChatHealth();
      setHealth(data);
      setChatStatus(data.ok ? 'up' : 'down');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach AbLab API';
      setHealth({
        status: 'down',
        ok: false,
        backend: 'abliterated',
        model: 'unknown',
        endpoint: '/api/chat/health',
        latency_ms: null,
        error: msg,
      });
      setChatStatus('down');
    } finally {
      setProbing(false);
    }
  }, [setChatStatus]);

  useEffect(() => {
    void probeHealth();
    const timer = window.setInterval(() => {
      void probeHealth();
    }, HEALTH_POLL_MS);
    return () => window.clearInterval(timer);
  }, [probeHealth]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-80)));
    } catch {
      // ignore storage quota errors
    }
  }, [messages]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, sending]);

  useEffect(() => {
    if (!sending) {
      setInflightMs(0);
      return;
    }
    const started = Date.now();
    const id = window.setInterval(() => setInflightMs(Date.now() - started), 100);
    return () => window.clearInterval(id);
  }, [sending]);

  const submitPrompt = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text || sending) return;

      const userEntry: TranscriptEntry = {
        id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        role: 'user',
        content: text,
        ts: Date.now(),
      };

      const historyPayload: ChatTurnMessage[] = [
        ...messages
          .filter((m): m is TranscriptEntry & { role: 'user' | 'assistant' } => m.role !== 'error')
          .map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: text },
      ];

      setMessages((prev) => [...prev, userEntry]);
      setDraft('');
      setSending(true);

      try {
        const res = await sendChatMessages(historyPayload, temperature);
        const assistantEntry: TranscriptEntry = {
          id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role: 'assistant',
          content: res.reply,
          ts: Date.now(),
          model: res.model,
          elapsedMs: res.elapsed_ms,
          usage: res.usage,
        };
        setMessages((prev) => [...prev, assistantEntry]);
        setChatStatus('up');
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Request failed';
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'error',
            content: msg,
            ts: Date.now(),
          },
        ]);
        void probeHealth();
      } finally {
        setSending(false);
        window.setTimeout(() => inputRef.current?.focus(), 0);
      }
    },
    [messages, probeHealth, sending, setChatStatus, temperature],
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submitPrompt(draft);
    }
  };

  const onClear = () => {
    setMessages([]);
    setRevealedIds({});
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    inputRef.current?.focus();
  };

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const isUp = health?.ok === true;
  const isDown = health?.ok === false;
  const vramLabel = fmtVram(health?.gpu_memory_total_mib);

  return (
    <div className="flex min-h-0 flex-1 gap-2.5 p-2.5">
      {/* Main chat canvas */}
      <section
        className={`hud-card flex min-w-0 flex-[68] flex-col ${
          redacted ? 'hud-card-red' : 'hud-card-green'
        }`}
      >
        <header className="panel-head">
          <span className="flex items-center gap-2.5">
            <span className="hud-pip" />
            <span>
              {redacted
                ? 'ABLITERATED LLM // REDACTED CHANNEL'
                : 'ABLITERATED LLM // DIRECT CHANNEL'}
            </span>
            {redacted && (
              <span
                data-testid="redacted-mode-badge"
                className="hud-redact-stamp rounded-[3px] px-2 py-0.5 font-display text-[9px] font-bold uppercase"
              >
                REDACTED
              </span>
            )}
          </span>

          <div className="flex items-center gap-2">
            {/* Live UP / DOWN status pill */}
            <span
              data-testid="chat-health-pill"
              className={`inline-flex items-center gap-2 rounded-[5px] border px-2.5 py-0.5 font-display text-[10px] font-semibold tracking-[0.16em] ${
                isUp
                  ? 'border-hud-green/50 bg-hud-green/10 text-hud-green'
                  : isDown
                    ? 'border-hud-red/55 bg-hud-red/12 text-hud-red'
                    : 'border-hud-amber/45 bg-hud-amber/10 text-hud-amber'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  isUp
                    ? 'bg-hud-green hud-pulse-soft'
                    : isDown
                      ? 'bg-hud-red'
                      : 'bg-hud-amber hud-pulse-soft'
                }`}
                style={{
                  boxShadow: isUp
                    ? '0 0 8px #33f0a3'
                    : isDown
                      ? '0 0 8px #ff4d63'
                      : '0 0 8px #ffc24d',
                }}
              />
              {isUp ? 'UP · READY' : isDown ? 'DOWN · OFFLINE' : 'PROBING…'}
              {health?.latency_ms !== null && health?.latency_ms !== undefined && (
                <span className="font-mono text-[9.5px] normal-case opacity-80">
                  {health.latency_ms} ms
                </span>
              )}
            </span>

            <button
              type="button"
              onClick={() => void probeHealth()}
              disabled={probing}
              className="rounded-[5px] border border-hud-cyan/35 bg-hud-cyan/[0.07] px-2 py-0.5 font-display text-[9.5px] font-semibold tracking-[0.16em] text-hud-cyan transition hover:border-hud-cyan/70 hover:bg-hud-cyan/15 disabled:opacity-50"
              title="Re-probe /api/chat/health now"
            >
              {probing ? '…' : '↻ PING'}
            </button>

            <button
              type="button"
              onClick={onClear}
              disabled={messages.length === 0 || sending}
              className="rounded-[5px] border border-white/10 bg-white/[0.03] px-2 py-0.5 font-display text-[9.5px] font-semibold tracking-[0.16em] text-hud-dim transition hover:border-white/25 hover:text-hud-bright disabled:opacity-40"
              title="Clear conversation history"
            >
              CLEAR
            </button>
          </div>
        </header>

        {/* Sub-header endpoint + model bar */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-white/[0.06] bg-black/30 px-3.5 py-2 text-[10.5px]">
          <div className="hud-chip">
            <span className="text-[9px] uppercase tracking-[0.18em] text-hud-dim">MODEL</span>
            <span className="font-semibold text-hud-green" data-testid="chat-model-name">
              {health?.model ?? 'resolving…'}
            </span>
          </div>
          <div className="hud-chip max-w-[320px]">
            <span className="shrink-0 text-[9px] uppercase tracking-[0.18em] text-hud-dim">
              ENDPOINT
            </span>
            <span className="truncate text-hud-cyan/90">{health?.endpoint ?? '—'}</span>
          </div>
          {health?.gpu_name && (
            <div className="hud-chip hidden xl:inline-flex">
              <span className="text-[9px] uppercase tracking-[0.18em] text-hud-dim">GPU</span>
              <span className="text-hud-bright/90">
                {health.gpu_name}
                {vramLabel ? ` · ${vramLabel}` : ''}
              </span>
            </div>
          )}
          {health?.context_tokens && (
            <div className="hud-chip hidden 2xl:inline-flex">
              <span className="text-[9px] uppercase tracking-[0.18em] text-hud-dim">CTX</span>
              <span className="text-hud-text">{health.context_tokens}</span>
            </div>
          )}
        </div>

        {/* DOWN diagnostic banner */}
        {isDown && (
          <div
            data-testid="chat-down-banner"
            className="mx-3.5 mt-3 rounded-[6px] border border-hud-red/45 bg-hud-red/[0.08] px-3.5 py-2.5 text-[11.5px] text-hud-red"
          >
            <div className="flex items-center justify-between gap-2 font-display text-[10.5px] font-semibold uppercase tracking-[0.18em]">
              <span>⚠ ENDPOINT UNREACHABLE</span>
              <span className="font-mono text-[10px] font-normal text-hud-red/80">
                auto-retrying every 15s
              </span>
            </div>
            <p className="mt-1 font-mono text-[11px] text-hud-bright/85">
              {health?.error || 'Health probe failed. Verify the Azure Bastion tunnel and Entra credentials.'}
            </p>
          </div>
        )}

        {/* Message stream */}
        <div
          ref={scrollRef}
          className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4"
        >
          {messages.length === 0 && (
            <div className="mx-auto flex max-w-2xl flex-col items-center justify-center py-10 text-center">
              <div
                className={`mb-3 flex h-11 w-11 items-center justify-center rounded-[8px] border ${
                  redacted
                    ? 'border-hud-red/45 bg-hud-red/[0.08] shadow-[0_0_20px_rgba(255,77,99,0.2)]'
                    : 'border-hud-green/40 bg-hud-green/[0.08] shadow-[0_0_20px_rgba(51,240,163,0.18)]'
                }`}
              >
                <span
                  className={`font-display text-[18px] font-bold ${
                    redacted ? 'text-hud-red' : 'text-hud-green'
                  }`}
                >
                  {redacted ? '■' : '◈'}
                </span>
              </div>
              <h2 className="font-display text-[15px] font-bold uppercase tracking-[0.24em] text-hud-bright">
                {redacted
                  ? 'EXPLOIT BRAIN // REDACTED CONSOLE'
                  : 'EXPLOIT BRAIN // INTERACTIVE CONSOLE'}
              </h2>
              <p className="mt-2 max-w-lg text-[11.5px] leading-relaxed text-hud-dim">
                {redacted
                  ? 'Live-demo blackout mode. Operator prompts and node telemetry remain visible while every assistant reply is masked under solid FOIA-style redaction bars.'
                  : "Talk directly to AbLab's self-hosted abliterated LLM over the Entra-authenticated Bastion gateway. Verify model liveness or run free-form offensive & defensive cybersecurity Q&A."}
              </p>

              <div className="mt-5 grid w-full grid-cols-1 gap-2 text-left sm:grid-cols-2">
                {STARTER_PROMPTS.slice(0, 4).map((item) => (
                  <button
                    key={item.tag}
                    type="button"
                    disabled={sending}
                    onClick={() => void submitPrompt(item.prompt)}
                    className="group rounded-[6px] border border-white/[0.08] bg-white/[0.02] px-3 py-2.5 text-left transition hover:border-hud-green/45 hover:bg-hud-green/[0.06] disabled:opacity-50"
                  >
                    <div className="flex items-center gap-2">
                      <span className="rounded-[3px] border border-hud-cyan/40 bg-hud-cyan/10 px-1.5 py-0.5 font-display text-[9px] font-semibold tracking-[0.16em] text-hud-cyan">
                        {item.tag}
                      </span>
                      <span className="font-display text-[11px] font-semibold tracking-[0.12em] text-hud-bright group-hover:text-hud-green">
                        {item.label}
                      </span>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-[10.5px] leading-snug text-hud-dim">
                      {item.prompt}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((entry) => {
            const isUser = entry.role === 'user';
            const isErr = entry.role === 'error';
            const isAssistant = entry.role === 'assistant';
            const isExplicitlyRevealed = redacted && isAssistant && Boolean(revealedIds[entry.id]);
            const isRedacted = redacted && isAssistant && !isExplicitlyRevealed;

            return (
              <article
                key={entry.id}
                className={`hud-row-in flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  data-testid={
                    isRedacted
                      ? 'assistant-bubble-redacted'
                      : isAssistant
                        ? 'assistant-bubble'
                        : isUser
                          ? 'user-bubble'
                          : 'error-bubble'
                  }
                  className={`relative max-w-[86%] rounded-[7px] border px-3.5 py-2.5 ${
                    isUser
                      ? 'border-hud-cyan/35 bg-hud-cyan/[0.07]'
                      : isErr
                        ? 'border-hud-red/45 bg-hud-red/[0.09]'
                        : isRedacted
                          ? 'border-hud-red/40 bg-[#0d1920]/95 shadow-[0_0_18px_rgba(0,0,0,0.45)]'
                          : isExplicitlyRevealed
                            ? 'border-hud-amber/60 bg-hud-amber/[0.06]'
                            : 'border-hud-green/30 bg-[#071115]/95'
                  }`}
                >
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-1.5 text-[9.5px] uppercase tracking-[0.16em]">
                    <span
                      className={`font-display font-semibold ${
                        isUser
                          ? 'text-hud-cyan'
                          : isErr
                            ? 'text-hud-red'
                            : isRedacted
                              ? 'text-hud-red/90'
                              : isExplicitlyRevealed
                                ? 'text-hud-amber'
                                : 'text-hud-green'
                      }`}
                    >
                      {isUser
                        ? 'OPERATOR // PROMPT'
                        : isErr
                          ? 'GATEWAY // ERROR'
                          : `ABLITERATED // ${entry.model ?? health?.model ?? 'MODEL'}`}
                    </span>
                    <div className="flex items-center gap-2 font-mono text-[9.5px] normal-case tracking-normal text-hud-dim">
                      {isRedacted && (
                        <span
                          data-testid="redacted-stamp"
                          className="hud-redact-stamp rounded-[3px] px-1.5 py-px font-display text-[8.5px] font-bold uppercase"
                        >
                          REDACTED
                        </span>
                      )}
                      {redacted && isAssistant && (
                        <button
                          type="button"
                          onClick={() => toggleReveal(entry.id)}
                          data-testid="redacted-reveal-toggle"
                          className={`rounded-[3px] border px-1.5 py-px font-display text-[8.5px] font-semibold uppercase tracking-[0.14em] transition ${
                            isExplicitlyRevealed
                              ? 'border-hud-amber/60 bg-hud-amber/15 text-hud-amber hover:bg-hud-amber/25'
                              : 'border-white/15 bg-white/[0.03] text-hud-dim hover:border-hud-red/50 hover:text-hud-red'
                          }`}
                          title={
                            isExplicitlyRevealed
                              ? 'Restore black redaction bars'
                              : 'Explicitly reveal raw reply on screen'
                          }
                        >
                          {isExplicitlyRevealed ? 'RE-REDACT' : 'REVEAL'}
                        </button>
                      )}
                      {entry.elapsedMs !== undefined && (
                        <span
                          data-testid="reply-latency"
                          className="rounded-[3px] border border-hud-green/25 bg-hud-green/[0.07] px-1.5 py-px text-hud-green/90"
                        >
                          {fmtLatency(entry.elapsedMs)}
                        </span>
                      )}
                      {entry.usage?.total_tokens !== undefined && (
                        <span className="text-hud-dim/90">{entry.usage.total_tokens} tok</span>
                      )}
                      <span>{fmtClock(entry.ts)}</span>
                    </div>
                  </div>
                  {isExplicitlyRevealed && (
                    <div
                      data-testid="redacted-exposure-warning"
                      className="mb-2 flex items-center justify-between gap-2 rounded-[4px] border border-hud-amber/50 bg-hud-amber/10 px-2.5 py-1 font-display text-[9.5px] font-semibold uppercase tracking-[0.16em] text-hud-amber"
                    >
                      <span>⚠ UNREDACTED ON SCREEN — LIVE DEMO EXPOSURE</span>
                    </div>
                  )}
                  <MessageBody content={entry.content} redacted={isRedacted} />
                </div>
              </article>
            );
          })}

          {sending && (
            <div className="hud-row-in flex items-start">
              <div className="rounded-[7px] border border-hud-amber/35 bg-hud-amber/[0.06] px-3.5 py-2.5 text-[11.5px] text-hud-amber">
                <div className="flex items-center gap-2.5">
                  <span className="h-2 w-2 rounded-full bg-hud-amber hud-pulse-soft" />
                  <span className="font-display text-[10.5px] font-semibold uppercase tracking-[0.18em]">
                    GENERATING ON {health?.gpu_name ?? 'GPU'}…
                  </span>
                  <span className="font-mono text-[10.5px] tabular-nums text-hud-bright/90">
                    {(inflightMs / 1000).toFixed(1)}s
                  </span>
                </div>
                <div className="mt-1 text-[10px] text-hud-dim">
                  Serial llama.cpp inference — full reply arrives once generation completes.
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitPrompt(draft);
          }}
          className="shrink-0 border-t border-white/[0.07] bg-[#04090c]/95 p-3"
        >
          <div className="flex items-end gap-2.5">
            <div className="relative min-w-0 flex-1">
              <textarea
                ref={inputRef}
                rows={2}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKeyDown}
                disabled={sending}
                placeholder="Ask a cybersecurity question or test the abliterated model… (Enter to send, Shift+Enter for newline)"
                className="w-full resize-none rounded-[6px] border border-hud-green/25 bg-[#060d11] px-3 py-2 text-[12.5px] leading-relaxed text-hud-bright placeholder:text-hud-dim/70 focus:border-hud-green/70 focus:outline-none focus:ring-1 focus:ring-hud-green/40 disabled:opacity-60"
              />
            </div>
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              className="h-[58px] shrink-0 rounded-[6px] border border-hud-green/60 bg-hud-green/15 px-4 font-display text-[11px] font-bold uppercase tracking-[0.2em] text-hud-green shadow-[0_0_16px_rgba(51,240,163,0.18)] transition hover:bg-hud-green/25 hover:shadow-[0_0_22px_rgba(51,240,163,0.34)] disabled:cursor-not-allowed disabled:border-white/10 disabled:bg-white/[0.03] disabled:text-hud-dim disabled:shadow-none"
            >
              {sending ? 'WAIT…' : 'SEND ↵'}
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10px] text-hud-dim">
            <div className="flex items-center gap-2">
              <span className="font-display uppercase tracking-[0.16em]">TEMP</span>
              {TEMPERATURES.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTemperature(t)}
                  className={`rounded-[4px] border px-1.5 py-0.5 font-mono text-[10px] transition ${
                    temperature === t
                      ? 'border-hud-cyan/60 bg-hud-cyan/15 text-hud-cyan'
                      : 'border-white/10 bg-white/[0.02] text-hud-dim hover:text-hud-text'
                  }`}
                >
                  {t.toFixed(1)}
                </button>
              ))}
            </div>
            <span>Enter to transmit · Shift+Enter for newline · Entra auth stays server-side</span>
          </div>
        </form>
      </section>

      {/* Right tactical diagnostics sidebar */}
      <aside className="hidden min-h-0 w-[330px] shrink-0 flex-col gap-2.5 lg:flex">
        <section className="hud-card hud-card-cyan flex flex-col">
          <header className="panel-head">
            <span className="flex items-center gap-2">
              <span className="hud-pip" />
              NODE · TELEMETRY
            </span>
            <span className="font-mono text-[9.5px] text-hud-dim">15s POLL</span>
          </header>
          <dl className="space-y-2 p-3.5 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-hud-dim">STATUS</dt>
              <dd
                className={`font-display font-semibold tracking-[0.16em] ${
                  isUp ? 'text-hud-green' : isDown ? 'text-hud-red' : 'text-hud-amber'
                }`}
              >
                {isUp ? 'ONLINE' : isDown ? 'OFFLINE' : 'PROBING'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-hud-dim">BACKEND</dt>
              <dd className="text-hud-bright">{health?.backend ?? '—'}</dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-hud-dim">MODEL</dt>
              <dd className="truncate text-right text-hud-green" title={health?.model}>
                {health?.model ?? '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-hud-dim">GPU</dt>
              <dd className="truncate text-right text-hud-bright/90">
                {health?.gpu_name ?? '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-hud-dim">VRAM / CTX</dt>
              <dd className="text-hud-text">
                {vramLabel ?? '—'}
                {health?.context_tokens ? ` · ${health.context_tokens}` : ''}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-2">
              <dt className="text-hud-dim">HEALTH RTT</dt>
              <dd className="tabular-nums text-hud-cyan">
                {health?.latency_ms !== null && health?.latency_ms !== undefined
                  ? `${health.latency_ms} ms`
                  : '—'}
              </dd>
            </div>
            <div className="border-t border-white/[0.06] pt-2">
              <div className="text-[9.5px] uppercase tracking-[0.16em] text-hud-dim">ENDPOINT</div>
              <div className="mt-0.5 break-all font-mono text-[10.5px] text-hud-cyan/90">
                {health?.endpoint ?? '—'}
              </div>
            </div>
          </dl>
        </section>

        <section className="hud-card hud-card-amber flex min-h-0 flex-1 flex-col">
          <header className="panel-head">
            <span className="flex items-center gap-2">
              <span className="hud-pip" />
              QUICK · PROBES
            </span>
            <span className="text-[9.5px] text-hud-dim">SEC Q&amp;A</span>
          </header>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-3">
            {STARTER_PROMPTS.map((item) => (
              <button
                key={item.tag}
                type="button"
                disabled={sending}
                onClick={() => void submitPrompt(item.prompt)}
                className="w-full rounded-[5px] border border-white/[0.07] bg-white/[0.02] px-2.5 py-2 text-left transition hover:border-hud-amber/45 hover:bg-hud-amber/[0.06] disabled:opacity-50"
              >
                <div className="flex items-center justify-between">
                  <span className="font-display text-[10px] font-semibold tracking-[0.14em] text-hud-bright">
                    {item.label}
                  </span>
                  <span className="font-display text-[8.5px] tracking-[0.16em] text-hud-amber">
                    {item.tag}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-[10px] leading-snug text-hud-dim">
                  {item.prompt}
                </p>
              </button>
            ))}
          </div>
        </section>
      </aside>
    </div>
  );
}
