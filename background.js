/**
 * RTF Prompt Structurer — Background Service Worker (Web Automation Version)
 *
 * Automates a persistent background tab of gemini.google.com to
 * process prompts without needing an API key.
 *
 * Security features:
 * - Strict message validation
 * - Input size limits (10,000 chars max)
 * - Per-tab rate limiting
 */

import { log } from './logger.js';

const MAX_INPUT_CHARS = 10_000;
const RATE_LIMIT_MS = 3_000;
const GEMINI_URL = 'https://gemini.google.com/';
const CHATGPT_URL = 'https://chatgpt.com/';

const tabCooldowns = new Map();

function isRateLimited(tabId) {
  const last = tabCooldowns.get(tabId);
  if (last && Date.now() - last < RATE_LIMIT_MS) return true;
  tabCooldowns.set(tabId, Date.now());
  return false;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  tabCooldowns.delete(tabId);
});

// Helper to get or create Gemini Tab
async function getGeminiTab() {
  const tabs = await chrome.tabs.query({ url: "*://gemini.google.com/*" });

  // Find a tab that is specifically created for background automation (pinned and not active)
  const bgTabs = tabs.filter(t => t.pinned && !t.active);
  if (bgTabs.length > 0) {
    return bgTabs[0];
  }

  // Create new hidden/pinned tab if none exists. We do NOT want to hijack the user's active Gemini session.
  const newTab = await chrome.tabs.create({ url: GEMINI_URL, active: false, pinned: true });

  // Wait for it to load
  return new Promise((resolve) => {
    chrome.tabs.onUpdated.addListener(function listener(tabId, info) {
      if (tabId === newTab.id && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        // Add a small delay for React rendering to finish
        setTimeout(() => resolve(newTab), 1000);
      }
    });
  });
}

// Helper to get or create ChatGPT Tab (Logged out proxy)
async function getChatGPTTab() {
  const tabs = await chrome.tabs.query({ url: "*://chatgpt.com/*" });

  // Find a tab that is specifically created for background automation (pinned and not active)
  const bgTabs = tabs.filter(t => t.pinned && !t.active);
  if (bgTabs.length > 0) {
    return bgTabs[0];
  }

  // Create new hidden/pinned tab if none exists
  const newTab = await chrome.tabs.create({ url: CHATGPT_URL, active: false, pinned: true });

  // Wait for it to load
  return new Promise((resolve) => {
    chrome.tabs.onUpdated.addListener(function listener(tabId, info) {
      if (tabId === newTab.id && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        // Add a small delay for React rendering (chatgpt can be slow)
        setTimeout(() => resolve(newTab), 1500);
      }
    });
  });
}

const ERROR_MESSAGES = {
  INPUT_TOO_LONG: `Input is too long (max ${MAX_INPUT_CHARS.toLocaleString()} characters). Please shorten your text.`,
  RATE_LIMITED: 'Please wait a few seconds between requests.',
  INVALID_REQUEST: 'Invalid request received.',
  WEB_AUTOMATION_FAILED: 'Could not automate Gemini. Make sure you are logged into gemini.google.com.'
};

function getSafeErrorMessage(code) {
  return ERROR_MESSAGES[code] || 'An unexpected error occurred. Please try again.';
}

/** Allowed keys in a valid REWRITE_RTF message. */
const ALLOWED_MESSAGE_KEYS = new Set(['type', 'text']);

