/**
 * RTF Prompt Structurer — Content Script
 *
 * Detects text input fields, injects a floating Sparkle button via Shadow DOM,
 * and coordinates text rewriting with the background service worker.
 *
 * Security features:
 * - Input character limit (10,000 chars)
 * - Client-side rate limiting (3 s cooldown)
 * - Response validation before DOM insertion
 * - HTML sanitization of API responses for contenteditable fields
 * - Safe, generic error messages — no raw error leakage
 */

(() => {
    'use strict';

    /* ──────────────────── Constants ──────────────────── */

    const BUTTON_ID = 'rtf-sparkle-wrapper';
    const FOCUS_DEBOUNCE_MS = 150;
    const BLUR_DELAY_MS = 250;
    const MAX_INPUT_CHARS = 10_000;
    const RATE_LIMIT_MS = 3_000;

    /* ──────────────────── State ──────────────────── */

    let activeField = null;
    let sparkleWrapper = null;
    let debounceTimer = null;
    let blurTimer = null;
    let lastClickTime = 0;

    /* ──────────────────── Shadow DOM Styles ──────────────────── */

    const SHADOW_STYLES = `
    :host {
      all: initial;
      position: absolute;
      z-index: 2147483647;
      pointer-events: none;
    }

    .rtf-sparkle-btn {
      pointer-events: auto;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      border: none;
      border-radius: 50%;
      background: linear-gradient(135deg, #6366f1, #8b5cf6, #a855f7);
      color: #fff;
      font-size: 18px;
      cursor: pointer;
      box-shadow: 0 2px 12px rgba(99, 102, 241, 0.45),
                  0 0 20px rgba(139, 92, 246, 0.2);
      transition: transform 0.2s ease, box-shadow 0.2s ease;
      animation: rtf-pulse 2.5s ease-in-out infinite;
      line-height: 1;
    }

    .rtf-sparkle-btn:hover {
      transform: scale(1.12);
      box-shadow: 0 4px 20px rgba(99, 102, 241, 0.6),
                  0 0 30px rgba(139, 92, 246, 0.35);
    }

    .rtf-sparkle-btn:active {
      transform: scale(0.95);
    }

    .rtf-sparkle-btn.loading {
      pointer-events: none;
      animation: rtf-spin 0.8s linear infinite;
      background: linear-gradient(135deg, #4f46e5, #7c3aed);
    }

    .rtf-sparkle-btn.success {
      background: linear-gradient(135deg, #10b981, #34d399);
      animation: none;
    }

    .rtf-sparkle-btn.error {
      background: linear-gradient(135deg, #ef4444, #f87171);
      animation: none;
    }

    .rtf-sparkle-btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
      pointer-events: none;
    }

    .rtf-tooltip {
      position: absolute;
      bottom: calc(100% + 8px);
      right: 0;
      background: #1e1b4b;
      color: #e0e7ff;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 12px;
      line-height: 1.4;
      padding: 8px 12px;
      border-radius: 8px;
      white-space: nowrap;
      pointer-events: none;
      opacity: 0;
      transform: translateY(4px);
      transition: opacity 0.2s ease, transform 0.2s ease;
      box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
      max-width: 240px;
      white-space: normal;
    }

    .rtf-sparkle-btn:hover + .rtf-tooltip,
    .rtf-tooltip.visible {
      opacity: 1;
      transform: translateY(0);
    }

    @keyframes rtf-pulse {
      0%, 100% { box-shadow: 0 2px 12px rgba(99, 102, 241, 0.45), 0 0 20px rgba(139, 92, 246, 0.2); }
      50% { box-shadow: 0 2px 18px rgba(99, 102, 241, 0.65), 0 0 30px rgba(139, 92, 246, 0.4); }
    }

    @keyframes rtf-spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }
  `;

    /* ──────────────────── Utility Functions ──────────────────── */

    /**
     * Check if an element is a valid text input field.
     */
    function isTextField(el) {
        if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;

        const tag = el.tagName.toLowerCase();

        // Standard textarea
        if (tag === 'textarea') return true;

        // Contenteditable divs (often used by Prosemirror/Draft.js in AI chats)
        if (el.isContentEditable || el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '') {
            return true;
        }

        // Special roles used by Gemini, Claude, and others
        const role = el.getAttribute('role');
        if (role === 'textbox' || role === 'combobox' || role === 'search') {
            return true;
        }

        return false;
    }

    /**
     * Get text content from a field.
     */
    function getFieldText(field) {
        if (field.tagName.toLowerCase() === 'textarea') {
            return field.value;
        }
        // Contenteditable (Prosemirror/Draft.js)
        // .innerText is usually best to preserve line breaks in divs
        return field.innerText || field.textContent || '';
    }

    /**
     * Sanitize text before inserting into contenteditable fields.
     * Strips dangerous HTML patterns as defense-in-depth.
     * @param {string} text
     * @returns {string}
     */
    function sanitizeResponseText(text) {
        if (typeof text !== 'string') return '';
        // Strip <script> tags and event handler attributes
        return text
            .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
            .replace(/on\w+\s*=\s*["'][^"']*["']/gi, '')
            .replace(/javascript\s*:/gi, '');
    }

    /**
     * Set text content in a field, dispatching appropriate events.
     */
    function setFieldText(field, text) {
        // Sanitize text before insertion (defense-in-depth)
        const safeText = sanitizeResponseText(text);

        if (field.tagName.toLowerCase() === 'textarea') {
            // Use native setter to bypass React/framework wrappers
            const nativeSetter = Object.getOwnPropertyDescriptor(
                HTMLTextAreaElement.prototype, 'value'
            )?.set;

            if (nativeSetter) {
                nativeSetter.call(field, safeText);
            } else {
                field.value = safeText;
            }

            field.dispatchEvent(new Event('input', { bubbles: true }));
            field.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
            // Complex Contenteditable (Gemini, Claude, ChatGPT)
            field.focus();

            // For Prosemirror (Claude/Gemini) we must select all and use execCommand or insertText
            // so the internal state manager registers the change. Just setting innerText breaks the editor.
            const selection = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(field);
            selection.removeAllRanges();
            selection.addRange(range);

            // Using insertText triggers the input events properly in modern browsers
            const success = document.execCommand('insertText', false, safeText);

            if (!success) {
                // Fallback if execCommand fails
                field.innerText = safeText;
            }

            // Dispatch standard events just in case so React knows text changed
            field.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }

    /* ──────────────────── Sparkle Button ──────────────────── */

    /**
     * Remove the existing sparkle button from the DOM.
     */
    function removeSparkle() {
        if (sparkleWrapper) {
            if (sparkleWrapper._cleanup) sparkleWrapper._cleanup();
            sparkleWrapper.remove();
            sparkleWrapper = null;
        }
    }

    /**
     * Position the sparkle wrapper relative to a field.
     */
    function positionSparkle(field) {
        if (!sparkleWrapper) return;

        const rect = field.getBoundingClientRect();
        const scrollX = window.scrollX || window.pageXOffset;
        const scrollY = window.scrollY || window.pageYOffset;

        sparkleWrapper.style.top = `${rect.bottom + scrollY - 44}px`;
        sparkleWrapper.style.left = `${rect.right + scrollX - 44}px`;
    }

    /**
     * Create and inject the sparkle button for a given field.
     */
    function injectSparkle(field) {
        // Don't duplicate
        if (sparkleWrapper && activeField === field) {
            positionSparkle(field);
            return;
        }

        removeSparkle();
        activeField = field;

        // Minimum size guard (relaxed height constraint for single-line editable divs)
        const rect = field.getBoundingClientRect();
        if (rect.width < 50 || rect.height < 15) return;

        // Create wrapper element
        sparkleWrapper = document.createElement('div');
        sparkleWrapper.id = BUTTON_ID;
        sparkleWrapper.style.position = 'absolute';
        sparkleWrapper.style.zIndex = '2147483647';

        // Attach shadow DOM
        const shadow = sparkleWrapper.attachShadow({ mode: 'closed' });

        // Inject styles
        const styleEl = document.createElement('style');
        styleEl.textContent = SHADOW_STYLES;
        shadow.appendChild(styleEl);

        // Create button
        const btn = document.createElement('button');
        btn.className = 'rtf-sparkle-btn';
        btn.setAttribute('aria-label', 'Structure prompt with RTF');
        btn.textContent = '✨';
        shadow.appendChild(btn);

        // Create tooltip
        const tooltip = document.createElement('div');
        tooltip.className = 'rtf-tooltip';
        tooltip.textContent = 'Structure with RTF';
        shadow.appendChild(tooltip);

        // Click handler
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            handleSparkleClick(btn, tooltip, field);
        });

        // Append to body and position
        document.body.appendChild(sparkleWrapper);
        positionSparkle(field);

        // Reposition on scroll / resize
        const reposition = () => positionSparkle(field);
        window.addEventListener('scroll', reposition, { passive: true });
        window.addEventListener('resize', reposition, { passive: true });

        // Store cleanup refs
        sparkleWrapper._cleanup = () => {
            window.removeEventListener('scroll', reposition);
            window.removeEventListener('resize', reposition);
        };
    }

    /**
     * Handle the Sparkle button click — extract text, call API, replace.
     */
    async function handleSparkleClick(btn, tooltip, field) {
        // Client-side rate limiting
        const now = Date.now();
        if (now - lastClickTime < RATE_LIMIT_MS) {
            showTooltipMessage(tooltip, '⏳ Please wait a moment…', 'error', btn);
            return;
        }
        lastClickTime = now;

        const text = getFieldText(field).trim();

        if (!text) {
            showTooltipMessage(tooltip, '⚠️ Type something first!', 'error', btn);
            return;
        }

        // Input size validation
        if (text.length > MAX_INPUT_CHARS) {
            showTooltipMessage(
                tooltip,
                `⚠️ Text too long (${text.length.toLocaleString()} chars). Max ${MAX_INPUT_CHARS.toLocaleString()}.`,
                'error',
                btn
            );
            return;
        }

        // Loading state
        btn.classList.add('loading');
        btn.textContent = '⟳';
        showTooltipMessage(tooltip, 'Structuring your prompt…', null, btn);

        try {
            const response = await chrome.runtime.sendMessage({
                type: 'REWRITE_RTF',
                text,
            });

            // Validate response shape
            if (
                response &&
                response.success === true &&
                typeof response.rewritten === 'string' &&
                response.rewritten.trim().length > 0
            ) {
                setFieldText(field, response.rewritten);
                btn.classList.remove('loading');
                btn.classList.add('success');
                btn.textContent = '✓';
                showTooltipMessage(tooltip, 'Prompt structured! ✨', 'success', btn);

                setTimeout(() => {
                    btn.classList.remove('success');
                    btn.textContent = '✨';
                    hideTooltip(tooltip);
                }, 2500);
            } else {
                // Use the error message from the service worker (already sanitized there)
                const errorMsg = (response && response.error)
                    ? response.error
                    : 'Something went wrong. Please try again.';
                throw new Error(errorMsg);
            }
        } catch (err) {
            btn.classList.remove('loading');
            btn.classList.add('error');
            btn.textContent = '✕';

            // Show safe error message — the service worker already sanitizes errors
            const displayMessage = err.message || 'Something went wrong. Please try again.';
            showTooltipMessage(tooltip, displayMessage, 'error', btn);

            setTimeout(() => {
                btn.classList.remove('error');
                btn.textContent = '✨';
                hideTooltip(tooltip);
            }, 4000);
        }
    }

    /**
     * Show a tooltip message.
     */
    function showTooltipMessage(tooltip, message, _type, _btn) {
        tooltip.textContent = message;
        tooltip.classList.add('visible');
    }

    /**
     * Hide tooltip.
     */
    function hideTooltip(tooltip) {
        tooltip.classList.remove('visible');
    }

    /* ──────────────────── Event Listeners ──────────────────── */

    /**
     * Handle focusin events — detect text fields and inject sparkle.
     */
    function handleFocusIn(e) {
        clearTimeout(debounceTimer);
        clearTimeout(blurTimer);

        debounceTimer = setTimeout(() => {
            const target = e.target;

            // Walk up to find the nearest text field (some sites nest things)
            let field = target;
            let depth = 0;
            while (field && !isTextField(field) && depth < 5) {
                field = field.parentElement;
                depth++;
            }

            if (field && isTextField(field)) {
                injectSparkle(field);
            }
        }, FOCUS_DEBOUNCE_MS);
    }

    /**
     * Handle focusout events — remove sparkle with delay.
     */
    function handleFocusOut(_e) {
        clearTimeout(blurTimer);

        blurTimer = setTimeout(() => {
            // Only remove if the new active element is NOT our sparkle button
            const active = document.activeElement;
            if (sparkleWrapper && sparkleWrapper.contains(active)) return;

            removeSparkle();
            activeField = null;
        }, BLUR_DELAY_MS);
    }

    // Attach primary event listeners
    document.addEventListener('focusin', handleFocusIn, true);
    document.addEventListener('focusout', handleFocusOut, true);

    /* ──────────────────── MutationObserver ──────────────────── */

    /**
     * Observe DOM mutations for dynamically added text fields (SPA support).
     */
    const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue;

                // Check if the added node itself is a text field
                if (isTextField(node) && document.activeElement === node) {
                    injectSparkle(node);
                }

                // Check children
                const fields = node.querySelectorAll?.('textarea, [contenteditable="true"], [role="textbox"]');
                if (fields) {
                    fields.forEach((field) => {
                        if (document.activeElement === field) {
                            injectSparkle(field);
                        }
                    });
                }
            }
        }
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true,
    });

    /* ──────────────────── Cleanup on unload ──────────────────── */

    window.addEventListener('beforeunload', () => {
        observer.disconnect();
        removeSparkle();
    });
})();
