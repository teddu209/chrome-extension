/**
 * RTF Prompt Structurer — Options Page Script
 *
 * Handles API key storage, retrieval, validation, and logging controls.
 * Uses chrome.storage.sync for settings and chrome.storage.local for logs.
 */

(() => {
    'use strict';

    /* ──────────────────── DOM Elements ──────────────────── */

    const apiKeyInput = document.getElementById('apiKey');
    const geminiModelInput = document.getElementById('geminiModel');
    const saveBtn = document.getElementById('saveBtn');
    const validateBtn = document.getElementById('validateBtn');
    const statusEl = document.getElementById('status');
    const toggleBtn = document.getElementById('toggleBtn');

    // Logging elements
    const loggingToggle = document.getElementById('loggingToggle');
    const logCountEl = document.getElementById('logCount');
    const exportLogsBtn = document.getElementById('exportLogsBtn');
    const clearLogsBtn = document.getElementById('clearLogsBtn');

    /* ──────────────────── Logger Constants ──────────────────── */

    const LOG_STORAGE_KEY = 'rtf_logs';
    const LOG_ENABLED_KEY = 'rtf_logging_enabled';

    /* ──────────────────── Load saved settings ──────────────────── */

    chrome.storage.sync.get(['geminiApiKey', 'geminiModel'], (result) => {
        if (result.geminiApiKey) {
            apiKeyInput.value = result.geminiApiKey;
        }

        let savedModel = result.geminiModel;
        // Auto-migrate away from deprecated 2.0-flash
        if (savedModel === 'gemini-2.0-flash') {
            savedModel = 'gemini-2.5-flash';
        }

        if (savedModel) {
            geminiModelInput.value = savedModel;
        }
    });

    /* ──────────────────── Load logging state ──────────────────── */

    chrome.storage.local.get([LOG_ENABLED_KEY, LOG_STORAGE_KEY], (result) => {
        loggingToggle.checked = result[LOG_ENABLED_KEY] === true;
        updateLogCount(result[LOG_STORAGE_KEY]);
    });

    /**
     * Update the displayed log entry count.
     * @param {Array|undefined} logs
     */
    function updateLogCount(logs) {
        const count = Array.isArray(logs) ? logs.length : 0;
        logCountEl.innerHTML = `Log entries: <strong>${count}</strong>`;
    }

    /**
     * Refresh the log count from storage.
     */
    function refreshLogCount() {
        chrome.storage.local.get([LOG_STORAGE_KEY], (result) => {
            updateLogCount(result[LOG_STORAGE_KEY]);
        });
    }

    /* ──────────────────── Toggle visibility ──────────────────── */

    toggleBtn.addEventListener('click', () => {
        const isPassword = apiKeyInput.type === 'password';
        apiKeyInput.type = isPassword ? 'text' : 'password';
        toggleBtn.textContent = isPassword ? '🙈' : '👁';
        toggleBtn.title = isPassword ? 'Hide key' : 'Show key';
    });

    /* ──────────────────── Save handler ──────────────────── */

    saveBtn.addEventListener('click', () => {
        const key = apiKeyInput.value.trim();
        const model = geminiModelInput.value;

        if (!key) {
            showStatus('Please enter a valid API key.', 'error');
            return;
        }

        // Basic format validation (Gemini keys start with "AIza")
        if (key.length < 20) {
            showStatus('This key looks too short. Please check and try again.', 'error');
            return;
        }

        saveBtn.textContent = 'Saving…';
        saveBtn.disabled = true;

        chrome.storage.sync.set({ geminiApiKey: key, geminiModel: model }, () => {
            if (chrome.runtime.lastError) {
                showStatus('Failed to save settings. Please try again.', 'error');
            } else {
                showStatus('Settings saved successfully! ✨', 'success');
            }

            saveBtn.textContent = 'Save Settings';
            saveBtn.disabled = false;
        });
    });

    /* ──────────────────── Validate handler ──────────────────── */

    let lastValidateTime = 0;
    const VALIDATE_COOLDOWN_MS = 5000;

    validateBtn.addEventListener('click', async () => {
        const key = apiKeyInput.value.trim();
        const model = geminiModelInput.value;

        if (!key) {
            showStatus('Please enter an API key to validate.', 'error');
            return;
        }

        // Rate limit validation requests
        const now = Date.now();
        if (now - lastValidateTime < VALIDATE_COOLDOWN_MS) {
            showStatus('Please wait a moment before validating again.', 'error');
            return;
        }
        lastValidateTime = now;

        validateBtn.textContent = 'Validating…';
        validateBtn.disabled = true;

        try {
            // Validate by making a tiny request to the chosen model
            const requestBody = {
                contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
                generationConfig: { maxOutputTokens: 1 },
            };

            const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(requestBody),
            });

            if (response.ok) {
                showStatus(`API key and ${model} are valid! ✨`, 'success');
            } else {
                const status = response.status;
                if (status === 401 || status === 403) {
                    showStatus('Authentication failed. Please check your API key.', 'error');
                } else if (status === 404) {
                    showStatus(`Model "${model}" was not found. Please select a different model.`, 'error');
                } else if (status === 429) {
                    showStatus('Rate limited. Please wait and try again.', 'error');
                } else {
                    showStatus(`Validation failed (status ${status}). Please try again.`, 'error');
                }
            }
        } catch (err) {
            showStatus('Network error. Please check your connection and try again.', 'error');
        } finally {
            validateBtn.textContent = 'Validate';
            validateBtn.disabled = false;
        }
    });

    /* ──────────────────── Allow Enter key ──────────────────── */

    apiKeyInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            saveBtn.click();
        }
    });

    /* ──────────────────── Logging Toggle ──────────────────── */

    loggingToggle.addEventListener('change', () => {
        chrome.storage.local.set({ [LOG_ENABLED_KEY]: loggingToggle.checked });
    });

    /* ──────────────────── Export Logs ──────────────────── */

    exportLogsBtn.addEventListener('click', () => {
        chrome.storage.local.get([LOG_STORAGE_KEY], (result) => {
            const logs = Array.isArray(result[LOG_STORAGE_KEY]) ? result[LOG_STORAGE_KEY] : [];

            if (logs.length === 0) {
                showStatus('No logs to export.', 'error');
                return;
            }

            const blob = new Blob([JSON.stringify(logs, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const filename = `rtf-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;

            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);

            showStatus(`Exported ${logs.length} log entries.`, 'success');
        });
    });

    /* ──────────────────── Clear Logs ──────────────────── */

    clearLogsBtn.addEventListener('click', () => {
        if (!confirm('Are you sure you want to clear all log entries? This cannot be undone.')) {
            return;
        }

        chrome.storage.local.remove([LOG_STORAGE_KEY], () => {
            refreshLogCount();
            showStatus('All logs cleared.', 'success');
        });
    });

    /* ──────────────────── Status display ──────────────────── */

    function showStatus(message, type) {
        statusEl.textContent = message;
        statusEl.className = `status ${type}`;

        // Auto-hide after 4 seconds
        setTimeout(() => {
            statusEl.className = 'status';
        }, 4000);
    }

    /* ──────────────────── Refresh log count periodically ──────────────────── */

    // Refresh count when storage changes (e.g., new logs from background)
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'local' && changes[LOG_STORAGE_KEY]) {
            updateLogCount(changes[LOG_STORAGE_KEY].newValue);
        }
    });
})();
