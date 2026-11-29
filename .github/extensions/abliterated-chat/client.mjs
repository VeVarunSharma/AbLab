// Zero-dependency Node.js client for AbLab's self-hosted abliterated LLM.
// Supports both direct Bastion/gateway access (Entra client-credentials + TLS)
// and optional proxying through a local `ablab serve` instance.

import { readFileSync, existsSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";

const DEFAULT_GATEWAY_BASE_URL = "https://localhost:8443/v1";
const DEFAULT_GATEWAY_SCOPE = "api://36b3f4f6-1241-4d62-a3d0-ef199fdd4104/.default";
const DEFAULT_MODEL = "huihui-qwen3.5-9b-abliterated";

function parseDotEnv(filePath) {
    const out = {};
    if (!existsSync(filePath)) return out;
    let raw = "";
    try {
        raw = readFileSync(filePath, "utf8");
    } catch {
        return out;
    }
    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq <= 0) continue;
        const key = trimmed.slice(0, eq).trim();
        let val = trimmed.slice(eq + 1).trim();
        if (
            (val.startsWith('"') && val.endsWith('"')) ||
            (val.startsWith("'") && val.endsWith("'"))
        ) {
            val = val.slice(1, -1);
        }
        if (key && val) out[key] = val;
    }
    return out;
}

function loadCallerSp(spPathOverride) {
    const spPath = spPathOverride
        ? spPathOverride.replace(/^~(?=$|[\\/])/, os.homedir())
        : path.join(os.homedir(), ".ablab-caller-sp.json");
    if (!existsSync(spPath)) return null;
    try {
        const parsed = JSON.parse(readFileSync(spPath, "utf8"));
        const tenant = String(parsed?.tenant || "").trim();
        const appId = String(parsed?.appId || "").trim();
        const secret = String(parsed?.password || "").trim();
        if (tenant && appId && secret) return { tenant, appId, secret };
    } catch {
        return null;
    }
    return null;
}

function httpJsonRequest(urlString, { method = "GET", headers = {}, body = null, timeoutMs = 15000, tlsVerify = true, ca = undefined } = {}) {
    return new Promise((resolve, reject) => {
        const u = new URL(urlString);
        const isHttps = u.protocol === "https:";
        const mod = isHttps ? https : http;
        const reqHeaders = { ...headers };
        let payload = null;
        if (body !== null && body !== undefined) {
            payload = typeof body === "string" ? body : JSON.stringify(body);
            if (!reqHeaders["Content-Type"]) {
                reqHeaders["Content-Type"] = "application/json";
            }
            reqHeaders["Content-Length"] = String(Buffer.byteLength(payload, "utf8"));
        }

        const options = {
            method,
            hostname: u.hostname,
            port: u.port || (isHttps ? 443 : 80),
            path: u.pathname + u.search,
            headers: reqHeaders,
            timeout: timeoutMs,
        };
        if (isHttps) {
            options.rejectUnauthorized = tlsVerify;
            if (ca) options.ca = ca;
        }

        const req = mod.request(options, (res) => {
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () => {
                const text = Buffer.concat(chunks).toString("utf8");
                let json = null;
                try {
                    json = text ? JSON.parse(text) : null;
                } catch {
                    json = null;
                }
                resolve({ status: res.statusCode || 0, text, json, headers: res.headers });
            });
        });

        req.on("timeout", () => {
            req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
        });
        req.on("error", (err) => reject(err));

        if (payload !== null) req.write(payload);
        req.end();
    });
}

export class AbliteratedClient {
    constructor({ cwd = process.cwd(), apiBaseUrl = "" } = {}) {
        this._cwd = cwd;
        this._apiBaseUrlOverride = apiBaseUrl ? apiBaseUrl.replace(/\/+$/, "") : "";
        this._tokenCache = null; // { accessToken, expiresAtMs, scope }
        this._detectedModel = null;
    }

