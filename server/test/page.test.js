import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { showPage } from '../page.js';

const dir = fs.mkdtempSync(join(os.tmpdir(), 'fastfrwd-page-'));
const servers = [];
const serve = async (folder) => {
  const app = express();
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
  showPage(app, folder);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  return (path, options) => fetch(`http://127.0.0.1:${server.address().port}${path}`, options);
};
let get;

before(async () => {
  fs.mkdirSync(join(dir, 'assets'));
  fs.writeFileSync(join(dir, 'index.html'), '<title>FastFrwd</title>');
  fs.writeFileSync(join(dir, 'assets', 'index-abc.js'), 'let page;');
  get = await serve(dir);
});
after(() => {
  for (const server of servers) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('every address of the app gives the page, so links and reloading work', async () => {
  for (const path of ['/', '/settings', '/chat/1b2c-3d', '/sessions/1b2c-3d/chats', '/unknown']) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(await res.text(), /<title>FastFrwd/);
  }
  assert.equal(await (await get('/assets/index-abc.js')).text(), 'let page;');
});

test('what is not a page is not answered with one', async () => {
  assert.deepEqual(await (await get('/api/health')).json(), { status: 'ok' });
  assert.equal((await get('/assets/index-old.js')).status, 404);
  const unknown = await get('/api/unknown');
  assert.equal(unknown.status, 404);
  assert.match((await unknown.json()).error, /not found/i);
  assert.equal((await get('/settings', { method: 'POST' })).status, 404);
});

test('without the packed page it says how to get it', async () => {
  const res = await (await serve(join(dir, 'missing')))('/');
  assert.equal(res.status, 503);
  assert.match(await res.text(), /npm start/);
});
