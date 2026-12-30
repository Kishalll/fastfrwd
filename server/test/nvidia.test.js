import test from 'node:test';
import assert from 'node:assert/strict';
import { chatComplete, checkKey, isKeyRejected } from '../services/nvidia.js';

const fakeStatus = (t, status) => t.mock.method(globalThis, 'fetch', async () => new Response('nope', { status }));

test('only a rejected key counts as a bad key', async (t) => {
  for (const [status, rejected] of [[401, true], [403, true], [429, false], [500, false]]) {
    fakeStatus(t, status);
    const err = await checkKey('key').catch((e) => e);
    assert.equal(isKeyRejected(err), rejected, String(status));
  }
});

test('a retired model is explained in plain words', async (t) => {
  fakeStatus(t, 410);
  await assert.rejects(chatComplete([], 'key'), /NVIDIA has retired the model .+ needs an update/);
});
