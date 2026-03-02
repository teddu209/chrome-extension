/**
 * RTF Prompt Structurer — Options Page Script
 *
 * Handles AI availability checking, model download triggering,
 * and logging controls.
 * Uses chrome.storage.local for logs and download progress.
 */

(() => {
    'use strict';

    /* ──────────────────── DOM Elements ──────────────────── */

    // AI Status elements
    const statusDot = document.getElementById('statusDot');
    const statusLabel = document.getElementById('statusLabel');
    const statusDescription = document.getElementById('statusDescription');
    const downloadBtn = document.getElementById('downloadBtn');
    const recheckBtn = document.getElementById('recheckBtn');
    const progressWrapper = document.getElementById('progressWrapper');
    const progressFill = document.getElementById('progressFill');
    const progressText = document.getElementById('progressText');
    const statusEl = document.getElementById('status');

    // Logging elements
    const loggingToggle = document.getElementById('loggingToggle');
    const logCountEl = document.getElementById('logCount');
    const exportLogsBtn = document.getElementById('exportLogsBtn');
    const clearLogsBtn = document.getElementById('clearLogsBtn');

    /* ──────────────────── Logger Constants ──────────────────── */

    const LOG_STORAGE_KEY = 'rtf_logs';
    const LOG_ENABLED_KEY = 'rtf_logging_enabled';

    /* ──────────────────── AI Availability Check ──────────────────── */

    const STATUS_CONFIG = {
        available: {
            dotClass: 'available',
            label: 'Ready to use ✨',
            description: 'Chrome Built-in AI (Gemini Nano) is available and ready. The sparkle button will work on any text field.',
            showDownload: false,
        },
        downloadable: {
            dotClass: 'unavailable',
            label: 'Model not downloaded',
            description: 'The AI model is available for download but hasn\'t been downloaded yet. Click "Download Model" to get started.',
            showDownload: true,
        },
        downloading: {
            dotClass: 'downloading',
            label: 'Downloading model…',
            description: 'The AI model is currently being downloaded. This may take a few minutes depending on your connection.',
            showDownload: false,
        },
        unavailable: {
            dotClass: 'unavailable',
            label: 'Not available',
            description: 'Chrome Built-in AI is not available on this browser. Please check the requirements below and ensure you\'re using Chrome 138+ with the correct flags enabled.',
            showDownload: false,
        },
        checking: {
            dotClass: 'checking',
            label: 'Checking availability…',
            description: 'Verifying that Chrome\'s Built-in AI (Gemini Nano) is available on your device.',
            showDownload: false,
        },
    };

    /**
     * Update the AI status UI.
     * @param {string} status - One of: 'available', 'downloadable', 'downloading', 'unavailable', 'checking'
     */
    function updateAIStatus(status) {
        const config = STATUS_CONFIG[status] || STATUS_CONFIG.unavailable;

        // Update dot
        statusDot.className = `status-dot ${config.dotClass}`;

        // Update text
        statusLabel.textContent = config.label;
        statusDescription.textContent = config.description;

        // Show/hide download button
        if (config.showDownload) {
            downloadBtn.classList.add('visible');
        } else {
            downloadBtn.classList.remove('visible');
        }

        // Show/hide progress bar for downloading state
        if (status === 'downloading') {
            progressWrapper.classList.add('visible');
        } else if (status !== 'downloading') {
            progressWrapper.classList.remove('visible');
        }
    }

    /**
     * Check AI availability by sending a message to the background service worker.
     */
    async function checkAIAvailability() {
        updateAIStatus('checking');

        try {
            const response = await chrome.runtime.sendMessage({ type: 'CHECK_AI_AVAILABILITY' });
            const availability = response?.availability || 'unavailable';
            updateAIStatus(availability);
        } catch {
            updateAIStatus('unavailable');
        }
    }

    // Check on page load
    checkAIAvailability();

    // Re-check button
    recheckBtn.addEventListener('click', () => {
        checkAIAvailability();
    });

    /* ──────────────────── Download Model ──────────────────── */

    downloadBtn.addEventListener('click', async () => {
        downloadBtn.disabled = true;
        downloadBtn.textContent = 'Starting download…';
        updateAIStatus('downloading');

        // Reset progress
        chrome.storage.local.set({ ai_download_progress: 0 });
        progressFill.style.width = '0%';
        progressText.textContent = '0%';

        try {
            const response = await chrome.runtime.sendMessage({ type: 'DOWNLOAD_AI_MODEL' });

            if (response?.success) {
                updateAIStatus('available');
                showStatus('AI model downloaded and ready! ✨', 'success');
            } else {
                updateAIStatus('downloadable');
                showStatus(response?.error || 'Download failed. Please try again.', 'error');
            }
        } catch {
            updateAIStatus('downloadable');
            showStatus('Failed to communicate with the extension. Please reload the page.', 'error');
        } finally {
            downloadBtn.disabled = false;
            downloadBtn.textContent = 'Download Model';
        }
    });

    // Listen for download progress updates from background
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'local' && changes.ai_download_progress) {
            const progress = changes.ai_download_progress.newValue;
            if (typeof progress === 'number') {
                progressFill.style.width = `${progress}%`;
                progressText.textContent = `${progress}%`;

                if (progress >= 100) {
                    progressWrapper.classList.remove('visible');
                }
            }
        }
    });

    /* ──────────────────── Dashboard Logic ──────────────────── */

    const dashContainer = document.getElementById('dashboardContainer');
    const dashHiddenMsg = document.getElementById('dashboardHiddenMsg');
    const dashTodayCount = document.getElementById('dashTodayCount');
    const dashTotalCount = document.getElementById('dashTotalCount');
    const dashTokensToday = document.getElementById('dashTokensToday');
    const dashLatency = document.getElementById('dashLatency');

    /**
     * Parse logs and render the dashboard metrics.
     * @param {Array} logs
     * @param {boolean} loggingEnabled
     */
    function renderDashboard(logs, loggingEnabled) {
        if (!loggingEnabled) {
            dashContainer.style.display = 'none';
            dashHiddenMsg.style.display = 'block';
            return;
        }

        dashContainer.style.display = 'grid';
        dashHiddenMsg.style.display = 'none';

        if (!Array.isArray(logs) || logs.length === 0) {
            dashTodayCount.textContent = '0';
            dashTotalCount.textContent = '0';
            dashTokensToday.textContent = '0';
            dashLatency.textContent = '0';
            return;
        }

        // Get start of today in local time
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

        let todayCount = 0;
        let totalCount = 0;
        let todayChars = 0;
        let todayLatencySum = 0;

        logs.forEach(log => {
            if (log.event === 'use' && log.action === 'success') {
                totalCount++;

                const logTime = new Date(log.ts).getTime();
                if (logTime >= startOfToday) {
                    todayCount++;
                    todayChars += (log.charCountIn || 0) + (log.charCountOut || 0);
                    if (log.latencyMs) {
                        todayLatencySum += log.latencyMs;
                    }
                }
            }
        });

        const avgLatency = todayCount > 0 && todayLatencySum > 0
            ? Math.round(todayLatencySum / todayCount)
            : 0;

        // Estimate tokens (roughly 1 token = 4 characters)
        const todayTokens = Math.round(todayChars / 4);

        // Format large numbers nicely
        dashTodayCount.textContent = todayCount.toLocaleString();
        dashTotalCount.textContent = totalCount.toLocaleString();
        dashTokensToday.textContent = todayTokens > 9999 ? (todayTokens / 1000).toFixed(1) + 'k' : todayTokens.toLocaleString();
        dashLatency.textContent = avgLatency.toLocaleString();
    }

    /* ──────────────────── Load logging state ──────────────────── */

    let currentLogs = [];
    let isLoggingEnabled = false;

    chrome.storage.local.get([LOG_ENABLED_KEY, LOG_STORAGE_KEY], (result) => {
        isLoggingEnabled = result[LOG_ENABLED_KEY] === true;
        currentLogs = Array.isArray(result[LOG_STORAGE_KEY]) ? result[LOG_STORAGE_KEY] : [];

        loggingToggle.checked = isLoggingEnabled;
        updateLogCount(currentLogs);
        renderDashboard(currentLogs, isLoggingEnabled);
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
     * Refresh the log count and dashboard from storage.
     */
    function refreshData() {
        chrome.storage.local.get([LOG_STORAGE_KEY], (result) => {
            currentLogs = Array.isArray(result[LOG_STORAGE_KEY]) ? result[LOG_STORAGE_KEY] : [];
            updateLogCount(currentLogs);
            renderDashboard(currentLogs, isLoggingEnabled);
        });
    }

    /* ──────────────────── Logging Toggle ──────────────────── */

    loggingToggle.addEventListener('change', () => {
        isLoggingEnabled = loggingToggle.checked;
        chrome.storage.local.set({ [LOG_ENABLED_KEY]: isLoggingEnabled }, () => {
            renderDashboard(currentLogs, isLoggingEnabled);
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
            refreshData();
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

    /* ──────────────────── Refresh log count on storage changes ──────────────────── */

    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'local' && changes[LOG_STORAGE_KEY]) {
            refreshData();
        }
    });
})();
