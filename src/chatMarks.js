/**
 * The marks at the right edge of a chat, one for each question. Pointing at them opens
 * a small list of the questions, and a click goes to that one.
 */

const JUMP_MS = 1000; // longer than a smooth scroll takes

export function createChatMarks(box, nav, isStill) {
  const list = nav.querySelector('ol');
  let current = -1;
  let frame = 0;
  let jumpedAt = -JUMP_MS;

  const buttons = () => [...list.querySelectorAll('button')];
  const isOpen = () => nav.matches(':hover, :has(:focus-visible)');

  // The question whose turn is at the top, the same one that stays pinned there
  function update() {
    frame = 0;
    const top = box.getBoundingClientRect().top + 2; // half pixels
    setCurrent(Math.max(0, [...box.children].findLastIndex((turn) => turn.getBoundingClientRect().top <= top)));
  }

  function setCurrent(index) {
    if (index === current) return;
    current = index;
    buttons().forEach((button, i) => {
      if (i === current) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
      button.tabIndex = i === current ? 0 : -1; // one Tab stop, the arrow keys do the rest
    });
    showCurrent();
  }

  // The list stays where it is while someone is using it
  function showCurrent(isInstant) {
    const button = buttons()[current];
    if (!button || isOpen()) return;
    list.scrollTo({ top: button.parentElement.offsetTop - (list.clientHeight - button.offsetHeight) / 2, behavior: isInstant || isStill() ? 'auto' : 'smooth' });
  }

  function draw() {
    const questions = [...box.children].map((turn) => turn.querySelector('h2').textContent);
    nav.hidden = questions.length < 2;
    list.replaceChildren(...questions.map((question) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      const text = document.createElement('span');
      button.type = 'button';
      text.textContent = question;
      button.append(text);
      item.append(button);
      return item;
    }));
    current = -1;
    update();
  }

  list.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (!button) return;
    const turn = box.children[buttons().indexOf(button)];
    jumpedAt = performance.now();
    turn.tabIndex = -1; // the keyboard and screen readers go on from there
    turn.focus({ preventScroll: true });
    turn.scrollIntoView({ block: 'start', behavior: isStill() ? 'auto' : 'smooth' });
  });
  list.addEventListener('keydown', (e) => {
    const all = buttons();
    const at = all.indexOf(e.target);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    all[Math.min(all.length - 1, Math.max(0, next))].focus();
  });
  nav.addEventListener('pointerleave', () => showCurrent());
  box.addEventListener('scroll', () => { frame ||= requestAnimationFrame(update); }, { passive: true });
  new MutationObserver(draw).observe(box, { childList: true });
  // The marks stand next to the scrollbar, which is not equally wide everywhere
  new ResizeObserver(() => {
    nav.style.setProperty('--bar', `${box.offsetWidth - box.clientWidth}px`);
    update();
    showCurrent(true); // a list on a hidden page cannot scroll yet
  }).observe(box);

  return { isJumping: () => performance.now() - jumpedAt < JUMP_MS };
}
