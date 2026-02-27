/**
 * RTF Prompt Structurer — Options Page Script
 *
 * Handles API key storage and retrieval using chrome.storage.sync.
 */

(() => {
    'use strict';

    const apiKeyInput = document.getElementById('apiKey');
    const geminiModelInput = document.getElementById('geminiModel');
    const saveBtn = document.getElementById('saveBtn');
    const validateBtn = document.getElementById('validateBtn');
    const statusEl = document.getElementById('status');
    const toggleBtn = document.getElementById('toggleBtn');

    /* ──────────────────── Load saved key ──────────────────── */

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
                showStatus(`Error: ${chrome.runtime.lastError.message}`, 'error');
            } else {
                showStatus('Settings saved successfully! ✨', 'success');
            }

            saveBtn.textContent = 'Save Settings';
            saveBtn.disabled = false;
        });
    });

    /* ──────────────────── Validate handler ──────────────────── */

    validateBtn.addEventListener('click', async () => {
        const key = apiKeyInput.value.trim();
        const model = geminiModelInput.value;

        if (!key) {
            showStatus('Please enter an API key to validate.', 'error');
            return;
        }

        validateBtn.textContent = 'Validating…';
        validateBtn.disabled = true;

        try {
            // Validate by making a tiny request to the chosen model
            const requestBody = {
                contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
                generationConfig: { maxOutputTokens: 1 }
            };

            const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(requestBody)
            });

            if (response.ok) {
                showStatus(`API key and ${model} are valid! ✨`, 'success');
            } else {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData?.error?.message || `Validation failed (Status ${response.status})`);
            }
        } catch (err) {
            showStatus(`Error: ${err.message}`, 'error');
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

    /* ──────────────────── Status display ──────────────────── */

    function showStatus(message, type) {
        statusEl.textContent = message;
        statusEl.className = `status ${type}`;

        // Auto-hide after 4 seconds
        setTimeout(() => {
            statusEl.className = 'status';
        }, 4000);
    }
})();