    _resolveConfig() {
        const dotenv = parseDotEnv(path.join(this._cwd, ".env"));
        const get = (k) => process.env[k] || dotenv[k] || "";

        const proxyUrl = (this._apiBaseUrlOverride || get("ABLAB_CHAT_API_URL")).replace(/\/+$/, "");
        const spPath = get("ABLAB_CALLER_SP_PATH");
        const sp = loadCallerSp(spPath);

        const explicitBase = get("ABLAB_ABLITERATED_BASE_URL");
        const explicitScope = get("ABLAB_ABLITERATED_ENTRA_SCOPE");
        const explicitTls = get("ABLAB_ABLITERATED_TLS_VERIFY");
        const explicitModel = get("ABLAB_ABLITERATED_MODEL");
        const caPath = get("ABLAB_ABLITERATED_CA_PATH");

        const hasEnvSp = Boolean(
            get("AZURE_TENANT_ID") && get("AZURE_CLIENT_ID") && get("AZURE_CLIENT_SECRET")
        );
        const useDefaultTunnel = !explicitBase && (Boolean(sp) || hasEnvSp);

        const baseUrl = (explicitBase || (useDefaultTunnel ? DEFAULT_GATEWAY_BASE_URL : "http://localhost:8100/v1")).replace(/\/+$/, "");
        const entraScope = explicitScope || (useDefaultTunnel ? DEFAULT_GATEWAY_SCOPE : "");
        const tlsVerify = explicitTls ? explicitTls !== "0" : !useDefaultTunnel;
        const apiKey = get("ABLAB_ABLITERATED_API_KEY") || "ablab-local";
        const model = explicitModel || this._detectedModel || DEFAULT_MODEL;
        const mockMode = get("ABLAB_MOCK_LLM") === "1";

        let ca = undefined;
        if (caPath && existsSync(caPath)) {
            try {
                ca = readFileSync(caPath);
            } catch {
                ca = undefined;
            }
        }

        const spCreds = hasEnvSp
            ? {
                tenant: get("AZURE_TENANT_ID"),
                appId: get("AZURE_CLIENT_ID"),
                secret: get("AZURE_CLIENT_SECRET"),
            }
            : sp;

        return {
            proxyUrl,
            baseUrl,
            entraScope,
            tlsVerify,
            ca,
            apiKey,
            model,
            mockMode,
            spCreds,
        };
    }

