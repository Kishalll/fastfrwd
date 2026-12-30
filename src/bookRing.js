/**
 * The books of the Sessions page, standing in a round.
 * Turn it with the arrows, by dragging, by clicking a book at the side, or with the keyboard.
 */

const DRAG_START = 6; // pixels, less than that is a click
const DRAG_ENOUGH = 0.2; // of a book, from there on letting go turns to the next one
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const wrap = (value, count) => ((value % count) + count) % count;

/**
 * Where a book stands: 0 is the middle, -1 the first one to the left.
 * It fades out where it changes sides, and when it is more than two places away.
 */
export function placeInRing(index, position, count) {
  const start = count % 2 ? -count / 2 : 0.5 - count / 2;
  const offset = wrap(index - position - start, count) + start;
  const toTheEnd = Math.min(offset - start, start + count - offset);
  return { offset, visibility: clamp(Math.min(toTheEnd * 2, 3 - Math.abs(offset)), 0, 1) };
}

export function createBookRing(stage, list) {
  const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let position = 0; // where the ring is, 1.5 is halfway between the second and the third book
  let target = 0; // where it is going
  let frame = 0;
  let drag = null;
  let isPointing = false;
  let wasDragged = false;
  let pressedFront = true;

  const books = () => [...list.children];
  const front = () => wrap(Math.round(target), list.children.length);

  function draw() {
    const all = books();
    all.forEach((book, i) => {
      const { offset, visibility } = placeInRing(i, position, all.length);
      book.style.setProperty('--offset', offset.toFixed(3));
      book.style.setProperty('--distance', Math.abs(offset).toFixed(3));
      book.style.opacity = visibility.toFixed(3);
      book.style.pointerEvents = visibility < 0.5 ? 'none' : 'auto';
      book.classList.toggle('front', i === front());
    });
  }

  function turn() {
    if (lessMotion.matches) {
      position = target;
      draw();
      return;
    }
    let last = performance.now();
    const step = (now) => {
      position += (target - position) * (1 - Math.exp(-Math.min(now - last, 50) / 90));
      last = now;
      if (Math.abs(target - position) < 0.002) position = target;
      draw();
      frame = position === target ? 0 : requestAnimationFrame(step);
    };
    frame ||= requestAnimationFrame(step);
  }

  function turnBy(places) {
    target = Math.round(target) + places;
    turn();
  }

  const turnTo = (index) => turnBy(placeInRing(index, Math.round(target), list.children.length).offset);
  const indexOf = (el) => books().indexOf(el.closest('li'));

  for (const button of stage.querySelectorAll('[data-turn]')) {
    button.addEventListener('click', () => turnBy(Number(button.dataset.turn)));
  }
  stage.addEventListener('keydown', (e) => {
    if (e.target.isContentEditable || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    turnBy(e.key === 'ArrowLeft' ? -1 : 1);
  });
  // Tab goes through the books one by one, so the reached one has to be in the middle
  list.addEventListener('focusin', (e) => {
    if (!isPointing && indexOf(e.target) >= 0) turnTo(indexOf(e.target));
  });

  list.addEventListener('dragstart', (e) => e.preventDefault());
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary || e.target.isContentEditable || e.target.closest('[data-turn]')) return;
    isPointing = true;
    wasDragged = false;
    pressedFront = Boolean(e.target.closest('.front'));
    drag = { x: e.clientX, position, lastX: e.clientX, lastTime: e.timeStamp, speed: 0 };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const moved = e.clientX - drag.x;
    if (!wasDragged) {
      if (Math.abs(moved) < DRAG_START) return;
      wasDragged = true;
      drag.x = e.clientX;
      drag.position = position;
      cancelAnimationFrame(frame);
      frame = 0;
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('dragging');
      return;
    }
    const width = list.firstElementChild.offsetWidth;
    position = drag.position - moved / width;
    target = position;
    drag.speed = (e.clientX - drag.lastX) / width / Math.max(1, e.timeStamp - drag.lastTime);
    drag.lastX = e.clientX;
    drag.lastTime = e.timeStamp;
    draw();
  });
  const release = (e) => {
    isPointing = false;
    if (drag && wasDragged) {
      stage.classList.remove('dragging');
      // A quick flick goes further, a stop before letting go does not
      const speed = e.timeStamp - drag.lastTime < 80 ? drag.speed : 0;
      const goal = position - clamp(speed * 180, -2, 2);
      target = Math.round(goal + Math.sign(goal - drag.position) * (0.5 - DRAG_ENOUGH));
      turn();
      setTimeout(() => { wasDragged = false; }); // after the click that follows
    }
    drag = null;
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);

  // Letting go after a drag is no click, and a book at the side comes to the middle first
  list.addEventListener('click', (e) => {
    const index = indexOf(e.target);
    if (!wasDragged && (e.detail === 0 || pressedFront)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!wasDragged && index >= 0) turnTo(index);
  }, true);

  return {
    front,
    show(index) {
      cancelAnimationFrame(frame);
      frame = 0;
      position = index;
      target = index;
      draw();
    },
  };
}
