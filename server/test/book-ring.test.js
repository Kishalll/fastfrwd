import test from 'node:test';
import assert from 'node:assert/strict';
import { placeInRing } from '../../src/bookRing.js';

const places = (count, position) => Array.from({ length: count }, (_, i) => placeInRing(i, position, count));

test('every number of books gets its own place, with the picked one in the middle', () => {
  for (let count = 1; count <= 12; count++) {
    for (let picked = -count; picked <= 2 * count; picked++) {
      const spots = places(count, picked);
      assert.equal(spots[((picked % count) + count) % count].offset, 0);
      assert.equal(new Set(spots.map((s) => s.offset)).size, count);
    }
  }
});

test('up to five books are all in sight, of more only the nearest five', () => {
  for (let count = 1; count <= 12; count++) {
    assert.equal(places(count, 0).filter((s) => s.visibility === 1).length, Math.min(count, 5), `${count} books`);
  }
});

test('a book that changes sides is out of sight at that moment', () => {
  for (const count of [2, 3, 5, 8]) {
    let before = places(count, 0);
    for (let position = 0.01; position < count; position += 0.01) {
      const now = places(count, position);
      now.forEach((spot, i) => {
        if (Math.abs(spot.offset - before[i].offset) > 1) assert.ok(spot.visibility < 0.05 && before[i].visibility < 0.05);
      });
      before = now;
    }
  }
});
