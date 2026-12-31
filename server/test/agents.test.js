import './temp-data.js';
import './fake-services.js';
import test, { before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import fs from 'node:fs';
import express from 'express';

const { default: sessionRoutes } = await import('../routes/sessions.js');
const { default: mcpRoutes } = await import('../routes/mcp.js');
const { agents, parseEngine, runningAgents, stopAgents } = await import('../services/agents.js');
const { default: store } = await import('../services/vectorStore.js');
const { createSession, addSourceTo } = await import('../services/sessions.js');

const realFetch = globalThis.fetch;
let server;
let base;
let chat; // the chat routes of a session with both sources

before(async () => {
  mock.method(console, 'log', () => {}); // hide the timing lines
  agents.opencode.command = process.execPath;
  agents.opencode.args = [fileURLToPath(new URL('./fake-agent.js', import.meta.url))];
  agents.opencode.silenceMs = 700;
  agents.codex.command = process.execPath;
  agents.codex.args = [fileURLToPath(new URL('./fake-codex.js', import.meta.url))];
  agents.codex.silenceMs = 700;
  agents.antigravity.command = process.execPath;
  agents.antigravity.args = agents.opencode.args;
  agents.antigravity.silenceMs = 700;
  agents.claude.command = process.execPath;
  agents.claude.args = [fileURLToPath(new URL('./fake-claude.js', import.meta.url)), ...agents.claude.args];
  agents.claude.silenceMs = 700;
  process.env.NVIDIA_API_KEY = 'secret';
  process.env.FASTFRWD_OPENAI_KEY = 'secret';
  globalThis.fetch = (url, options) => {
    assert.ok(!String(url).includes('nvidia.com'), 'NVIDIA must not be called');
    return realFetch(url, options);
  };
  const session = createSession('Test');
  for (const [id, text] of Object.entries({ pointers: 'pointers hold an address', loops: 'loops repeat code' })) {
    store.addSource(id, { type: 'video', name: id }, [
      { id: `${id}_chunk_0`, text, metadata: { sourceId: id, sourceName: id, sourceType: 'video', videoId: id, timestamp: '1:02' } },
    ], [[1, 0]]);
    addSourceTo(session, id);
  }
  const app = express();
  app.use(express.json());
  app.use('/sessions', sessionRoutes);
  app.use('/mcp', mcpRoutes);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  chat = `${base}/sessions/${session.id}/chat`;
  process.env.PORT = server.address().port; // where the agent finds the library
});
after(() => { stopAgents(); globalThis.fetch = realFetch; server.closeAllConnections(); server.close(); });

async function ask(message, extra = {}) {
  const res = await realFetch(`${chat}/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chatId: message, message, engine: 'opencode:opencode/some-free', ...extra }),
  });
  const events = [...(await res.text()).matchAll(/event: (.*)\ndata: (.*)/g)].map(([, type, data]) => [type, JSON.parse(data)]);
  const last = (type) => events.findLast(([t]) => t === type)?.[1];
  return {
    answer: events.filter(([t]) => t === 'token').map(([, d]) => d.token).join(''),
    sources: last('sources')?.map((s) => s.source),
    error: last('error')?.message,
  };
}

test('an AI tool answers in the chat, without an NVIDIA key', async () => {
  assert.deepEqual(await ask('explain pointers'), { answer: 'Hello from opencode/some-free [S1]', sources: ['pointers'], error: undefined });
});

test('the tool can search again, and what it finds gets a badge', async () => {
  const { answer, sources } = await ask('dig into pointers');
  assert.equal(answer, 'Found [S2]');
  assert.deepEqual(sources, ['loops']);
});

test('a second search stays inside the chosen source', async () => {
  const { answer, sources } = await ask('dig into this', { sourceId: 'pointers' });
  assert.equal(answer, 'Found [S1]');
  assert.deepEqual(sources, ['pointers']);
});

test('a second search stays inside the session', async () => {
  const alone = createSession('Only pointers');
  addSourceTo(alone, 'pointers');
  const res = await realFetch(`${base}/sessions/${alone.id}/chat/message`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chatId: 'alone', message: 'dig into pointers', engine: 'opencode:opencode/some-free' }),
  });
  const body = await res.text();
  assert.match(body, /Found \[S1\]/); // the loops video would have been S2
  assert.doesNotMatch(body, /"source":"loops"/);
});

test('the tool is refused anything else, and still finishes its answer', async () => {
  assert.equal((await ask('forbidden thing')).answer, 'permission no, then the answer');
});

test('limits, crashes and silence give an error, and the next question works', async () => {
  assert.match((await ask('hit the limit')).error, /OpenCode: Free usage limit reached/);
  assert.match((await ask('please crash')).error, /OpenCode stopped/);
  assert.match((await ask('please hang')).error, /OpenCode did not answer/);
  assert.equal((await ask('pointers again')).answer, 'Hello from opencode/some-free [S1]');
  await new Promise((resolve) => { setTimeout(resolve, 200); }); // the old processes have exited by now
  assert.equal((await ask('pointers once more')).answer, 'Hello from opencode/some-free [S1]');
});

test('only free models from OpenCode itself are allowed', () => {
  assert.deepEqual(parseEngine('opencode:opencode/flint-v1.1-free'), { id: 'opencode', model: 'opencode/flint-v1.1-free' });
  for (const model of ['opencode/big-pickle', 'opencode-go/iceman-contributor-free', 'deepseek/deepseek-flash']) {
    assert.equal(parseEngine(`opencode:${model}`), null, model);
  }
});

test('an unknown engine is refused', async () => {
  const res = await realFetch(`${chat}/message`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chatId: 'x', message: 'hi', engine: 'rm -rf:x' }),
  });
  assert.equal(res.status, 400);
});

test('the library is only open while a question is being answered', async () => {
  const res = await realFetch(`${base}/mcp/guess`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(res.status, 404);
});

const askCodex = (message) => ask(message, { engine: 'codex:gpt-test' });

test('Codex answers in the chat', async () => {
  assert.deepEqual(await askCodex('explain pointers'), { answer: 'Hello from gpt-test [S1]', sources: ['pointers'], error: undefined });
});

test('Codex can search again, and only its final message is shown', async () => {
  const { answer, sources } = await askCodex('dig into pointers');
  assert.equal(answer, 'Found [S2]');
  assert.deepEqual(sources, ['loops']);
});

test('Codex problems give an error and leave nothing running', async () => {
  assert.match((await askCodex('hit the limit')).error, /Codex: You've hit your usage limit/);
  assert.match((await askCodex('please hang')).error, /Codex did not answer/);
  agents.codex.command = 'no-such-program';
  assert.match((await askCodex('hello')).error, /Codex could not be started/);
  agents.codex.command = process.execPath;
  assert.equal(runningAgents.size, 1); // only OpenCode, which stays ready
});

test('no key is handed to other tools', async () => {
  assert.equal((await askCodex('tell me the key')).answer, 'key hidden');
});

const askAntigravity = (message) => ask(message, { engine: 'antigravity:gemini-test-low' });

test('Antigravity answers with its own home folder and only the search tool', async () => {
  assert.equal((await askAntigravity('explain pointers')).answer, 'Hello from gemini-test-low [S1]');
  const { answer: home } = await askAntigravity('where is home');
  assert.notEqual(home, process.env.HOME);
  const agentFile = fs.readFileSync(join(home, '.gemini', 'config', 'agents', 'tutor.md'), 'utf8');
  assert.match(agentFile, /^excludeDefaultComponents: true$/m);
});

test('Antigravity may search the library, and nothing else', async () => {
  assert.equal((await askAntigravity('approve the search')).answer, 'permission yes');
  assert.equal((await askAntigravity('approve the other server')).answer, 'permission no');
  const { answer, error } = await askAntigravity('sneaky pointers');
  assert.equal(answer, '');
  assert.match(error, /Antigravity tried to use read_file/);
  assert.equal((await askAntigravity('explain pointers')).answer, 'Hello from gemini-test-low [S1]'); // starts again
});

test('Antigravity warnings stay out of the answer', async () => {
  assert.equal((await askAntigravity('warning about pointers')).answer, 'Hello from gemini-test-low [S1]');
  assert.match((await askAntigravity('broken pointers')).error, /Antigravity: Agent execution terminated/);
});

const askClaude = (message, model = 'haiku') => ask(message, { engine: `claude:${model}` });

test('Claude Code answers in the chat and can search again', async () => {
  assert.deepEqual(await askClaude('explain pointers'), { answer: 'Hello from haiku [S1]', sources: ['pointers'], error: undefined });
  const { answer, sources } = await askClaude('dig into pointers');
  assert.equal(answer, 'One moment.\n\nFound [S2]');
  assert.deepEqual(sources, ['loops']);
});

test('Claude Code gets the library search and no other tool', async () => {
  assert.deepEqual(JSON.parse((await askClaude('is it locked')).answer), ['', 'mcp__fastfrwd__search_library', true, true]);
});

test('Claude Code problems give an error, and Fable is not offered', async () => {
  assert.match((await askClaude('hit the limit')).error, /Claude Code: You've hit your weekly limit/);
  assert.match((await askClaude('please hang')).error, /Claude Code did not answer/);
  assert.equal(parseEngine('claude:fable'), null); // can bill extra credits without asking
});

test('closing stops every tool, also in the middle of an answer', async () => {
  const answers = [askCodex('please hang'), askClaude('please hang')];
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  const children = [...runningAgents];
  assert.equal(children.length, 4);
  stopAgents();
  await Promise.all(answers);
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.ok(children.every((child) => child.exitCode !== null || child.signalCode !== null));
  assert.equal(runningAgents.size, 0);
});
