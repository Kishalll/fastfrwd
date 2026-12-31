import test from 'node:test';
import assert from 'node:assert/strict';
import { readPath, pathTo } from '../../src/paths.js';

test('every page has an address that leads back to it', () => {
  const ids = { sessionId: '1b2c-3d', chatId: '9f8e-7d' };
  for (const [name, path, found] of [
    ['home', '/', {}],
    ['sessions', '/sessions', {}],
    ['settings', '/settings', {}],
    ['new-session', '/new-session', {}],
    ['past-chats', '/sessions/1b2c-3d/chats', { sessionId: ids.sessionId }],
    ['sources', '/sessions/1b2c-3d/sources', { sessionId: ids.sessionId }],
    ['chat', '/chat/9f8e-7d', { chatId: ids.chatId }],
  ]) {
    assert.equal(pathTo(name, ids), path);
    assert.deepEqual(readPath(path), { name, ...found });
  }
});

test('a chat without a question yet has no address of its own', () => {
  assert.equal(pathTo('chat', { sessionId: 'a1' }), '/sessions/a1/new-chat');
  assert.deepEqual(readPath('/sessions/a1/new-chat'), { name: 'chat', sessionId: 'a1' });
});

test('a slash at the end is fine, anything unknown is not a page', () => {
  assert.deepEqual(readPath('/settings/'), { name: 'settings' });
  for (const path of ['/nope', '/chat', '/chat/a/b', '/sessions/a1', '/sessions/a1/nope', '/chat/%E0%A4%A', '/constructor']) {
    assert.equal(readPath(path), null, path);
  }
});
