import { startServer } from './start-server.js';
import test from 'node:test';
import assert from 'node:assert/strict';

const fakes = ['--import', new URL('./fake-services.js', import.meta.url).href];
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
let base;
let stop;

const start = async () => {
  const server = await startServer({ nodeArgs: fakes });
  base = `http://127.0.0.1:${server.port}/api/sessions`;
  stop = server.stop;
};
const restart = async () => {
  stop();
  await start();
};
const send = (method, path, body) => fetch(base + path, {
  method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
});
const get = async (path) => (await send('GET', path)).json();
const names = async (id) => (await get(`/${id}/playlist/sources`)).sources.map((s) => s.name).sort();
const left = async (id) => ((await get(`/${id}/playlist/pending`)).pending?.items || []).map((i) => `${i.title} ${i.status}`);
const until = async (check) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await wait(50);
  }
  throw new Error('did not happen');
};

test('a playlist can continue after the server was stopped in the middle', async (t) => {
  await start();
  t.after(() => stop());
  const { session: { id } } = await (await send('POST', '', { name: 'Restart' })).json();
  send('POST', `/${id}/playlist/load`, { url: 'x' }).then((res) => res.text()).catch(() => {});
  await until(async () => (await names(id)).length === 1);

  await restart();
  assert.deepEqual(await names(id), ['a']);
  assert.deepEqual(await left(id), ['b held', 'c held']);
  assert.equal((await get(`/${id}/playlist/pending`)).canResume, true);

  await (await send('POST', `/${id}/playlist/resume`)).text();
  assert.deepEqual(await names(id), ['a', 'b', 'c']);

  await restart();
  assert.equal((await get(`/${id}/playlist/pending`)).canResume, false);
  assert.deepEqual(await names(id), ['a', 'b', 'c']);
});

test('what was removed on purpose does not come back after a restart', async (t) => {
  await start();
  t.after(() => stop());
  const { session: { id } } = await (await send('POST', '', { name: 'Removed' })).json();
  await (await send('POST', `/${id}/playlist/load`, { url: 'x' })).text();
  await send('DELETE', `/${id}/playlist/source/video_b`);
  await restart();
  assert.deepEqual(await names(id), ['a', 'c']);
  assert.deepEqual(await left(id), []);

  // Paused, then everything cleared
  send('POST', `/${id}/playlist/load`, { url: 'video new' }).then((res) => res.text()).catch(() => {});
  await wait(200);
  await send('POST', `/${id}/playlist/defer`);
  await send('DELETE', '/sources');
  await restart();
  assert.deepEqual(await left(id), []);
});
