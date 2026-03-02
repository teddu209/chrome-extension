/**
 * RTF Prompt Structurer — Background Service Worker
 *
 * Handles on-device LLM calls using Chrome's Built-in AI (Prompt API).
 * Uses Gemini Nano running locally — no API key required.
 *
 * Security features:
 * - Strict message validation (schema + sender verification)
 * - Input size limits (10,000 chars max)
 * - Per-tab rate limiting (3 s cooldown)
 * - Safe error handling (never leaks raw errors)
 * - Privacy-preserving logging
 */

import { log } from './logger.js';

/* ──────────────────── Constants ──────────────────── */

const MAX_INPUT_CHARS = 10_000;
const RATE_LIMIT_MS = 3_000;

const SYSTEM_INSTRUCTION = `You are a prompt optimizer. Rewrite the raw input into a single, high-quality prompt.
Use the RTF framework (Role, Task, Format) where applicable.

Output exactly in this structure if the task is complex:
"Act as a [Role]. Your task is to [Task]. Format your response as [Format]."

Rules:
- Infer the best Role and Format if missing.
- Add useful details to the Task.
- If the input is a simple greeting or factual question, return it as-is or slightly polished.
- Return ONLY the final prompt. No conversational text.`;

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

/* ──────────────────── Built-in AI ──────────────────── */

let baseSession = null;

/**
 * Rewrite text using Chrome's Built-in AI (Prompt API).
 * Clones a long-lived base session holding the system prompt for lower latency.
 *
 * @param {string} text - The user's original text.
 * @returns {Promise<string>} The rewritten prompt.
 */
async function rewriteWithBuiltInAI(text) {
  // Check if the Prompt API is available
  if (typeof LanguageModel === 'undefined') {
    throw new Error('AI_NOT_AVAILABLE');
  }

  const availability = await LanguageModel.availability();

  if (availability === 'unavailable') {
    throw new Error('AI_NOT_AVAILABLE');
  }

  if (availability === 'downloadable') {
    throw new Error('AI_MODEL_DOWNLOADABLE');
  }

  if (availability === 'downloading') {
    throw new Error('AI_MODEL_DOWNLOADING');
  }

  let session;

  try {
    // Create base session if it doesn't exist
    if (!baseSession) {
      baseSession = await LanguageModel.create({
        initialPrompts: [{ role: 'system', content: SYSTEM_INSTRUCTION }],
      });
    }

    // Clone it for this specific request to maintain independence (no history leak)
    session = await baseSession.clone();
  } catch (err) {
    // If clone fails (e.g., worker slept or memory purged), recreate from scratch
    if (baseSession) {
      try { baseSession.destroy(); } catch (e) { }
      baseSession = null;
    }

    try {
      baseSession = await LanguageModel.create({
        initialPrompts: [{ role: 'system', content: SYSTEM_INSTRUCTION }],
      });
      session = await baseSession.clone();
    } catch (e) {
      throw new Error('AI_SESSION_ERROR');
    }
  }

  try {
    const result = await session.prompt(text);

    if (!result || typeof result !== 'string' || result.trim().length === 0) {
      throw new Error('AI_EMPTY_RESPONSE');
    }

    return result.trim();
  } finally {
    // Always destroy the CLI clone to free RAM/GPU memory for this specific prompt
    if (session) {
      try { session.destroy(); } catch (e) { }
    }
  }
}

/* ──────────────────── Safe Error Messages ──────────────────── */

/** Map internal error codes to user-friendly messages. */
const ERROR_MESSAGES = {
  AI_NOT_AVAILABLE:
    'Chrome Built-in AI is not available. Please use Chrome 138+ and enable the required flags in chrome://flags.',
  AI_MODEL_DOWNLOADABLE:
    'The AI model needs to be downloaded first. Please open the extension options and click "Download Model".',
  AI_MODEL_DOWNLOADING:
    'The AI model is currently downloading. Please wait and try again in a few minutes.',
  AI_SESSION_ERROR:
    'Failed to start an AI session. Please check chrome://on-device-internals for model status.',
  AI_EMPTY_RESPONSE:
    'No response received from the AI model. Please try again.',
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
  return ERROR_MESSAGES[code] || 'An unexpected error occurred. Please try again.';
}

/* ──────────────────── Message Validation ──────────────────── */

/** Allowed keys in a valid REWRITE_RTF message. */
const ALLOWED_MESSAGE_KEYS = new Set(['type', 'text']);

/**
 * Validate an incoming message from a content script.
 * @param {object} message
 * @param {chrome.runtime.MessageSender} sender
 * @returns {{valid: boolean, error?: string}}
 */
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
  if (details.reason === 'install') {
    log({ event: 'install', action: 'installed', charCountIn: 0, charCountOut: 0 });
  } else if (details.reason === 'update') {
    log({ event: 'update', action: 'updated', charCountIn: 0, charCountOut: 0 });
  }
});

/* ──────────────────── Message Listener ──────────────────── */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Handle AI availability check from options page
  if (message && message.type === 'CHECK_AI_AVAILABILITY') {
    (async () => {
      try {
        if (typeof LanguageModel === 'undefined') {
          sendResponse({ availability: 'unavailable' });
          return;
        }
        const availability = await LanguageModel.availability();
        sendResponse({ availability });
      } catch {
        sendResponse({ availability: 'unavailable' });
      }
    })();
    return true;
  }

  // Handle model download trigger from options page
  if (message && message.type === 'DOWNLOAD_AI_MODEL') {
    (async () => {
      try {
        if (typeof LanguageModel === 'undefined') {
          sendResponse({ success: false, error: 'Chrome Built-in AI is not available.' });
          return;
        }

        const session = await LanguageModel.create({
          monitor(m) {
            m.addEventListener('downloadprogress', (e) => {
              // Send progress updates back via storage (options page listens)
              chrome.storage.local.set({
                ai_download_progress: Math.round(e.loaded * 100),
              });
            });
          },
          initialPrompts: [
            { role: 'system', content: 'You are a helpful assistant.' },
          ],
        });

        // Session created successfully — model is ready
        session.destroy();
        chrome.storage.local.set({ ai_download_progress: 100 });
        sendResponse({ success: true });
      } catch (err) {
        sendResponse({ success: false, error: 'Failed to download the AI model. Please check chrome://on-device-internals.' });
      }
    })();
    return true;
  }

  // Only handle REWRITE_RTF messages beyond this point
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
      const rewritten = await rewriteWithBuiltInAI(text);

      const latencyMs = Date.now() - startTime;

      // Log success (no raw text)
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
