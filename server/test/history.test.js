import './temp-data.js';
import './fake-services.js';
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { fake, resetFake } from './fake-models.js';

const { default: sessionRoutes } = await import('../routes/sessions.js');
const { default: historyRoutes } = await import('../routes/history.js');

let server;
let base;
let id;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/sessions', sessionRoutes);
  app.use('/history', historyRoutes);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  id = (await (await send('POST', '/sessions', { name: 'One' })).json()).session.id;
});
after(() => { server.closeAllConnections(); server.close(); });

const send = (method, path, body) => fetch(base + path, {
  method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
});
const load = async (url) => (await send('POST', `/sessions/${id}/playlist/load`, { url })).text();
const history = async () => (await (await send('GET', '/history')).json()).history;
const LIST = 'https://www.youtube.com/playlist?list=PL123';
const VIDEO = 'https://www.youtube.com/watch?v=abcdefghijk';

test('added links are listed once, the newest first, whatever the link looked like', async () => {
  await load(LIST);
  await load('youtu.be/abcdefghijk?t=30');
  assert.deepEqual((await history()).map(({ url, videos }) => [url, videos]), [[VIDEO, 3], [LIST, 3]]);

  await load('https://m.youtube.com/playlist?list=PL123&si=tracking');
  assert.deepEqual((await history()).map(({ url }) => url), [LIST, VIDEO]);
  assert.equal((await history())[0].title, 'Test');
});

test('it stays when the session is deleted, and is saved on disk', async () => {
  await send('DELETE', `/sessions/${id}`);
  assert.equal((await history()).length, 2);
  assert.equal(JSON.parse(fs.readFileSync(`${process.env.FASTFRWD_DATA_DIR}/history.json`, 'utf8')).length, 2);
});

test('one link can be removed', async () => {
  assert.equal((await send('DELETE', '/history/PL123')).status, 200);
  assert.deepEqual((await history()).map(({ url }) => url), [VIDEO]);
  assert.equal((await send('DELETE', '/history/PL123')).status, 404);
});

test('a link of which nothing could be loaded is not listed', async (t) => {
  t.after(resetFake);
  id = (await (await send('POST', '/sessions', { name: 'Two' })).json()).session.id;
  await send('DELETE', '/sessions/sources');
  fake.failsOn = 'transcript';
  await load('https://www.youtube.com/playlist?list=PLbroken');
  assert.deepEqual((await history()).map(({ url }) => url), [VIDEO]);
});
