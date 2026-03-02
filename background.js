/**
 * RTF Prompt Structurer — Background Service Worker
 *
 * Handles secure LLM API calls using the Gemini API.
 * Keeps the API key out of the content script context.
 *
 * Security features:
 * - Strict message validation (schema + sender verification)
 * - Input size limits (10,000 chars max)
 * - Per-tab rate limiting (3 s cooldown)
 * - Model allowlist to prevent URL injection
 * - Safe error handling (never leaks API keys or raw errors)
 * - Privacy-preserving logging
 */

import { log } from './logger.js';

/* ──────────────────── Constants ──────────────────── */

const MAX_INPUT_CHARS = 10_000;
const RATE_LIMIT_MS = 3_000;
const GEMINI_API_ORIGIN = 'https://generativelanguage.googleapis.com';

/** Only these model IDs may be used in the API URL. */
const ALLOWED_MODELS = new Set([
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-1.5-pro',
  'gemini-1.5-flash',
]);

const SYSTEM_INSTRUCTION = `You are an expert prompt engineer. Your goal is to optimize the user's raw input into the most effective prompt possible, ONLY using techniques that are actually necessary for the given request.

1. **Evaluate Request Complexity:**
   - If it's a simple greeting, factual question (e.g., "what time is it?"), or conversational remark: Return it EXACTLY as-is or slightly polished. Do NOT add unnecessary structure.

2. **Choose the Right Strategies:**
   For complex tasks, select the best combination of these techniques (do not force them all if not needed):
   - **Role Assignment**: Who should the AI act as? (Use if expertise is needed).
   - **Context**: What background info does the AI need?
   - **Clear Instructions**: Step-by-step logic, constraints, or tone.
   - **Output Format**: JSON, bullet points, code blocks, tables.
   - **Few-Shot Prompting**: Add examples if the desired output is highly specific or formatted.

3. **Format the Output:**
   - Present the optimized prompt cleanly using markdown headers (e.g., **Role**, **Context**, **Task**, **Format**, etc.) but ONLY include the headers you actually used.

Rules:
- Keep it concise to save tokens.
- Make reasonable assumptions if the user's input is vague.
- Return ONLY the final optimized prompt — no preamble, explanations, or meta-commentary.`;

/* ──────────────────── Rate Limiter ──────────────────── */

/** @type {Map<number, number>} tabId → last-request timestamp */
const tabCooldowns = new Map();

/**
 * Check if a tab is within the rate-limit cooldown.
 * @param {number} tabId
 * @returns {boolean} true if the request should be blocked.
 */
function isRateLimited(tabId) {
  const last = tabCooldowns.get(tabId);
  if (last && Date.now() - last < RATE_LIMIT_MS) return true;
  tabCooldowns.set(tabId, Date.now());
  return false;
}

// Clean up cooldown entries when tabs are closed
chrome.tabs.onRemoved.addListener((tabId) => {
  tabCooldowns.delete(tabId);
});

/* ──────────────────── Settings ──────────────────── */

/**
 * Retrieve the API key and model from chrome.storage.sync.
 * @returns {Promise<{apiKey: string, model: string}>}
 */
function getSettings() {
  return new Promise((resolve, reject) => {
    chrome.storage.sync.get(['geminiApiKey', 'geminiModel'], (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else if (!result.geminiApiKey) {
        reject(new Error('API_KEY_MISSING'));
      } else {
        let modelToUse = result.geminiModel || 'gemini-2.5-flash';

        // Auto-migrate away from deprecated 2.0-flash if it's stuck in storage
        if (modelToUse === 'gemini-2.0-flash') {
          modelToUse = 'gemini-2.5-flash';
        }

        // Enforce model allowlist
        if (!ALLOWED_MODELS.has(modelToUse)) {
          modelToUse = 'gemini-2.5-flash';
        }

        resolve({
          apiKey: result.geminiApiKey,
          model: modelToUse,
        });
      }
    });
  });
}

/* ──────────────────── API Call ──────────────────── */

/**
 * Call the Gemini API to rewrite text using the RTF framework.
 * @param {string} text - The user's original text.
 * @param {string} apiKey - The Gemini API key.
 * @param {string} model - The Gemini model to use.
 * @returns {Promise<string>} The rewritten prompt.
 */
