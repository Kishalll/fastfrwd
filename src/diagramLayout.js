/**
 * Where the boxes and lines of a diagram go. Steps stand in rows, and every line runs through
 * the space between two rows or along the side, so it never crosses a box.
 */

const BOX_WIDTH = 300;
const LINE_HEIGHT = 24;
const LETTERS = 30; // that fit on a line
const TRACK = 14; // between two lines next to each other
const EXIT = 64; // between two lines that leave the same box
const GAP = 36; // between two boxes

function wrap(text) {
  const lines = [''];
  for (const word of text.split(/\s+/)) {
    if (`${lines.at(-1)} ${word}`.trim().length > LETTERS && lines.at(-1)) lines.push('');
    lines[lines.length - 1] = `${lines.at(-1)} ${word}`.trim();
  }
  return lines;
}

// Arrows that lead back to an earlier step, found by walking along them
function findLoops(count, arrows) {
  const loops = new Set();
  const state = Array(count).fill('new');
  const walk = (step) => {
    state[step] = 'open';
    for (const arrow of arrows.filter((a) => a.from === step)) {
      if (state[arrow.to] === 'open') loops.add(arrow);
      else if (state[arrow.to] === 'new') walk(arrow.to);
    }
    state[step] = 'done';
  };
  const starts = [...Array(count).keys()].toSorted((a, b) => arrows.some((x) => x.to === a) - arrows.some((x) => x.to === b));
  for (const step of starts) if (state[step] === 'new') walk(step);
  return loops;
}

function findRows(count, arrows) {
  const row = Array(count).fill(0);
  for (let i = 0; i < count; i++) for (const { from, to } of arrows) row[to] = Math.max(row[to], row[from] + 1);
  const rows = Array.from({ length: Math.max(...row) + 1 }, (_, r) => row.flatMap((value, step) => (value === r ? [step] : [])));
  // Below the steps they come from, so fewer lines cross
  const place = (step) => {
    const from = arrows.filter((a) => a.to === step).map((a) => rows[row[a.from]].indexOf(a.from));
    return from.length > 0 ? from.reduce((sum, x) => sum + x, 0) / from.length : 0;
  };
  for (const steps of rows.slice(1)) steps.sort((a, b) => place(a) - place(b) || a - b);
  return { row, rows };
}

/**
 * @param {Array<{text: string}>} steps
 * @param {Array<{from: number, to: number, label: string}>} arrows by the position of the steps
 */
export function layOut(steps, arrows) {
  const seen = new Set();
  const used = arrows.filter(({ from, to }) => from !== to && !seen.has(`${from} ${to}`) && seen.add(`${from} ${to}`));
  const loops = findLoops(steps.length, used);
  const { row, rows } = findRows(steps.length, used.filter((arrow) => !loops.has(arrow)));
  const isLong = (arrow) => loops.has(arrow) || row[arrow.to] !== row[arrow.from] + 1; // goes along the side

  // The space below every row needs a track for each line that turns in it. Space 0 is above the first row.
  const tracks = Array.from({ length: rows.length + 1 }, () => []);
  for (const arrow of used) {
    tracks[row[arrow.from] + 1].push(arrow);
    if (isLong(arrow)) tracks[row[arrow.to]].push(arrow);
  }
  const spaces = tracks.map((list, i) => (list.length === 0 && (i === 0 || i === rows.length) ? 4 : 40 + list.length * TRACK));

  const longOnes = used.filter(isLong);
  const side = longOnes.length > 0 ? 24 + longOnes.length * TRACK : 4;
  const inner = Math.max(...rows.map((list) => list.length)) * (BOX_WIDTH + GAP) - GAP;
  const width = inner + side + 4;

  const boxes = [];
  let y = spaces[0];
  rows.forEach((list, r) => {
    const lines = list.map((step) => wrap(steps[step].text));
    const h = Math.max(...lines.map((l) => l.length)) * LINE_HEIGHT + 46; // a line for the minute, and air
    const start = 4 + (inner - list.length * (BOX_WIDTH + GAP) + GAP) / 2;
    list.forEach((step, i) => { boxes[step] = { x: start + i * (BOX_WIDTH + GAP), y, w: BOX_WIDTH, h, lines: lines[i] }; });
    y += h + spaces[r + 1];
  });

  // Lines leave and reach a box next to each other, in the order of where they go
  const middle = (step) => boxes[step].x + BOX_WIDTH / 2;
  const order = (arrow, other) => (isLong(arrow) ? Infinity : middle(other));
  const spot = (arrow, step, list, other) => {
    const sorted = list.toSorted((a, b) => (order(a, a[other]) < order(b, b[other]) ? -1 : 1));
    const step2 = Math.min(EXIT, (BOX_WIDTH - 40) / sorted.length);
    return middle(step) + (sorted.indexOf(arrow) - (sorted.length - 1) / 2) * step2;
  };
  const trackY = (space, arrow) => {
    const bottom = space === 0 ? 0 : boxes[rows[space - 1][0]].y + boxes[rows[space - 1][0]].h;
    return bottom + 28 + tracks[space].indexOf(arrow) * TRACK;
  };

  const lines = used.map((arrow) => {
    const { from, to, label } = arrow;
    const outX = spot(arrow, from, used.filter((a) => a.from === from), 'to');
    const inX = spot(arrow, to, used.filter((a) => a.to === to), 'from');
    const outY = boxes[from].y + boxes[from].h;
    const inY = boxes[to].y;
    const turnY = trackY(row[from] + 1, arrow);
    let points;
    if (isLong(arrow)) {
      const sideX = inner + 24 + longOnes.indexOf(arrow) * TRACK;
      const topY = trackY(row[to], arrow);
      points = [[outX, outY], [outX, turnY], [sideX, turnY], [sideX, topY], [inX, topY], [inX, inY]];
    } else points = outX === inX ? [[outX, outY], [inX, inY]] : [[outX, outY], [outX, turnY], [inX, turnY], [inX, inY]];
    return { points, label, labelAt: [outX + 8, outY + 20] };
  });
  return { width, height: y + 4, boxes, lines };
}
