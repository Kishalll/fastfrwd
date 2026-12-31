import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { startServer } from './start-server.js';

// A real server with a fake internet, and its own .env file
async function start(t, { status = 200, text = '', env = '', args } = {}) {
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'fastfrwd-key-'));
  const file = join(dir, '.env');
  fs.writeFileSync(file, env);
  const fake = `globalThis.fetch = async (url) => String(url).endsWith('/models')
    ? Response.json({ data: [{ id: 'cheap-mini' }, { id: 'big' }] })
    : new Response(${status} === 200 ? 'data: {"choices":[{"delta":{"content":"ok"}}]}\\n\\n' : ${JSON.stringify(text)}, { status: ${status} })`;
  const server = await startServer({ nodeArgs: ['--import', `data:text/javascript,${encodeURIComponent(fake)}`], env: { FASTFRWD_ENV_FILE: file, NVIDIA_API_KEY: '', FASTFRWD_DATA_DIR: dir }, args });
  t.after(() => { server.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.port}/api${path}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
    return { status: res.status, ...(await res.json()) };
  };
  const ready = async () => (await call('GET', '/engines')).providers.filter((p) => p.hasKey).map((p) => p.id);
  return { call, ready, env: () => fs.readFileSync(file, 'utf8') };
}

test('a key that works is saved, listed with its models, tested again and removed', async (t) => {
  const { call, ready, env } = await start(t, { env: 'OTHER=stays\n' });
  assert.deepEqual(await ready(), []);
  const saved = await call('POST', '/keys/openai', { key: ' sk-test-123456 ' });
  assert.equal(saved.saved, true);
  assert.equal(saved.outcome, 'valid');
  assert.equal(env(), 'OTHER=stays\nFASTFRWD_OPENAI_KEY=sk-test-123456\n');
  const { providers } = await call('GET', '/engines');
  const openai = providers.find((p) => p.id === 'openai');
  assert.deepEqual(openai.models, ['cheap-mini', 'big']);
  assert.doesNotMatch(JSON.stringify(providers), /sk-test-123456/);
  assert.equal((await call('POST', '/keys/openai/test', { model: 'big' })).outcome, 'valid');
  assert.equal((await call('POST', '/keys/openai/test', {})).model, 'cheap-mini');
  await call('DELETE', '/keys/openai');
  assert.equal(env(), 'OTHER=stays\n');
  assert.deepEqual(await ready(), []);
});

test('a key that is refused is not saved, one that is only busy is', async (t) => {
  const refused = await start(t, { status: 401 });
  const answer = await refused.call('POST', '/keys/groq', { key: 'gsk_test_123456' });
  assert.deepEqual([answer.saved, answer.outcome, refused.env()], [false, 'invalid', '']);
  const busy = await start(t, { status: 429 });
  const later = await busy.call('POST', '/keys/groq', { key: 'gsk_test_123456' });
  assert.deepEqual([later.saved, later.outcome], [true, 'limit']);
  assert.match(busy.env(), /^FASTFRWD_GROQ_KEY=gsk_test_123456$/m);
});

test('nothing strange gets into .env', async (t) => {
  const { call, env } = await start(t);
  for (const key of ['', 'short', 'sk-test\nPORT=1', 'sk-test-1234 56', 'sk-test-"quoted"', 'sk-test-#comment']) {
    assert.equal((await call('POST', '/keys/openai', { key })).status, 400, JSON.stringify(key));
  }
  for (const url of ['', 'nothing', 'ftp://a.example/v1', 'http://a.example/v1', 'https://a.example/v1\nPORT=1#']) {
    assert.equal((await call('POST', '/keys/other', { key: '', url })).status, 400, JSON.stringify(url));
  }
  assert.equal((await call('POST', '/keys/unknown', { key: 'sk-test-123456' })).status, 404);
  assert.equal(env(), '');
});

test('another address works without a key on this computer', async (t) => {
  const { call, ready, env } = await start(t);
  assert.equal((await call('POST', '/keys/other', { key: '', url: 'http://localhost:11434/v1/' })).saved, true);
  assert.equal(env(), 'FASTFRWD_OTHER_URL=http://localhost:11434/v1\n');
  assert.deepEqual(await ready(), ['other']);
});
