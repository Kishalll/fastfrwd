import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './start-server.js';

// Only failing replies are used here, so the key is never written to .env
async function withNvidia(t, status) {
  const fake = `globalThis.fetch = async () => new Response('nope', { status: ${status} })`;
  const server = await startServer({
    nodeArgs: ['--import', `data:text/javascript,${encodeURIComponent(fake)}`],
    env: { NVIDIA_API_KEY: 'nvapi-test1234' },
  });
  t.after(server.stop);
  const url = `http://127.0.0.1:${server.port}/api/config`;
  const saved = await (await fetch(url)).json();
  const save = await (await fetch(`${url}/api-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey: 'nvapi-other' }),
  })).json();
  return { saved, save };
}

test('a rejected key is reported as invalid', async (t) => {
  const { saved, save } = await withNvidia(t, 401);
  assert.equal(saved.isValid, false);
  assert.match(save.error, /invalid or expired/);
});

test('a rate limit is not blamed on the key', async (t) => {
  const { saved, save } = await withNvidia(t, 429);
  assert.equal(saved.isValid, true);
  assert.match(saved.reason, /could not check/i);
  assert.doesNotMatch(save.error, /invalid/);
});

test('a retired model is not blamed on the key', async (t) => {
  const { saved, save } = await withNvidia(t, 410);
  assert.match(saved.reason, /has retired the model/);
  assert.match(save.error, /has retired the model/);
});
