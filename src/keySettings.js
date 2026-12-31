/**
 * Settings: the AIs that answer with the student's own key.
 * Add a key, test it, choose its model, change it or remove it.
 */

const SIGNS = {
  good: '<path d="M4 9.5l3.5 3.5L14 6" />',
  bad: '<path d="M5 5l8 8M13 5l-8 8" />',
  warn: '<path d="M9 4v6M9 13.5v.1" />',
  busy: '<path d="M9 5v4l3 2" />',
};
const OUTCOMES = {
  testing: () => ['busy', 'Testing...', 'This takes a few seconds.'],
  valid: ({ name }, { seconds }) => ['good', 'Valid.', `${name} answered in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`],
  invalid: ({ name }) => ['bad', 'Invalid.', `${name} does not accept this key. Copy it again, or make a new one.`],
  notFound: (ai, { model }) => ['bad', 'Model not found.', `The key works, but ${modelLabel(model || 'this model')} is gone. Pick another model.`],
  limit: () => ['warn', 'Limit reached.', 'The key works, but its limit is used up for now. Try again later.'],
  credit: ({ name }) => ['warn', 'No credit.', `The key works, but there is no credit left on your ${name} account.`],
  unreachable: ({ name }) => ['warn', 'No answer.', `${name} could not be reached, so the key was not tested. Check your internet and test again.`],
  problem: ({ name }) => ['warn', 'No answer.', `${name} has a problem right now, so the key was not tested. Try again later.`],
};

