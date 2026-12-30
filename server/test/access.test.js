import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const PORT = await new Promise((resolve) => {
  const probe = createServer().listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});
let server;

before(async () => {
  // cwd is the temp folder so the real .env is never loaded
  server = spawn(process.execPath, [fileURLToPath(new URL('../index.js', import.meta.url))], {
    cwd: os.tmpdir(),
    env: { ...process.env, PORT },
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (out) => { if (String(out).includes('running')) resolve(); });
    server.on('exit', () => reject(new Error('server did not start')));
  });
});

after(() => server.kill());

const health = (origin, host = '127.0.0.1') =>
  fetch(`http://${host}:${PORT}/api/health`, { headers: origin ? { Origin: origin } : {} });

test('the app page and local tools get through', async () => {
  for (const origin of [undefined, 'http://localhost:5173', 'http://127.0.0.1:5174']) {
    assert.equal((await health(origin)).status, 200, String(origin));
  }
});

test('other websites are refused', async () => {
  for (const origin of ['https://evil.example', 'http://localhost.evil.example', 'null']) {
    const res = await health(origin);
    assert.equal(res.status, 403, origin);
    assert.equal(res.headers.get('access-control-allow-origin'), null, origin);
  }
});

const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);

test('other devices on the network cannot connect', { skip: !lan && 'no network' }, async () => {
  await assert.rejects(health(undefined, lan.address));
});
