/**
 * RTF Prompt Structurer — Background Service Worker
 *
 * Handles secure LLM API calls using the Gemini API.
 * Keeps the API key out of the content script context.
 */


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

/**
 * Retrieve the API key and model from chrome.storage.sync.
 * @returns {Promise<{apiKey: string, model: string}>} The stored settings.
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

        resolve({
          apiKey: result.geminiApiKey,
          model: modelToUse
        });
      }
    });
  });
}

/**
 * Call the Gemini API to rewrite text using the RTF framework.
 * @param {string} text - The user's original text.
 * @param {string} apiKey - The Gemini API key.
 * @param {string} model - The Gemini model to use.
 * @returns {Promise<string>} The rewritten prompt.
 */
async function rewriteWithRTF(text, apiKey, model) {
  const GEMINI_API_URL = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const requestBody = {
    system_instruction: {
      parts: [{ text: SYSTEM_INSTRUCTION }]
    },
    contents: [
      {
        role: 'user',
        parts: [{ text }]
      }
    ],
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: 1024
    }
  };

  const response = await fetch(`${GEMINI_API_URL}?key=${apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(requestBody)
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    const message = errorData?.error?.message || `API request failed with status ${response.status}`;
    throw new Error(message);
  }

  const data = await response.json();
  const candidate = data?.candidates?.[0];

  if (!candidate || !candidate.content?.parts?.[0]?.text) {
    throw new Error('No valid response received from the API.');
  }

  return candidate.content.parts[0].text.trim();
}

/**
 * Message listener — receives requests from the content script.
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type !== 'REWRITE_RTF') return false;

  const { text } = message;

  if (!text || text.trim().length === 0) {
    sendResponse({ success: false, error: 'No text provided to rewrite.' });
    return false;
  }

  // Handle the async flow
  (async () => {
    try {
      const { apiKey, model } = await getSettings();
      const rewritten = await rewriteWithRTF(text, apiKey, model);
      sendResponse({ success: true, rewritten });
    } catch (err) {
      let userMessage;

      if (err.message === 'API_KEY_MISSING') {
        userMessage = 'Please set your Gemini API key in the extension options (right-click the extension icon → Options).';
      } else {
        userMessage = `Error: ${err.message}`;
      }

      sendResponse({ success: false, error: userMessage });
    }
  })();

  // Return true to keep the message channel open for the async response
  return true;
});