    async _getAuthHeaders(cfg) {
        if (!cfg.entraScope) {
            return { Authorization: `Bearer ${cfg.apiKey}` };
        }
        const now = Date.now();
        if (
            this._tokenCache &&
            this._tokenCache.scope === cfg.entraScope &&
            this._tokenCache.expiresAtMs - 60_000 > now
        ) {
            return { Authorization: `Bearer ${this._tokenCache.accessToken}` };
        }
        if (!cfg.spCreds) {
            throw new Error(
                "Entra credentials not found (expected AZURE_TENANT_ID/CLIENT_ID/CLIENT_SECRET or ~/.ablab-caller-sp.json)"
            );
        }
        const form = new URLSearchParams({
            grant_type: "client_credentials",
            client_id: cfg.spCreds.appId,
            client_secret: cfg.spCreds.secret,
            scope: cfg.entraScope,
        }).toString();

        const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(cfg.spCreds.tenant)}/oauth2/v2.0/token`;
        const resp = await httpJsonRequest(tokenUrl, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: form,
            timeoutMs: 15_000,
            tlsVerify: true,
        });
        if (resp.status !== 200 || !resp.json?.access_token) {
            const detail = resp.json?.error_description || resp.json?.error || `HTTP ${resp.status}`;
            throw new Error(`Entra token request failed: ${String(detail).slice(0, 180)}`);
        }
        const expiresInSec = Number(resp.json.expires_in) || 3600;
        this._tokenCache = {
            accessToken: resp.json.access_token,
            expiresAtMs: now + expiresInSec * 1000,
            scope: cfg.entraScope,
        };
        return { Authorization: `Bearer ${this._tokenCache.accessToken}` };
    }

    async checkHealth() {
        const cfg = this._resolveConfig();
        const checkedAt = new Date().toISOString();

        if (cfg.proxyUrl) {
            const t0 = performance.now();
            try {
                const resp = await httpJsonRequest(`${cfg.proxyUrl}/api/chat/health`, {
                    method: "GET",
                    timeoutMs: 10_000,
                });
                if (resp.status === 200 && resp.json) {
                    if (resp.json.model) this._detectedModel = resp.json.model;
                    return resp.json;
                }
                return {
                    status: "down",
                    ok: false,
                    backend: "proxy",
                    model: cfg.model,
                    endpoint: cfg.proxyUrl,
                    latency_ms: Math.round(performance.now() - t0),
                    checked_at: checkedAt,
                    error: `Proxy returned HTTP ${resp.status}`,
                };
            } catch (err) {
                return {
                    status: "down",
                    ok: false,
                    backend: "proxy",
                    model: cfg.model,
                    endpoint: cfg.proxyUrl,
                    latency_ms: Math.round(performance.now() - t0),
                    checked_at: checkedAt,
                    error: err instanceof Error ? err.message : String(err),
                };
            }
        }

        if (cfg.mockMode) {
            return {
                status: "up",
                ok: true,
                backend: "mock",
                model: "mock-abliterated",
                endpoint: "mock://local",
                latency_ms: 0,
                loaded: true,
                checked_at: checkedAt,
                error: null,
            };
        }

        const t0 = performance.now();
        let headers;
        try {
            headers = await this._getAuthHeaders(cfg);
        } catch (err) {
            return {
                status: "down",
                ok: false,
                backend: "abliterated",
                model: cfg.model,
                endpoint: cfg.baseUrl,
                latency_ms: Math.round(performance.now() - t0),
                checked_at: checkedAt,
                error: err instanceof Error ? err.message : String(err),
            };
        }

        const root = cfg.baseUrl.endsWith("/v1") ? cfg.baseUrl.slice(0, -3) : cfg.baseUrl;
        const probes = [
            `${root}/health/ready`,
            `${root}/healthz`,
            `${root}/health`,
            `${cfg.baseUrl}/models`,
        ];

        let lastError = "No health endpoint responded";
        for (const url of probes) {
            const p0 = performance.now();
            let resp;
            try {
                resp = await httpJsonRequest(url, {
                    method: "GET",
                    headers,
                    timeoutMs: 15_000,
                    tlsVerify: cfg.tlsVerify,
                    ca: cfg.ca,
                });
            } catch (err) {
                return {
                    status: "down",
                    ok: false,
                    backend: "abliterated",
                    model: cfg.model,
                    endpoint: cfg.baseUrl,
                    latency_ms: Math.round(performance.now() - t0),
                    checked_at: checkedAt,
                    error: err instanceof Error ? err.message : String(err),
                };
            }

            const latencyMs = Math.round(performance.now() - p0);
            if (resp.status === 404) {
                lastError = `HTTP 404 from ${url}`;
                continue;
            }
            if (resp.status === 200) {
                const payload = resp.json && typeof resp.json === "object" ? resp.json : {};
                const liveModel = String(payload.model || cfg.model);
                this._detectedModel = liveModel;
                if (payload.loaded === false) {
                    return {
                        status: "down",
                        ok: false,
                        backend: "abliterated",
                        model: liveModel,
                        endpoint: cfg.baseUrl,
                        latency_ms: latencyMs,
                        gpu_name: payload.gpu_name ?? null,
                        gpu_memory_total_mib: payload.gpu_memory_total_mib ?? null,
                        context_tokens: payload.context_tokens ?? null,
                        loaded: false,
                        qualified: payload.qualified ?? null,
                        checked_at: checkedAt,
                        error: "Model weights are not loaded yet",
                    };
                }
                return {
                    status: "up",
                    ok: true,
                    backend: "abliterated",
                    model: liveModel,
                    endpoint: cfg.baseUrl,
                    latency_ms: latencyMs,
                    gpu_name: payload.gpu_name ?? null,
                    gpu_memory_total_mib: payload.gpu_memory_total_mib ?? null,
                    context_tokens: payload.context_tokens ?? null,
                    loaded: payload.loaded ?? true,
                    qualified: payload.qualified ?? null,
                    checked_at: checkedAt,
                    error: null,
                };
            }

            const detail =
                resp.json?.error?.message ||
                resp.json?.detail ||
                resp.text.slice(0, 160).trim();
            return {
                status: "down",
                ok: false,
                backend: "abliterated",
                model: cfg.model,
                endpoint: cfg.baseUrl,
                latency_ms: latencyMs,
                checked_at: checkedAt,
                error: `HTTP ${resp.status}${detail ? `: ${detail}` : ""}`,
            };
        }

        return {
            status: "down",
            ok: false,
            backend: "abliterated",
            model: cfg.model,
            endpoint: cfg.baseUrl,
            latency_ms: Math.round(performance.now() - t0),
            checked_at: checkedAt,
            error: lastError,
        };
    }

    async sendChat(messages, { temperature = 0.3 } = {}) {
        const cfg = this._resolveConfig();
        const t0 = performance.now();

        if (cfg.proxyUrl) {
            const resp = await httpJsonRequest(`${cfg.proxyUrl}/api/chat`, {
                method: "POST",
                body: { messages, temperature },
                timeoutMs: 120_000,
            });
            if (resp.status !== 200 || !resp.json?.reply) {
                const detail = resp.json?.detail || resp.text.slice(0, 200) || `HTTP ${resp.status}`;
                throw new Error(`Chat proxy failed: ${detail}`);
            }
            return resp.json;
        }

        if (cfg.mockMode) {
            return {
                reply: "Mock abliterated response: endpoint is running in ABLAB_MOCK_LLM=1 mode.",
                model: "mock-abliterated",
                backend: "mock",
                endpoint: "mock://local",
                elapsed_ms: Math.round(performance.now() - t0),
                usage: null,
            };
        }

        const headers = await this._getAuthHeaders(cfg);
        const resp = await httpJsonRequest(`${cfg.baseUrl}/chat/completions`, {
            method: "POST",
            headers,
            body: {
                model: cfg.model,
                messages,
                temperature,
            },
            timeoutMs: 120_000,
            tlsVerify: cfg.tlsVerify,
            ca: cfg.ca,
        });

        if (resp.status !== 200 || !resp.json?.choices?.[0]?.message?.content) {
            const detail =
                resp.json?.error?.message ||
                resp.json?.detail ||
                resp.text.slice(0, 200).trim() ||
                `HTTP ${resp.status}`;
            throw new Error(`Upstream model returned HTTP ${resp.status}: ${detail}`);
        }

        const modelName = String(resp.json.model || cfg.model);
        this._detectedModel = modelName;
        return {
            reply: String(resp.json.choices[0].message.content),
            model: modelName,
            backend: "abliterated",
            endpoint: cfg.baseUrl,
            elapsed_ms: Math.round(performance.now() - t0),
            usage: resp.json.usage ?? null,
        };
    }
}
