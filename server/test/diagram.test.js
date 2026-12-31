import test from 'node:test';
import assert from 'node:assert/strict';
import { layOut } from '../../src/diagramLayout.js';

const steps = (n) => Array.from({ length: n }, (_, i) => ({ text: `Step number ${i} with a few words in it`, timestamp: '1:00' }));
const arrow = (from, to, label = '') => ({ from, to, label });
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// A line may touch the box it starts at and the one it ends at, nothing else
function check({ width, height, boxes, lines }) {
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => assert.ok(!overlap(a, b), 'boxes overlap')));
  for (const box of boxes) assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= width && box.y + box.h <= height, 'box outside');
  for (const { points } of lines) {
    points.slice(1).forEach(([x2, y2], i) => {
      const [x1, y1] = points[i];
      assert.ok(x1 === x2 || y1 === y2, 'slanted line');
      const line = { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x1 - x2), h: Math.abs(y1 - y2) };
      assert.ok(line.x >= 0 && line.x + line.w <= width && line.y >= 0 && line.y + line.h <= height, 'line outside');
      for (const box of boxes) assert.ok(!overlap(line, { x: box.x + 1, y: box.y + 1, w: box.w - 2, h: box.h - 2 }), 'line through a box');
    });
  }
}

test('steps in a row stand below each other, joined by straight lines', () => {
  const plan = layOut(steps(4), [arrow(0, 1), arrow(1, 2), arrow(2, 3)]);
  check(plan);
  assert.deepEqual(plan.boxes.map((b) => b.y), plan.boxes.map((b) => b.y).toSorted((a, b) => a - b));
  for (const { points } of plan.lines) assert.equal(points.length, 2);
});

test('a loop goes back on the side, and two ways out stand next to each other', () => {
  const plan = layOut(steps(5), [arrow(0, 1), arrow(1, 2, 'Yes'), arrow(1, 3, 'No'), arrow(2, 0), arrow(3, 4)]);
  check(plan);
  assert.equal(plan.boxes[2].y, plan.boxes[3].y);
  assert.deepEqual(plan.lines.map((l) => l.label), ['', 'Yes', 'No', '', '']);
});

test('no drawing has boxes on top of each other or lines through a box', () => {
  let seed = 7;
  const random = (n) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let round = 0; round < 400; round++) {
    const n = 2 + random(19);
    const arrows = Array.from({ length: 1 + random(n * 2) }, () => arrow(random(n), random(n), ['', 'Yes', 'No'][random(3)]));
    check(layOut(steps(n), arrows));
  }
});
