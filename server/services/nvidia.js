/**
 * NVIDIA NIM API Client
 * OpenAI-compatible REST API for LLM chat
 */

const CHAT_URL = 'https://integrate.api.nvidia.com/v1/chat/completions';
export const CHAT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';

/**
 * Failed calls throw an error that carries the HTTP status
 */
async function request(options, apiKey, signal) {
  const response = await fetch(CHAT_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: CHAT_MODEL,
      temperature: 0.3,
      chat_template_kwargs: { enable_thinking: false }, // answer right away
      ...options,
    }),
    signal,
  });
  if (response.ok) return response;

  const err = new Error(response.status === 410
    ? `NVIDIA has retired the model ${CHAT_MODEL}. FastFrwd needs an update to use a newer one.`
    : `NVIDIA Chat API error (${response.status}): ${await response.text()}`);
  err.status = response.status;
  throw err;
}

export function isKeyRejected(err) {
  return err.status === 401 || err.status === 403;
}

/**
 * Throws if NVIDIA does not accept the key, or cannot be reached
 */
export async function checkKey(apiKey) {
  await request({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 }, apiKey, AbortSignal.timeout(10000));
}

/**
 * Chat completion with streaming via SSE
 * Returns the answer piece by piece
 */
export async function chatStream(messages, apiKey) {
  const response = await request({ messages, stream: true, max_tokens: 4096, top_p: 0.9 }, apiKey);
  return readTokens(response.body);
}

async function* readTokens(body) {
  const decoder = new TextDecoder();
  let buffer = '';

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop(); // may be cut mid-line, finish it with the next chunk

    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6).trim();
      if (data === '[DONE]') continue;
      try {
        const token = JSON.parse(data).choices?.[0]?.delta?.content;
        if (token) yield token;
      } catch {
        // Skip unparseable chunks
      }
    }
  }
}

/**
 * Non-streaming chat completion, for short background questions
 */
export async function chatComplete(messages, apiKey) {
  const response = await request({ messages, stream: false, max_tokens: 200 }, apiKey, AbortSignal.timeout(8000));
  const data = await response.json();
  return data.choices[0].message.content;
}
