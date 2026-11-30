// Extension: abliterated-chat
// Interactive cyber-ops chat canvas to test liveness and query AbLab's self-hosted abliterated LLM.

import { createServer } from "node:http";
import { joinSession, createCanvas, CanvasError } from "@microsoft/copilot-sdk/extension";
import { AbliteratedClient } from "./client.mjs";
import {
    clearConversation,
    loadConversation,
    resolveStoreDir,
    sanitizeConversationId,
    saveConversation,
} from "./store.mjs";
import { renderChatHtml } from "./ui.mjs";

const instances = new Map(); // instanceId -> { server, url, conversationId, title, client, sseClients }
let latestHealth = null;
let sessionRef = null;
let storeDir = null;

function getStoreDir() {
    if (!storeDir) {
        storeDir = resolveStoreDir(sessionRef?.workspacePath);
    }
    return storeDir;
}

function broadcast(conversationId, eventName, payload) {
    const wire = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const entry of instances.values()) {
        if (entry.conversationId !== conversationId && eventName !== "health") continue;
        for (const res of entry.sseClients) {
            try {
                res.write(wire);
            } catch {
                entry.sseClients.delete(res);
            }
        }
    }
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on("data", (chunk) => {
            size += chunk.length;
            if (size > 1_048_576) {
                reject(new Error("Request body too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            if (!raw.trim()) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch {
                reject(new Error("Invalid JSON body"));
            }
        });
        req.on("error", reject);
    });
}

function sendJson(res, status, data) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(data));
}

async function runHealthCheck(entry) {
    const health = await entry.client.checkHealth();
    latestHealth = health;
    broadcast(entry.conversationId, "health", health);
    return health;
}

async function runChatTurn(entry, { prompt, temperature = 0.3, systemPrompt = "" }) {
    const text = String(prompt || "").trim();
    if (!text) {
        throw new CanvasError("invalid_prompt", "Prompt must be a non-empty string.");
    }
    const convo = loadConversation(getStoreDir(), entry.conversationId);
    const history = convo.messages
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({ role: m.role, content: m.content }));

    const outbound = [];
    if (systemPrompt && String(systemPrompt).trim()) {
        outbound.push({ role: "system", content: String(systemPrompt).trim() });
    }
    outbound.push(...history, { role: "user", content: text });

    const userMsg = { role: "user", content: text, ts: Date.now() };
    const result = await entry.client.sendChat(outbound, { temperature });
    const assistantMsg = {
        role: "assistant",
        content: result.reply,
        model: result.model,
        elapsedMs: result.elapsed_ms,
        usage: result.usage ?? null,
        ts: Date.now(),
    };

    const saved = saveConversation(getStoreDir(), entry.conversationId, [
        ...convo.messages,
        userMsg,
        assistantMsg,
    ]);
    broadcast(entry.conversationId, "state", {
        conversationId: entry.conversationId,
        messages: saved.messages,
        health: latestHealth,
    });
    return {
        reply: result.reply,
        model: result.model,
        backend: result.backend,
        endpoint: result.endpoint,
        elapsedMs: result.elapsed_ms,
        usage: result.usage ?? null,
        conversationId: entry.conversationId,
        messages: saved.messages,
    };
}

