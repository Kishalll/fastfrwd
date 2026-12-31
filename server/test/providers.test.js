import './temp-data.js';
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { providers, chatStream, chatComplete, fetchModels, isPaid, parseProvider, testKey } from '../services/providers.js';

const realFetch = globalThis.fetch;
let calls;
let respond;
beforeEach(() => {
  calls = [];
  respond = () => new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
  globalThis.fetch = async (url, { body, headers } = {}) => {
    calls.push({ url: String(url), body: body && JSON.parse(body), auth: headers?.Authorization });
    return respond(String(url));
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

const all = async (stream) => { let text = ''; for await (const piece of stream) text += piece; return text; };
const messages = [{ role: 'system', content: 'one' }, { role: 'system', content: 'two' }, { role: 'user', content: 'hi' }];

test('every provider gets its own address, key and model', async () => {
  for (const id of Object.keys(providers).filter((name) => name !== 'other')) {
    assert.equal(await all(await chatStream(messages, { id, model: 'some/model', key: `key-${id}` })), 'ok');
    const { url, body, auth } = calls.pop();
    assert.equal(url, `${providers[id].url}/chat/completions`);
    assert.match(url, /^https:/);
    assert.equal(auth, `Bearer key-${id}`);
    assert.equal(body.model, 'some/model');
  }
});

test('others get only what all of them understand, with one system message', async () => {
  await all(await chatStream(messages, { id: 'openai', model: 'm', key: 'k' }));
  assert.deepEqual(calls[0].body, { model: 'm', messages: [{ role: 'system', content: 'one\n\ntwo' }, { role: 'user', content: 'hi' }], stream: true });
  await all(await chatStream(messages, { ...parseProvider(''), key: 'k' }));
  assert.equal(calls[1].body.messages.length, 3);
  assert.equal(calls[1].body.temperature, 0.3);
  assert.deepEqual(calls[1].body.chat_template_kwargs, { enable_thinking: false });
});

test('an address without a key, like Ollama, is asked without one', async () => {
  await all(await chatStream(messages, { id: 'other', model: 'm', key: '', url: 'http://localhost:11434/v1' }));
  assert.equal(calls[0].url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(calls[0].auth, undefined);
});

test('testing a key tells apart what is wrong', async () => {
  const cases = [
    [401, 'no', 'invalid'], [403, 'no', 'invalid'],
    [400, 'API key not valid. Please pass a valid API key.', 'invalid'], // Gemini
    [400, 'Incorrect API key provided: sk-secret-key', 'invalid'], // xAI
    [404, 'model not found', 'notFound'], [410, 'gone', 'notFound'],
    [400, 'The model `m` does not exist', 'notFound'],
    [429, 'slow down. Add 10 credits to get more', 'limit'], // OpenRouter
    [429, '{"code":"insufficient_quota"}', 'credit'], // OpenAI
    [402, 'pay', 'credit'], [400, 'Your credit balance is too low', 'credit'], // Anthropic
    [500, 'boom', 'problem'],
  ];
  for (const [status, text, outcome] of cases) {
    respond = () => new Response(text, { status });
    assert.equal((await testKey({ id: 'openai', model: 'm', key: 'sk-secret-key' })).outcome, outcome, `${status} ${text}`);
  }
  respond = () => { throw new TypeError('fetch failed'); };
  assert.equal((await testKey({ id: 'openai', model: 'm', key: 'k' })).outcome, 'unreachable');
  respond = () => new Response('data: {"error":{"code":429,"message":"busy"}}\n\n'); // after a good start
  assert.equal((await testKey({ id: 'openrouter', model: 'm', key: 'k' })).outcome, 'limit');
});

test('a good key says how long the answer took', async () => {
  const result = await testKey({ id: 'groq', model: 'm', key: 'k' });
  assert.equal(result.outcome, 'valid');
  assert.equal(typeof result.seconds, 'number');
});

test('an error names the provider and never repeats the key', async () => {
  respond = () => new Response('broken for sk-secret-key', { status: 500 });
  await assert.rejects(chatComplete(messages, { id: 'openai', model: 'm', key: 'sk-secret-key' }), (err) => {
    assert.match(err.message, /OpenAI/);
    assert.doesNotMatch(err.message, /sk-secret-key/);
    return true;
  });
});

test('the model list has only chat models, and starts with a free or cheap one', async () => {
  const list = (ids) => { respond = () => Response.json({ data: ids.map((id) => ({ id })) }); };
  list(['google/gemma-3-12b-it', 'nvidia/embed-qa-4', 'nvidia/nvclip', 'nvidia/nemotron-3-ultra-550b-a55b', 'nvidia/riva-translate-4b-instruct-v2']);
  assert.deepEqual(await fetchModels({ id: 'nvidia', key: 'k' }), ['nvidia/nemotron-3-ultra-550b-a55b', 'google/gemma-3-12b-it']);
  list(['models/gemini-3.1-pro', 'models/gemini-3.8-flash', 'models/gemini-3.10-flash', 'models/gemini-embedding-1', 'models/gemini-3.8-flash-live']);
  assert.deepEqual(await fetchModels({ id: 'gemini', key: 'k' }), ['gemini-3.10-flash', 'gemini-3.1-pro', 'gemini-3.8-flash']);
  list(['a/big', 'b/small:free', 'c/other']);
  assert.deepEqual(await fetchModels({ id: 'openrouter', key: 'k' }), ['b/small:free', 'a/big', 'c/other']);
  respond = () => Response.json([{ id: 'x/chatty', type: 'chat' }, { id: 'x/painter', type: 'image' }]); // Together
  assert.deepEqual(await fetchModels({ id: 'together', key: 'k' }), ['x/chatty']);
});

test('what can cost money is known', () => {
  assert.equal(isPaid({ id: 'openai', model: 'm' }), true);
  assert.equal(isPaid({ id: 'openrouter', model: 'a/b' }), true);
  assert.equal(isPaid({ id: 'openrouter', model: 'a/b:free' }), false);
  assert.equal(isPaid({ id: 'nvidia', model: 'm' }), false);
});

test('only known providers are used, and nothing chosen means NVIDIA', () => {
  assert.equal(parseProvider('').id, 'nvidia');
  assert.deepEqual(parseProvider('openrouter:~z-ai/glm:free'), { id: 'openrouter', model: '~z-ai/glm:free' });
  for (const engine of ['codex:gpt', 'openai:', 'openai', 'constructor:x', 'openai:a b']) assert.equal(parseProvider(engine), null, engine);
});
