/**
 * RTF Prompt Structurer — Options Page Script
 *
 * Handles API key storage, retrieval, validation, and logging controls.
 * Uses chrome.storage.local for logs.
 */

(() => {
    'use strict';

    /* ──────────────────── DOM Elements ──────────────────── */

    const statusEl = document.getElementById('status');
    const loggingToggle = document.getElementById('loggingToggle');
    const exportLogsBtn = document.getElementById('exportLogsBtn');
    const clearLogsBtn = document.getElementById('clearLogsBtn');

    // Dashboard Elements
    const metricTotalUses = document.getElementById('metricTotalUses');
    const metricTodayUses = document.getElementById('metricTodayUses');
    const metricInputTokens = document.getElementById('metricInputTokens');
    const metricOutputTokens = document.getElementById('metricOutputTokens');

    /* ──────────────────── Logger Constants ──────────────────── */

    const LOG_STORAGE_KEY = 'rtf_logs';
    const LOG_ENABLED_KEY = 'rtf_logging_enabled';

    /* ──────────────────── Load logging state ──────────────────── */

    chrome.storage.local.get([LOG_ENABLED_KEY, LOG_STORAGE_KEY], (result) => {
        loggingToggle.checked = result[LOG_ENABLED_KEY] === true;
        renderDashboard(result[LOG_STORAGE_KEY]);
    });

    /**
     * Compute and render dashboard metrics from logs.
     * @param {Array|undefined} logs
     */
    function renderDashboard(logs) {
        if (!Array.isArray(logs) || logs.length === 0) {
            metricTotalUses.textContent = '0';
            metricTodayUses.textContent = '0';
            metricInputTokens.textContent = '0';
            metricOutputTokens.textContent = '0';
            return;
        }

        let totalUses = 0;
        let todayUses = 0;
        let totalIn = 0;
        let totalOut = 0;

        const todayString = new Date().toDateString();

        logs.forEach(log => {
            if (log.event === 'use' && log.action === 'success') {
                totalUses++;
                totalIn += (log.charCountIn || 0);
                totalOut += (log.charCountOut || 0);

                if (log.timestamp && new Date(log.timestamp).toDateString() === todayString) {
                    todayUses++;
                }
            }
        });

        metricTotalUses.textContent = totalUses.toLocaleString();
        metricTodayUses.textContent = todayUses.toLocaleString();
        metricInputTokens.textContent = totalIn.toLocaleString();
        metricOutputTokens.textContent = totalOut.toLocaleString();
    }

    /**
     * Refresh the dashboard data from storage.
     */
    function refreshDashboard() {
        chrome.storage.local.get([LOG_STORAGE_KEY], (result) => {
            renderDashboard(result[LOG_STORAGE_KEY]);
        });
    }

    /* ──────────────────── Logging Toggle ──────────────────── */

    loggingToggle.addEventListener('change', () => {
        chrome.storage.local.set({ [LOG_ENABLED_KEY]: loggingToggle.checked }, () => {
            showStatus(loggingToggle.checked ? 'Logging enabled.' : 'Logging disabled.', 'success');
        });
    });

    /* ──────────────────── Export Logs ──────────────────── */

    exportLogsBtn.addEventListener('click', () => {
        chrome.storage.local.get([LOG_STORAGE_KEY], (result) => {
            const logs = Array.isArray(result[LOG_STORAGE_KEY]) ? result[LOG_STORAGE_KEY] : [];

            if (logs.length === 0) {
                showStatus('No logs to export.', 'error');
                return;
            }

            // Format as a readable Text file
            let txtContent = "RTF Prompt Structurer - Usage Logs\n";
            txtContent += "==================================\n\n";

            logs.forEach(log => {
                const dateStart = new Date(log.timestamp).toLocaleString();
                if (log.event === 'use') {
                    const status = log.action === 'success' ? 'SUCCESS' : 'FAILED';
                    txtContent += `[${dateStart}] ${status} on ${log.domain || 'unknown'} | In: ${log.charCountIn} chars | Out: ${log.charCountOut} chars | Latency: ${log.latencyMs}ms`;
                    if (log.errorCode) txtContent += ` | Error: ${log.errorCode}`;
                    txtContent += '\n';
                } else if (log.event === 'install' || log.event === 'update') {
                    txtContent += `[${dateStart}] Extension ${log.action.toUpperCase()}\n`;
                }
            });

            const blob = new Blob([txtContent], { type: 'text/plain' });
            const url = URL.createObjectURL(blob);
            const filename = `rtf-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;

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
            refreshDashboard();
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
            renderDashboard(changes[LOG_STORAGE_KEY].newValue);
        }
    });
})();