async function rewriteWithRTF(text, apiKey, model) {
  const apiUrl = `${GEMINI_API_ORIGIN}/v1beta/models/${model}:generateContent`;

  const requestBody = {
    system_instruction: {
      parts: [{ text: SYSTEM_INSTRUCTION }],
    },
    contents: [
      {
        role: 'user',
        parts: [{ text }],
      },
    ],
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: 1024,
    },
  };

  const response = await fetch(`${apiUrl}?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(requestBody),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const status = response.status;
    // Map to safe error codes — never expose raw API error details
    if (status === 401 || status === 403) {
      throw new Error('API_AUTH_FAILED');
    } else if (status === 429) {
      throw new Error('API_RATE_LIMITED');
    } else if (status === 404) {
      throw new Error('API_MODEL_NOT_FOUND');
    } else if (status >= 500) {
      throw new Error('API_SERVER_ERROR');
    } else {
      // For other error codes, use a safe generic message
      // Log the status for debugging but don't send raw details to content script
      throw new Error(`API_ERROR_${status}`);
    }
  }

  const data = await response.json();
  const candidate = data?.candidates?.[0];

  if (!candidate || !candidate.content?.parts?.[0]?.text) {
    throw new Error('API_EMPTY_RESPONSE');
  }

  return candidate.content.parts[0].text.trim();
}

/* ──────────────────── Safe Error Messages ──────────────────── */

/** Map internal error codes to user-friendly messages. */
const ERROR_MESSAGES = {
  API_KEY_MISSING:
    'Please set your Gemini API key in the extension options (right-click the extension icon → Options).',
  API_AUTH_FAILED:
    'API authentication failed. Please check your API key in extension options.',
  API_RATE_LIMITED:
    'Too many requests. Please wait a moment and try again.',
  API_MODEL_NOT_FOUND:
    'The selected model was not found. Please check your model selection in options.',
  API_SERVER_ERROR:
    'The Gemini API is temporarily unavailable. Please try again later.',
  API_EMPTY_RESPONSE:
    'No response received from the API. Please try again.',
  INPUT_TOO_LONG:
    `Input is too long (max ${MAX_INPUT_CHARS.toLocaleString()} characters). Please shorten your text.`,
  RATE_LIMITED:
    'Please wait a few seconds between requests.',
  INVALID_REQUEST:
    'Invalid request received.',
};

/**
 * Get a safe, user-facing error message for an error code.
 * @param {string} code
 * @returns {string}
 */
function getSafeErrorMessage(code) {
  // Check for API_ERROR_NNN pattern
  if (/^API_ERROR_\d+$/.test(code)) {
    return 'An API error occurred. Please try again later.';
  }
  return ERROR_MESSAGES[code] || 'An unexpected error occurred. Please try again.';
}

/* ──────────────────── Message Validation ──────────────────── */

/**
 * Validate an incoming message from a content script.
 * @param {object} message
 * @param {chrome.runtime.MessageSender} sender
 * @returns {{valid: boolean, error?: string}}
 */
/** Allowed keys in a valid REWRITE_RTF message. */
const ALLOWED_MESSAGE_KEYS = new Set(['type', 'text']);

function validateMessage(message, sender) {
  // Must originate from this extension's own content script
  if (sender.id !== chrome.runtime.id) {
    return { valid: false, error: 'INVALID_REQUEST' };
  }

  // Must come from a content script in a valid tab
  if (!sender.tab || !sender.tab.id || sender.tab.id < 0) {
    return { valid: false, error: 'INVALID_REQUEST' };
  }

  // Must have the correct type
  if (!message || typeof message !== 'object' || message.type !== 'REWRITE_RTF') {
    return { valid: false, error: 'INVALID_REQUEST' };
  }

  // Reject messages with unexpected properties (defence-in-depth)
  const keys = Object.keys(message);
  if (keys.some((k) => !ALLOWED_MESSAGE_KEYS.has(k))) {
    return { valid: false, error: 'INVALID_REQUEST' };
  }

  // Text must be a non-empty string
  if (typeof message.text !== 'string' || message.text.trim().length === 0) {
    return { valid: false, error: 'INVALID_REQUEST' };
  }

  // Enforce input size limit
  if (message.text.length > MAX_INPUT_CHARS) {
    return { valid: false, error: 'INPUT_TOO_LONG' };
  }

  return { valid: true };
}

/* ──────────────────── Install / Update Logging ──────────────────── */

chrome.runtime.onInstalled.addListener((details) => {
  const version = chrome.runtime.getManifest().version;
  if (details.reason === 'install') {
    log({ event: 'install', action: 'installed', charCountIn: 0, charCountOut: 0 });
  } else if (details.reason === 'update') {
    log({ event: 'update', action: 'updated', charCountIn: 0, charCountOut: 0 });
  }
});

/* ──────────────────── Message Listener ──────────────────── */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only handle REWRITE_RTF messages
  if (!message || message.type !== 'REWRITE_RTF') return false;

  // Validate message schema and sender
  const validation = validateMessage(message, sender);
  if (!validation.valid) {
    sendResponse({
      success: false,
      error: getSafeErrorMessage(validation.error),
    });
    return false;
  }

  // Rate limiting check
  if (isRateLimited(sender.tab.id)) {
    sendResponse({
      success: false,
      error: getSafeErrorMessage('RATE_LIMITED'),
    });
    return false;
  }

  const { text } = message;
  const senderUrl = sender.tab?.url || sender.url || '';
  const startTime = Date.now();

  // Handle the async flow
  (async () => {
    try {
      const { apiKey, model } = await getSettings();
      const rewritten = await rewriteWithRTF(text, apiKey, model);

      const latencyMs = Date.now() - startTime;

      // Log success (no raw text or API key)
      log({
        event: 'use',
        domain: senderUrl,
        action: 'success',
        latencyMs,
        charCountIn: text.length,
        charCountOut: rewritten.length,
      });

      sendResponse({ success: true, rewritten });
    } catch (err) {
      const latencyMs = Date.now() - startTime;
      const errorCode = err.message || 'UNKNOWN';

      // Log failure (safe error code only)
      log({
        event: 'use',
        domain: senderUrl,
        action: 'failure',
        latencyMs,
        charCountIn: text.length,
        charCountOut: 0,
        errorCode,
      });

      sendResponse({
        success: false,
        error: getSafeErrorMessage(errorCode),
      });
    }
  })();

  // Return true to keep the message channel open for the async response
  return true;
});
