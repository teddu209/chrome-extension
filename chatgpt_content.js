/**
 * RTF Prompt Structurer - Automates the ChatGPT Web UI (Fallback)
 */

(function () {
    const SYSTEM_PROMPT = `You are an expert prompt engineer and editor. Analyze the user's input below.\n` +
        `If the input is a complex task or request (e.g., drafting an email, writing code, brainstorming), optimize it into a highly effective prompt using the RTF (Role, Task, Format) framework.\n` +
        `If the input is a simple question (e.g., "what is the time?", "how do I center a div?") or a short conversational statement, DO NOT use the RTF framework. Instead, simply correct the spelling and grammar, and improve its clarity while keeping it extremely concise.\n` +
        `IMPORTANT: Output ONLY the final optimized text. Do not include any explanations, pleasantries, or wrapper text.\n\nInput:`;

    function findInputBox() {
        return document.querySelector('#prompt-textarea') ||
            document.querySelector('div[contenteditable="true"][data-id="root"]');
    }

    function findSubmitButton() {
        return document.querySelector('button[data-testid="send-button"]');
    }

    function waitForResponse() {
        return new Promise((resolve, reject) => {
            let intervalId;
            let lastTextContext = "";
            let stableCount = 0;
            let timeoutId;

            const checkState = () => {
                // Find all AI response blocks. ChatGPT uses 'div[data-message-author-role="assistant"]'
                const responseBlocks = document.querySelectorAll('div[data-message-author-role="assistant"]');
                if (responseBlocks.length === 0) return;

                const lastBlock = responseBlocks[responseBlocks.length - 1];
                let currentText = lastBlock.innerText;

                // ChatGPT sometimes appends a "Wait" or action row text, try to just get the prose content
                const contentDiv = lastBlock.querySelector('.markdown');
                if (contentDiv) {
                    currentText = contentDiv.innerText;
                }

                if (currentText && currentText === lastTextContext) {
                    stableCount++;
                } else {
                    stableCount = 0;
                }

                lastTextContext = currentText;

                // Check for the "Copy" button which usually appears when generation is completely done
                const hasCopyButton = lastBlock.querySelector('button[aria-label="Copy"]');
                // Or if the stop generating button is gone (usually 'button[aria-label="Stop generating"]')
                const hasStopButton = document.querySelector('button[aria-label="Stop generating"]');

                if ((stableCount >= 3 && !hasStopButton) || hasCopyButton) {
                    clearInterval(intervalId);
                    clearTimeout(timeoutId);
                    resolve(lastTextContext);
                }
            };

            intervalId = setInterval(checkState, 250);

            // Timeout after 45 seconds (ChatGPT can be slower when free)
            timeoutId = setTimeout(() => {
                clearInterval(intervalId);
                reject(new Error("Timeout waiting for ChatGPT response."));
            }, 30000);
        });
    }

    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.type === 'STRUCTURE_PROMPT') {
            const { text } = message;

            const inputBox = findInputBox();
            if (!inputBox) {
                sendResponse({ success: false, error: "Could not find ChatGPT input. Ensure you are on chatgpt.com." });
                return;
            }

            const fullPrompt = `${SYSTEM_PROMPT}\n\n${text}`;

            // Insert text
            inputBox.focus();
            // Select all and replace
            const selection = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(inputBox);
            selection.removeAllRanges();
            selection.addRange(range);

            document.execCommand('insertText', false, fullPrompt);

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
                        // Clean up markdown block if ChatGPT wraps it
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
