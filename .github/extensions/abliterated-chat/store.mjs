// Durable per-conversation storage keyed by domain conversationId (never instanceId).
// Writes into session.workspacePath so artifacts live alongside the session and survive reloads.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function sanitizeConversationId(raw) {
    const cleaned = String(raw || "default")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^[-.]+|[-.]+$/g, "")
        .slice(0, 64);
    return cleaned || "default";
}

export function resolveStoreDir(workspacePath) {
    const root = workspacePath || path.join(os.tmpdir(), "ablab-abliterated-chat");
    const dir = path.join(root, "abliterated-chat");
    mkdirSync(dir, { recursive: true });
    return dir;
}

function filePathFor(storeDir, conversationId) {
    return path.join(storeDir, `${sanitizeConversationId(conversationId)}.json`);
}

export function loadConversation(storeDir, conversationId) {
    const id = sanitizeConversationId(conversationId);
    const fp = filePathFor(storeDir, id);
    if (!existsSync(fp)) {
        return { conversationId: id, updatedAt: null, messages: [] };
    }
    try {
        const parsed = JSON.parse(readFileSync(fp, "utf8"));
        const messages = Array.isArray(parsed?.messages) ? parsed.messages : [];
        return {
            conversationId: id,
            updatedAt: parsed?.updatedAt || null,
            messages,
        };
    } catch {
        return { conversationId: id, updatedAt: null, messages: [] };
    }
}

export function saveConversation(storeDir, conversationId, messages) {
    const id = sanitizeConversationId(conversationId);
    const fp = filePathFor(storeDir, id);
    const data = {
        conversationId: id,
        updatedAt: new Date().toISOString(),
        messages: messages.slice(-100),
    };
    writeFileSync(fp, JSON.stringify(data, null, 2), "utf8");
    return data;
}

export function clearConversation(storeDir, conversationId) {
    return saveConversation(storeDir, conversationId, []);
}
