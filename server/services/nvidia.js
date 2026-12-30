/**
 * NVIDIA NIM API Client
 * OpenAI-compatible REST API for LLM chat + embeddings
 */

const BASE_URL = 'https://integrate.api.nvidia.com/v1';
export const EMBEDDING_MODEL = 'nvidia/nv-embedqa-e5-v5';
const CHAT_MODEL = 'meta/llama-3.3-70b-instruct';
const RETRY_DELAYS_MS = [2000, 10000, 30000];

/**
 * POST to NVIDIA. Retries rate limits and server errors after each delay given.
 * Failed calls throw an error that carries the HTTP status.
 */
async function request(path, label, body, apiKey, retryDelays = []) {
  const response = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (response.ok) return response;

  const [delay, ...laterDelays] = retryDelays;
  if (delay && (response.status === 429 || response.status >= 500)) {
    await new Promise(r => setTimeout(r, delay));
    return request(path, label, body, apiKey, laterDelays);
  }

  const err = new Error(`NVIDIA ${label} API error (${response.status}): ${await response.text()}`);
  err.status = response.status;
  throw err;
}

export function isKeyRejected(err) {
  return err.status === 401 || err.status === 403;
}

/**
 * Generate embeddings for an array of texts
 * Batches in groups of 50 to stay within limits
 * Indexing waits out rate limits, a live question fails fast
 */
export async function generateEmbeddings(texts, apiKey, inputType = 'passage') {
  const allEmbeddings = [];
  const batchSize = 50;
  const retryDelays = inputType === 'passage' ? RETRY_DELAYS_MS : [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);

    const response = await request('/embeddings', 'Embedding', {
      model: EMBEDDING_MODEL,
      input: batch,
      input_type: inputType,
      encoding_format: 'float',
      truncate: 'END',
    }, apiKey, retryDelays);

    const data = await response.json();
    const embeddings = data.data.map(d => d.embedding);
    allEmbeddings.push(...embeddings);

    // Small delay between batches to respect rate limits
    if (i + batchSize < texts.length) {
      await new Promise(r => setTimeout(r, 200));
    }
  }

  return allEmbeddings;
}

/**
 * Generate embedding for a single query text
 */
export async function embedQuery(text, apiKey) {
  const results = await generateEmbeddings([text], apiKey, 'query');
  return results[0];
}

/**
 * Chat completion with streaming via SSE
 * Returns a ReadableStream of tokens
 */
export async function chatStream(messages, apiKey) {
  const response = await request('/chat/completions', 'Chat', {
    model: CHAT_MODEL,
    messages,
    stream: true,
    max_tokens: 4096,
    temperature: 0.3,
    top_p: 0.9,
  }, apiKey);

  return response.body;
}

/**
 * Non-streaming chat completion (for summaries, etc.)
 */
export async function chatComplete(messages, apiKey) {
  const response = await request('/chat/completions', 'Chat', {
    model: CHAT_MODEL,
    messages,
    stream: false,
    max_tokens: 2048,
    temperature: 0.3,
  }, apiKey);

  const data = await response.json();
  return data.choices[0].message.content;
}
