import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreAnswer, scoreSearch, summarise } from '../eval/score.js';

const passage = (sourceId, text) => ({ text, metadata: { sourceId } });
const moment = (quote) => ({ video: 'v', quote });

test('finds the rank of the first passage holding a labelled quote', () => {
  const passages = [passage('video_x', 'a max flow'), passage('video_v', 'other'), passage('video_v', 'the max flow is 19')];
  assert.deepEqual(scoreSearch(passages, [moment('max flow')]), { rank: 3, found: 1, moments: 1, wrongVideos: 1 });
});

test('counts how many moments a broad question covers', () => {
  const passages = [passage('video_v', 'one two'), passage('video_v', 'three')];
  assert.deepEqual(scoreSearch(passages, [moment('one'), moment('three'), moment('four')]), { rank: 1, found: 2, moments: 3, wrongVideos: 0 });
});

test('a note counts like a video', () => {
  const passages = [passage('file_b.md', 'the exam'), passage('file_a.md', 'the exam')];
  assert.deepEqual(scoreSearch(passages, [{ file: 'a.md', quote: 'exam' }]), { rank: 2, found: 1, moments: 1, wrongVideos: 1 });
});

test('a miss has no rank', () => {
  assert.equal(scoreSearch([passage('video_x', 'one')], [moment('one')]).rank, null);
});

test('summary averages over the questions', () => {
  const rows = [{ rank: 1, wrongVideos: 0 }, { rank: 2, wrongVideos: 1 }, { rank: 4, wrongVideos: 2 }, { rank: null, wrongVideos: 1 }];
  assert.deepEqual(summarise(rows), { top1: 0.25, top3: 0.5, sent: 0.75, mrr: 0.438, wrongVideos: 1 });
});

test('an answer is checked for its key fact and its badges', () => {
  const question = { moments: [{ title: 'Right' }], expect: 'becomes \\W*14', avoid: 'becomes \\W*19' };
  assert.deepEqual(scoreAnswer(question, { answer: 'It becomes **14**', badges: ['Right', 'Other'] }), { fact: true, rightBadge: true, wrongBadges: 1 });
  assert.deepEqual(scoreAnswer(question, { answer: 'It becomes 19, no, becomes 14', badges: [] }), { fact: false, rightBadge: false, wrongBadges: 0 });
});
