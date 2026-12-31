import './temp-data.js';
import './fake-services.js';
import test, { before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { fake } from './fake-models.js';

process.env.NVIDIA_API_KEY = 'test';

const { default: sessionRoutes } = await import('../routes/sessions.js');

const realFetch = globalThis.fetch;
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const sourceFiles = () => (fs.existsSync(`${process.env.FASTFRWD_DATA_DIR}/sources`) ? fs.readdirSync(`${process.env.FASTFRWD_DATA_DIR}/sources`).sort() : []);
let server;
let base;
let prompt; // what the server sent to the model

before(async () => {
  mock.method(console, 'log', () => {}); // hide the timing lines
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('nvidia.com')) return realFetch(url, options);
    prompt = JSON.parse(options.body).messages.map((m) => m.content).join('\n');
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok [S1]' } }] })}\n\ndata: [DONE]\n\n`);
  };
  const app = express();
  app.use(express.json());
  app.use('/sessions', sessionRoutes);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/sessions`;
});
after(() => { globalThis.fetch = realFetch; server.closeAllConnections(); server.close(); });

const send = (method, path, body) => realFetch(base + path, {
  method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
});
const get = async (path) => (await send('GET', path)).json();
const create = async (name) => (await (await send('POST', '', { name })).json()).session.id;
const load = async (id) => (await send('POST', `/${id}/playlist/load`, { url: 'x' })).text();
const names = async (id) => (await get(`/${id}/playlist/sources`)).sources.map((s) => s.name).sort();
const statuses = async (id) => ((await get(`/${id}/playlist/pending`)).pending?.items || []).map((i) => i.status);
const listed = async (id) => (await get('')).sessions.find((s) => s.id === id);
const upload = async (id, ...files) => {
  const form = new FormData();
  for (const [name, text] of files) form.append('files', new Blob([text]), name);
  return (await realFetch(`${base}/${id}/upload/files`, { method: 'POST', body: form })).json();
};
const ask = async (id, chatId, message, extra) => {
  const res = await send('POST', `/${id}/chat/message`, { chatId, message, ...extra });
  return { status: res.status, body: await res.text() };
};

test('a new session starts empty, and a video another session has is ready at once', async () => {
  const [one, two] = [await create('One'), await create('Two')];
  await load(one);
  assert.deepEqual(await names(one), ['a', 'b', 'c']);
  assert.deepEqual(await names(two), []);

  const alreadyRead = fake.embedded.length;
  await load(two);
  assert.deepEqual(await names(two), ['a', 'b', 'c']);
  assert.equal(fake.embedded.length, alreadyRead);

  // Still used by the other session, so it stays on disk
  await send('DELETE', `/${one}/playlist/source/video_a`);
  assert.deepEqual([await names(one), await names(two)], [['b', 'c'], ['a', 'b', 'c']]);
  await send('DELETE', `/${two}/playlist/source/video_a`);
  assert.deepEqual(sourceFiles(), ['video_b.json', 'video_c.json']);

  await send('DELETE', `/${one}`);
  assert.deepEqual(await names(two), ['b', 'c']);
  await send('DELETE', `/${two}`);
  assert.deepEqual(sourceFiles(), []);
});

test('an answer only uses the sources of its own session', async () => {
  const [one, two, empty] = [await create('One'), await create('Two'), await create('Empty')];
  await upload(one, ['pointers.txt', 'pointers hold an address']);
  await upload(two, ['loops.txt', 'loops repeat code']);

  await ask(one, 'c1', 'which sources explain loops and pointers?');
  assert.match(prompt, /pointers hold an address/);
  assert.doesNotMatch(prompt, /loops repeat code|loops\.txt/);

  await ask(empty, 'c2', 'explain loops and pointers');
  assert.match(prompt, /No knowledge base has been loaded/);

  const { results: [{ sourceId }] } = await upload(two, ['loops.txt', 'loops repeat code']);
  assert.equal((await ask(one, 'c3', 'hi', { sourceId })).status, 404);
});

test('chats belong to one session and go away with it', async () => {
  const [one, two] = [await create('One'), await create('Two')];
  await ask(one, 'mine', 'what is a pointer?');
  assert.deepEqual((await get(`/${one}/chat/chats`)).chats.map((c) => c.id), ['mine']);
  assert.deepEqual((await get(`/${two}/chat/chats`)).chats, []);
  assert.equal((await get(`/${two}/chat/history?chatId=mine`)).messages, undefined);
  assert.equal((await ask(two, 'mine', 'and now?')).status, 404);
  assert.equal((await send('DELETE', `/${two}/chat/chats/mine`)).status, 404);
  assert.equal((await listed(one)).chats, 1);

  await send('DELETE', `/${one}`);
  assert.equal(await listed(one), undefined);
  assert.equal(fs.existsSync(`${process.env.FASTFRWD_DATA_DIR}/chats/mine.json`), false);
  assert.equal((await send('GET', `/${one}/chat/chats`)).status, 404);
});

test('a chat can be renamed, and only from its own session', async () => {
  const [one, two] = [await create('One'), await create('Two')];
  await ask(one, 'named', 'what is a pointer?');
  const titles = async () => (await get(`/${one}/chat/chats`)).chats.map((c) => c.title);
  const rename = async (id, title) => (await send('PATCH', `/${id}/chat/chats/named`, { title })).status;

  assert.equal(await rename(one, '  Pointers  '), 200);
  assert.deepEqual(await titles(), ['Pointers']);
  assert.equal(JSON.parse(fs.readFileSync(`${process.env.FASTFRWD_DATA_DIR}/chats/named.json`, 'utf8')).title, 'Pointers');
  await ask(one, 'named', 'and an array?');
  assert.deepEqual(await titles(), ['Pointers']);

  assert.deepEqual([await rename(one, ' '), await rename(two, 'Mine now')], [400, 404]);
  assert.deepEqual(await titles(), ['Pointers']);
});

test('opening another session pauses the loading, and coming back can finish it', async () => {
  const [one, two] = [await create('One'), await create('Two')];
  const loading = load(one);
  await wait(250);
  await send('POST', `/${two}/open`);
  await loading;
  assert.deepEqual(await statuses(one), ['held', 'held', 'held']);
  await wait(500);
  assert.deepEqual(await names(one), []);

  await send('POST', `/${one}/open`);
  await (await send('POST', `/${one}/playlist/resume`)).text();
  assert.deepEqual(await names(one), ['a', 'b', 'c']);
  await send('DELETE', '/sources');
});

test('opening another session pauses files too', async () => {
  const [one, two] = [await create('One'), await create('Two')];
  const loading = upload(one, ['one.txt', 'first'], ['two.txt', 'second']);
  await wait(80);
  await send('POST', `/${two}/open`);
  await loading;
  assert.equal((await get(`/${one}/upload/pending`)).canResume, true);
  await send('POST', `/${one}/upload/resume`);
  assert.deepEqual(await names(one), ['one.txt', 'two.txt']);
});

test('switching while the video list is still loading keeps the playlist, paused', async () => {
  const one = await create('One');
  const loading = load(one);
  await wait(50);
  await create('Two');
  await loading;
  assert.deepEqual(await statuses(one), ['held', 'held', 'held']);
});

test('deleting a session while it loads leaves nothing behind', async () => {
  await send('DELETE', '/sources');
  const one = await create('One');
  const loading = load(one);
  await wait(250);
  await send('DELETE', `/${one}`);
  await loading;
  await wait(400);
  assert.deepEqual(sourceFiles(), []);
});

test('a single video can be added, and a playlist that is still paused stays', async () => {
  const [one, single] = [await create('One'), await create('')];
  const add = async (id, url) => (await send('POST', `/${id}/playlist/load`, { url })).text();
  await add(single, 'video s');
  assert.deepEqual([await names(single), (await listed(single)).name], [['s'], 'Lecture s']);

  const loading = load(one);
  await wait(250);
  await send('POST', `/${one}/playlist/defer`);
  await loading;
  const events = await add(one, 'video z');
  assert.deepEqual(await names(one), ['z']);
  assert.deepEqual(await statuses(one), ['held', 'held', 'held', 'done']);
  assert.match(events, /"videoCount":1/); // the paused ones do not count
  assert.match(events, /"totalVideos":1,"processedVideos":1/);

  await add(one, 'video z');
  assert.equal((await statuses(one)).length, 4);
  await (await send('POST', `/${one}/playlist/resume`)).text();
  assert.deepEqual(await names(one), ['a', 'b', 'c', 'z']);
  await send('DELETE', '/sources');
});

test('a session without a name takes it from its first playlist or file', async () => {
  const [video, file, named] = [await create(''), await create('  '), await create(' Graphs ')];
  await load(video);
  await upload(file, ['week 2.txt', 'notes']);
  await upload(file, ['week 3.txt', 'more notes']);
  await load(named);
  assert.deepEqual([(await listed(video)).name, (await listed(file)).name, (await listed(named)).name], ['Test', 'week 2', 'Graphs']);

  await send('PATCH', `/${named}`, { name: 'Exam' });
  assert.equal((await listed(named)).name, 'Exam');
  assert.equal((await send('PATCH', `/${named}`, { name: ' ' })).status, 400);
});

test('every new session gets the next cover, and keeps it', async () => {
  const [one, two, three] = [await create('One'), await create('Two'), await create('Three')];
  const cover = async (id) => (await listed(id)).cover;
  const first = await cover(one);
  assert.deepEqual([await cover(two), await cover(three)], [first + 1, first + 2]);
  await send('DELETE', `/${two}`);
  assert.deepEqual([await cover(one), await cover(three), await cover(await create('Four'))], [first, first + 2, first + 3]);
});

test('the list shows what each session holds, last used first', async () => {
  const [one, two] = [await create('One'), await create('Two')];
  await load(one);
  await upload(one, ['notes.txt', 'some notes']);
  assert.deepEqual((await get('')).sessions.slice(0, 2).map((s) => s.id), [two, one]);
  await wait(5);
  await send('POST', `/${one}/open`);
  const [first] = (await get('')).sessions;
  assert.deepEqual([first.id, first.videos, first.files, first.chats], [one, 3, 1, 0]);
});

test('removing all sources empties every session but keeps the chats', async () => {
  const one = await create('One');
  await upload(one, ['notes.txt', 'some notes']);
  await ask(one, 'kept', 'hi');
  await send('DELETE', '/sources');
  assert.deepEqual([await names(one), sourceFiles()], [[], []]);
  assert.equal((await get('')).sessions.every((s) => s.videos + s.files === 0), true);
  assert.equal((await listed(one)).chats, 1);
});

test('the session of a chat can be found, and is gone together with it', async () => {
  const id = await create('Has a chat');
  await ask(id, 'linked', 'hello');
  assert.equal((await get('/of-chat/linked')).session.id, id);

  assert.equal((await send('GET', '/of-chat/unknown')).status, 404);
  await send('DELETE', `/${id}`);
  assert.equal((await send('GET', '/of-chat/linked')).status, 404);
});
