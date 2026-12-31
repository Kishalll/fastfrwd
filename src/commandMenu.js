/**
 * The list of commands that opens when a question starts with a slash
 */

import { COMMANDS } from './commands.js';

export function createCommandMenu(input, menu) {
  let shown = [];
  let active = 0;

  const options = COMMANDS.map(({ name, note }) => {
    const option = document.createElement('div');
    option.id = `command-${name}`;
    option.setAttribute('role', 'option');
    option.innerHTML = '<b></b><span></span>';
    option.firstElementChild.textContent = `/${name}`;
    option.lastElementChild.textContent = note;
    return option;
  });
  menu.prepend(...options);

  function setActive(index) {
    active = index;
    options.forEach((option, i) => option.setAttribute('aria-selected', COMMANDS[i] === shown[active]));
    if (shown.length > 0) input.setAttribute('aria-activedescendant', `command-${shown[active].name}`);
    else input.removeAttribute('aria-activedescendant');
  }

  function show(commands) {
    shown = commands;
    menu.hidden = shown.length === 0;
    options.forEach((option, i) => { option.hidden = !shown.includes(COMMANDS[i]); });
    setActive(0);
  }

  function update() {
    const [, typed] = /^\/(\w*)$/.exec(input.value) || [];
    show(typed === undefined ? [] : COMMANDS.filter(({ name }) => name.startsWith(typed.toLowerCase())));
  }

  // Leaves the cursor behind it, a topic can follow
  function pick(name) {
    input.value = `/${name} `;
    input.dispatchEvent(new Event('input'));
    input.focus();
  }

  input.addEventListener('input', update);
  input.addEventListener('focus', update);
  input.addEventListener('blur', () => show([]));
  input.addEventListener('keydown', (e) => {
    if (menu.hidden || e.isComposing) return;
    if (e.key === 'Enter' && input.value.toLowerCase() === `/${shown[active].name}`) return show([]); // sends it
    if (e.key === 'ArrowDown') setActive((active + 1) % shown.length);
    else if (e.key === 'ArrowUp') setActive((active - 1 + shown.length) % shown.length);
    else if (e.key === 'Escape') show([]);
    else if (e.key === 'Tab' || e.key === 'Enter') pick(shown[active].name);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation(); // or Enter would send it
  });
  menu.addEventListener('pointerdown', (e) => e.preventDefault()); // keeps the cursor in the field
  menu.addEventListener('click', (e) => {
    const option = e.target.closest('[role="option"]');
    if (option) pick(COMMANDS[options.indexOf(option)].name);
  });
}
