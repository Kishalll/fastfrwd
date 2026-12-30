import { startServer } from './start-server.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';

const { addExchange, getConversation, listChats, deleteChat } = await import('../services/chats.js');
const { createSession } = await import('../services/sessions.js');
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

test('sessions and chats survive a restart, damaged files are skipped, and clearing sources keeps them', async (t) => {
  const session = createSession('Test');
  await wait();
  addExchange('c', 'What is a pointer?', 'An address.', [], '', session.id);
  await wait();
  addExchange('d', 'What is a loop?', 'Repetition.', [], '', session.id);
  for (const name of ['chats', 'sessions']) fs.writeFileSync(join(folder, '..', name, 'broken.json'), '{"id": "bro');
  const get = async (port, path, options) => (await fetch(`http://127.0.0.1:${port}/api/sessions${path}`, options)).json();

  const first = await startServer();
  t.after(first.stop);
  assert.deepEqual((await get(first.port, '')).sessions.map(({ id, name, chats }) => [id, name, chats]), [[session.id, 'Test', 2]]);
  const { messages } = await get(first.port, `/${session.id}/chat/history?chatId=c`);
  assert.deepEqual(messages.map(({ content }) => content), ['What is a pointer?', 'An address.']);

  await get(first.port, '/sources', { method: 'DELETE' });
  assert.equal((await get(first.port, `/${session.id}/chat/chats`)).chats.length, 2);

  await get(first.port, `/${session.id}/chat/chats/d`, { method: 'DELETE' });
  assert.equal((await fetch(`http://127.0.0.1:${first.port}/api/sessions/${session.id}/chat/chats/d`, { method: 'DELETE' })).status, 404);
  first.stop();

  const second = await startServer();
  t.after(second.stop);
  assert.deepEqual((await get(second.port, `/${session.id}/chat/chats`)).chats.map(({ id }) => id), ['c']);
});
