import './temp-data.js';
import './fake-services.js';
import test, { before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { fake, resetFake } from './fake-models.js';

const { default: sessionRoutes } = await import('../routes/sessions.js');
const { createSession } = await import('../services/sessions.js');

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
let server;
let root;
let base;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/sessions', sessionRoutes);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  root = `http://127.0.0.1:${server.address().port}/sessions`;
  base = `${root}/${createSession('Test').id}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
});

afterEach(async () => {
  resetFake();
  await clear();
  await wait(500); // let any leftover work finish before the next test
  await clear();
});

const post = (path, signal) => fetch(base + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ url: 'x' }),
  signal,
});
const clear = () => fetch(`${root}/sources`, { method: 'DELETE' });
const get = async (path) => (await fetch(base + path)).json();
const indexed = async () => (await get('/playlist/sources')).sources.map((s) => s.name).sort();
const statuses = async () => Object.fromEntries(
  ((await get('/playlist/pending')).pending?.items || []).map((i) => [i.videoId, i.status]),
);
const upload = (...files) => uploadReplacing([], ...files);
const uploadReplacing = (replace, ...files) => {
  const form = new FormData();
  for (const name of replace) form.append('replace', name);
  for (const [name, text] of files) form.append('files', new Blob([text]), name);
  return fetch(`${base}/upload/files`, { method: 'POST', body: form });
};

test('one failed video does not stop the playlist', async () => {
  fake.failsOn = 'of b';
  await (await post('/playlist/load')).text();
  assert.deepEqual(await statuses(), { a: 'done', b: 'failed', c: 'done' });
});

test('clearing during a load leaves nothing behind', async () => {
  const load = post('/playlist/load').then((r) => r.text());
  await wait(250);
  await clear();
  await load;
  await wait(500);
  assert.deepEqual(await indexed(), []);
  assert.deepEqual(await statuses(), {});
});

test('pausing closes the stream, and resuming finishes the rest', async () => {
  const load = post('/playlist/load').then((r) => r.text());
  await wait(250);
  await post('/playlist/defer');
  const closed = await Promise.race([load.then(() => true), wait(2000).then(() => false)]);
  assert.equal(closed, true);
  assert.deepEqual(await statuses(), { a: 'held', b: 'held', c: 'held' });
  await (await post('/playlist/resume')).text();
  assert.deepEqual(await indexed(), ['a', 'b', 'c']);
});

test('cancelling while the video list is loading stops the job', async () => {
  const page = new AbortController();
  const load = post('/playlist/load', page.signal).catch(() => {});
  await wait(50);
  await post('/playlist/defer');
  page.abort();
  await load;
  await wait(900);
  assert.deepEqual(await indexed(), []);
});

test('closing the page while the video list is loading pauses the videos', async () => {
  const page = new AbortController();
  const load = post('/playlist/load', page.signal).catch(() => {});
  await wait(50);
  page.abort();
  await load;
  await wait(900);
  assert.deepEqual(await statuses(), { a: 'held', b: 'held', c: 'held' });
});

test('the same file is only indexed once', async () => {
  await upload(['notes.txt', 'same text']);
  const again = await (await upload(['copy.txt', 'same text'], ['twin.txt', 'same text'])).json();
  assert.deepEqual(await indexed(), ['notes.txt']);
  assert.deepEqual(again.results.map((r) => [r.status, r.message]), [['done', 'Already indexed']]);
  assert.equal((await get('/upload/pending')).pending.items.length, 1);
});

test('a removed file can be uploaded again', async () => {
  const { results } = await (await upload(['notes.txt', 'same text'])).json();
  await fetch(`${base}/playlist/source/${results[0].sourceId}`, { method: 'DELETE' });
  await upload(['notes.txt', 'same text']);
  assert.deepEqual(await indexed(), ['notes.txt']);
  assert.equal((await get('/upload/pending')).pending.items.length, 1);
});

test('paused uploads stay paused while a new file is indexed', async () => {
  const first = upload(['one.txt', 'one'], ['two.txt', 'two']);
  await wait(80);
  await post('/upload/defer');
  await upload(['three.txt', 'three']);
  await first;
  assert.deepEqual(await indexed(), ['three.txt']);
  await post('/upload/resume');
  assert.deepEqual(await indexed(), ['one.txt', 'three.txt', 'two.txt']);
});

test('clearing during an upload leaves nothing behind', async () => {
  const first = upload(['one.txt', 'one']);
  await wait(80);
  await clear();
  await first;
  assert.deepEqual(await indexed(), []);
});

test('indexed videos are saved to disk, and clearing deletes them', async () => {
  const folder = `${process.env.FASTFRWD_DATA_DIR}/sources`;
  await (await post('/playlist/load')).text();
  assert.deepEqual(fs.readdirSync(folder).sort(), ['video_a.json', 'video_b.json', 'video_c.json']);
  await clear();
  assert.deepEqual(fs.existsSync(folder) ? fs.readdirSync(folder) : [], []);
});

test('a changed file with the same name is kept under a new name', async () => {
  await upload(['notes.txt', 'version one']);
  await upload(['notes.txt', 'version two']);
  await upload(['notes.txt', 'version three']);
  assert.deepEqual(await indexed(), ['notes (2).txt', 'notes (3).txt', 'notes.txt']);
});

test('replacing removes the old version once the new one is indexed', async () => {
  await upload(['notes.txt', 'version one'], ['other.txt', 'other']);
  const { results } = await (await uploadReplacing(['notes.txt'], ['notes.txt', 'version two'])).json();
  const { sources } = await get('/playlist/sources');
  assert.deepEqual(sources.map((s) => s.name).sort(), ['notes.txt', 'other.txt']);
  assert.ok(sources.some((s) => s.id === results[0].sourceId));
  assert.equal((await get('/upload/pending')).pending.items.filter((i) => i.filename === 'notes.txt').length, 1);
});

test('a failed replacement keeps the old version, and a retry finishes it', async () => {
  const old = (await (await upload(['notes.txt', 'version one'])).json()).results[0].sourceId;
  fake.failsOn = 'version two';
  const { results } = await (await uploadReplacing(['notes.txt'], ['notes.txt', 'version two'])).json();
  const ids = async () => (await get('/playlist/sources')).sources.map((s) => s.id);
  assert.equal(results[0].status, 'failed');
  assert.deepEqual(await ids(), [old]);
  fake.failsOn = null;
  await post(`/upload/retry/${results[0].id}`);
  assert.deepEqual(await ids(), [results[0].sourceId]);
});

test('replacing a file with an identical copy keeps it', async () => {
  await upload(['notes.txt', 'same text']);
  await uploadReplacing(['notes.txt'], ['notes.txt', 'same text']);
  assert.deepEqual(await indexed(), ['notes.txt']);
});

test('file names in other alphabets stay readable', async () => {
  await upload(['குறிப்பு é.txt', 'text']);
  assert.deepEqual(await indexed(), ['குறிப்பு é.txt']);
});
