import test from 'node:test';
import assert from 'node:assert/strict';
import { bm25Search, mergeRankings } from '../services/search.js';

const chunk = (id, text, sourceName = id) => ({ id, text, metadata: { sourceName } });
const ids = (list) => list.map((c) => c.id);

test('an exact term finds the one passage that has it', () => {
  const chunks = [chunk('a', 'pointers store an address'), chunk('b', 'call malloc for memory'), chunk('c', 'memory layout')];
  assert.deepEqual(ids(bm25Search(chunks, 'What does malloc() do?')), ['b']);
});

test('a video title counts as a match', () => {
  const chunks = [chunk('a', 'hello', 'Lecture 12 Recursion'), chunk('b', 'hello', 'Lecture 3 Loops')];
  assert.deepEqual(ids(bm25Search(chunks, 'lecture 12')), ['a', 'b']);
});

test('no match gives an empty list', () => {
  assert.deepEqual(bm25Search([chunk('a', 'hello')], 'zebra'), []);
});

test('a passage in both lists comes first', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((id) => chunk(id, id));
  assert.deepEqual(ids(mergeRankings([[a, b], [b, c]])), ['b', 'a', 'c']);
});