// "nvidia/nemotron-3-ultra-550b-a55b" is too long to read with its maker
export const modelLabel = (model) => model.replace(/^.*\//, '');

/**
 * @param {object} page what this needs from main.js
 */
export function createKeySettings({ list, form, addButton, providers, pickedModel, pickModel, reload, addMenu, showPicked, confirm }) {
  const select = form.querySelector('select');
  const field = form.querySelector('#key-input');
  const address = form.querySelector('#key-url');
  const save = form.querySelector('[type="submit"]');
  const remove = form.querySelector('#key-remove');
  const result = form.querySelector('.key-result');
  const byId = (id) => providers().find((ai) => ai.id === id);
  let hasMenu = false;

  function say(place, ai, outcome) {
    const [kind, word, more] = OUTCOMES[outcome.outcome](ai, outcome);
    place.className = `key-result ${kind}`;
    place.innerHTML = `<svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="9" r="8" stroke-width="1.5" />${SIGNS[kind]}</svg><span><b></b> <span></span></span>`;
    place.querySelector('b').textContent = word;
    place.querySelector('span span').textContent = more;
  }

  function sayPlain(text) {
    result.className = 'key-result bad';
    result.textContent = text;
  }

  // ===== The form =====
  function showProvider() {
    const { id, keyPage, starts, note, hasKey, url } = byId(select.value);
    const isOther = id === 'other';
    form.querySelector('#key-url-row').hidden = !isOther;
    address.value = isOther ? url : '';
    field.value = '';
    field.placeholder = starts;
    form.querySelector('#key-note').textContent = isOther
      ? 'For any AI that works like OpenAI. Ollama is at http://localhost:11434/v1 and LM Studio at http://localhost:1234/v1, both without a key.'
      : `${note}.`;
    const link = form.querySelector('#key-page');
    link.hidden = isOther;
    if (!isOther) link.href = keyPage;
    remove.hidden = !hasKey;
    result.replaceChildren();
  }

  function open(id) {
    const group = (label, items) => {
      const el = document.createElement('optgroup');
      el.label = label;
      el.append(...items.map((ai) => new Option(ai.name, ai.id)));
      return el;
    };
    const all = providers();
    const isOther = (ai) => ai.id === 'other';
    select.replaceChildren(
      group('Free to start', all.filter((ai) => !ai.isPaid)),
      group('Paid', all.filter((ai) => ai.isPaid && !isOther(ai))),
      group('Not in the list', all.filter(isOther)),
    );
    select.value = id || (all.find((ai) => !ai.hasKey) || all[0]).id;
    if (!hasMenu) addMenu(select, { note: (value) => (byId(value).hasKey ? 'Key saved' : '') });
    hasMenu = true;
    showPicked(select);
    form.hidden = false;
    addButton.textContent = 'Close';
    addButton.setAttribute('aria-expanded', 'true');
    showProvider();
    (select.value === 'other' ? address : field).focus();
  }

  function close() {
    form.hidden = true;
    field.value = '';
    addButton.textContent = 'Add a key';
    addButton.setAttribute('aria-expanded', 'false');
  }

  async function ask(method, path, body) {
    const response = await fetch(`/api/keys/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'The server did not answer.');
    return data;
  }

  async function saveKey() {
    const ai = byId(select.value);
    save.disabled = true;
    say(result, ai, { outcome: 'testing' });
    try {
      const outcome = await ask('POST', ai.id, { key: field.value, url: address.value });
      if (!outcome.saved) return say(result, ai, outcome);
      await reload();
      close();
      show(ai.id, outcome);
      addButton.focus();
    } catch (err) {
      sayPlain(err.message);
    } finally {
      save.disabled = false;
    }
  }

  async function removeKey() {
    const { id, name } = byId(select.value);
    const isSure = await confirm({
      title: id === 'other' ? 'Remove this address?' : `Remove your ${name} key?`,
      message: `${id === 'other' ? 'It' : name} cannot answer until you add it again. Your chats and sources stay.`,
      confirmText: 'Remove',
    });
    if (!isSure) return;
    try {
      await ask('DELETE', id);
      await reload();
      close();
      addButton.focus();
    } catch (err) {
      sayPlain(err.message);
    }
  }

  // ===== The list =====
  async function testKey(ai) {
    const row = list.querySelector(`[data-id="${ai.id}"]`);
    const button = row.querySelector('[data-action="test"]');
    const place = row.querySelector('.key-result');
    const model = pickedModel(ai);
    button.disabled = true;
    say(place, ai, { outcome: 'testing' });
    try {
      const outcome = { model, ...await ask('POST', `${ai.id}/test`, { model }) };
      if (ai.models.length === 0) await reload(); // the list of models may be there now
      show(ai.id, outcome);
    } catch (err) {
      place.className = 'key-result bad';
      place.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  }

  function draw() {
    const ready = providers().filter((ai) => ai.hasKey);
    list.replaceChildren(...ready.map((ai) => {
      const row = document.createElement('li');
      row.dataset.id = ai.id;
      row.innerHTML = `
        <div><strong></strong><p class="small"></p></div>
        <div class="ai-model"><label id="model-${ai.id}-label" for="model-${ai.id}-menu" hidden></label><select id="model-${ai.id}" hidden></select></div>
        <div class="key-actions">
          <button type="button" class="text-btn" data-action="test">Test key</button>
          <button type="button" class="text-btn" data-action="change">Change key</button>
        </div>
        <p class="key-result" role="status"></p>
      `;
      row.querySelector('strong').textContent = ai.name;
      row.querySelector('p').textContent = `${ai.note}.`;
      row.querySelector('label').textContent = `Model for ${ai.name}`;
      for (const button of row.querySelectorAll('button')) {
        button.setAttribute('aria-label', `${button.textContent}: ${ai.name}`);
        button.addEventListener('click', () => (button.dataset.action === 'test' ? testKey(ai) : open(ai.id)));
      }
      const models = row.querySelector('select');
      const labels = Map.groupBy(ai.models, modelLabel);
      const option = (model) => new Option(labels.get(modelLabel(model)).length > 1 ? model : modelLabel(model), model);
      const free = ai.id === 'openrouter' ? ai.models.filter((model) => model.endsWith(':free')) : [];
      if (free.length > 0) {
        for (const [label, items] of [['Free', free], ['Paid', ai.models.filter((model) => !free.includes(model))]]) {
          const group = document.createElement('optgroup');
          group.label = label;
          group.append(...items.map(option));
          if (items.length > 0) models.append(group);
        }
      } else models.append(...(ai.models.length > 0 ? ai.models.map(option) : [new Option('Not loaded', '')]));
      models.value = pickedModel(ai);
      models.addEventListener('change', () => { row.querySelector('.key-result').replaceChildren(); pickModel(ai, models.value); });
      return row;
    }));
    for (const models of list.querySelectorAll('select')) addMenu(models);
  }

  // Says under an AI what happened with its key
  function show(id, outcome) {
    const place = list.querySelector(`[data-id="${id}"] .key-result`);
    if (place) say(place, byId(id), outcome);
  }

  select.addEventListener('change', showProvider);
  addButton.addEventListener('click', () => (form.hidden ? open() : close()));
  remove.addEventListener('click', removeKey);
  form.addEventListener('submit', (e) => { e.preventDefault(); if (!save.disabled) saveKey(); });

  return { draw, open, show, test: (id) => testKey(byId(id)) };
}
