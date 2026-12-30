import './temp-data.js';
import './fake-services.js';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';

const { VectorStore } = await import('../services/vectorStore.js');

const base = process.env.FASTFRWD_DATA_DIR;
let dir;
beforeEach(() => { dir = fs.mkdtempSync(join(base, 'store-')); });

function add(store, id, embedding) {
  const chunks = [{ id: `${id}_chunk_0`, text: `about ${id}`, metadata: { sourceId: id } }];
  store.addSource(id, { type: 'video', name: id, chunkCount: 1 }, chunks, [embedding]);
}

test('sources and their search data survive a restart', () => {
  const store = new VectorStore(dir);
  add(store, 'video_a', [1, 0]);
  add(store, 'video_b', [0, 1]);

  const restarted = new VectorStore(dir);
  assert.deepEqual(restarted.getSources(), store.getSources());
  assert.deepEqual(restarted.search([0, 1], 1), store.search([0, 1], 1));
  assert.equal(restarted.search([0, 1], 1)[0].text, 'about video_b');
});

test('a removed source stays gone after a restart', () => {
  const store = new VectorStore(dir);
  add(store, 'video_a', [1, 0]);
  add(store, 'video_b', [0, 1]);
  store.removeSource('video_a');
  assert.deepEqual(new VectorStore(dir).getSources().map((s) => s.id), ['video_b']);
});

test('clearing deletes everything on disk', () => {
  const store = new VectorStore(dir);
  add(store, 'video_a', [1, 0]);
  store.clear();
  assert.equal(new VectorStore(dir).size, 0);
  add(store, 'video_b', [0, 1]);
  assert.equal(new VectorStore(dir).size, 1);
});

test('sources saved by an older version are skipped', (t) => {
  t.mock.method(console, 'warn', () => {});
  add(new VectorStore(dir), 'video_a', [1, 0]);
  const path = join(dir, 'video_a.json');
  const { version, ...old } = JSON.parse(fs.readFileSync(path, 'utf-8'));
  fs.writeFileSync(path, JSON.stringify(old));
  assert.equal(new VectorStore(dir).size, 0);
});

test('damaged files and files from another model are skipped', (t) => {
  t.mock.method(console, 'warn', () => {});
  const store = new VectorStore(dir);
  add(store, 'video_a', [1, 0]);
  add(store, 'video_b', [0, 1]);
  const other = join(dir, 'video_b.json');
  fs.writeFileSync(other, JSON.stringify({ ...JSON.parse(fs.readFileSync(other, 'utf-8')), model: 'other' }));
  fs.writeFileSync(join(dir, 'video_c.json'), '{"model": "nv');
  assert.deepEqual(new VectorStore(dir).getSources().map((s) => s.id), ['video_a']);
});
