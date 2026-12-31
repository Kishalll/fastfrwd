/**
 * The AI providers that answer with the student's own key.
 * All of them understand the format of OpenAI, so one client is enough.
 */

const NVIDIA_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b';

// starts: what a key looks like. first: the model to begin with, free or cheap ones before others.
export const providers = {
  nvidia: { name: 'NVIDIA', url: 'https://integrate.api.nvidia.com/v1', keyPage: 'https://build.nvidia.com', starts: 'nvapi-...', note: 'Free', first: [/^nvidia\/nemotron-3-ultra/] },
  gemini: { name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai', keyPage: 'https://aistudio.google.com/apikey', starts: '', note: 'Free with limits. Google may use free chats to improve its products', first: [/^gemini-[\d.]+-flash$/, /flash/] },
  openrouter: { name: 'OpenRouter', url: 'https://openrouter.ai/api/v1', keyPage: 'https://openrouter.ai/settings/keys', starts: 'sk-or-...', note: 'Some models are free, 50 requests a day', first: [/nemotron-3-ultra.*:free$/, /:free$/] },
  groq: { name: 'Groq', url: 'https://api.groq.com/openai/v1', keyPage: 'https://console.groq.com/keys', starts: 'gsk_...', note: 'Small limits, too small for long summaries', first: [/gpt-oss-120b/] },
  openai: { name: 'OpenAI', url: 'https://api.openai.com/v1', keyPage: 'https://platform.openai.com/api-keys', starts: 'sk-...', note: 'Paid', isPaid: true, first: [/^gpt-[\d.]+-(mini|luna)$/, /mini|nano/] },
  anthropic: { name: 'Anthropic', url: 'https://api.anthropic.com/v1', keyPage: 'https://platform.claude.com/settings/keys', starts: 'sk-ant-...', note: 'Paid, the Claude models', isPaid: true, first: [/haiku/] },
  deepseek: { name: 'DeepSeek', url: 'https://api.deepseek.com', keyPage: 'https://platform.deepseek.com/api_keys', starts: 'sk-...', note: 'Paid', isPaid: true, first: [/flash|chat/] },
  xai: { name: 'xAI', url: 'https://api.x.ai/v1', keyPage: 'https://console.x.ai', starts: 'xai-...', note: 'Paid, the Grok models', isPaid: true, first: [/fast|mini|flash/] },
  mistral: { name: 'Mistral', url: 'https://api.mistral.ai/v1', keyPage: 'https://console.mistral.ai/api-keys', starts: '', note: 'Paid', isPaid: true, first: [/^mistral-small/, /small/] },
  together: { name: 'Together AI', url: 'https://api.together.ai/v1', keyPage: 'https://api.together.ai/settings/api-keys', starts: '', note: 'Paid, many open models', isPaid: true, first: [/gpt-oss-120b/i] },
  fireworks: { name: 'Fireworks', url: 'https://api.fireworks.ai/inference/v1', keyPage: 'https://app.fireworks.ai/settings/users/api-keys', starts: 'fw_...', note: 'Paid, many open models', isPaid: true, first: [/gpt-oss-120b/] },
  other: { name: 'Another one', note: 'An address you added yourself', isPaid: true, first: [] },
};

// The lists also have models that cannot chat
const NOT_CHAT = /embed|whisper|tts|audio|speech|voice|transcri|translat|image|dall-e|video|\bveo|sora|lyria|moderation|guard|safety|rerank|retriever|clip|detector|ocr|gliner|topic-control|starcoder|realtime|\blive\b|robotics|calibration|decision|decider|davinci|babbage/i;

const LIST_MS = 5000;
const TEST_MS = 20000;
const LIST_AGAIN_MS = 60 * 1000;

// Names of our own, so a key that is on this computer for something else is never used and billed
export const keyName = (id) => (id === 'nvidia' ? 'NVIDIA_API_KEY' : `FASTFRWD_${id.toUpperCase()}_KEY`);
export const URL_NAME = 'FASTFRWD_OTHER_URL';
export const isSecret = (name) => name === 'NVIDIA_API_KEY' || name.startsWith('FASTFRWD_');

const savedKey = (id) => (process.env[keyName(id)] || '').trim();
const urlOf = (id) => providers[id].url || process.env[URL_NAME] || '';
export const isLocalUrl = (url) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

// One on this computer, like Ollama, needs no key
export const isReady = (id) => Boolean(id === 'other' ? urlOf(id) : savedKey(id));

// Your own address is called by what it is, like localhost:11434
export const nameOf = (id, url = urlOf(id)) => (id === 'other' && url ? new URL(url).host : providers[id].name);

export function isPaid({ id, model }) {
  if (id === 'openrouter') return !model.endsWith(':free');
  if (id === 'other') return !isLocalUrl(urlOf(id));
  return Boolean(providers[id].isPaid);
}

/**
 * Split "openrouter:some/model" into the provider and the model. Null for anything unknown.
 */
export function parseProvider(engine) {
  if (!engine) return { id: 'nvidia', model: NVIDIA_MODEL };
  const [, id, model] = /^(\w+):(\S{1,200})$/.exec(engine) || [];
  return Object.hasOwn(providers, id) ? { id, model } : null;
}

function outcomeOf(status, text) {
  if (status === 429) return /insufficient_quota/.test(text) ? 'credit' : 'limit';
  if (status === 402 || /credit|insufficient.balance/i.test(text)) return 'credit';
  if (status === 401 || status === 403 || (status === 400 && /api.?key/i.test(text))) return 'invalid';
  if (status === 404 || status === 410) return 'notFound';
  if (status === 400 && /model/i.test(text) && /not (found|exist|supported|valid)|invalid model|unknown|decommission/i.test(text)) return 'notFound';
  return 'problem';
}

// What went wrong as a sentence, and as an outcome the Settings page has words for
function problem({ id, model, key, url }, outcome, details = '') {
  const name = nameOf(id, url);
  const said = key ? details.replaceAll(key, '***') : details; // some repeat the key
  return Object.assign(new Error({
    invalid: `${name} does not accept the saved key`,
    limit: `${name} is busy, or its limit is used up for now`,
    credit: `There is no credit left on your ${name} account`,
    notFound: `${name} does not have the model ${model}. Pick another one in Settings`,
    unreachable: `${name} could not be reached`,
    problem: `${name} has a problem (${said.slice(0, 300)})`,
  }[outcome]), { outcome });
}

async function request(provider, path, options) {
  const { id } = provider;
  const { key = savedKey(id), url = urlOf(id) } = provider;
  let response;
  try {
    response = await fetch(`${url}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(key && { Authorization: `Bearer ${key}` }) },
    });
  } catch {
    throw problem(provider, 'unreachable');
  }
  if (response.ok) return response;
  const text = await response.text().catch(() => '');
  throw problem({ ...provider, key }, outcomeOf(response.status, text), `${response.status} ${text}`);
}

// Some take only one system message
function joinSystem(messages) {
  const start = messages.findIndex(({ role }) => role !== 'system');
  if (start < 2) return messages;
  return [{ role: 'system', content: messages.slice(0, start).map(({ content }) => content).join('\n\n') }, ...messages.slice(start)];
}

// Settings like temperature are refused by some models of others, so only NVIDIA gets them
function chat(provider, messages, { signal, stream, ...forNvidia }) {
  const { id, model } = provider;
  const body = id !== 'nvidia' ? { model, messages: joinSystem(messages), stream } : {
    model,
    temperature: 0.3,
    ...(/nemotron/.test(model) && { chat_template_kwargs: { enable_thinking: false } }), // answer right away
    messages,
    stream,
    ...forNvidia,
  };
  return request(provider, '/chat/completions', { method: 'POST', body: JSON.stringify(body), signal });
}

/**
 * Chat completion with streaming via SSE
 * Returns the answer piece by piece
 */
export async function chatStream(messages, provider) {
  const response = await chat(provider, messages, { stream: true, max_tokens: 4096, top_p: 0.9 });
  return readTokens(response.body, provider);
}

async function* readTokens(body, provider) {
  for await (const { choices } of readEvents(body, provider)) {
    const token = choices?.[0]?.delta?.content;
    if (token) yield token;
  }
}

async function* readEvents(body, provider) {
  const decoder = new TextDecoder();
  let buffer = '';

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop(); // may be cut mid-line, finish it with the next chunk

    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      let event;
      try {
        event = JSON.parse(line.slice(5));
      } catch {
        continue; // [DONE], or something unreadable
      }
      if (event.error) throw problem(provider, outcomeOf(Number(event.error.code), String(event.error.message)), String(event.error.message));
      yield event;
    }
  }
}

/**
 * Non-streaming chat completion, for short background questions
 */
export async function chatComplete(messages, provider) {
  const response = await chat(provider, messages, { stream: false, max_tokens: 200, signal: AbortSignal.timeout(8000) });
  const data = await response.json();
  return data.choices[0].message.content;
}

/**
 * Asks something tiny and stops at the first sign of an answer
 */
export async function testKey(provider) {
  const start = performance.now();
  try {
    const { body } = await chat(provider, [{ role: 'user', content: 'hi' }], { stream: true, max_tokens: 1, signal: AbortSignal.timeout(TEST_MS) });
    for await (const event of readEvents(body, provider)) if (event) break;
    return { outcome: 'valid', seconds: Math.max(0.1, Math.round((performance.now() - start) / 100) / 10) };
  } catch (err) {
    return { outcome: err.outcome || 'unreachable' };
  }
}

/**
 * The chat models of a provider, with the one to begin with first
 */
export async function fetchModels(provider) {
  const response = await request(provider, '/models', { signal: AbortSignal.timeout(LIST_MS) });
  const list = await response.json();
  const models = (list.data || list)
    .filter(({ id, type = '' }) => !NOT_CHAT.test(`${id} ${type}`))
    .map(({ id }) => id.replace(/^models\//, ''))
    .sort((a, b) => a.localeCompare(b));
  for (const pattern of providers[provider.id].first) {
    // The newest one, so 3.10 before 3.8
    const [first] = models.filter((model) => pattern.test(model)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    if (first) return [first, ...models.filter((model) => model !== first)];
  }
  return models;
}

const lists = new Map(); // provider id -> { at, models }, models is a promise

export const forgetModels = (id) => lists.delete(id);

async function modelsOf(id) {
  let list = lists.get(id);
  if (!list) {
    list = { at: Date.now(), models: fetchModels({ id }).catch(() => null) };
    lists.set(id, list);
  }
  const models = await list.models;
  if (!models && Date.now() - list.at > LIST_AGAIN_MS) lists.delete(id);
  return models || (id === 'nvidia' ? [NVIDIA_MODEL] : []);
}

/**
 * Everything the page needs to know, never the keys themselves
 */
export function listProviders() {
  return Promise.all(Object.entries(providers).map(async ([id, { keyPage, starts, note, isPaid: paid = false }]) => ({
    id, name: nameOf(id), keyPage, starts, note, isPaid: paid, hasKey: isReady(id), models: isReady(id) ? await modelsOf(id) : [],
    ...(id === 'other' && { url: urlOf(id) }),
  })));
}
