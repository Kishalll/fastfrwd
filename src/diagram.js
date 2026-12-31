/**
 * A diagram in the chat: draws the steps, and saves them as a picture
 */

import { layOut } from './diagramLayout.js';

const INK = '#1c2c6e';
const RED = '#b3262b';
const SOFT = '#4a5788';
const LINE_HEIGHT = 24;

const isDecision = (step) => step.text.endsWith('?');
const minuteText = (step) => step.timestamp || 'Source';

// Decisions have pointed sides
const outline = ({ x, y, w, h }, step) => (isDecision(step)
  ? [[x + 20, y], [x + w - 20, y], [x + w, y + h / 2], [x + w - 20, y + h], [x + 20, y + h], [x, y + h / 2]]
  : [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);

// The words and the minute, in the middle of a box
function rowsOf(box, step) {
  const top = box.y + box.h / 2 - ((box.lines.length + 1) * LINE_HEIGHT) / 2 + 18;
  return {
    words: box.lines.map((line, i) => [line, top + i * LINE_HEIGHT]),
    minute: [minuteText(step), top + box.lines.length * LINE_HEIGHT],
  };
}

// The two short sides of an arrow head, which always points down into a box
const head = ([x, y]) => [[x - 6, y - 10], [x, y], [x + 6, y - 10]];

function svg(tag, attributes, text) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  if (text) el.textContent = text;
  return el;
}

/**
 * @param {{steps: Array, arrows: Array}} diagram
 * @param {Function} onMinute called with the step whose minute was clicked
 */
export function drawDiagram({ steps, arrows }, onMinute) {
  const { width, height, boxes, lines } = layOut(steps, arrows);
  const picture = svg('svg', { class: 'diagram', viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': 'Diagram' });
  picture.style.setProperty('--width', `${width}px`);

  for (const { points, label, labelAt: [x, y] } of lines) {
    const style = { fill: 'none', stroke: INK, 'stroke-width': 2.5, 'stroke-linejoin': 'round' };
    picture.append(svg('polyline', { ...style, points: points.join(' ') }), svg('polyline', { ...style, points: head(points.at(-1)).join(' ') }));
    if (label) picture.append(svg('text', { x, y, class: 'diagram-label' }, label));
  }
  steps.forEach((step, i) => {
    const box = boxes[i];
    const middle = box.x + box.w / 2;
    const { words, minute: [minute, y] } = rowsOf(box, step);
    const next = arrows.filter((a) => a.from === i).map((a) => `${a.label ? `${a.label}: ` : ''}${steps[a.to].text}`).join('. ');
    const group = svg('g', { class: 'diagram-step', role: 'button', tabindex: 0, 'aria-label': `${step.text}. ${minute}, show where this came from.${next ? ` Then ${next}` : ''}` });
    group.append(svg('polygon', { points: outline(box, step).join(' '), fill: '#fff', stroke: INK, 'stroke-width': 2.5, 'stroke-linejoin': 'round' }));
    for (const [line, lineY] of words) group.append(svg('text', { x: middle, y: lineY, 'text-anchor': 'middle' }, line));
    group.append(svg('text', { x: middle, y, 'text-anchor': 'middle', class: 'diagram-minute' }, minute));
    group.addEventListener('click', () => onMinute(step));
    group.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      onMinute(step);
    });
    picture.append(group);
  });
  return picture;
}

/**
 * The same drawing as a PNG. Drawn again on a canvas, because a saved SVG would lose the font.
 */
export function toPicture({ steps, arrows }, title) {
  const { width, height, boxes, lines } = layOut(steps, arrows);
  const pad = 24;
  const titleHeight = title ? 52 : 0;
  const canvas = Object.assign(document.createElement('canvas'), { width: (width + 2 * pad) * 2, height: (height + 2 * pad + titleHeight) * 2 });
  const pen = canvas.getContext('2d');
  pen.scale(2, 2); // sharp on any screen
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  const write = (text, x, y, color, font, align = 'center') => {
    Object.assign(pen, { fillStyle: color, font, textAlign: align });
    pen.fillText(text, x, y, align === 'left' ? width : undefined);
  };
  const path = (points, isClosed) => {
    pen.beginPath();
    points.forEach(([x, y]) => pen.lineTo(x, y));
    if (isClosed) pen.closePath();
    Object.assign(pen, { strokeStyle: INK, lineWidth: 2.5, lineJoin: 'round', fillStyle: '#fff' });
    if (isClosed) pen.fill();
    pen.stroke();
  };

  if (title) write(title, pad, pad + 24, INK, '700 28px Kalam, cursive', 'left');
  pen.translate(pad, pad + titleHeight);
  for (const { points, label, labelAt: [x, y] } of lines) {
    path(points);
    path(head(points.at(-1)));
    if (label) write(label, x, y, SOFT, '700 16px Andika, Verdana, sans-serif', 'left');
  }
  steps.forEach((step, i) => {
    path(outline(boxes[i], step), true);
    const middle = boxes[i].x + boxes[i].w / 2;
    const { words, minute: [minute, y] } = rowsOf(boxes[i], step);
    for (const [line, lineY] of words) write(line, middle, lineY, INK, '700 17px Andika, Verdana, sans-serif');
    write(minute, middle, y, RED, '700 15px Andika, Verdana, sans-serif');
  });
  return new Promise((resolve) => { canvas.toBlob(resolve, 'image/png'); });
}
