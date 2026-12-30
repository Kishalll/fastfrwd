import './temp-data.js';
import './fake-services.js';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fake, resetFake } from './fake-models.js';

const { processMessage, addExchange } = await import('../services/ragEngine.js');
const { default: store } = await import('../services/vectorStore.js');

const realFetch = globalThis.fetch;
let rewrite; // what the model answers when asked to rewrite a question
let prompt; // the final messages sent for the streamed answer

before(() => {
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    if (!body.stream) return rewrite();
    prompt = body.messages;
    return new Response('');
  };
});
after(() => { globalThis.fetch = realFetch; });

beforeEach(() => {
  resetFake();
  rewrite = () => { throw new Error('no rewrite expected'); };
  store.clear();
  const texts = { pointers: 'pointers hold an address', loops: 'loops repeat code', recursion: 'recursion calls itself' };
  for (const [id, text] of Object.entries(texts)) {
    store.addSource(id, { type: 'video', name: id }, [
      { id: `${id}_chunk_0`, text, metadata: { sourceId: id, sourceName: id, sourceType: 'video' } },
    ], [[1, 0]]);
  }
});

const reply = (content) => () => Response.json({ choices: [{ message: { content } }] });
const names = ({ sources }) => sources.map((s) => s.source);
const context = () => prompt.filter((m) => m.role === 'system').map((m) => m.content).join('\n');

test('only related videos are used as sources', async () => {
  assert.deepEqual(names(await processMessage('s1', 'explain pointers', 'key')), ['pointers']);
  assert.match(context(), /pointers hold an address/);
  assert.doesNotMatch(context(), /loops repeat code/);
});

test('a broad request still gets passages to work with', async () => {
  const result = await processMessage('s2', 'quiz me', 'key');
  assert.equal(names(result).length, 3);
  assert.doesNotMatch(context(), /No knowledge base has been loaded/);
});

test('search still works when the reranker fails', async () => {
  fake.rerankFails = true;
  assert.equal(names(await processMessage('s3', 'explain pointers', 'key'))[0], 'pointers');
});

test('a follow-up is searched as a full question but answered as typed', async () => {
  addExchange('s4', 'what are pointers', 'They hold an address.', []);
  rewrite = reply('Give an example of pointers');
  assert.deepEqual(names(await processMessage('s4', 'give me an example', 'key')), ['pointers']);
  assert.deepEqual(fake.searched, ['Give an example of pointers']);
  assert.equal(prompt.at(-1).content, 'give me an example');
});

test('a failed or empty rewrite falls back to the typed question', async () => {
  addExchange('s5', 'hi', 'hello', []);
  for (const broken of [() => new Response('', { status: 500 }), reply(''), reply(null)]) {
    rewrite = broken;
    await processMessage('s5', 'explain loops', 'key');
  }
  assert.deepEqual(fake.searched, ['explain loops', 'explain loops', 'explain loops']);
});

test('every search step is timed', async () => {
  const { timings } = await processMessage('s6', 'explain pointers', 'key');
  assert.deepEqual(Object.keys(timings), ['rewrite', 'embed', 'semantic', 'bm25', 'merge', 'rerank']);
});

test('the reranker reads the title, the prompt keeps the plain text', async () => {
  await processMessage('s7', 'explain pointers', 'key');
  assert.ok(fake.reranked.includes('pointers\npointers hold an address'));
  assert.match(context(), /"pointers"\]\npointers hold an address/);
});
