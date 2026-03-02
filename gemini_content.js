/**
 * RTF Prompt Structurer - Automates the Gemini Web UI
 */

(function () {
    const SYSTEM_PROMPT = `You are an expert prompt engineer and editor. Analyze the user's input below.\n` +
        `If the input is a complex task or request (e.g., drafting an email, writing code, brainstorming), optimize it into a highly effective prompt using the RTF (Role, Task, Format) framework.\n` +
        `If the input is a simple question (e.g., "what is the time?", "how do I center a div?") or a short conversational statement, DO NOT use the RTF framework. Instead, simply correct the spelling and grammar, and improve its clarity while keeping it extremely concise.\n` +
        `IMPORTANT: Output ONLY the final optimized text. Do not include any explanations, pleasantries, or wrapper text.\n\nInput:`;

    function findInputBox() {
        return document.querySelector('rich-textarea > div[contenteditable="true"]') ||
            document.querySelector('div[contenteditable="true"][role="textbox"]') ||
            document.querySelector('textarea');
    }

    function findSubmitButton() {
        return document.querySelector('button[aria-label*="Send message"]') ||
            document.querySelector('button[aria-label*="Submit"]');
    }

    function waitForResponse() {
        return new Promise((resolve, reject) => {
            let intervalId;
            let lastTextContext = "";
            let stableCount = 0;
            let timeoutId;

            const checkState = () => {
                // Attempt to find the Gemini response blocks
                const responseBlocks = document.querySelectorAll('model-response, message-content, [data-test-id="model-response-text"]');
                if (responseBlocks.length === 0) return;

                const lastBlock = responseBlocks[responseBlocks.length - 1];
                const currentText = lastBlock.innerText;

                // Wait until text is stable (generation finished)
                if (currentText && currentText === lastTextContext) {
                    stableCount++;
                } else {
                    stableCount = 0;
                }

                lastTextContext = currentText;

                // If text is stable for ~2-3 seconds, or the button row appears
                const hasCopyButton = lastBlock.parentElement && lastBlock.parentElement.querySelector('button[aria-label*="Copy"]');

                if (stableCount >= 3 || hasCopyButton) {
                    clearInterval(intervalId);
                    clearTimeout(timeoutId);
                    resolve(lastTextContext);
                }
            };

            intervalId = setInterval(checkState, 250);

            // Timeout after 30 seconds
            timeoutId = setTimeout(() => {
                clearInterval(intervalId);
                reject(new Error("Timeout waiting for Gemini response."));
            }, 20000);
        });
    }

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.type === 'STRUCTURE_PROMPT') {
            const { text } = message;

            const inputBox = findInputBox();
            if (!inputBox) {
                sendResponse({ success: false, error: "Could not find Gemini chat input. Please ensure you are logged into gemini.google.com." });
                return;
            }

            const fullPrompt = `${SYSTEM_PROMPT}\n\n${text}`;

            // Insert text
            if (inputBox.tagName.toLowerCase() === 'textarea') {
                // React overrides
                const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
                if (nativeSetter) {
                    nativeSetter.call(inputBox, fullPrompt);
                } else {
                    inputBox.value = fullPrompt;
                }
                inputBox.dispatchEvent(new Event('input', { bubbles: true }));
            } else {
                inputBox.focus();
                // Select all and replace
                document.execCommand('selectAll', false, null);
                document.execCommand('insertText', false, fullPrompt);
            }

            // Small delay to let React state update before clicking submit
            setTimeout(() => {
                const submitButton = findSubmitButton();
                if (submitButton && !submitButton.disabled) {
                    submitButton.click();
                } else {
                    // Fallback to sending Enter key event
                    inputBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                }

                // Wait for the response
                waitForResponse()
                    .then(result => {
                        // Clean up markdown block if Gemini wraps it
                        let cleanResult = result.replace(/^```[a-z]*\s*/im, '').replace(/```\s*$/, '').trim();
                        sendResponse({ success: true, rewritten: cleanResult });
                    })
                    .catch(err => {
                        sendResponse({ success: false, error: err.message });
                    });
            }, 100);

            return true; // Keep message channel open for async response
        }
    });
})();
