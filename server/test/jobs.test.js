import './temp-data.js';
import test, { before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import express from 'express';

registerHooks({
  resolve: (specifier, context, next) => (specifier.endsWith('services/youtube.js')
    ? { url: new URL('./fake-youtube.js', import.meta.url).href, shortCircuit: true }
    : next(specifier, context)),
});
const { default: playlistRoutes } = await import('../routes/playlist.js');
const { default: uploadRoutes } = await import('../routes/upload.js');

const realFetch = globalThis.fetch;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
let server;
let base;
let statusFor = () => 200; // what NVIDIA answers for a given text

before(async () => {
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('nvidia.com')) return realFetch(url, options);
    const { input } = JSON.parse(options.body);
    await wait(150);
    const status = statusFor(input[0]);
    if (status !== 200) return new Response('nope', { status });
    return Response.json({ data: input.map(() => ({ embedding: [1, 0] })) });
  };
  const app = express();
  app.use(express.json());
  app.use('/playlist', playlistRoutes);
  app.use('/upload', uploadRoutes);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  globalThis.fetch = realFetch;
  server.closeAllConnections();
  server.close();
});

afterEach(async () => {
  statusFor = () => 200;
  await clear();
  await wait(500); // let any leftover work finish before the next test
  await clear();
});

const post = (path, signal) => realFetch(base + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ url: 'x', apiKey: 'test' }),
  signal,
});
const clear = () => realFetch(`${base}/playlist/clear`, { method: 'DELETE' });
const get = async (path) => (await realFetch(base + path)).json();
const indexed = async () => (await get('/playlist/sources')).sources.map((s) => s.name).sort();
const statuses = async () => Object.fromEntries(
  ((await get('/playlist/pending')).pending?.items || []).map((i) => [i.videoId, i.status]),
);
const upload = (...files) => {
  const form = new FormData();
  form.append('apiKey', 'test');
  for (const [name, text] of files) form.append('files', new Blob([text]), name);
  return realFetch(`${base}/upload/files`, { method: 'POST', body: form });
};

test('one failed video does not stop the playlist', async () => {
  statusFor = (text) => (text.includes('of b') ? 400 : 200);
  await (await post('/playlist/load')).text();
  assert.deepEqual(await statuses(), { a: 'done', b: 'failed', c: 'done' });
});

test('a rejected key pauses the playlist, and it resumes with a good key', async () => {
  statusFor = (text) => (text.includes('of a') ? 200 : 401);
  assert.match(await (await post('/playlist/load')).text(), /API error \(401\)/);
  assert.deepEqual(await statuses(), { a: 'done', b: 'held', c: 'held' });
  statusFor = () => 200;
  await (await post('/playlist/resume')).text();
  assert.deepEqual(await indexed(), ['a', 'b', 'c']);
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
  await realFetch(`${base}/playlist/source/${results[0].sourceId}`, { method: 'DELETE' });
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
