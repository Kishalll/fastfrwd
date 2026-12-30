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

test('terms with symbols are not mixed up with their neighbours', () => {
  const chunks = [
    chunk('c', 'c frees memory by hand'), chunk('cpp', 'c++ frees memory by hand'), chunk('cs', 'c# frees memory by itself'),
    chunk('101', 'the CS-101 exam'), chunk('201', 'the CS-201 exam'), chunk('square', 'the slope of x^2'), chunk('cube', 'the slope of x^3 is 3 x 2'),
  ];
  const first = (query) => ids(bm25Search(chunks, query))[0];
  assert.deepEqual(['C++ memory', 'C memory', 'C# memory', 'cs-101 exam', 'cs-201 exam', 'slope of x^2?'].map(first), ['cpp', 'c', 'cs', '101', '201', 'square']);
});

test('joined words are still found by their parts', () => {
  const chunks = [chunk('a', 'split it into mini-batches, about 13,000.'), chunk('b', 'something else')];
  for (const query of ['mini batches', 'mini-batches', '13,000', 'batches?']) assert.deepEqual(ids(bm25Search(chunks, query)), ['a'], query);
});

test('no match gives an empty list', () => {
  assert.deepEqual(bm25Search([chunk('a', 'hello')], 'zebra'), []);
});

test('a passage in both lists comes first', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((id) => chunk(id, id));
  assert.deepEqual(ids(mergeRankings([[a, b], [b, c]])), ['b', 'a', 'c']);
});
