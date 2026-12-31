import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import { startServer } from './start-server.js';

let server;
before(async () => { server = await startServer(); });
after(() => server.stop());

const health = (origin, host = '127.0.0.1') =>
  fetch(`http://${host}:${server.port}/api/health`, { headers: origin ? { Origin: origin } : {} });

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

test('a website whose name points to this computer is refused', async () => {
  const status = (host) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.port, path: '/api/health', headers: { Host: host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
  assert.equal(await status(`evil.example:${server.port}`), 403);
  assert.equal(await status(`localhost:${server.port}`), 200);
});

const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);

test('other devices on the network cannot connect', { skip: !lan && 'no network' }, async () => {
  await assert.rejects(health(undefined, lan.address));
});
