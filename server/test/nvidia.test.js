import test from 'node:test';
import assert from 'node:assert/strict';
import { generateEmbeddings, embedQuery } from '../services/nvidia.js';

const realSetTimeout = globalThis.setTimeout;

// Replies with each status in turn, then keeps repeating the last one
function fakeApi(t, ...statuses) {
  const calls = { count: 0 };
  t.mock.method(globalThis, 'setTimeout', (fn) => realSetTimeout(fn, 0));
  t.mock.method(globalThis, 'fetch', async () => {
    const status = statuses[Math.min(calls.count++, statuses.length - 1)];
    return status === 200
      ? Response.json({ data: [{ embedding: [1, 0] }] })
      : new Response('nope', { status });
  });
  return calls;
}

test('indexing waits out a rate limit', async (t) => {
  const calls = fakeApi(t, 429, 503, 200);
  assert.deepEqual(await generateEmbeddings(['a'], 'key'), [[1, 0]]);
  assert.equal(calls.count, 3);
});

test('indexing gives up after three retries', async (t) => {
  const calls = fakeApi(t, 429);
  await assert.rejects(generateEmbeddings(['a'], 'key'), { status: 429 });
  assert.equal(calls.count, 4);
});

test('a rejected key is not retried', async (t) => {
  const calls = fakeApi(t, 401);
  await assert.rejects(generateEmbeddings(['a'], 'key'), { status: 401 });
  assert.equal(calls.count, 1);
});

test('a chat question fails fast instead of making the user wait', async (t) => {
  const calls = fakeApi(t, 429);
  await assert.rejects(embedQuery('a', 'key'), { status: 429 });
  assert.equal(calls.count, 1);
});
