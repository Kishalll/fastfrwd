import './temp-data.js';
import test, { before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import chatRoutes from '../routes/chat.js';

const realFetch = globalThis.fetch;
let server;
let base;
let nvidia; // fake NVIDIA chat reply, set per test
let sentMessages; // what the server sent to the model

const sse = (...tokens) =>
  tokens.map((t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`).join('')
  + 'data: [DONE]\n\n';

const streamOf = (...pieces) => new Response(new ReadableStream({
  start(controller) {
    for (const piece of pieces) controller.enqueue(new TextEncoder().encode(piece));
    controller.close();
  },
}));

before(async () => {
  mock.method(console, 'log', () => {}); // hide the timing lines
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('nvidia.com')) return realFetch(url, options);
    sentMessages = JSON.parse(options.body).messages;
    return nvidia();
  };
  const app = express();
  app.use(express.json());
  app.use('/chat', chatRoutes);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/chat`;
});

after(() => {
  globalThis.fetch = realFetch;
  server.close();
});

beforeEach(() => { nvidia = () => streamOf(sse('ok')); });

async function ask(sessionId, message, extra = {}) {
  const res = await realFetch(`${base}/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, message, apiKey: 'test', ...extra }),
  });
  const body = await res.text();
  return [...body.matchAll(/event: token\ndata: (.*)/g)].map((m) => JSON.parse(m[1]).token).join('');
}

test('no words are lost when a line is cut between network chunks', async () => {
  const full = sse('A ', 'pointer ', 'stores ', 'an ', 'address');
  for (let cut = 1; cut < full.length; cut++) {
    nvidia = () => streamOf(full.slice(0, cut), full.slice(cut));
    assert.equal(await ask(`cut-${cut}`, 'hi'), 'A pointer stores an address', `cut at ${cut}`);
  }
});

const chatHistory = () => sentMessages
  .filter((m) => m.role !== 'system')
  .map((m) => `${m.role}: ${m.content}`);

test('a finished question and reply are remembered', async () => {
  nvidia = () => streamOf(sse('first reply'));
  await ask('memory', 'first');
  await ask('memory', 'second');
  assert.deepEqual(chatHistory(), ['user: first', 'assistant: first reply', 'user: second']);
});

test('a question is forgotten when the API rejects it', async () => {
  nvidia = () => new Response('boom', { status: 500 });
  await ask('rejected', 'lost question');
  nvidia = () => streamOf(sse('ok'));
  await ask('rejected', 'new question');
  assert.deepEqual(chatHistory(), ['user: new question']);
});

test('a question is forgotten when the reply breaks halfway', async () => {
  nvidia = () => {
    let sent = false;
    return new Response(new ReadableStream({
      pull(controller) {
        if (sent) return controller.error(new Error('connection dropped'));
        sent = true;
        controller.enqueue(new TextEncoder().encode(sse('half').replace('data: [DONE]\n\n', '')));
      },
    }));
  };
  assert.equal(await ask('broken', 'lost question'), 'half');
  nvidia = () => streamOf(sse('ok'));
  await ask('broken', 'new question');
  assert.deepEqual(chatHistory(), ['user: new question']);
});

test('the chat can be loaded again after a refresh', async () => {
  nvidia = () => streamOf(sse('a reply'));
  await ask('refresh', 'a question');
  const { messages } = await (await realFetch(`${base}/history?sessionId=refresh`)).json();
  assert.deepEqual(messages.map(({ role, content, sources }) => ({ role, content, sources })), [
    { role: 'user', content: 'a question', sources: undefined },
    { role: 'assistant', content: 'a reply', sources: [] },
  ]);
  const other = await (await realFetch(`${base}/history?sessionId=someone-else`)).json();
  assert.deepEqual(other.messages, []);
});

test('a finished reply reports how long each step took', async () => {
  const res = await realFetch(`${base}/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 'timed', message: 'hi', apiKey: 'test' }),
  });
  const { timings } = JSON.parse((await res.text()).match(/event: done\ndata: (.*)/)[1]);
  assert.equal(typeof timings.firstWord, 'number');
  assert.ok(timings.total >= timings.firstWord);
});

test('asking about a source that is gone gives a clear error', async () => {
  const res = await realFetch(`${base}/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: 'gone', message: 'hi', apiKey: 'test', sourceId: 'video_gone' }),
  });
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /no longer loaded/);
});

const systemText = () => sentMessages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
const history = async (id) => (await realFetch(`${base}/history?sessionId=${id}`)).json();

test('a mode changes the answer style, and only for its own chat', async () => {
  await ask('plain', 'hi');
  const normal = systemText();
  assert.doesNotMatch(normal, /ANSWER STYLE/);

  await ask('coding', 'hi', { mode: 'code' });
  assert.ok(systemText().startsWith(normal), 'the normal rules stay');
  assert.match(systemText(), /ANSWER STYLE[^]*Teach through code/);

  await ask('plain', 'hi again');
  assert.equal(systemText(), normal);
});

test('a chat remembers its last mode', async () => {
  await ask('modes', 'one', { mode: 'maths' });
  assert.equal((await history('modes')).mode, 'maths');
  await ask('modes', 'two', { mode: 'theory' });
  assert.equal((await history('modes')).mode, 'theory');
  await ask('modes', 'three', { mode: '' });
  assert.equal((await history('modes')).mode, '');
});

test('an unknown mode is refused', async () => {
  for (const mode of ['poetry', 'constructor']) {
    const res = await realFetch(`${base}/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'odd', message: 'hi', apiKey: 'test', mode }),
    });
    assert.equal(res.status, 400);
  }
});
