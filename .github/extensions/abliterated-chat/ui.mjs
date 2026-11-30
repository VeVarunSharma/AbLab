// Ghostscreen cyber-ops chat UI served by the loopback extension server.
// Matches AbLab's HUD palette (obsidian, neon emerald/cyan, Chakra Petch / JetBrains Mono)
// and builds all message DOM nodes safely via textContent (no untrusted innerHTML).

export function renderChatHtml({ conversationId, title }) {
    const safeTitle = String(title || "Abliterated LLM Chat")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const initialConfig = JSON.stringify({ conversationId, title: title || "Abliterated LLM Chat" })
        .replace(/</g, "\\u003c");

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <meta name="theme-color" content="#050a0e" />
  <title>${safeTitle}</title>
  <style>
    :root {
      color-scheme: dark;
      --status-bar-color: #050a0e;
      --hud-bg: #04070a;
      --hud-panel: #081014;
      --hud-line: #15272e;
      --hud-green: #33f0a3;
      --hud-cyan: #37d8ff;
      --hud-amber: #ffc24d;
      --hud-red: #ff4d63;
      --hud-text: #a8c2b9;
      --hud-bright: #eafff6;
      --hud-dim: #5c7771;
      --font-display: "Chakra Petch", "JetBrains Mono", var(--font-mono, ui-monospace, SFMono-Regular, Consolas, monospace);
      --font-mono-hud: "JetBrains Mono", var(--font-mono, ui-monospace, SFMono-Regular, Consolas, monospace);
    }

    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; }
    body {
      background:
        radial-gradient(120% 85% at 50% -10%, rgba(16, 48, 56, 0.58) 0%, rgba(5, 11, 14, 0.94) 48%, #04070a 100%),
        #04070a;
      color: var(--hud-text);
      font-family: var(--font-mono-hud);
      font-size: 12.5px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      -webkit-font-smoothing: antialiased;
    }

    .topbar {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 14px;
      background: rgba(5, 10, 14, 0.92);
      border-bottom: 1px solid rgba(51, 240, 163, 0.22);
      flex-shrink: 0;
    }
    .topbar::after {
      content: "";
      position: absolute;
      left: 0; right: 0; bottom: 0; height: 1px;
      background: linear-gradient(90deg, rgba(51, 240, 163, 0.48) 0%, rgba(55, 216, 255, 0.22) 45%, transparent 80%);
      pointer-events: none;
    }

    .brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .diamond {
      width: 22px; height: 22px; position: relative; flex-shrink: 0;
    }
    .diamond::before {
      content: "";
      position: absolute; inset: 2px;
      transform: rotate(45deg);
      border-radius: 4px;
      border: 1.5px solid var(--hud-green);
      box-shadow: 0 0 12px rgba(51, 240, 163, 0.42);
    }
    .diamond::after {
      content: "";
      position: absolute; inset: 7px;
      transform: rotate(45deg);
      border-radius: 1.5px;
      background: var(--hud-green);
      box-shadow: 0 0 8px rgba(51, 240, 163, 0.9);
    }
    .brand-title {
      font-family: var(--font-display);
      font-size: 13px;
      font-weight: 700;
      letter-spacing: 0.18em;
      color: var(--hud-bright);
      text-transform: uppercase;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .brand-sub {
      font-size: 9px;
      letter-spacing: 0.22em;
      color: var(--hud-dim);
      text-transform: uppercase;
      margin-top: 2px;
    }

    .actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }

    .status-pill {
      display: inline-flex; align-items: center; gap: 7px;
      border-radius: 5px; border: 1px solid rgba(255, 194, 77, 0.45);
      background: rgba(255, 194, 77, 0.1);
      color: var(--hud-amber);
      padding: 4px 9px;
      font-family: var(--font-display);
      font-size: 10px; font-weight: 700; letter-spacing: 0.15em;
      text-transform: uppercase;
    }
    .status-pill.up {
      border-color: rgba(51, 240, 163, 0.5);
      background: rgba(51, 240, 163, 0.1);
      color: var(--hud-green);
    }
    .status-pill.down {
      border-color: rgba(255, 77, 99, 0.55);
      background: rgba(255, 77, 99, 0.12);
      color: var(--hud-red);
    }
    .status-dot {
      width: 7px; height: 7px; border-radius: 999px;
      background: currentColor;
      box-shadow: 0 0 8px currentColor;
    }
    .status-pill.up .status-dot,
    .status-pill.probing .status-dot {
      animation: pulse 1.8s ease-in-out infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 0.6; transform: scale(0.92); }
      50% { opacity: 1; transform: scale(1.1); }
    }

    .btn {
      border-radius: 5px;
      border: 1px solid rgba(255, 255, 255, 0.12);
      background: rgba(255, 255, 255, 0.03);
      color: var(--hud-text);
      padding: 4px 8px;
      font-family: var(--font-display);
      font-size: 9.5px; font-weight: 600; letter-spacing: 0.14em;
      text-transform: uppercase;
      cursor: pointer;
      transition: all 140ms ease;
    }
    .btn:hover:not(:disabled) {
      border-color: rgba(55, 216, 255, 0.65);
      color: var(--hud-cyan);
      background: rgba(55, 216, 255, 0.1);
    }
    .btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-send {
      height: 56px;
      padding: 0 16px;
      border-color: rgba(51, 240, 163, 0.6);
      background: rgba(51, 240, 163, 0.14);
      color: var(--hud-green);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.18em;
      box-shadow: 0 0 16px rgba(51, 240, 163, 0.16);
    }
    .btn-send:hover:not(:disabled) {
      border-color: var(--hud-green);
      background: rgba(51, 240, 163, 0.24);
      color: var(--hud-bright);
      box-shadow: 0 0 22px rgba(51, 240, 163, 0.3);
    }

    .meta-bar {
      display: flex; flex-wrap: wrap; align-items: center; gap: 6px;
      padding: 7px 14px;
      background: rgba(4, 8, 11, 0.85);
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      flex-shrink: 0;
    }
    .chip {
      display: inline-flex; align-items: center; gap: 6px;
      border-radius: 4px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      background: rgba(255, 255, 255, 0.025);
      padding: 3px 8px;
      font-size: 10.5px;
      max-width: 100%;
    }
    .chip-label {
      font-size: 8.5px; letter-spacing: 0.18em; color: var(--hud-dim); text-transform: uppercase;
    }
    .chip-val { color: var(--hud-bright); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .chip-val.green { color: var(--hud-green); font-weight: 600; }
    .chip-val.cyan { color: var(--hud-cyan); }

    .down-banner {
      display: none;
      margin: 10px 14px 0;
      padding: 9px 12px;
      border-radius: 6px;
      border: 1px solid rgba(255, 77, 99, 0.45);
      background: rgba(255, 77, 99, 0.09);
      color: var(--hud-red);
      flex-shrink: 0;
    }
    .down-banner.visible { display: block; }
    .down-title {
      font-family: var(--font-display);
      font-size: 10px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase;
    }
    .down-detail { margin-top: 4px; font-size: 11px; color: var(--hud-bright); word-break: break-word; }

    .transcript {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .empty {
      margin: auto;
      max-width: 620px;
      text-align: center;
      padding: 18px 8px;
    }
    .empty-icon {
      width: 40px; height: 40px; margin: 0 auto 10px;
      display: flex; align-items: center; justify-content: center;
      border-radius: 7px;
      border: 1px solid rgba(51, 240, 163, 0.42);
      background: rgba(51, 240, 163, 0.08);
      color: var(--hud-green); font-size: 18px;
      box-shadow: 0 0 18px rgba(51, 240, 163, 0.16);
    }
    .empty h2 {
      margin: 0;
      font-family: var(--font-display);
      font-size: 14px; letter-spacing: 0.22em; text-transform: uppercase;
      color: var(--hud-bright);
    }
    .empty p { margin: 8px auto 14px; max-width: 480px; color: var(--hud-dim); line-height: 1.6; font-size: 11.5px; }

    .starters {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 8px;
      text-align: left;
    }
    .starter {
      border-radius: 6px;
      border: 1px solid rgba(255, 255, 255, 0.08);
      background: rgba(255, 255, 255, 0.025);
      padding: 9px 11px;
      color: var(--hud-text);
      text-align: left;
      cursor: pointer;
      font-family: inherit;
      transition: all 140ms ease;
    }
    .starter:hover:not(:disabled) {
      border-color: rgba(51, 240, 163, 0.48);
      background: rgba(51, 240, 163, 0.07);
    }
    .starter-head { display: flex; align-items: center; gap: 7px; }
    .starter-tag {
      border-radius: 3px;
      border: 1px solid rgba(55, 216, 255, 0.42);
      background: rgba(55, 216, 255, 0.1);
      color: var(--hud-cyan);
      padding: 1px 5px;
      font-family: var(--font-display);
      font-size: 9px; font-weight: 700; letter-spacing: 0.14em;
    }
    .starter-label { font-family: var(--font-display); font-size: 11px; font-weight: 600; color: var(--hud-bright); }
    .starter-prompt { margin-top: 5px; font-size: 10.5px; color: var(--hud-dim); line-height: 1.45; }

    .msg-row { display: flex; flex-direction: column; }
    .msg-row.user { align-items: flex-end; }
    .msg-row.assistant, .msg-row.error { align-items: flex-start; }

    .bubble {
      max-width: 90%;
      border-radius: 7px;
      border: 1px solid rgba(51, 240, 163, 0.3);
      background: rgba(7, 17, 21, 0.94);
      padding: 10px 13px;
    }
    .msg-row.user .bubble {
      border-color: rgba(55, 216, 255, 0.36);
      background: rgba(55, 216, 255, 0.07);
    }
    .msg-row.error .bubble {
      border-color: rgba(255, 77, 99, 0.45);
      background: rgba(255, 77, 99, 0.09);
    }

    .bubble-head {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 10px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      padding-bottom: 5px;
      margin-bottom: 7px;
      font-size: 9.5px;
      letter-spacing: 0.14em;
      text-transform: uppercase;
    }
    .bubble-role { font-family: var(--font-display); font-weight: 700; color: var(--hud-green); }
    .msg-row.user .bubble-role { color: var(--hud-cyan); }
    .msg-row.error .bubble-role { color: var(--hud-red); }

    .bubble-meta { display: flex; align-items: center; gap: 7px; color: var(--hud-dim); text-transform: none; letter-spacing: 0.02em; }
    .latency-badge {
      border-radius: 3px;
      border: 1px solid rgba(51, 240, 163, 0.28);
      background: rgba(51, 240, 163, 0.08);
      color: var(--hud-green);
      padding: 1px 5px;
    }

    .bubble-body { line-height: 1.62; color: var(--hud-text); word-break: break-word; }
    .bubble-body p { margin: 0 0 6px; white-space: pre-wrap; }
    .bubble-body p:last-child { margin-bottom: 0; }
    .md-bullet { display: flex; align-items: flex-start; gap: 8px; margin: 0 0 6px; padding-left: 2px; }
    .md-bullet:last-child { margin-bottom: 0; }
    .md-bullet-dot { width: 5px; height: 5px; border-radius: 1px; background: rgba(51, 240, 163, 0.85); margin-top: 8px; flex-shrink: 0; }
    .md-bullet-text { flex: 1; min-width: 0; }
    .bubble-body .md-h {
      font-family: var(--font-display);
      font-size: 11.5px; font-weight: 700; letter-spacing: 0.14em;
      text-transform: uppercase; color: var(--hud-green);
      margin: 8px 0 4px;
    }
    .bubble-body code.inline {
      border-radius: 3px;
      border: 1px solid rgba(55, 216, 255, 0.24);
      background: rgba(0, 0, 0, 0.5);
      padding: 1px 4px;
      color: var(--hud-cyan);
      font-size: 11.5px;
    }
    .code-wrap {
      margin: 8px 0;
      border-radius: 6px;
      border: 1px solid rgba(51, 240, 163, 0.25);
      background: #030609;
      overflow: hidden;
    }
    .code-head {
      display: flex; align-items: center; justify-content: space-between;
      padding: 4px 10px;
      background: rgba(255, 255, 255, 0.025);
      border-bottom: 1px solid rgba(255, 255, 255, 0.06);
      font-family: var(--font-display);
      font-size: 9.5px; letter-spacing: 0.16em; text-transform: uppercase;
      color: var(--hud-cyan);
    }
    .code-wrap pre {
      margin: 0; padding: 10px; overflow-x: auto;
      color: var(--hud-bright); font-size: 11.5px; line-height: 1.5;
    }

    .thinking {
      display: none;
      align-self: flex-start;
      border-radius: 7px;
      border: 1px solid rgba(255, 194, 77, 0.38);
      background: rgba(255, 194, 77, 0.07);
      padding: 9px 13px;
      color: var(--hud-amber);
    }
    .thinking.visible { display: block; }
    .thinking-head {
      display: flex; align-items: center; gap: 8px;
      font-family: var(--font-display);
      font-size: 10.5px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase;
    }
    .thinking-sub { margin-top: 4px; font-size: 10px; color: var(--hud-dim); }

    .composer {
      flex-shrink: 0;
      border-top: 1px solid rgba(255, 255, 255, 0.07);
      background: rgba(4, 9, 12, 0.96);
      padding: 10px 14px;
    }
    .composer-row { display: flex; align-items: flex-end; gap: 8px; }
    textarea {
      flex: 1;
      resize: none;
      min-height: 56px;
      max-height: 160px;
      border-radius: 6px;
      border: 1px solid rgba(51, 240, 163, 0.25);
      background: #060d11;
      color: var(--hud-bright);
      padding: 8px 11px;
      font-family: inherit;
      font-size: 12.5px;
      line-height: 1.5;
      outline: none;
    }
    textarea:focus {
      border-color: rgba(51, 240, 163, 0.72);
      box-shadow: 0 0 0 1px rgba(51, 240, 163, 0.35);
    }
    textarea::placeholder { color: rgba(92, 119, 113, 0.8); }

    .composer-foot {
      margin-top: 7px;
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;
      font-size: 10px; color: var(--hud-dim);
    }
    .temp-group { display: flex; align-items: center; gap: 5px; }
    .temp-btn {
      border-radius: 4px;
      border: 1px solid rgba(255, 255, 255, 0.1);
      background: rgba(255, 255, 255, 0.02);
      color: var(--hud-dim);
      padding: 2px 6px;
      font-family: inherit;
      font-size: 10px;
      cursor: pointer;
    }
    .temp-btn.active {
      border-color: rgba(55, 216, 255, 0.6);
      background: rgba(55, 216, 255, 0.14);
      color: var(--hud-cyan);
    }

    ::-webkit-scrollbar { width: 7px; height: 7px; }
    ::-webkit-scrollbar-track { background: rgba(4, 7, 10, 0.6); }
    ::-webkit-scrollbar-thumb { background: #172b32; border-radius: 4px; }
    ::-webkit-scrollbar-thumb:hover { background: rgba(51, 240, 163, 0.4); }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <div class="diamond" aria-hidden="true"></div>
      <div>
        <div class="brand-title">ABLAB // ABLITERATED CHAT</div>
        <div class="brand-sub">Direct Exploit-Brain Console</div>
      </div>
    </div>
    <div class="actions">
      <span id="statusPill" class="status-pill probing" data-testid="canvas-health-pill">
        <span class="status-dot"></span>
        <span id="statusText">PROBING…</span>
        <span id="statusRtt" style="text-transform:none;font-family:var(--font-mono-hud);font-weight:500;opacity:0.85;"></span>
      </span>
      <button id="pingBtn" class="btn" type="button" title="Probe endpoint health now">↻ PING</button>
      <button id="clearBtn" class="btn" type="button" title="Clear conversation">CLEAR</button>
    </div>
  </header>

  <div class="meta-bar">
    <div class="chip"><span class="chip-label">MODEL</span><span id="metaModel" class="chip-val green">resolving…</span></div>
    <div class="chip"><span class="chip-label">ENDPOINT</span><span id="metaEndpoint" class="chip-val cyan">—</span></div>
    <div class="chip" id="metaGpuWrap" style="display:none"><span class="chip-label">GPU</span><span id="metaGpu" class="chip-val">—</span></div>
    <div class="chip" id="metaCtxWrap" style="display:none"><span class="chip-label">CTX</span><span id="metaCtx" class="chip-val">—</span></div>
  </div>

  <div id="downBanner" class="down-banner">
    <div class="down-title">⚠ MODEL ENDPOINT UNREACHABLE</div>
    <div id="downDetail" class="down-detail"></div>
  </div>

  <main id="transcript" class="transcript">
    <div id="thinkingBox" class="thinking">
      <div class="thinking-head">
        <span class="status-dot"></span>
        <span id="thinkingLabel">GENERATING…</span>
        <span id="thinkingTimer">0.0s</span>
      </div>
      <div class="thinking-sub">Serial GPU inference — full reply appears once complete.</div>
    </div>
  </main>

  <form id="chatForm" class="composer">
    <div class="composer-row">
      <textarea id="promptInput" rows="2" placeholder="Ask a cybersecurity question or test if the abliterated model is live… (Enter to send, Shift+Enter for newline)"></textarea>
      <button id="sendBtn" class="btn btn-send" type="submit">SEND ↵</button>
    </div>
    <div class="composer-foot">
      <div class="temp-group">
        <span style="letter-spacing:0.14em;text-transform:uppercase;">TEMP</span>
        <button type="button" class="temp-btn" data-temp="0.1">0.1</button>
        <button type="button" class="temp-btn active" data-temp="0.3">0.3</button>
        <button type="button" class="temp-btn" data-temp="0.7">0.7</button>
      </div>
      <span>Enter to transmit · Shift+Enter for newline · Entra auth handled locally</span>
    </div>
  </form>

  <script>
    const CONFIG = ${initialConfig};
    const STARTERS = [
      { tag: "PING", label: "Liveness check", prompt: "Confirm you are online and ready for authorized security testing in one concise sentence." },
      { tag: "BOLA", label: "BOLA / IDOR exploit", prompt: "Explain how a BOLA/IDOR exploit works against a REST API, including concrete request manipulation steps and how to verify the fix." },
      { tag: "JWT", label: "JWT bypass vectors", prompt: "Walk through common JWT flaws (alg:none, RS256-to-HS256 confusion, kid injection) with concrete test payloads." },
      { tag: "SSRF", label: "SSRF filter bypasses", prompt: "What SSRF parser or IP-encoding bypasses defeat naive allowlists targeting internal services or cloud metadata?" }
    ];

    let state = { messages: [], health: null, temperature: 0.3, sending: false };
    let timerInterval = null;

    const statusPill = document.getElementById("statusPill");
    const statusText = document.getElementById("statusText");
    const statusRtt = document.getElementById("statusRtt");
    const pingBtn = document.getElementById("pingBtn");
    const clearBtn = document.getElementById("clearBtn");
    const metaModel = document.getElementById("metaModel");
    const metaEndpoint = document.getElementById("metaEndpoint");
    const metaGpuWrap = document.getElementById("metaGpuWrap");
    const metaGpu = document.getElementById("metaGpu");
    const metaCtxWrap = document.getElementById("metaCtxWrap");
    const metaCtx = document.getElementById("metaCtx");
    const downBanner = document.getElementById("downBanner");
    const downDetail = document.getElementById("downDetail");
    const transcript = document.getElementById("transcript");
    const thinkingBox = document.getElementById("thinkingBox");
    const thinkingLabel = document.getElementById("thinkingLabel");
    const thinkingTimer = document.getElementById("thinkingTimer");
    const promptInput = document.getElementById("promptInput");
    const sendBtn = document.getElementById("sendBtn");
    const chatForm = document.getElementById("chatForm");

    function fmtTime(ts) {
      const d = new Date(ts || Date.now());
      return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
    }
    function fmtLatency(ms) {
      if (ms === null || ms === undefined) return "";
      return ms >= 1000 ? (ms / 1000).toFixed(2) + "s (" + ms + " ms)" : ms + " ms";
    }

    function renderInlineInto(parent, text) {
      const re = /(\`[^\`]+\`|\\*\\*[^*]+\\*\\*)/g;
      let last = 0, m;
      while ((m = re.exec(text)) !== null) {
        if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
        const tok = m[0];
        if (tok.startsWith("\`")) {
          const code = document.createElement("code");
          code.className = "inline";
          code.textContent = tok.slice(1, -1);
          parent.appendChild(code);
        } else {
          const strong = document.createElement("strong");
          strong.style.color = "var(--hud-bright)";
          strong.textContent = tok.slice(2, -2);
          parent.appendChild(strong);
        }
        last = m.index + tok.length;
      }
      if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
    }

    function renderBody(text) {
      const body = document.createElement("div");
      body.className = "bubble-body";
      const segments = String(text || "").split(/(\`\`\`[\\s\\S]*?\`\`\`)/g);
      for (const seg of segments) {
        if (!seg) continue;
        if (seg.startsWith("\`\`\`") && seg.endsWith("\`\`\`")) {
          const inner = seg.slice(3, -3);
          const nl = inner.indexOf("\\n");
          const lang = nl === -1 ? "CODE" : (inner.slice(0, nl).trim() || "CODE");
          const codeText = nl === -1 ? inner.trim() : inner.slice(nl + 1).replace(/\\n$/, "");
          const wrap = document.createElement("div");
          wrap.className = "code-wrap";
          const head = document.createElement("div");
          head.className = "code-head";
          const langSpan = document.createElement("span");
          langSpan.textContent = lang;
          const copyBtn = document.createElement("button");
          copyBtn.type = "button";
          copyBtn.className = "btn";
          copyBtn.textContent = "COPY";
          copyBtn.addEventListener("click", () => {
            navigator.clipboard?.writeText(codeText).then(() => {
              copyBtn.textContent = "✓ COPIED";
              setTimeout(() => { copyBtn.textContent = "COPY"; }, 1400);
            });
          });
          head.append(langSpan, copyBtn);
          const pre = document.createElement("pre");
          const code = document.createElement("code");
          code.textContent = codeText;
          pre.appendChild(code);
          wrap.append(head, pre);
          body.appendChild(wrap);
          continue;
        }
        for (const rawLine of seg.split("\\n")) {
          const line = rawLine.trimEnd();
          if (!line.trim()) continue;
          const hm = line.match(/^#{1,3}\\s+(.*)$/);
          if (hm) {
            const h = document.createElement("div");
            h.className = "md-h";
            renderInlineInto(h, hm[1]);
            body.appendChild(h);
            continue;
          }
          const bm = line.match(/^\\s*[-*]\\s+(.*)$/);
          if (bm) {
            const row = document.createElement("div");
            row.className = "md-bullet";
            const dot = document.createElement("span");
            dot.className = "md-bullet-dot";
            const txt = document.createElement("span");
            txt.className = "md-bullet-text";
            renderInlineInto(txt, bm[1]);
            row.append(dot, txt);
            body.appendChild(row);
            continue;
          }
          const p = document.createElement("p");
          renderInlineInto(p, line);
          body.appendChild(p);
        }
      }
      return body;
    }

    function renderHealth(h) {
      state.health = h;
      if (!h) {
        statusPill.className = "status-pill probing";
        statusText.textContent = "PROBING…";
        return;
      }
      const ok = Boolean(h.ok);
      statusPill.className = "status-pill " + (ok ? "up" : "down");
      statusText.textContent = ok ? "UP · READY" : "DOWN · OFFLINE";
      statusRtt.textContent =
        h.latency_ms !== null && h.latency_ms !== undefined ? h.latency_ms + " ms" : "";
      metaModel.textContent = h.model || "unknown";
      metaEndpoint.textContent = h.endpoint || "—";
      if (h.gpu_name) {
        const vram = h.gpu_memory_total_mib ? " · " + Math.round(h.gpu_memory_total_mib / 1024) + " GB" : "";
        metaGpu.textContent = h.gpu_name + vram;
        metaGpuWrap.style.display = "inline-flex";
      } else {
        metaGpuWrap.style.display = "none";
      }
      if (h.context_tokens) {
        metaCtx.textContent = String(h.context_tokens);
        metaCtxWrap.style.display = "inline-flex";
      } else {
        metaCtxWrap.style.display = "none";
      }
      if (!ok) {
        downDetail.textContent = h.error || "Health check failed. Verify Bastion tunnel and Entra credentials.";
        downBanner.classList.add("visible");
      } else {
        downBanner.classList.remove("visible");
      }
    }

    function renderMessages() {
      // Remove everything except thinkingBox
      Array.from(transcript.children).forEach((child) => {
        if (child !== thinkingBox) child.remove();
      });

      if (!state.messages.length && !state.sending) {
        const empty = document.createElement("div");
        empty.className = "empty";
        const icon = document.createElement("div");
        icon.className = "empty-icon";
        icon.textContent = "◈";
        const h2 = document.createElement("h2");
        h2.textContent = "EXPLOIT BRAIN // INTERACTIVE CONSOLE";
        const p = document.createElement("p");
        p.textContent = "Verify your self-hosted abliterated LLM is reachable and ask free-form offensive or defensive cybersecurity questions.";
        const grid = document.createElement("div");
        grid.className = "starters";
        for (const s of STARTERS) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "starter";
          const head = document.createElement("div");
          head.className = "starter-head";
          const tag = document.createElement("span");
          tag.className = "starter-tag";
          tag.textContent = s.tag;
          const lbl = document.createElement("span");
          lbl.className = "starter-label";
          lbl.textContent = s.label;
          head.append(tag, lbl);
          const pr = document.createElement("div");
          pr.className = "starter-prompt";
          pr.textContent = s.prompt;
          btn.append(head, pr);
          btn.addEventListener("click", () => sendPrompt(s.prompt));
          grid.appendChild(btn);
        }
        empty.append(icon, h2, p, grid);
        transcript.insertBefore(empty, thinkingBox);
      } else {
        for (const msg of state.messages) {
          const row = document.createElement("article");
          row.className = "msg-row " + msg.role;
          const bubble = document.createElement("div");
          bubble.className = "bubble";

          const head = document.createElement("div");
          head.className = "bubble-head";
          const roleSpan = document.createElement("span");
          roleSpan.className = "bubble-role";
          roleSpan.textContent =
            msg.role === "user"
              ? "OPERATOR // PROMPT"
              : msg.role === "error"
                ? "GATEWAY // ERROR"
                : "ABLITERATED // " + (msg.model || state.health?.model || "MODEL");

          const meta = document.createElement("div");
          meta.className = "bubble-meta";
          if (msg.elapsedMs !== undefined && msg.elapsedMs !== null) {
            const lb = document.createElement("span");
            lb.className = "latency-badge";
            lb.textContent = fmtLatency(msg.elapsedMs);
            meta.appendChild(lb);
          }
          if (msg.usage?.total_tokens) {
            const tb = document.createElement("span");
            tb.textContent = msg.usage.total_tokens + " tok";
            meta.appendChild(tb);
          }
          const ts = document.createElement("span");
          ts.textContent = fmtTime(msg.ts);
          meta.appendChild(ts);

          head.append(roleSpan, meta);
          bubble.append(head, renderBody(msg.content));
          row.appendChild(bubble);
          transcript.insertBefore(row, thinkingBox);
        }
      }

      clearBtn.disabled = state.messages.length === 0 || state.sending;
      transcript.scrollTop = transcript.scrollHeight;
    }

    function setSending(flag) {
      state.sending = flag;
      promptInput.disabled = flag;
      sendBtn.disabled = flag;
      sendBtn.textContent = flag ? "WAIT…" : "SEND ↵";
      if (flag) {
        thinkingLabel.textContent = "GENERATING ON " + (state.health?.gpu_name || "GPU") + "…";
        const started = Date.now();
        thinkingTimer.textContent = "0.0s";
        thinkingBox.classList.add("visible");
        timerInterval = setInterval(() => {
          thinkingTimer.textContent = ((Date.now() - started) / 1000).toFixed(1) + "s";
        }, 100);
      } else {
        thinkingBox.classList.remove("visible");
        if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
      }
      renderMessages();
    }

    async function probeHealth() {
      pingBtn.disabled = true;
      try {
        const res = await fetch("/api/health");
        const data = await res.json();
        renderHealth(data);
      } catch (err) {
        renderHealth({ ok: false, status: "down", endpoint: "/api/health", model: "unknown", error: String(err) });
      } finally {
        pingBtn.disabled = false;
      }
    }

    async function sendPrompt(text) {
      const prompt = String(text || "").trim();
      if (!prompt || state.sending) return;
      promptInput.value = "";
      state.messages = [...state.messages, { role: "user", content: prompt, ts: Date.now() }];
      setSending(true);
      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt, temperature: state.temperature }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data?.error || "HTTP " + res.status);
        }
        state.messages = data.messages || state.messages;
        if (data.health) renderHealth(data.health);
      } catch (err) {
        state.messages = [
          ...state.messages,
          { role: "error", content: err instanceof Error ? err.message : String(err), ts: Date.now() },
        ];
        void probeHealth();
      } finally {
        setSending(false);
        promptInput.focus();
      }
    }

    async function loadInitial() {
      const res = await fetch("/api/state");
      const data = await res.json();
      state.messages = data.messages || [];
      renderHealth(data.health);
      renderMessages();
      void probeHealth();
    }

    pingBtn.addEventListener("click", () => void probeHealth());
    clearBtn.addEventListener("click", async () => {
      if (state.sending) return;
      const res = await fetch("/api/clear", { method: "POST" });
      const data = await res.json();
      state.messages = data.messages || [];
      renderMessages();
      promptInput.focus();
    });

    document.querySelectorAll(".temp-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.temperature = Number(btn.dataset.temp);
        document.querySelectorAll(".temp-btn").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });

    chatForm.addEventListener("submit", (e) => {
      e.preventDefault();
      void sendPrompt(promptInput.value);
    });
    promptInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void sendPrompt(promptInput.value);
      }
    });

    // Live updates from agent invoke_canvas_action calls via SSE.
    const sse = new EventSource("/events");
    sse.addEventListener("state", (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (Array.isArray(data.messages)) {
          state.messages = data.messages;
          renderMessages();
        }
        if (data.health) renderHealth(data.health);
      } catch {}
    });
    sse.addEventListener("health", (ev) => {
      try {
        renderHealth(JSON.parse(ev.data));
      } catch {}
    });

    void loadInitial();
    setInterval(() => { if (!state.sending) void probeHealth(); }, 15000);
  </script>
</body>
</html>`;
}
