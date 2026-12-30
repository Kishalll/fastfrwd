import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkText } from '../services/chunker.js';

const numbered = (count, separator = ' ') => Array.from({ length: count }, (_, i) => `word${i}`).join(separator);

test('every word ends up in a chunk', () => {
  const text = `First line. Second one, with a comma.\n\n${numbered(600)}\n\n${numbered(300, '. ')}\n${numbered(300, ', ')}`;
  const chunks = chunkText(text, {});
  assert.ok(chunks.length > 4);
  for (const chunk of chunks) assert.ok(chunk.text.length <= 2400);
  // a cut may drop the punctuation it lands on, but never a word
  assert.deepEqual(text.match(/\w+/g).filter((word) => !chunks.some((c) => c.text.includes(word))), []);
});

test('each chunk starts with the end of the one before', () => {
  const [first, second] = chunkText(numbered(600), {});
  const overlap = first.text.slice(-400).trim();
  assert.equal(second.text.slice(0, overlap.length), overlap);
});

test('text without spaces is still split', () => {
  const chunks = chunkText('x'.repeat(5000), {});
  assert.equal(chunks.length, 3);
});

test('repeated text does not confuse the positions', () => {
  const text = `${'same words here. '.repeat(400)}the end`;
  const chunks = chunkText(text, {});
  assert.ok(chunks.at(-1).text.endsWith('the end'));
  for (const chunk of chunks) assert.ok(chunk.text.length <= 2400);
});

test('a video chunk knows the time it starts at', () => {
  const segments = Array.from({ length: 200 }, (_, i) => ({ timestamp: `t${i}`, text: `segment${i} a b c d e f` }));
  const text = segments.map((s) => s.text).join(' ');
  const chunks = chunkText(text, {}, segments);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    const start = text.indexOf(chunk.text.slice(0, 100));
    assert.equal(chunk.metadata.timestamp, segments.findLast((s) => text.indexOf(s.text) <= start).timestamp);
  }
});

test('empty text gives no chunks, and files have no timestamp', () => {
  assert.deepEqual(chunkText(' \n ', {}), []);
  assert.equal('timestamp' in chunkText('hello', {})[0].metadata, false);
});