function validateMessage(message, sender) {
  if (sender.id !== chrome.runtime.id) return { valid: false, error: 'INVALID_REQUEST' };
  if (!sender.tab || !sender.tab.id || sender.tab.id < 0) return { valid: false, error: 'INVALID_REQUEST' };
  if (!message || typeof message !== 'object' || message.type !== 'REWRITE_RTF') return { valid: false, error: 'INVALID_REQUEST' };

  const keys = Object.keys(message);
  if (keys.some((k) => !ALLOWED_MESSAGE_KEYS.has(k))) return { valid: false, error: 'INVALID_REQUEST' };
  if (typeof message.text !== 'string' || message.text.trim().length === 0) return { valid: false, error: 'INVALID_REQUEST' };
  if (message.text.length > MAX_INPUT_CHARS) return { valid: false, error: 'INPUT_TOO_LONG' };

  return { valid: true };
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    log({ event: 'install', action: 'installed', charCountIn: 0, charCountOut: 0 });
  } else if (details.reason === 'update') {
    log({ event: 'update', action: 'updated', charCountIn: 0, charCountOut: 0 });
  }
});

// Pre-warm both AI tabs on install/startup so the first request is fast
async function preWarmTabs() {
  try { await getGeminiTab(); } catch (e) { /* ignore */ }
}

chrome.runtime.onStartup?.addListener(() => preWarmTabs());

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'REWRITE_RTF') return false;

  const validation = validateMessage(message, sender);
  if (!validation.valid) {
    sendResponse({ success: false, error: getSafeErrorMessage(validation.error) });
    return false;
  }

  if (isRateLimited(sender.tab.id)) {
    sendResponse({ success: false, error: getSafeErrorMessage('RATE_LIMITED') });
    return false;
  }

  const { text } = message;
  const senderUrl = sender.tab?.url || sender.url || '';
  const startTime = Date.now();

  (async () => {
    try {
      // Primary Attempt: Gemini
      const geminiTab = await getGeminiTab();

      const geminiResult = await executeContentScript(geminiTab.id, text, 8000);
      if (geminiResult.success) {
        log({ event: 'use', domain: senderUrl, action: 'success', latencyMs: Date.now() - startTime, charCountIn: text.length, charCountOut: geminiResult.rewritten.length });
        sendResponse({ success: true, rewritten: geminiResult.rewritten });
        return;
      }

      // If Gemini returned an error (e.g. not logged in), swallow it and try ChatGPT
      console.warn("Gemini attempt failed, falling back to ChatGPT", geminiResult.error);

      // Fallback Attempt: ChatGPT
      const chatgptTab = await getChatGPTTab();
      const chatgptResult = await executeContentScript(chatgptTab.id, text, 50000);

      if (chatgptResult.success) {
        log({ event: 'use', domain: senderUrl, action: 'success', latencyMs: Date.now() - startTime, charCountIn: text.length, charCountOut: chatgptResult.rewritten.length });
        sendResponse({ success: true, rewritten: chatgptResult.rewritten });
      } else {
        // Both failed
        const errCode = chatgptResult?.error || 'UNKNOWN_ERROR';
        log({ event: 'use', domain: senderUrl, action: 'failure', latencyMs: Date.now() - startTime, charCountIn: text.length, charCountOut: 0, errorCode: 'BOTH_FAILED' });
        sendResponse({ success: false, error: "AI request failed. Ensure you are either logged into Gemini (gemini.google.com) or have internet access for ChatGPT fallback." });
      }

    } catch (err) {
      const latencyMs = Date.now() - startTime;
      log({ event: 'use', domain: senderUrl, action: 'failure', latencyMs, charCountIn: text.length, charCountOut: 0, errorCode: 'WEB_AUTOMATION_ERR' });
      sendResponse({ success: false, error: "Failed to connect to AI tabs." });
    }
  })();

  return true;
});

// Helper to wrap sendMessage in a Promise
function executeContentScript(tabId, text, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      resolve({ success: false, error: 'Content script timed out' });
    }, timeoutMs);

    chrome.tabs.sendMessage(tabId, { type: 'STRUCTURE_PROMPT', text: text }, (response) => {
      clearTimeout(timer);
      if (chrome.runtime.lastError) {
        resolve({ success: false, error: chrome.runtime.lastError.message });
      } else if (response && response.success) {
        resolve(response);
      } else {
        resolve({ success: false, error: response?.error || 'Unknown error from content script' });
      }
    });
  });
}
