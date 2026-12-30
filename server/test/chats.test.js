import { startServer } from './start-server.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';

const { addExchange, getConversation, listChats, deleteChat } = await import('../services/chats.js');
const folder = join(process.env.FASTFRWD_DATA_DIR, 'chats');
const wait = () => new Promise((resolve) => { setTimeout(resolve, 5); });

test('chats are listed by their first question, last used first', async () => {
  addExchange('a', 'What is a pointer?', 'An address.', []);
  await wait();
  addExchange('b', 'What is a loop?', 'Repetition.', []);
  assert.deepEqual(listChats().map(({ id, title }) => [id, title]), [['b', 'What is a loop?'], ['a', 'What is a pointer?']]);
  await wait();
  addExchange('a', 'and an array?', 'A row of values.', []);
  assert.deepEqual(listChats().map(({ id, title }) => [id, title]), [['a', 'What is a pointer?'], ['b', 'What is a loop?']]);
});

test('the list shows the mode and how the first answer starts', () => {
  addExchange('styled', 'What is BFS?', '## BFS\n\n**BFS** visits `nodes` level by level [S1].\n- one', [], 'theory');
  const { mode, preview } = listChats().find(({ id }) => id === 'styled');
  assert.equal(mode, 'theory');
  assert.equal(preview, 'BFS BFS visits nodes level by level. one');
  deleteChat('styled');
});

test('looking at an unknown chat does not create one', () => {
  assert.deepEqual(getConversation('nobody').messages, []);
  assert.equal(listChats().some(({ id }) => id === 'nobody'), false);
});

test('a chat id cannot point outside the chats folder', () => {
  addExchange('../../escape', 'hi', 'hello', []);
  assert.equal(fs.existsSync(join(folder, '..', '..', 'escape.json')), false);
  assert.equal(fs.readdirSync(folder).length, 3);
  assert.equal(deleteChat('../../escape'), true);
  assert.equal(fs.readdirSync(folder).length, 2);
});

test('chats survive a restart, damaged files are skipped, and clearing sources keeps them', async (t) => {
  fs.writeFileSync(join(folder, 'broken.json'), '{"id": "bro');
  const get = async (port, path, options) => (await fetch(`http://127.0.0.1:${port}/api${path}`, options)).json();

  const first = await startServer();
  t.after(first.stop);
  assert.deepEqual((await get(first.port, '/chat/chats')).chats.map(({ id }) => id), ['a', 'b']);
  const { messages } = await get(first.port, '/chat/history?sessionId=a');
  assert.deepEqual(messages.map(({ content }) => content), ['What is a pointer?', 'An address.', 'and an array?', 'A row of values.']);

  await get(first.port, '/playlist/clear', { method: 'DELETE' });
  assert.equal((await get(first.port, '/chat/chats')).chats.length, 2);

  await get(first.port, '/chat/chats/b', { method: 'DELETE' });
  assert.equal((await fetch(`http://127.0.0.1:${first.port}/api/chat/chats/b`, { method: 'DELETE' })).status, 404);
  first.stop();

  const second = await startServer();
  t.after(second.stop);
  assert.deepEqual((await get(second.port, '/chat/chats')).chats.map(({ id }) => id), ['a']);
});
