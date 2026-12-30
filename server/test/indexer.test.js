import './temp-data.js';
import './fake-services.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fake } from './fake-models.js';

const { embedChunks } = await import('../services/indexer.js');

test('the title is embedded with the text, but not stored in it', async () => {
  const chunk = { text: 'pointers hold an address', metadata: { sourceName: 'Lecture 5' } };
  await embedChunks([chunk]);
  assert.deepEqual(fake.embedded, ['Lecture 5\npointers hold an address']);
  assert.equal(chunk.text, 'pointers hold an address');
});