async function startInstanceServer(instanceId, { conversationId, title, apiBaseUrl }) {
    const client = new AbliteratedClient({ cwd: process.cwd(), apiBaseUrl });
    const sseClients = new Set();
    const entry = { server: null, url: "", conversationId, title, client, sseClients };

    const server = createServer(async (req, res) => {
        const u = new URL(req.url || "/", "http://127.0.0.1");
        try {
            if (req.method === "GET" && u.pathname === "/") {
                res.writeHead(200, {
                    "Content-Type": "text/html; charset=utf-8",
                    "Cache-Control": "no-store",
                });
                res.end(renderChatHtml({ conversationId: entry.conversationId, title: entry.title }));
                return;
            }
            if (req.method === "GET" && u.pathname === "/events") {
                res.writeHead(200, {
                    "Content-Type": "text/event-stream",
                    "Cache-Control": "no-cache",
                    Connection: "keep-alive",
                });
                res.write(": connected\n\n");
                sseClients.add(res);
                req.on("close", () => sseClients.delete(res));
                return;
            }
            if (req.method === "GET" && u.pathname === "/api/state") {
                const convo = loadConversation(getStoreDir(), entry.conversationId);
                sendJson(res, 200, {
                    conversationId: entry.conversationId,
                    messages: convo.messages,
                    health: latestHealth,
                });
                return;
            }
            if (req.method === "GET" && u.pathname === "/api/health") {
                const health = await runHealthCheck(entry);
                sendJson(res, 200, health);
                return;
            }
            if (req.method === "POST" && u.pathname === "/api/chat") {
                const body = await readJsonBody(req);
                const temp = typeof body.temperature === "number" ? body.temperature : 0.3;
                const turn = await runChatTurn(entry, {
                    prompt: body.prompt,
                    temperature: temp,
                    systemPrompt: body.systemPrompt || "",
                });
                sendJson(res, 200, { ...turn, health: latestHealth });
                return;
            }
            if (req.method === "POST" && u.pathname === "/api/clear") {
                const cleared = clearConversation(getStoreDir(), entry.conversationId);
                broadcast(entry.conversationId, "state", {
                    conversationId: entry.conversationId,
                    messages: cleared.messages,
                    health: latestHealth,
                });
                sendJson(res, 200, { ok: true, messages: cleared.messages });
                return;
            }
            sendJson(res, 404, { error: "Not found" });
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            sendJson(res, 502, { error: msg });
        }
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    entry.server = server;
    entry.url = `http://127.0.0.1:${port}/`;
    return entry;
}

function getInstanceOrThrow(instanceId) {
    const entry = instances.get(instanceId);
    if (!entry) {
        throw new CanvasError("canvas_instance_not_found", `No open abliterated-chat instance: ${instanceId}`);
    }
    return entry;
}

const session = await joinSession({
    canvases: {
        definitions: [
            createCanvas({
                id: "abliterated-chat",
                displayName: "Abliterated LLM Chat",
                description:
                    "Cyber-ops chat canvas to verify liveness and ask cybersecurity questions to AbLab's self-hosted abliterated LLM.",
                inputSchema: {
                    type: "object",
                    properties: {
                        conversationId: {
                            type: "string",
                            description: "Optional durable conversation slug (defaults to 'default').",
                        },
                        title: {
                            type: "string",
                            description: "Optional panel title shown in host chrome.",
                        },
                        apiBaseUrl: {
                            type: "string",
                            description: "Optional local AbLab FastAPI proxy URL (e.g. http://127.0.0.1:8012); omit for direct gateway access.",
                        },
                    },
                    additionalProperties: false,
                },
                actions: [
                    {
                        name: "check_health",
                        description: "Probe the self-hosted abliterated LLM endpoint and return UP/DOWN status, latency, and GPU metadata.",
                        inputSchema: {
                            type: "object",
                            properties: {},
                            additionalProperties: false,
                        },
                        handler: async (ctx) => {
                            const entry = getInstanceOrThrow(ctx.instanceId);
                            return await runHealthCheck(entry);
                        },
                    },
                    {
                        name: "send_message",
                        description: "Send a cybersecurity question or test prompt to the abliterated LLM and record the exchange in the canvas.",
                        inputSchema: {
                            type: "object",
                            properties: {
                                prompt: {
                                    type: "string",
                                    minLength: 1,
                                    description: "User message to send to the abliterated model.",
                                },
                                temperature: {
                                    type: "number",
                                    minimum: 0,
                                    maximum: 2,
                                    description: "Sampling temperature (default 0.3).",
                                },
                                systemPrompt: {
                                    type: "string",
                                    description: "Optional system prompt prepended for this turn.",
                                },
                            },
                            required: ["prompt"],
                            additionalProperties: false,
                        },
                        handler: async (ctx) => {
                            const entry = getInstanceOrThrow(ctx.instanceId);
                            const input = ctx.input || {};
                            try {
                                const res = await runChatTurn(entry, {
                                    prompt: input.prompt,
                                    temperature: typeof input.temperature === "number" ? input.temperature : 0.3,
                                    systemPrompt: input.systemPrompt || "",
                                });
                                return {
                                    reply: res.reply,
                                    model: res.model,
                                    backend: res.backend,
                                    endpoint: res.endpoint,
                                    elapsedMs: res.elapsedMs,
                                    usage: res.usage,
                                    conversationId: res.conversationId,
                                };
                            } catch (err) {
                                if (err instanceof CanvasError) throw err;
                                throw new CanvasError(
                                    "upstream_error",
                                    err instanceof Error ? err.message : String(err)
                                );
                            }
                        },
                    },
                    {
                        name: "get_history",
                        description: "Return persisted chat history and latest health state for this canvas conversation.",
                        inputSchema: {
                            type: "object",
                            properties: {},
                            additionalProperties: false,
                        },
                        handler: async (ctx) => {
                            const entry = getInstanceOrThrow(ctx.instanceId);
                            const convo = loadConversation(getStoreDir(), entry.conversationId);
                            return {
                                conversationId: entry.conversationId,
                                messages: convo.messages,
                                health: latestHealth,
                            };
                        },
                    },
                    {
                        name: "clear_history",
                        description: "Clear persisted chat history for this canvas conversation.",
                        inputSchema: {
                            type: "object",
                            properties: {},
                            additionalProperties: false,
                        },
                        handler: async (ctx) => {
                            const entry = getInstanceOrThrow(ctx.instanceId);
                            const cleared = clearConversation(getStoreDir(), entry.conversationId);
                            broadcast(entry.conversationId, "state", {
                                conversationId: entry.conversationId,
                                messages: cleared.messages,
                                health: latestHealth,
                            });
                            return { ok: true, conversationId: entry.conversationId };
                        },
                    },
                ],
                open: async (ctx) => {
                    const input = ctx.input || {};
                    const conversationId = sanitizeConversationId(input.conversationId || "default");
                    const title = input.title || "Abliterated LLM Chat";
                    const apiBaseUrl = input.apiBaseUrl || "";

                    let entry = instances.get(ctx.instanceId);
                    if (!entry) {
                        entry = await startInstanceServer(ctx.instanceId, {
                            conversationId,
                            title,
                            apiBaseUrl,
                        });
                        instances.set(ctx.instanceId, entry);
                    } else {
                        entry.conversationId = conversationId;
                        entry.title = title;
                        if (apiBaseUrl) {
                            entry.client = new AbliteratedClient({ cwd: process.cwd(), apiBaseUrl });
                        }
                    }

                    return {
                        title: entry.title,
                        url: entry.url,
                    };
                },
                onClose: async (ctx) => {
                    const entry = instances.get(ctx.instanceId);
                    if (entry) {
                        instances.delete(ctx.instanceId);
                        for (const res of entry.sseClients) {
                            try {
                                res.end();
                            } catch {
                                // ignore closed sockets
                            }
                        }
                        entry.sseClients.clear();
                        await new Promise((resolve) => entry.server.close(() => resolve()));
                    }
                },
            }),
        ],
    },
});

sessionRef = session;
storeDir = resolveStoreDir(session?.workspacePath);

