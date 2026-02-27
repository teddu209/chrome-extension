/**
 * RTF Prompt Structurer — Privacy-Preserving Logger
 *
 * Stores structured log entries in chrome.storage.local.
 * Never records raw user text, API keys, full responses, or PII.
 *
 * Log entry schema (v1):
 * {
 *   v:            1,                          // schema version
 *   ts:           "2026-02-27T12:00:00.000Z", // ISO timestamp
 *   event:        "use"|"install"|"update"|"error",
 *   domain:       "chat.openai.com",          // hostname only
 *   action:       "clicked"|"processed"|"success"|"failure",
 *   latencyMs:    1234,                       // optional
 *   charCountIn:  150,                        // approximate
 *   charCountOut: 420,                        // approximate
 *   errorCode:    "API_KEY_MISSING"           // optional, safe code only
 * }
 */

const LOG_STORAGE_KEY = 'rtf_logs';
const LOG_ENABLED_KEY = 'rtf_logging_enabled';
const MAX_LOG_ENTRIES = 500;
const MAX_LOG_SIZE_BYTES = 512 * 1024; // 512 KB

/**
 * Check if logging is enabled (opt-in, default false).
 * @returns {Promise<boolean>}
 */
export function isLoggingEnabled() {
    return new Promise((resolve) => {
        chrome.storage.local.get([LOG_ENABLED_KEY], (result) => {
            resolve(result[LOG_ENABLED_KEY] === true);
        });
    });
}

/**
 * Set logging enabled/disabled.
 * @param {boolean} enabled
 * @returns {Promise<void>}
 */
export function setLoggingEnabled(enabled) {
    return new Promise((resolve) => {
        chrome.storage.local.set({ [LOG_ENABLED_KEY]: !!enabled }, resolve);
    });
}

/**
 * Build a sanitized log entry. Strips anything not in the schema.
 * @param {object} fields - Partial log fields.
 * @returns {object} A clean log entry.
 */
function buildEntry(fields) {
    const entry = {
        v: 1,
        ts: new Date().toISOString(),
        event: String(fields.event || 'use').slice(0, 20),
    };

    if (fields.domain) {
        // Only store hostname, never full URLs or paths
        try {
            entry.domain = new URL(
                fields.domain.startsWith('http') ? fields.domain : `https://${fields.domain}`
            ).hostname;
        } catch {
            entry.domain = 'unknown';
        }
    }

    if (fields.action) {
        entry.action = String(fields.action).slice(0, 20);
    }
    if (typeof fields.latencyMs === 'number' && Number.isFinite(fields.latencyMs)) {
        entry.latencyMs = Math.round(fields.latencyMs);
    }
    if (typeof fields.charCountIn === 'number' && Number.isFinite(fields.charCountIn)) {
        entry.charCountIn = Math.round(fields.charCountIn);
    }
    if (typeof fields.charCountOut === 'number' && Number.isFinite(fields.charCountOut)) {
        entry.charCountOut = Math.round(fields.charCountOut);
    }
    if (fields.errorCode) {
        entry.errorCode = String(fields.errorCode).slice(0, 80);
    }

    return entry;
}

/**
 * Append a log entry. Respects opt-in toggle, max entries, and size cap.
 * @param {object} fields - Log fields (see schema above).
 * @returns {Promise<void>}
 */
export async function log(fields) {
    const enabled = await isLoggingEnabled();
    if (!enabled) return;

    const entry = buildEntry(fields);

    return new Promise((resolve) => {
        chrome.storage.local.get([LOG_STORAGE_KEY], (result) => {
            let logs = Array.isArray(result[LOG_STORAGE_KEY]) ? result[LOG_STORAGE_KEY] : [];

            logs.push(entry);

            // Enforce max entry count — drop oldest
            if (logs.length > MAX_LOG_ENTRIES) {
                logs = logs.slice(logs.length - MAX_LOG_ENTRIES);
            }

            // Enforce size cap — drop oldest entries until under limit
            let serialized = JSON.stringify(logs);
            while (new TextEncoder().encode(serialized).length > MAX_LOG_SIZE_BYTES && logs.length > 0) {
                logs.shift();
                serialized = JSON.stringify(logs);
            }

            chrome.storage.local.set({ [LOG_STORAGE_KEY]: logs }, resolve);
        });
    });
}

/**
 * Retrieve all log entries.
 * @returns {Promise<Array>}
 */
export function getLogs() {
    return new Promise((resolve) => {
        chrome.storage.local.get([LOG_STORAGE_KEY], (result) => {
            resolve(Array.isArray(result[LOG_STORAGE_KEY]) ? result[LOG_STORAGE_KEY] : []);
        });
    });
}

/**
 * Clear all log entries.
 * @returns {Promise<void>}
 */
export function clearLogs() {
    return new Promise((resolve) => {
        chrome.storage.local.remove([LOG_STORAGE_KEY], resolve);
    });
}

/**
 * Export logs as a downloadable JSON blob URL.
 * Caller is responsible for revoking the URL via URL.revokeObjectURL().
 * @returns {Promise<{url: string, filename: string, count: number}>}
 */
export async function exportLogs() {
    const logs = await getLogs();
    const blob = new Blob([JSON.stringify(logs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const filename = `rtf-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    return { url, filename, count: logs.length };
}
