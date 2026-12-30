import './temp-data.js';
import './fake-services.js';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fake, resetFake } from './fake-models.js';

const { processMessage, citedSources } = await import('../services/ragEngine.js');
const { addExchange } = await import('../services/chats.js');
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
const names = ({ passages }) => [...new Set(passages.map((p) => p.metadata.sourceName))];
const context = () => prompt.filter((m) => m.role === 'system').map((m) => m.content).join('\n');

test('only related videos are used as sources', async () => {
  assert.deepEqual(names(await processMessage('s1', 'explain pointers', { apiKey: 'key' })), ['pointers']);
  assert.match(context(), /pointers hold an address/);
  assert.doesNotMatch(context(), /loops repeat code/);
});

test('a passage with the exact term stays, even when the reranker underrates it', async () => {
  for (const [id, text] of [['plain', 'c frees memory by hand'], ['plus', 'C++ frees memory with delete']]) {
    store.addSource(id, { type: 'file', name: id }, [
      { id: `${id}_chunk_0`, text, metadata: { sourceId: id, sourceName: id, sourceType: 'file' } },
    ], [[1, 0]]);
  }
  fake.underrates = 'C++';
  assert.deepEqual(names(await processMessage('s20', 'free memory in c++?', { apiKey: 'key' })), ['plain', 'plus']);
  assert.deepEqual(names(await processMessage('s21', 'free memory in c?', { apiKey: 'key' })), ['plain']);
});

test('a broad request still gets passages to work with', async () => {
  const result = await processMessage('s2', 'quiz me', { apiKey: 'key' });
  assert.equal(names(result).length, 3);
  assert.doesNotMatch(context(), /No knowledge base has been loaded/);
});

test('search still works when the reranker fails', async () => {
  fake.rerankFails = true;
  assert.equal(names(await processMessage('s3', 'explain pointers', { apiKey: 'key' }))[0], 'pointers');
});

test('a follow-up is searched as a full question but answered as typed', async () => {
  addExchange('s4', 'what are pointers', 'They hold an address.', []);
  rewrite = reply('Give an example of pointers');
  assert.deepEqual(names(await processMessage('s4', 'give me an example', { apiKey: 'key' })), ['pointers']);
  assert.deepEqual(fake.searched, ['Give an example of pointers']);
  assert.equal(prompt.at(-1).content, 'give me an example');
});

test('a failed or empty rewrite searches the last question together with the new one', async () => {
  addExchange('s5', 'what are pointers', 'They hold an address.', []);
  for (const broken of [() => new Response('', { status: 500 }), reply(''), reply(null)]) {
    rewrite = broken;
    await processMessage('s5', 'and in loops?', { apiKey: 'key' });
  }
  const both = 'what are pointers and in loops?';
  assert.deepEqual(fake.searched, [both, both, both]);
});

test('a rewrite that is still vague gets the last question added', async () => {
  addExchange('s12', 'what are pointers', 'They hold an address.', []);
  rewrite = reply('How big is that?');
  await processMessage('s12', 'how big is that', { apiKey: 'key' });
  assert.deepEqual(fake.searched, ['what are pointers how big is that']);
});

test('a complete new question is searched on its own', async () => {
  addExchange('s13', 'what are pointers', 'They hold an address.', []);
  rewrite = reply('What is recursion?');
  await processMessage('s13', 'what is recursion', { apiKey: 'key' });
  assert.deepEqual(fake.searched, ['What is recursion?']);
});

test('the reranker reads the title, the prompt keeps the plain text', async () => {
  await processMessage('s7', 'explain pointers', { apiKey: 'key' });
  assert.ok(fake.reranked.includes('pointers\npointers hold an address'));
  assert.match(context(), /\[S1\] Video "pointers"\npointers hold an address/);
});

const passage = (sourceName, similarity) => ({ text: `${sourceName} text`, similarity, metadata: { sourceId: sourceName, sourceName, sourceType: 'video' } });

test('only cited passages become sources', () => {
  const passages = [passage('a', 0.5), passage('b', 0.6), passage('a', 0.9), passage('c', 0.7)];
  const sources = citedSources('First [S1]. Then [S3, S2], and again [S1].', passages);
  assert.deepEqual(sources.map((s) => [s.source, s.numbers, s.similarity]), [['a', [1, 3], 90], ['b', [2], 60]]);
});

test('every citation keeps its own proof: the text and the time in the video', () => {
  const passages = [
    { text: 'flow is eight', metadata: { sourceId: 'video_x', sourceName: 'Max flow', sourceType: 'video', timestamp: '2:12' }, similarity: 0.7 },
    { text: 'my notes', metadata: { sourceId: 'file_y', sourceName: 'notes.pdf', sourceType: 'file' }, similarity: 0.6 },
    { text: 'eight plus two', metadata: { sourceId: 'video_x', sourceName: 'Max flow', sourceType: 'video', timestamp: '4:36' }, similarity: 0.5 },
  ];
  const [video, file] = citedSources('A [S1]. B [S2]. C [S3].', passages);
  assert.deepEqual(video.proofs, [{ number: 1, timestamp: '2:12', text: 'flow is eight' }, { number: 3, timestamp: '4:36', text: 'eight plus two' }]);
  assert.deepEqual(file.proofs, [{ number: 2, timestamp: undefined, text: 'my notes' }]);
});

test('code and unknown numbers are not mistaken for citations', () => {
  assert.deepEqual(citedSources('mark[1] = true, order [1, 2, 3], and [S9]', [passage('a', 0.5)]), []);
});

test('old citations are not repeated to the model, their numbers no longer match', async () => {
  addExchange('s8', 'what are pointers', 'They hold an address [S2].', []);
  rewrite = reply('explain loops');
  await processMessage('s8', 'and loops?', { apiKey: 'key' });
  assert.ok(prompt.some((m) => m.content === 'They hold an address.'));
});

test('a chosen source is the only one searched', async () => {
  assert.deepEqual(names(await processMessage('s9', 'explain loops', { apiKey: 'key', sourceId: 'pointers' })), ['pointers']);
  assert.match(context(), /only wants to ask about "pointers"/);
});

test('keyword search takes over when the search model fails', async () => {
  fake.embedQueryFails = true;
  fake.rerankFails = true;
  const { passages } = await processMessage('s10', 'explain loops', { apiKey: 'key' });
  assert.deepEqual(passages.map((p) => p.metadata.sourceName), ['loops']);
  assert.equal(citedSources('Yes [S1].', passages)[0].similarity, null);
});

test('a broad request still gets passages when the search model fails', async () => {
  fake.embedQueryFails = true;
  fake.rerankFails = true;
  assert.equal((await processMessage('s11', 'quiz me', { apiKey: 'key' })).passages.length, 3);
});
