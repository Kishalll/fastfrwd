import { marked } from 'marked';
import DOMPurify from 'dompurify';

marked.setOptions({
  breaks: true,
  gfm: true,
});

// marked lets raw HTML through, and replies can echo text from captions or files.
// No pictures: loading one would tell its server about the chat.
function renderMarkdown(text) {
  return DOMPurify.sanitize(marked.parse(text), { FORBID_TAGS: ['img', 'picture', 'video', 'audio', 'style'] });
}

// ===== STATE =====
const state = {
  apiKey: '',
  session: null, // the open one: { id, name, ... }
  isDraft: false, // the New session page decides which session is open, none before its first source
  creating: null,
  chatId: null,
  isStreaming: false,
  isPlaylistProcessing: false,
  playlistPaused: false,
  cancelPlaylistInFlight: false,
  playlistAbortController: null,
  sources: [],
  playlistSnapshot: null,
  uploadSnapshot: null,
  modal: {
    active: null,
    lastFocused: null,
    onEscape: null,
  },
  confirmDialog: {
    resolve: null,
    lastFocused: null,
  },
  agents: [], // AI tools on this computer
  nvidiaModel: '',
};
let sourceSyncTimer = null;

// ===== DOM REFS =====
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const els = {
  newChat: $('#new-chat'),
  newSession: $('#new-session'),
  sessionTitle: $('#session-title'),
  sessionList: $('#session-list'),
  sessionsStatus: $('#sessions-status'),
  sessionName: $('#session-name'),
  newPlaylistUrl: $('#new-playlist-url'),
  newAddPlaylist: $('#new-add-playlist'),
  newUpload: $('#new-upload'),
  startChat: $('#start-chat'),
  startHint: $('#start-hint'),
  sideChats: $('#side-chats'),
  sourcesOwner: $('#sources-owner'),
  pastTitle: $('#past-title'),
  messages: $('#messages'),
  sideToggle: $('#side-toggle'),
  sideSources: $('#side-sources'),
  seeAll: $('#see-all'),
  starters: $('#starters'),
  askForm: $('#ask-form'),
  chatInput: $('#chat-input'),
  sendBtn: $('#send-btn'),
  sourceFilterRow: $('#source-filter-row'),
  sourceFilter: $('#source-filter'),
  engine: $('#engine'),
  mode: $('#mode'),
  keyMissing: $('#key-missing'),
  sourcesReady: $('#sources-ready'),
  playlistUrl: $('#playlist-url'),
  loadPlaylist: $('#load-playlist'),
  cancelPlaylist: $('#cancel-playlist'),
  retryPlaylist: $('#retry-playlist'),
  playlistStatus: $('#playlist-status'),
  playlistProgress: $('#playlist-progress'),
  videoList: $('#video-list'),
  dropZone: $('#drop-zone'),
  fileInput: $('#file-input'),
  browseFiles: $('#browse-files'),
  fileList: $('#file-list'),
  uploadStatus: $('#upload-status'),
  chatList: $('#chat-list'),
  chatsStatus: $('#chats-status'),
  aiList: $('#ai-list'),
  settingsStatus: $('#settings-status'),
  settingsKeyStatus: $('#settings-key-status'),
  settingsApiKeyInput: $('#settings-api-key-input'),
  settingsSaveKey: $('#settings-save-key'),
  settingsDeleteKey: $('#settings-delete-key'),
  settingsClearSources: $('#settings-clear-sources'),
  proof: $('#proof'),
  proofSource: $('#proof-source'),
  proofText: $('#proof-text'),
  proofLink: $('#proof-link'),
  proofClose: $('#proof-close'),
  resumeModal: $('#resume-modal'),
  resumeModalTitle: $('#resume-modal-title'),
  resumeNow: $('#resume-now'),
  resumeLater: $('#resume-later'),
  confirmModal: $('#confirm-modal'),
  confirmTitle: $('#confirm-title'),
  confirmMessage: $('#confirm-message'),
  confirmDetail: $('#confirm-detail'),
  confirmCancel: $('#confirm-cancel'),
  confirmAccept: $('#confirm-accept'),
  confirmAlt: $('#confirm-alt'),
};

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const VIEWS = { home: 'Home', sessions: 'Sessions', 'new-session': 'New session', chat: 'Chat', sources: 'Sources', 'past-chats': 'Past chats', settings: 'Settings' };
const IN_SESSION = ['chat', 'sources', 'past-chats'];
const SIDE_SOURCES = 8;
const DOUBLE_CLICK_MS = 350;
const PINNED_HEIGHT = 48; // the strip that stays of a question, same as in style.css
const LONG_QUESTION = 160; // longer ones are not written by hand
// The tag the AI puts after what it used, like [S2] or [S1, S3]
const CITATION = /\s*\[S\d+(?:\s*,\s*S?\d+)*\]/g;

// Real answers and captions for the homepage
const EXAMPLES = [
  {
    question: 'How much fits through the first path?',
    answer: '8 units. Every edge on the path has a limit, and the smallest one decides. Here the limits are 10, 8 and 10.',
    time: '1:51',
    video: 'Ford Fulkerson algorithm for Maximum Flow Problem Example',
    videoId: '3LG-My_MoWc',
    quote: '"...10 8 and 10 so here the bottleneck capacity will be eight, now let me add this flow through this path..."',
  },
  {
    question: 'What is the flow after the second path?',
    answer: '10 units. The first path carried 8 and the second adds 2 more.',
    time: '4:28',
    video: 'Ford Fulkerson algorithm for Maximum Flow Problem Example',
    videoId: '3LG-My_MoWc',
    quote: '"...so the flow has become 8 plus 2 is equal to 10, so now let me do this updates in the next instance of the graph..."',
  },
  {
    question: 'How does BFS remember where to go next?',
    answer: 'It keeps a queue. Neighbours it has not visited yet join at the back, and it always takes the next node from the front.',
    time: '4:31',
    video: 'Breadth First Search Algorithm Example',
    videoId: '6mgIsZZT-Sk',
    quote: '"...4 is having two other nodes 7 and 8 who are not visited, so I shall put this 7 and I shall make this one visited..."',
  },
];

const AI_NOTES = {
  opencode: 'Free models only',
  codex: 'Uses your ChatGPT plan',
  claude: 'Uses your Claude plan',
  antigravity: 'Uses your Google account',
};
const MODE_NOTES = {
  '': 'Explains step by step',
  code: 'Shows a working example first, then explains it',
  maths: 'Solves it in steps, then checks the result',
  theory: 'Explains the idea in words',
};

// ===== INIT =====
async function init() {
  setupEventListeners();
  await loadEngines();

  let problem = 'Could not reach the FastFrwd server. Start it, then reload this page.';
  try {
    const config = await (await fetch('/api/config')).json();
    if (config.hasKey && config.isValid) state.apiKey = '__env__'; // marker: key is on the server
    problem = config.hasKey && !config.isValid ? 'The saved NVIDIA key does not work. Paste a new one.' : '';
  } catch (e) { /* server not ready yet */ }

  syncApiKeyDependentUI();
  await showView();
  if (problem) showApiKeyPrompt(problem);
}

// ===== PAGES =====
async function showView() {
  const asked = location.hash.slice(1);
  const name = Object.hasOwn(VIEWS, asked) ? asked : 'home';
  // Reloaded, or came back from the New session page
  if (IN_SESSION.includes(name) && !state.session) return reopenSession();
  if (name === 'new-session' && state.isStreaming) return go('chat');
  if (name === 'new-session' && !state.isDraft) {
    leaveSession();
    state.isDraft = true;
  }
  if (IN_SESSION.includes(name)) state.isDraft = false;

  for (const view of $$('.view')) view.hidden = view.id !== `view-${name}`;
  for (const el of $$('.in-session')) el.hidden = !IN_SESSION.includes(name);
  $('#nav-app').hidden = IN_SESSION.includes(name);
  for (const link of $$('.top nav a, .brand')) {
    if (link.hash === `#${name}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = name === 'home' ? 'FastFrwd' : `${VIEWS[name]} - FastFrwd`;

  // The loading status shows on whichever page the sources are added from
  const isNew = name === 'new-session';
  (isNew ? $('#new-loading-slot') : $('#playlist-loading-slot')).append($('#playlist-loading'));
  (isNew ? $('#new-loading-slot') : $('#upload-status-slot')).append(els.uploadStatus);

  if (name === 'chat') scrollToBottom();
  if (name === 'settings') refreshSettingsKeyStatus();
  if (name === 'sessions' || name === 'settings') await loadSessions();
}

function go(name) {
  if (location.hash !== `#${name}`) history.pushState(null, '', `#${name}`);
  showView();
  window.scrollTo(0, 0);
  $('.view:not([hidden])')?.focus();
}

function showExample(i) {
  const example = EXAMPLES[i];
  $$('.example-tabs button').forEach((tab, n) => tab.setAttribute('aria-pressed', n === i));
  for (const el of $$('#example [data-part]')) el.textContent = example[el.dataset.part];
  $('#example [data-part="time"]').textContent = `Video ${example.time}`;
  $('#example-link').textContent = `Open video at ${example.time}`;
  $('#example-link').href = videoUrl(example.videoId, example.time);
}

// ===== SESSIONS =====
async function api(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || 'the server did not answer');
  return data;
}

// Where the sources and chats of the open session live on the server
const sessionUrl = (path = '') => `/api/sessions/${state.session.id}${path}`;

function setSession(session) {
  state.session = session;
  localStorage.setItem('open_session', session.id);
  showSessionName(session.name);
}

function showSessionName(name) {
  state.session.name = name;
  if (!els.sessionTitle.isContentEditable) els.sessionTitle.textContent = name; // not while it is being changed
  els.sourcesOwner.textContent = name;
  els.pastTitle.textContent = `Past chats in ${name}`;
}

// Forget everything on the page about the open session. The server pauses what it was loading.
function leaveSession() {
  state.playlistAbortController?.abort();
  clearTimeout(sourceSyncTimer);
  Object.assign(state, {
    session: null, isDraft: false, creating: null, isPlaylistProcessing: false, playlistPaused: false,
    cancelPlaylistInFlight: false, playlistAbortController: null, playlistSnapshot: null, uploadSnapshot: null,
  });
  for (const el of [els.videoList, els.fileList, els.playlistStatus, els.uploadStatus, els.chatsStatus]) el.replaceChildren();
  for (const field of [els.playlistUrl, els.newPlaylistUrl, els.sessionName]) field.value = '';
  updatePlaylistControls();
  updateKnowledgeStats([]);
  switchToChat(crypto.randomUUID(), { messages: [] });
}

/**
 * Open a session at one of its chats, or at the last used one
 */
async function openSession(id, chatId) {
  const { session } = await api('POST', `/api/sessions/${encodeURIComponent(id)}/open`);
  leaveSession();
  setSession(session);
  const [chats] = await Promise.all([loadChats(), refreshKnowledgeAndSnapshots(false)]);
  if (state.session !== session) return;
  const newest = chats[0]?.id;
  if (chatId || newest) await showChat(chatId || newest).catch(() => newest && showChat(newest));
}

async function reopenSession() {
  try {
    await openSession(localStorage.getItem('open_session'), localStorage.getItem('chat_id'));
  } catch (e) {
    go('sessions');
    return;
  }
  await showView();
  maybeShowResumeModal();
}

// The New session page only creates one once there is something to put in it
async function ensureSession() {
  if (state.session) return;
  state.creating ||= api('POST', '/api/sessions', { name: els.sessionName.value });
  try {
    const { session } = await state.creating;
    if (!state.session) setSession(session);
  } finally {
    state.creating = null;
  }
}

async function saveDraftName() {
  const name = els.sessionName.value.trim();
  if (!state.isDraft || !state.session || !name) return;
  try {
    const { session } = await api('PATCH', sessionUrl(), { name });
    showSessionName(session.name);
  } catch (err) {
    setStatus(els.uploadStatus, `Could not save the name: ${err.message}`, 'error');
  }
}

async function loadSessions() {
  let sessions = [];
  try {
    ({ sessions } = await api('GET', '/api/sessions'));
  } catch (err) {
    setStatus(els.sessionsStatus, `Could not load your sessions: ${err.message}`, 'error');
  }
  els.settingsClearSources.disabled = !sessions.some(({ videos, files }) => videos + files > 0);
  els.sessionList.replaceChildren(...sessions.map(sessionCard));

  const add = document.createElement('li');
  add.className = 'session-new';
  add.innerHTML = '<a href="#new-session">Start a new session</a>';
  els.sessionList.append(add);
}

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const describeSources = ({ videos, files }) => [videos && plural(videos, 'video'), files && plural(files, 'file')].filter(Boolean).join(' and ');

function sessionCard(session) {
  const { id, name, updatedAt, chats } = session;
  const card = document.createElement('li');
  card.className = 'session-card';
  card.innerHTML = `
    <h2 class="hand renamable" tabindex="0" title="Double-click to rename"></h2>
    <p class="holds"><span></span><br><span></span></p>
    <p class="small"></p>
    <div class="session-foot">
      <button type="button" class="btn btn-primary" data-action="open">Open</button>
      <button type="button" class="text-btn" data-action="delete">Delete</button>
    </div>
  `;
  const title = card.querySelector('h2');
  title.textContent = name;
  const [sources, count] = card.querySelectorAll('.holds span');
  sources.textContent = describeSources(session) || 'No sources yet';
  count.textContent = chats ? plural(chats, 'chat') : 'No chats yet';
  card.querySelector('.small').textContent = `Last used ${whenText(updatedAt).replace(/^(Today|Yesterday)/, (day) => day.toLowerCase())}`;
  const nameButtons = () => {
    for (const button of card.querySelectorAll('button')) button.setAttribute('aria-label', `${button.textContent}: ${session.name}`);
  };
  nameButtons();
  makeRenamable(title, () => ({
    name: session.name,
    save: async (newName) => {
      session.name = await renameSession(id, newName);
      nameButtons();
      return session.name;
    },
  }));
  const run = async (action) => {
    if (els.sessionList.inert) return; // one at a time
    els.sessionsStatus.replaceChildren();
    els.sessionList.inert = true;
    try {
      await action(session);
    } catch (err) {
      setStatus(els.sessionsStatus, `That did not work: ${err.message}`, 'error');
    } finally {
      els.sessionList.inert = state.isStreaming;
    }
  };

  // The whole card opens the session
  let wasEditing = false;
  let opening;
  card.addEventListener('pointerdown', () => { wasEditing = title.isContentEditable; }, true);
  card.addEventListener('click', ({ target, detail }) => {
    clearTimeout(opening);
    if (target.closest('[data-action="delete"]')) return run(deleteFromList);
    if (target.closest('[data-action="open"]')) return run(openFromList);
    // This click ended a rename, or selected some text
    if (wasEditing || !getSelection().isCollapsed) return;
    if (target !== title) return run(openFromList);
    // On the name a second click can follow, to rename it
    if (detail === 1) opening = setTimeout(() => { if (card.isConnected) run(openFromList); }, DOUBLE_CLICK_MS);
  });
  return card;
}

async function openFromList({ id }) {
  // Still open: nothing to load again, and nothing that is loading gets interrupted
  const isOpen = state.session?.id === id;
  if (!isOpen) await openSession(id);
  go('chat');
  if (!isOpen) maybeShowResumeModal();
}

async function renameSession(id, name) {
  const { session } = await api('PATCH', `/api/sessions/${id}`, { name });
  if (state.session?.id === id) showSessionName(session.name);
  return session.name;
}

// Double-click a name, or press F2 on it, to type a new one in its place.
// getItem returns the current name and how to save another, or null when there is nothing to rename.
function makeRenamable(el, getItem) {
  const isButton = el.nodeName === 'BUTTON';
  let isEditing = false;

  const start = () => {
    const item = getItem();
    if (isEditing || !item) return;
    isEditing = true;
    let isCancelled = false;
    // Text inside a button cannot be edited well, so a box takes its place
    const box = isButton ? document.createElement('div') : el;
    if (isButton) {
      box.className = 'renamable';
      box.textContent = item.name;
      el.after(box);
      el.hidden = true;
    }
    box.contentEditable = 'plaintext-only';
    box.focus();
    getSelection().selectAllChildren(box);

    box.onkeydown = (e) => {
      if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return;
      e.preventDefault();
      e.stopImmediatePropagation(); // or Enter would start again
      isCancelled = e.key === 'Escape';
      box.blur();
      if (isButton) el.focus();
    };
    // Clicking somewhere else saves too
    box.onblur = async () => {
      box.onkeydown = null;
      box.onblur = null;
      const name = box.textContent.replace(/\s+/g, ' ').trim();
      if (isButton) {
        box.remove();
        el.hidden = false;
      } else {
        box.removeAttribute('contenteditable');
        box.scrollLeft = 0;
      }
      isEditing = false;
      const isNew = !isCancelled && name && name !== item.name;
      el.textContent = isNew ? name : item.name;
      if (!isNew) return;
      try {
        el.textContent = await item.save(name);
      } catch (err) {
        el.textContent = item.name;
        showConfirmDialog({ title: 'Could not save the new name', message: `The old name stays. Reason: ${err.message}.`, tone: 'normal', confirmText: 'Ok' });
      }
    };
  };
  el.addEventListener('dblclick', start);
  el.addEventListener('keydown', (e) => {
    if (isEditing || (e.key !== 'F2' && (isButton || e.key !== 'Enter'))) return;
    e.preventDefault();
    start();
  });
}

async function deleteFromList(session) {
  const holds = [describeSources(session), session.chats && plural(session.chats, 'chat')].filter(Boolean).join(' and ');
  const confirmed = await showConfirmDialog({
    title: 'Delete this session?',
    message: holds ? `Its ${holds} are gone for good. Your other sessions stay.` : 'It is still empty. Your other sessions stay.',
    detail: session.name,
    confirmText: 'Delete session',
  });
  if (!confirmed) return;

  await api('DELETE', `/api/sessions/${session.id}`);
  if (state.session?.id === session.id) leaveSession();
  await loadSessions();
  setStatus(els.sessionsStatus, 'Session deleted.', 'success');
  els.sessionList.inert = false;
  els.sessionList.querySelector('button, a').focus(); // the button that had focus is gone
}

// AI tools on this computer that can answer instead of NVIDIA
async function loadEngines() {
  try {
    ({ agents: state.agents, nvidiaModel: state.nvidiaModel } = await (await fetch('/api/engines')).json());
  } catch (e) { /* NVIDIA still works */ }

  els.engine.replaceChildren(new Option('NVIDIA', ''), ...state.agents.map(({ id, name }) => new Option(name, id)));
  // Before the redesign the model was saved along with it, as "codex:gpt-6-luna"
  const saved = (localStorage.getItem('engine') || '').split(':')[0];
  els.engine.value = state.agents.some(({ id }) => id === saved) ? saved : '';
  showPicked(els.engine);
}

function pickedModel({ id, models }) {
  const saved = localStorage.getItem(`model_${id}`);
  return models.includes(saved) ? saved : models[0];
}

// The model without its maker and size, "nvidia/nemotron-3-ultra-550b-a55b" is too long to read
function modelName(id) {
  const agent = state.agents.find((a) => a.id === id);
  return agent ? pickedModel(agent).replace(/^opencode\//, '') : state.nvidiaModel.replace(/^.*\/|-\d+b(-.*)?$/g, '');
}

// "codex:gpt-6-luna" for an AI tool, empty for NVIDIA
function pickedEngine() {
  const agent = state.agents.find(({ id }) => id === els.engine.value);
  return agent ? `${agent.id}:${pickedModel(agent)}` : '';
}

function renderAiList() {
  const row = (name, note) => {
    const li = document.createElement('li');
    li.innerHTML = '<div><strong></strong><p class="small"></p></div>';
    li.querySelector('strong').textContent = name;
    li.querySelector('p').textContent = note;
    return li;
  };
  els.aiList.replaceChildren(
    row('NVIDIA', hasApiKey() ? 'Connected. The fastest.' : 'Needs a key, see NVIDIA key.'),
    ...state.agents.map((agent) => {
      const li = row(agent.name, AI_NOTES[agent.id] || '');
      const box = document.createElement('div');
      box.className = 'ai-model';
      box.innerHTML = `<label id="model-${agent.id}-label" for="model-${agent.id}-menu">Model</label><select id="model-${agent.id}" hidden></select>`;
      box.firstElementChild.setAttribute('aria-label', `Model for ${agent.name}`);
      const select = box.lastElementChild;
      select.append(...agent.models.map((model) => new Option(model.replace(/^opencode\//, ''), model)));
      select.value = pickedModel(agent);
      select.addEventListener('change', () => localStorage.setItem(`model_${agent.id}`, select.value));
      li.append(box);
      return li;
    }),
  );
  for (const select of els.aiList.querySelectorAll('select')) addMenu(select);
}

async function refreshKnowledgeAndSnapshots(showResumePrompt) {
  await Promise.all([loadSources(), loadPendingSnapshots()]);
  if (showResumePrompt) maybeShowResumeModal();
}

// Asks for a key where it can be pasted
function showApiKeyPrompt(message) {
  go('settings');
  setStatus(els.settingsStatus, message, 'error');
  els.settingsApiKeyInput.focus();
}

function showResumeModal(title) {
  els.resumeModalTitle.textContent = title;
  activateModal(els.resumeModal, {
    initialFocus: els.resumeNow,
    onEscape: deferHeldJobs,
  });
}

function hideResumeModal() {
  deactivateModal(els.resumeModal, { restoreFocus: true });
}

function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
    if (!(el instanceof HTMLElement)) return false;
    if (el.hasAttribute('hidden')) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

function activateModal(modalEl, options = {}) {
  if (!modalEl) return;

  if (state.modal.active && state.modal.active !== modalEl) {
    deactivateModal(state.modal.active, { restoreFocus: false });
  }

  state.modal.lastFocused = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
  state.modal.active = modalEl;
  state.modal.onEscape = typeof options.onEscape === 'function' ? options.onEscape : null;

  modalEl.classList.remove('hidden');
  modalEl.setAttribute('aria-hidden', 'false');

  const focusable = getFocusableElements(modalEl);
  const preferred = options.initialFocus;
  const target = preferred && !preferred.disabled ? preferred : focusable[0] || null;
  if (target && typeof target.focus === 'function') {
    target.focus();
  } else {
    const card = modalEl.querySelector('.modal-card');
    if (card instanceof HTMLElement) card.focus();
  }

  document.removeEventListener('keydown', handleModalKeydown, true);
  document.addEventListener('keydown', handleModalKeydown, true);
}

function deactivateModal(modalEl, options = {}) {
  if (!modalEl) return;

  modalEl.classList.add('hidden');
  modalEl.setAttribute('aria-hidden', 'true');

  if (state.modal.active === modalEl) {
    const restoreTarget = state.modal.lastFocused;
    state.modal.active = null;
    state.modal.onEscape = null;
    state.modal.lastFocused = null;
    document.removeEventListener('keydown', handleModalKeydown, true);

    if (options.restoreFocus && restoreTarget && typeof restoreTarget.focus === 'function') {
      restoreTarget.focus();
    }
  }
}

// Resolves to true, false, or 'alt' when the optional third button is used
function showConfirmDialog({
  title,
  message,
  detail = '',
  confirmText = 'Confirm',
  altText = '',
  tone = 'danger',
} = {}) {
  if (!els.confirmModal) return Promise.resolve(false);

  if (state.confirmDialog.resolve) {
    closeConfirmDialog(false);
  }

  state.confirmDialog.lastFocused = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;

  els.confirmTitle.textContent = title || 'Confirm action';
  els.confirmMessage.textContent = message || 'This needs your confirmation.';
  els.confirmAccept.textContent = confirmText;
  els.confirmAlt.textContent = altText;
  els.confirmAlt.style.display = altText ? '' : 'none';
  els.confirmAccept.classList.toggle('btn-danger', tone === 'danger');
  els.confirmAccept.classList.toggle('btn-primary', tone !== 'danger');

  if (detail) {
    els.confirmDetail.textContent = detail;
    els.confirmDetail.classList.remove('hidden');
  } else {
    els.confirmDetail.textContent = '';
    els.confirmDetail.classList.add('hidden');
  }

  els.confirmModal.classList.remove('hidden');
  els.confirmModal.setAttribute('aria-hidden', 'false');
  els.confirmCancel.focus();

  document.removeEventListener('keydown', handleConfirmKeydown, true);
  document.addEventListener('keydown', handleConfirmKeydown, true);

  return new Promise((resolve) => {
    state.confirmDialog.resolve = resolve;
  });
}

function closeConfirmDialog(result) {
  if (!els.confirmModal) return;

  const resolve = state.confirmDialog.resolve;
  state.confirmDialog.resolve = null;
  els.confirmModal.classList.add('hidden');
  els.confirmModal.setAttribute('aria-hidden', 'true');
  document.removeEventListener('keydown', handleConfirmKeydown, true);

  const restoreTarget = state.confirmDialog.lastFocused;
  state.confirmDialog.lastFocused = null;
  if (restoreTarget && typeof restoreTarget.focus === 'function') {
    restoreTarget.focus();
  }

  if (resolve) resolve(result);
}

function handleConfirmKeydown(event) {
  if (!state.confirmDialog.resolve || !els.confirmModal) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeConfirmDialog(false);
    return;
  }

  if (event.key !== 'Tab') return;
  event.stopPropagation();

  const focusable = getFocusableElements(els.confirmModal);
  if (focusable.length === 0) {
    event.preventDefault();
    els.confirmModal.querySelector('.confirm-card')?.focus();
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;

  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

function handleModalKeydown(event) {
  if (state.confirmDialog.resolve) return;

  const modalEl = state.modal.active;
  if (!modalEl) return;

  if (event.key === 'Escape') {
    if (typeof state.modal.onEscape === 'function') {
      event.preventDefault();
      state.modal.onEscape();
    }
    return;
  }

  if (event.key !== 'Tab') return;

  const focusable = getFocusableElements(modalEl);
  if (focusable.length === 0) {
    event.preventDefault();
    const card = modalEl.querySelector('.modal-card');
    if (card instanceof HTMLElement) card.focus();
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;

  if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

function maybeShowResumeModal() {
  const { pending: videos, canResume: hasVideos } = state.playlistSnapshot || {};
  const { pending: files, canResume: hasFiles } = state.uploadSnapshot || {};
  const parts = [];
  if (hasVideos) parts.push(plural(videos.heldVideos + videos.pendingVideos, 'video'));
  if (hasFiles) parts.push(plural(files.heldFiles + files.pendingFiles, 'file'));
  if (parts.length === 0) return;

  const isOne = parts.length === 1 && parts[0].startsWith('1 ');
  showResumeModal(`${parts.join(' and ')} ${isOne ? 'is' : 'are'} not loaded yet`);
}

async function resumeHeldJobs() {
  hideResumeModal();

  if (state.playlistSnapshot?.canResume) {
    let playlistResumed = await resumePlaylist();
    if (!playlistResumed) {
      await new Promise(r => setTimeout(r, 1200));
      playlistResumed = await resumePlaylist();
    }
  }

  if (state.uploadSnapshot?.canResume) {
    await resumeFiles();
  }

  await refreshKnowledgeAndSnapshots(false);
}

async function deferHeldJobs() {
  hideResumeModal();

  const requests = [];
  if (state.playlistSnapshot?.canResume) {
    requests.push(fetch(sessionUrl('/playlist/defer'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: state.apiKey }),
    }));
  }
  if (state.uploadSnapshot?.canResume) {
    requests.push(fetch(sessionUrl('/upload/defer'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: state.apiKey }),
    }));
  }

  try {
    if (requests.length > 0) await Promise.all(requests);
  } catch {
    // ignore defer errors
  }

  await refreshKnowledgeAndSnapshots(false);
}

// ===== EVENT LISTENERS =====
function setupEventListeners() {
  window.addEventListener('hashchange', showView);
  window.addEventListener('popstate', showView);

  // Keys
  els.settingsSaveKey.addEventListener('click', saveSettingsApiKey);
  els.settingsApiKeyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveSettingsApiKey(); });
  els.settingsDeleteKey.addEventListener('click', deleteSettingsApiKey);
  els.settingsClearSources.addEventListener('click', clearAllSourcesFromSettings);

  // Pop-ups
  els.confirmCancel.addEventListener('click', () => closeConfirmDialog(false));
  els.confirmAccept.addEventListener('click', () => closeConfirmDialog(true));
  els.confirmAlt.addEventListener('click', () => closeConfirmDialog('alt'));
  els.resumeNow.addEventListener('click', resumeHeldJobs);
  els.resumeLater.addEventListener('click', deferHeldJobs);
  els.proofClose.addEventListener('click', () => els.proof.close());
  els.proof.addEventListener('click', (e) => { if (e.target === els.proof) els.proof.close(); }); // the backdrop

  // Home
  $$('.example-tabs button').forEach((tab, i) => tab.addEventListener('click', () => showExample(i)));
  showExample(0);

  // Sessions
  els.newSession.addEventListener('click', () => { state.isDraft = false; }); // always an empty form
  els.sessionName.addEventListener('change', saveDraftName);
  makeRenamable(els.sessionTitle, () => {
    if (!state.session) return null;
    const { id, name } = state.session;
    return { name, save: (newName) => renameSession(id, newName) };
  });
  els.newAddPlaylist.addEventListener('click', loadPlaylist);
  els.newPlaylistUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadPlaylist(); });
  els.newUpload.addEventListener('click', () => els.fileInput.click());
  els.startChat.addEventListener('click', () => { go('chat'); els.chatInput.focus(); });

  // Playlist
  els.loadPlaylist.addEventListener('click', loadPlaylist);
  els.cancelPlaylist.addEventListener('click', cancelPlaylistProcessing);
  els.retryPlaylist.addEventListener('click', retryPausedPlaylist);
  els.playlistUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadPlaylist(); });
  els.videoList.addEventListener('click', onVideoRowActionClick);

  // Files
  els.browseFiles.addEventListener('click', (e) => { e.stopPropagation(); els.fileInput.click(); });
  els.dropZone.addEventListener('click', (e) => {
    if (e.target.closest('button')) return; // don't double-trigger from button
    els.fileInput.click();
  });
  els.fileInput.addEventListener('change', handleFileSelect);
  els.dropZone.addEventListener('dragover', (e) => { e.preventDefault(); els.dropZone.classList.add('dragover'); });
  els.dropZone.addEventListener('dragleave', () => els.dropZone.classList.remove('dragover'));
  els.dropZone.addEventListener('drop', handleFileDrop);
  els.fileList.addEventListener('click', onFileRowActionClick);

  // Chat
  els.askForm.addEventListener('submit', (e) => { e.preventDefault(); sendMessage(); });
  els.chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  });
  els.chatInput.addEventListener('input', autoResizeTextarea);
  els.sideToggle.addEventListener('click', () => showSide(els.sideToggle.getAttribute('aria-expanded') === 'false'));
  showSide(localStorage.getItem('side') !== 'closed');
  // On a phone the page scrolls, not the messages. Capture sees both.
  document.addEventListener('scroll', () => { pinFrame ||= requestAnimationFrame(shrinkQuestions); }, { capture: true, passive: true });
  els.engine.addEventListener('change', () => {
    localStorage.setItem('engine', els.engine.value);
    syncApiKeyDependentUI();
  });
  els.sourceFilter.addEventListener('change', renderSideSources);
  addMenu(els.sourceFilter);
  addMenu(els.engine, { note: modelName, footer: 'Models of the other AIs can be changed in <a href="#settings">Settings</a>.' });
  addMenu(els.mode, { note: (mode) => MODE_NOTES[mode] });
  els.sideSources.addEventListener('click', onSideSourceClick);
  els.starters.addEventListener('click', handleStarterPromptClick);
  els.newChat.addEventListener('click', startNewChat);
  els.sideChats.addEventListener('click', onChatListClick);
  els.chatList.addEventListener('click', onChatListClick);
}

function handleStarterPromptClick(event) {
  const { prompt } = event.target.closest('button')?.dataset || {};
  if (!prompt) return;
  els.chatInput.value = prompt;
  autoResizeTextarea();
  els.chatInput.focus();
}

// ===== API KEY =====
function hasApiKey() {
  return Boolean(state.apiKey);
}

function syncApiKeyDependentUI() {
  els.keyMissing.hidden = hasApiKey() || Boolean(els.engine.value);
  renderAiList();
}

async function refreshSettingsKeyStatus() {
  let config = {};
  let text = 'Could not check the key right now.';
  try {
    config = await (await fetch('/api/config')).json();
    if (!config.hasKey) text = 'No key saved yet. Get a free one at build.nvidia.com.';
    else if (!config.isValid) text = 'The saved key does not work.';
    else text = config.reason || `Saved, ends in ${config.keyPreview.slice(-4)}. It stays on this computer.`;
  } catch (e) { /* server not ready yet */ }
  els.settingsKeyStatus.textContent = text;
  els.settingsDeleteKey.disabled = !config.hasKey;
}

async function saveApiKeyToServer(key) {
  const response = await fetch('/api/config/api-key', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey: key }),
  });
  const raw = await response.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(raw || `API request failed (${response.status})`);
  }

  if (!response.ok || data.error) {
    throw new Error(data.error || 'Could not save the key');
  }

  return data;
}

async function removeApiKeyFromServer() {
  const response = await fetch('/api/config/api-key', {
    method: 'DELETE',
  });
  const raw = await response.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(raw || `API request failed (${response.status})`);
  }

  if (!response.ok || data.error) {
    throw new Error(data.error || 'Could not delete the key');
  }

  return data;
}

async function saveSettingsApiKey() {
  const key = els.settingsApiKeyInput?.value.trim() || '';
  if (!key) {
    setStatus(els.settingsStatus, 'Paste your NVIDIA key first.', 'error');
    return;
  }

  els.settingsSaveKey.disabled = true;
  setStatus(els.settingsStatus, 'Checking the key...');

  try {
    await saveApiKeyToServer(key);
    state.apiKey = '__env__';
    syncApiKeyDependentUI();
    els.settingsApiKeyInput.value = '';
    setStatus(els.settingsStatus, 'The new key works and is saved.', 'success');
    await refreshSettingsKeyStatus();
    await refreshKnowledgeAndSnapshots(false);
  } catch (err) {
    setStatus(els.settingsStatus, err.message, 'error');
  } finally {
    els.settingsSaveKey.disabled = false;
  }
}

async function deleteSettingsApiKey() {
  const confirmed = await showConfirmDialog({
    title: 'Delete your NVIDIA key?',
    message: 'NVIDIA cannot answer until you add a key again. Your chats and sources stay.',
    confirmText: 'Delete key',
  });
  if (!confirmed) return;

  els.settingsDeleteKey.disabled = true;
  setStatus(els.settingsStatus, 'Deleting the key...');

  try {
    await removeApiKeyFromServer();
    state.apiKey = '';
    syncApiKeyDependentUI();
    setStatus(els.settingsStatus, 'The key is deleted.', 'success');
    await refreshSettingsKeyStatus();
  } catch (err) {
    setStatus(els.settingsStatus, err.message, 'error');
    await refreshSettingsKeyStatus();
  }
}

function requireApiKey() {
  if (hasApiKey()) return true;
  showApiKeyPrompt('NVIDIA needs a key before it can answer. Paste one here, or pick another AI under "Answer with".');
  return false;
}

// Rate limits and other errors must not ask for a new key
function isApiKeyIssue(message) {
  return /API error \((401|403)\)|API key is required/i.test(String(message || ''));
}

function handleApiKeyFailure() {
  state.apiKey = '';
  syncApiKeyDependentUI();
  showApiKeyPrompt('NVIDIA did not accept the saved key. Paste a new one.');
}

// ===== PLAYLIST LOADING =====
async function loadPlaylist() {
  if (state.isPlaylistProcessing) return;
  const field = $('#view-new-session').hidden ? els.playlistUrl : els.newPlaylistUrl;
  const url = field.value.trim();
  if (!url) {
    setStatus(els.playlistStatus, 'Paste a YouTube playlist or a video link first.', 'error');
    field.focus();
    return;
  }

  const normalizedUrl = normalizePlaylistUrl(url);
  if (!normalizedUrl) {
    setStatus(
      els.playlistStatus,
      'This is not a playlist link. Open the playlist on YouTube and copy that link, it has "list=" in it.',
      'error'
    );
    field.focus();
    return;
  }

  try {
    await ensureSession();
  } catch (err) {
    setStatus(els.playlistStatus, `Could not start the session: ${err.message}`, 'error');
    return;
  }
  setStatus(els.playlistStatus, 'Looking up the videos...');
  await streamPlaylistRequest('/playlist/load', { url: normalizedUrl, apiKey: state.apiKey });
}

function normalizePlaylistUrl(input) {
  if (!input) return null;

  const candidates = [input];
  if (!/^https?:\/\//i.test(input)) {
    candidates.push(`https://${input}`);
  }

  for (const raw of candidates) {
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname.toLowerCase();
      const isYoutubeHost =
        host === 'youtube.com'
        || host === 'www.youtube.com'
        || host === 'm.youtube.com'
        || host === 'music.youtube.com'
        || host === 'youtu.be';

      if (!isYoutubeHost) continue;

      const playlistId = parsed.searchParams.get('list');
      if (!playlistId || playlistId.trim().length === 0) continue;

      return parsed.toString();
    } catch {
      // Try next candidate
    }
  }

  return null;
}

async function resumePlaylist() {
  return streamPlaylistRequest('/playlist/resume', { apiKey: state.apiKey });
}

async function resumeFiles() {
  const { session } = state;
  try {
    setStatus(els.uploadStatus, 'Resuming paused file processing...');
    const response = await fetch(sessionUrl('/upload/resume'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: state.apiKey }),
    });

    const data = await response.json();
    if (!response.ok || data.error) {
      throw new Error(data.error || 'Could not resume paused files');
    }
    if (state.session !== session) return;

    if (Array.isArray(data.items)) {
      data.items.forEach(item => hydrateFileItemFromSnapshot(item));
    }

    setStatus(els.uploadStatus, 'Paused files finished processing.', 'success');
    await loadPendingSnapshots();
    await loadSources();
  } catch (err) {
    if (state.session !== session) return;
    setStatus(els.uploadStatus, `Could not resume files: ${err.message}`, 'error');
    if (isApiKeyIssue(err.message)) handleApiKeyFailure();
  }
}

async function loadPendingSnapshots() {
  const { session } = state;
  if (!session) return;
  try {
    const [playlistRes, uploadRes] = await Promise.all([
      fetch(sessionUrl('/playlist/pending')),
      fetch(sessionUrl('/upload/pending')),
    ]);

    const playlist = playlistRes.ok ? await playlistRes.json() : null;
    const upload = uploadRes.ok ? await uploadRes.json() : null;
    if (state.session !== session) return;
    state.playlistSnapshot = playlist;
    state.uploadSnapshot = upload;

    if (!state.playlistSnapshot?.canResume) {
      state.playlistPaused = false;
    }

    if (state.playlistPaused) {
      state.isPlaylistProcessing = false;
    } else {
      state.isPlaylistProcessing = !!state.playlistSnapshot?.running;
      if (!state.isPlaylistProcessing && !!state.playlistSnapshot?.canResume) {
        state.playlistPaused = true;
      }
    }

    updatePlaylistControls();
    hydratePendingStates();
  } catch {
    if (state.session !== session) return;
    state.playlistSnapshot = null;
    state.uploadSnapshot = null;
    state.isPlaylistProcessing = false;
    state.playlistPaused = false;
    updatePlaylistControls();
  }
}

function updatePlaylistControls() {
  const isProcessing = state.isPlaylistProcessing;

  els.loadPlaylist.disabled = isProcessing;
  els.newAddPlaylist.disabled = isProcessing;
  els.cancelPlaylist.hidden = !isProcessing;
  els.cancelPlaylist.disabled = state.cancelPlaylistInFlight;
  els.cancelPlaylist.textContent = state.cancelPlaylistInFlight ? 'Pausing...' : 'Pause';
  els.retryPlaylist.hidden = isProcessing || !state.playlistPaused;
  els.retryPlaylist.disabled = state.cancelPlaylistInFlight;
  if (!isProcessing) els.playlistProgress.hidden = true;
}

// The server reports a video once it is finished, so the next waiting one is being loaded
function showLoading(done, total) {
  const next = Array.from(els.videoList.children).find((row) => row.dataset.status === 'pending');
  if (!next) return;
  updateVideoItem(next.id.replace('video-', ''), 'processing');
  setStatus(els.playlistStatus, `Loading video ${done + 1} of ${total}: ${next.querySelector('.video-title').textContent}`);
  els.playlistProgress.hidden = false;
  els.playlistProgress.replaceChildren(...Array.from({ length: Math.min(total, 30) }, (_, i) => {
    const box = document.createElement('i');
    box.classList.toggle('full', i < Math.round((done / total) * Math.min(total, 30)));
    return box;
  }));
}

function markRemainingPlaylistItemsHeld() {
  Array.from(els.videoList.children).forEach((row) => {
    const status = row.dataset.status;
    if (status !== 'pending' && status !== 'processing' && status !== 'embedding') return;

    const videoId = row.id.replace('video-', '');
    if (!videoId) return;
    updateVideoItem(videoId, 'held');
  });
}

async function cancelPlaylistProcessing() {
  if (!state.isPlaylistProcessing || state.cancelPlaylistInFlight) return;

  state.cancelPlaylistInFlight = true;
  updatePlaylistControls();

  try {
    setStatus(els.playlistStatus, 'Pausing...');
    const response = await fetch(sessionUrl('/playlist/defer'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: state.apiKey }),
    });

    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }

    if (!response.ok || data.error) {
      throw new Error(data.error || 'the server did not answer');
    }

    if (state.playlistAbortController) {
      state.playlistAbortController.abort();
    }

    state.playlistPaused = true;
    state.isPlaylistProcessing = false;
    updatePlaylistControls();
    markRemainingPlaylistItemsHeld();
    if (Array.isArray(data.pending?.items)) {
      data.pending.items.forEach(hydrateVideoItemFromSnapshot);
    }

    setStatus(els.playlistStatus, 'Paused. The videos that are ready can already be asked about.');
    await loadSources();
  } catch (err) {
    setStatus(els.playlistStatus, `Could not pause: ${err.message}`, 'error');
    if (isApiKeyIssue(err.message)) handleApiKeyFailure();
  } finally {
    state.cancelPlaylistInFlight = false;
    updatePlaylistControls();
  }
}

async function retryPausedPlaylist() {
  if (state.isPlaylistProcessing || state.cancelPlaylistInFlight) return;
  state.playlistPaused = false;
  updatePlaylistControls();
  setStatus(els.playlistStatus, 'Continuing...');

  const resumed = await resumePlaylist();
  if (resumed) return;

  await loadPendingSnapshots();
  if (state.playlistSnapshot?.canResume) {
    state.playlistPaused = true;
    updatePlaylistControls();
  }
}

async function streamPlaylistRequest(endpoint, payload) {
  const { session } = state;
  let success = false;
  state.playlistPaused = false;
  state.isPlaylistProcessing = true;
  state.playlistAbortController = new AbortController();
  updatePlaylistControls();

  els.videoList.innerHTML = '';

  try {
    const response = await fetch(sessionUrl(endpoint), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: state.playlistAbortController.signal,
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const text = await response.text();
      let message = `Request failed (${response.status})`;
      try {
        const parsed = text ? JSON.parse(text) : {};
        message = parsed.error || parsed.message || message;
      } catch {
        if (text) message = text;
      }
      throw new Error(message);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done || state.session !== session) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.startsWith('data: ')) {
          try {
            const data = JSON.parse(line.slice(6));
            handlePlaylistEvent(data);
          } catch (e) { /* skip */ }
        }
      }
    }
    success = true;
  } catch (err) {
    if (err?.name !== 'AbortError' && state.session === session) {
      setStatus(els.playlistStatus, `Could not load this playlist: ${err.message}`, 'error');
      if (isApiKeyIssue(err.message)) {
        handleApiKeyFailure();
      }
    }
  }

  if (state.session !== session) return false;
  state.playlistAbortController = null;
  state.isPlaylistProcessing = false;
  updatePlaylistControls();
  await refreshKnowledgeAndSnapshots(false);
  return success;
}

function handlePlaylistEvent(data) {
  if (data.videoCount !== undefined && data.videos) {
    setStatus(els.playlistStatus, `Found ${data.videoCount} videos in "${data.title}".`);
    data.videos.forEach((v) => {
      addVideoItem(v.id, v.title, v.duration, v.status || 'pending');
      if (v.message) updateVideoItem(v.id, v.status || 'pending', v.message);
    });
    showLoading(data.videos.filter((v) => v.status === 'done' || v.status === 'failed').length, data.videoCount);
    return;
  }

  if (data.videoId && data.status) {
    updateVideoItem(data.videoId, data.status, data.message);
    if (data.processed !== undefined) {
      showLoading(data.processed, data.total);
    }
    if (['done', 'failed', 'skipped'].includes(data.status)) scheduleSourceSync();
    return;
  }

  if (data.totalVideos !== undefined) {
    const failed = data.failedVideos ? ` ${data.failedVideos} could not be loaded, see below.` : '';
    setStatus(els.playlistStatus, `Done, ${data.processedVideos} videos are ready.${failed}`, 'success');
    return;
  }

  if (data.message) setStatus(els.playlistStatus, data.message);
}

function scheduleSourceSync() {
  if (sourceSyncTimer) clearTimeout(sourceSyncTimer);
  sourceSyncTimer = setTimeout(() => {
    refreshKnowledgeAndSnapshots(false);
  }, 300);
}

function getStatusMeta(status) {
  const map = {
    processing: { label: 'Loading', tone: 'working' },
    embedding: { label: 'Loading', tone: 'working' },
    done: { label: 'Ready', tone: 'done' },
    failed: { label: "Can't load", tone: 'failed' },
    skipped: { label: 'Skipped', tone: 'skipped' },
    pending: { label: 'Waiting', tone: 'pending' },
    held: { label: 'Paused', tone: 'held' },
  };
  return map[status] || map.pending;
}

function addVideoItem(id, title, duration, status) {
  let item = document.getElementById(`video-${id}`);
  if (!item) {
    item = document.createElement('div');
    item.className = 'video-item';
    item.id = `video-${id}`;
    item.dataset.sourceId = `video_${id}`;
    item.dataset.sourceType = 'video';
    item.innerHTML = `
      <span class="video-title"></span>
      <span class="video-duration"></span>
      <span class="row-status"></span>
      <button type="button" class="text-btn source-retry-btn" data-video-id="${escapeHtml(id)}">Try again</button>
      <button type="button" class="text-btn source-remove-btn" data-source-id="video_${escapeHtml(id)}" data-source-type="video">Remove</button>
      <p class="row-problem"></p>
    `;
    els.videoList.appendChild(item);
  }
  item.querySelector('.video-title').textContent = title;
  item.querySelector('.video-duration').textContent = duration === 'Unknown' ? '' : duration;
  updateVideoItem(id, status, '');
}

function updateVideoItem(videoId, status, message) {
  const item = document.getElementById(`video-${videoId}`);
  if (!item) return;

  item.dataset.status = status;
  showRowStatus(item, status, message);
  const title = item.querySelector('.video-title').textContent;
  for (const [button, visible, action] of [
    [item.querySelector('.source-retry-btn'), status === 'failed' || status === 'held', status === 'held' ? 'Load' : 'Try again'],
    [item.querySelector('.source-remove-btn'), status === 'done' || status === 'skipped', 'Remove'],
  ]) {
    button.hidden = !visible;
    button.disabled = false;
    button.textContent = action;
    button.setAttribute('aria-label', `${action}: ${title}`);
  }
}

function showRowStatus(item, status, message) {
  const { label, tone } = getStatusMeta(status);
  const statusEl = item.querySelector('.row-status');
  statusEl.textContent = label;
  statusEl.dataset.tone = tone;
  item.querySelector('.row-problem').textContent = status === 'failed' ? message || '' : '';
}

// ===== FILE UPLOAD =====
function handleFileDrop(e) {
  e.preventDefault();
  els.dropZone.classList.remove('dragover');
  const files = Array.from(e.dataTransfer.files);
  uploadFiles(files);
}

function handleFileSelect(e) {
  const files = Array.from(e.target.files);
  uploadFiles(files);
  e.target.value = '';
}

// Ask what to do with each file whose name is already in the library
async function resolveNameClashes(files) {
  const names = new Set(state.sources.filter((s) => s.type === 'file').map((s) => s.name));
  const chosen = [];
  const replace = [];

  for (const file of files) {
    const choice = !names.has(file.name) ? 'alt' : await showConfirmDialog({
      title: `"${file.name}" is already added`,
      message: 'Replace the old one with this file, or keep both?',
      tone: 'normal',
      confirmText: 'Replace',
      altText: 'Keep both',
    });
    if (!choice) continue;
    chosen.push(file);
    if (choice === true) replace.push(file.name);
  }
  return { chosen, replace };
}

async function uploadFiles(selected) {
  if (selected.length === 0) return;
  const { chosen: files, replace } = await resolveNameClashes(selected);
  if (files.length === 0) return;
  try {
    await ensureSession();
  } catch (err) {
    setStatus(els.uploadStatus, `Could not start the session: ${err.message}`, 'error');
    return;
  }
  const { session } = state;

  // Show file items as pending
  files.forEach(f => addFileItem(f.name, 'pending'));
  setStatus(els.uploadStatus, `Loading ${files.length === 1 ? files[0].name : `${files.length} files`}...`);

  const formData = new FormData();
  formData.append('apiKey', state.apiKey);
  replace.forEach(name => formData.append('replace', name));
  files.forEach(f => formData.append('files', f));

  try {
    const response = await fetch(sessionUrl('/upload/files'), {
      method: 'POST',
      body: formData,
    });

    const data = await response.json();
    if (state.session !== session) return;

    if (data.error) {
      if (isApiKeyIssue(data.error)) {
        handleApiKeyFailure();
      }
      setStatus(els.uploadStatus, `Could not load the files: ${data.error}`, 'error');
      // Mark all pending files as failed
      files.forEach(f => {
        addFileItem(f.name, 'failed', { message: data.error });
      });
      return;
    }

    // Update file items with results
    data.results.forEach(r => {
      addFileItem(r.filename, r.status || 'failed', r);
    });

    const successCount = data.results.filter(r => r.status === 'done').length;
    setStatus(els.uploadStatus,
      successCount === data.results.length ? 'Done, ready to ask about.' : `${successCount} of ${data.results.length} files are ready, see below.`,
      'success'
    );
    await refreshKnowledgeAndSnapshots(false);
  } catch (err) {
    if (state.session !== session) return;
    if (isApiKeyIssue(err.message)) {
      handleApiKeyFailure();
    }
    setStatus(els.uploadStatus, `Could not upload files: ${err.message}`, 'error');
  }
}

function addFileItem(filename, status, info) {
  const rows = Array.from(els.fileList.children);
  // Reuse the row of this file when there is one
  let item = rows.find((el) => info?.sourceId && el.dataset.sourceId === info.sourceId)
    || rows.find((el) => el.dataset.filename === filename);
  if (!item) {
    item = document.createElement('div');
    item.className = 'file-item';
    item.dataset.filename = filename;
    els.fileList.prepend(item);
  }

  item.dataset.status = status;
  if (info?.id) item.dataset.itemId = info.id;
  if (info?.sourceId) {
    item.dataset.sourceId = info.sourceId;
    item.dataset.sourceType = 'file';
  }

  item.innerHTML = `
    <span class="file-name"></span>
    <span class="video-duration"></span>
    <span class="row-status"></span>
    <button type="button" class="text-btn source-retry-btn">Try again</button>
    <button type="button" class="text-btn source-remove-btn" data-source-type="file">Remove</button>
    <p class="row-problem"></p>
  `;
  item.querySelector('.file-name').textContent = filename;
  item.querySelector('.video-duration').textContent = fileKind(filename);
  showRowStatus(item, status, info?.message);

  const { sourceId, itemId } = item.dataset;
  const retry = item.querySelector('.source-retry-btn');
  retry.hidden = !((status === 'failed' || status === 'held') && itemId);
  retry.dataset.itemId = itemId || '';
  if (status === 'held') retry.textContent = 'Load';
  retry.setAttribute('aria-label', `${retry.textContent}: ${filename}`);
  const remove = item.querySelector('.source-remove-btn');
  remove.hidden = !(status === 'done' && sourceId);
  remove.dataset.sourceId = sourceId || '';
  remove.setAttribute('aria-label', `Remove: ${filename}`);
}

function fileKind(filename) {
  const ext = filename.split('.').pop().toUpperCase();
  return ext === 'DOCX' ? 'Word' : ext;
}

// ===== CHAT =====
async function sendMessage() {
  const message = els.chatInput.value.trim();
  if (!message || state.isStreaming) return;
  if (!els.engine.value && !requireApiKey()) return;

  state.isStreaming = true;
  lockChats(true);
  els.sendBtn.disabled = true;
  els.chatInput.value = '';
  els.chatInput.style.height = 'auto';

  appendQuestion(message);
  const entry = appendAnswer();
  const live = entry.querySelector('.text');
  live.className = 'text waiting';
  live.setAttribute('role', 'status');
  live.textContent = state.sources.length > 0 ? 'Searching your sources' : 'Thinking';

  let answer = '';
  try {
    const response = await fetch(sessionUrl('/chat/message'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        chatId: state.chatId,
        apiKey: state.apiKey,
        sourceId: els.sourceFilter.value,
        engine: pickedEngine(),
        mode: els.mode.value,
      }),
    });
    if (!response.ok) {
      const { error } = await response.json().catch(() => ({}));
      throw new Error(error || `the server answered with ${response.status}`);
    }

    let sources = [];
    let problem = '';
    let frame = 0;
    let pieces = 0;
    for await (const { event, data } of readEvents(response.body)) {
      if (event === 'sources') sources = data;
      if (event === 'error') problem = data.message;
      if (event !== 'token') continue;
      answer += data.token;
      pieces++;
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        showLive(live, answer);
      });
    }
    cancelAnimationFrame(frame);

    if (!answer) throw new Error(problem || 'no answer came back');
    renderAnswer(entry, answer, sources);
    // It came in one piece: start reading at the question, not at the end
    if (pieces === 1) entry.parentElement.scrollIntoView({ block: 'start' });
  } catch (err) {
    showProblem(entry, err.message);
    if (isApiKeyIssue(err.message)) handleApiKeyFailure();
  }

  state.isStreaming = false;
  els.sendBtn.disabled = false;
  lockChats(false);
  loadChats().catch(() => {}); // the answer is on screen, the list can wait
  if (!$('#view-chat').hidden) els.chatInput.focus({ preventScroll: true });
}

async function* readEvents(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) return;
    const blocks = (buffer + value).split('\n\n');
    buffer = blocks.pop();
    for (const block of blocks) {
      const [, event, data] = /^event: (.*)\ndata: (.*)$/.exec(block) || [];
      if (event) yield { event, data: JSON.parse(data) };
    }
  }
}

function appendQuestion(text) {
  const entry = document.createElement('div');
  entry.className = 'entry question';
  entry.classList.toggle('long', text.length > LONG_QUESTION || text.includes('\n'));
  entry.innerHTML = '<div class="margin"></div><h2></h2><div class="pinned" aria-hidden="true"></div>';
  entry.querySelector('h2').textContent = text;
  entry.querySelector('.pinned').textContent = text;
  // The question stays pinned as long as its own turn is on screen
  const turn = document.createElement('section');
  turn.className = 'turn';
  turn.append(entry);
  els.messages.append(turn);
  questionSizes.observe(entry);
  scrollToBottom();
}

// How far a question scrolls away before the rest of it stays
const questionSizes = new ResizeObserver((sizes) => {
  for (const { target } of sizes) target.style.setProperty('--lift', `${Math.max(0, target.offsetHeight - PINNED_HEIGHT)}px`);
  shrinkQuestions();
});
const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
let pinFrame = 0;

// --shrink goes from 0 to 1 with the scrolling, so it never jumps and can turn around halfway
function shrinkQuestions() {
  pinFrame = 0;
  const box = els.messages;
  const top = getComputedStyle(box).overflowY === 'visible' ? 0 : box.getBoundingClientRect().top;
  const moves = [...box.children].map((turn) => {
    const question = turn.firstElementChild;
    const lift = question.offsetHeight - PINNED_HEIGHT;
    return [question, lift > 0 ? Math.min(1, Math.max(0, (top - turn.getBoundingClientRect().top) / lift)) : 0];
  });
  for (const [question, shrink] of moves) question.style.setProperty('--shrink', lessMotion.matches ? Math.floor(shrink) : shrink.toFixed(3));
}

function showSide(isOpen) {
  $('#view-chat').classList.toggle('side-closed', !isOpen);
  els.sideToggle.setAttribute('aria-expanded', isOpen);
  els.sideToggle.setAttribute('aria-label', isOpen ? 'Hide list' : 'Show sources and chats');
  els.sideToggle.title = isOpen ? '' : 'Show sources and chats';
  localStorage.setItem('side', isOpen ? 'open' : 'closed');
}

function appendAnswer() {
  const entry = document.createElement('div');
  entry.className = 'entry answer';
  entry.innerHTML = '<div class="margin"></div><div class="text"></div>';
  els.messages.lastElementChild.append(entry);
  scrollToBottom();
  return entry;
}

// Follow the text only for someone who is reading at the bottom
function showLive(live, answer) {
  const box = els.messages;
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  live.className = 'text live';
  live.textContent = answer.replace(CITATION, '');
  if (atBottom) scrollToBottom();
}

function showProblem(entry, message) {
  entry.innerHTML = '<div class="margin"></div><div class="text problem" role="alert"></div>';
  entry.querySelector('.text').textContent = message.includes('(429)')
    ? 'NVIDIA is busy. Wait a minute, or choose another AI under "Answer with".'
    : `That did not work: ${message.replace(/[.\s]+$/, '')}. Try again, or choose another AI under "Answer with".`;
  scrollToBottom();
}

/**
 * One row per paragraph, with the proof for that paragraph in the margin
 */
function renderAnswer(entry, markdown, sources = []) {
  const proofs = new Map(sources.flatMap((source) => {
    // Chats saved before the redesign only know the numbers
    const list = source.proofs || source.numbers.map((number) => ({ number, text: source.text }));
    return list.map((proof) => [proof.number, { ...proof, source }]);
  }));

  const page = document.createElement('div');
  page.innerHTML = renderMarkdown(markdown);
  entry.replaceChildren(...[...page.childNodes].flatMap((node) => {
    if (!node.textContent.trim() && node.nodeName !== 'HR') return [];
    const margin = document.createElement('div');
    margin.className = 'margin';
    // Per source: its times, then its name
    const cited = Map.groupBy([...takeCitations(node)].map((number) => proofs.get(number)).filter(Boolean), (proof) => proof.source.sourceId);
    for (const list of cited.values()) {
      const times = new Map(list.map((proof) => [proof.timestamp, proof]));
      margin.append(...[...times.values()].map(proofButton), proofFrom(list[0].source.source));
    }
    const text = document.createElement('div');
    text.className = 'text';
    text.append(node);
    return [margin, text];
  }));
}

// Removes the [S1] tags from the text and returns their numbers
function takeCitations(node) {
  const numbers = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const texts = node.nodeType === Node.TEXT_NODE ? [node] : [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  for (const text of texts) {
    if (text.parentElement?.closest('code')) continue;
    text.data = text.data.replace(CITATION, (tag) => {
      numbers.push(...tag.match(/\d+/g).map(Number));
      return '';
    });
  }
  return new Set(numbers);
}

function proofButton(proof) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'proof-btn';
  button.textContent = proof.source.type === 'video' ? `Video ${proof.timestamp || ''}`.trim() : 'File';
  button.setAttribute('aria-label', `${button.textContent}, show where this came from: ${proof.source.source}`);
  button.addEventListener('click', () => showProof(proof));
  return button;
}

function proofFrom(name) {
  const from = document.createElement('span');
  from.className = 'proof-from';
  from.textContent = name;
  from.title = name; // long ones are cut off
  return from;
}

function videoUrl(videoId, timestamp) {
  const seconds = (timestamp || '0').split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${seconds}s`;
}

function showProof({ source, timestamp, text }) {
  const name = document.createElement('strong');
  name.textContent = source.source;
  els.proofSource.replaceChildren(name, ...(timestamp ? [`Video at ${timestamp}`] : []));
  // Passages are cut at a fixed length, so the first and last word are often not whole
  els.proofText.textContent = `"...${text.replace(/\.\.\.$/, '').replace(/^\S+\s|\s\S+$/g, '').trim()}..."`;

  els.proofLink.hidden = source.type !== 'video';
  if (source.type === 'video') {
    els.proofLink.href = videoUrl(source.sourceId.replace(/^video_/, ''), timestamp);
    els.proofLink.textContent = timestamp ? `Open video at ${timestamp}` : 'Open video';
  }
  els.proof.showModal();
}

// ===== SAVED CHATS =====
function switchToChat(id, { messages, mode }) {
  state.chatId = id;
  if (state.session) localStorage.setItem('chat_id', id);
  els.mode.value = mode || '';
  showPicked(els.mode);
  els.messages.replaceChildren();
  for (const { role, content, sources } of messages) {
    if (role === 'user') appendQuestion(content);
    else renderAnswer(appendAnswer(), content, sources);
  }
  markOpenChat();
}

function markOpenChat() {
  for (const button of els.sideChats.querySelectorAll('button')) {
    if (button.dataset.chatId === state.chatId) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

async function showChat(id) {
  const { session } = state;
  const response = await fetch(sessionUrl(`/chat/history?chatId=${encodeURIComponent(id)}`));
  if (!response.ok) throw new Error('the server did not answer');
  const chat = await response.json();
  if (state.session === session) switchToChat(id, chat);
}

function startNewChat() {
  switchToChat(crypto.randomUUID(), { messages: [] });
  go('chat');
  els.chatInput.focus();
}

function nameChatCard(card, title) {
  card.querySelector('.chat-title').textContent = title;
  card.querySelector('.text-btn').setAttribute('aria-label', `Delete chat: ${title}`);
}

async function loadChats() {
  const { session } = state;
  const { chats } = await (await fetch(sessionUrl('/chat/chats'))).json();
  if (state.session !== session) return [];
  els.chatList.replaceChildren(...chats.map(({ id, title, preview, updatedAt, mode }) => {
    const card = document.createElement('li');
    card.className = 'chat-card';
    card.dataset.chatId = id;
    card.innerHTML = `
      <button type="button" class="chat-open"><span class="chat-title"></span><span class="chat-preview"></span></button>
      <div class="chat-foot"><span></span><button type="button" class="text-btn">Delete</button></div>
    `;
    nameChatCard(card, title);
    card.querySelector('.chat-preview').textContent = preview;
    const name = els.mode.querySelector(`option[value="${mode || ''}"]`)?.textContent || 'Normal';
    card.querySelector('.chat-foot span').textContent = `${whenText(updatedAt)}, ${name} mode`;
    return card;
  }));

  const add = document.createElement('li');
  add.className = 'chat-new';
  add.innerHTML = '<button type="button">Start a new chat</button>';
  els.chatList.append(add);

  els.sideChats.replaceChildren(...chats.map((chat) => {
    const { id, title } = chat;
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.chatId = id;
    button.textContent = title;
    button.title = 'Double-click to rename';
    makeRenamable(button, () => ({
      name: chat.title,
      save: async (newTitle) => {
        ({ title: chat.title } = await api('PATCH', `/api/sessions/${session.id}/chat/chats/${encodeURIComponent(id)}`, { title: newTitle }));
        const card = [...els.chatList.children].find((el) => el.dataset.chatId === id);
        if (card) nameChatCard(card, chat.title);
        return chat.title;
      },
    }));
    li.append(button);
    return li;
  }));
  markOpenChat();
  return chats;
}

function whenText(iso) {
  const date = new Date(iso);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return `Today, ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return 'Yesterday';
  if (days < 7) return date.toLocaleDateString('en', { weekday: 'long' });
  return date.toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' });
}

// Switching away while an answer is written would lose sight of it
function lockChats(locked) {
  els.newChat.disabled = locked;
  for (const el of [els.chatList, els.sideChats, els.sessionList, els.newSession]) el.inert = locked;
}

async function onChatListClick(event) {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.closest('.chat-new')) {
    startNewChat();
    return;
  }

  if (els.sideChats.contains(button)) {
    if (event.detail > 1) return; // a double click renames it
    if (button.dataset.chatId !== state.chatId) {
      await showChat(button.dataset.chatId).catch(() => {});
      scrollToBottom();
    }
    if (!els.sideChats.querySelector('.renamable')) els.chatInput.focus();
    return;
  }

  const card = button.closest('.chat-card');
  els.chatsStatus.innerHTML = '';
  try {
    if (button.classList.contains('chat-open')) {
      await showChat(card.dataset.chatId);
      go('chat');
    } else {
      await removeChat(card.dataset.chatId, card.querySelector('.chat-title').textContent);
    }
  } catch (err) {
    setStatus(els.chatsStatus, `That did not work: ${err.message}`, 'error');
  }
}

async function removeChat(id, title) {
  const confirmed = await showConfirmDialog({
    title: 'Delete this chat?',
    message: 'Its questions and answers are gone for good. Your videos and files stay.',
    detail: title,
    confirmText: 'Delete chat',
  });
  if (!confirmed) return;

  const response = await fetch(sessionUrl(`/chat/chats/${encodeURIComponent(id)}`), { method: 'DELETE' });
  if (!response.ok && response.status !== 404) throw new Error('the chat could not be deleted');
  if (id === state.chatId) switchToChat(crypto.randomUUID(), { messages: [] });
  await loadChats();
  setStatus(els.chatsStatus, 'Chat deleted.', 'success');
  els.chatList.querySelector('button').focus(); // the button that had focus is gone
}

async function clearAllSourcesFromSettings() {
  const confirmed = await showConfirmDialog({
    title: 'Remove all sources?',
    message: 'Every session loses its videos and files. Your past chats and your key stay.',
    confirmText: 'Remove all sources',
  });
  if (!confirmed) return;

  els.settingsClearSources.disabled = true;
  setStatus(els.settingsStatus, 'Removing all sources...');

  try {
    const response = await fetch('/api/sessions/sources', { method: 'DELETE' });
    const raw = await response.text();
    let data = {};
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      data = {};
    }

    if (!response.ok || data.error) {
      throw new Error(data.error || 'the server did not answer');
    }

    if (state.playlistAbortController) {
      state.playlistAbortController.abort();
    }
    state.playlistAbortController = null;
    state.isPlaylistProcessing = false;
    state.playlistPaused = false;
    state.cancelPlaylistInFlight = false;
    updatePlaylistControls();

    els.videoList.innerHTML = '';
    els.fileList.innerHTML = '';
    els.playlistStatus.innerHTML = '';
    els.uploadStatus.innerHTML = '';

    await refreshKnowledgeAndSnapshots(false);
    setStatus(els.settingsStatus, 'All sources are removed.', 'success');
  } catch (err) {
    setStatus(els.settingsStatus, `Could not remove the sources: ${err.message}`, 'error');
  } finally {
    await loadSessions();
  }
}

// ===== MENUS =====
// A list in the style of the app for a hidden <select>, which keeps the options and the pick.
// After setting select.value in code, call showPicked.
function addMenu(select, { note = () => '', footer = '' } = {}) {
  const id = `${select.id}-menu`;
  const button = document.createElement('button');
  Object.assign(button, { type: 'button', id, className: 'field menu-button' });
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-labelledby', `${select.id}-label ${id}`);

  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.popover = 'auto'; // closes with Esc or a click elsewhere
  menu.innerHTML = `<div class="menu-list" role="listbox" tabindex="0" aria-labelledby="${select.id}-label"></div>${footer && `<p class="menu-foot small">${footer}</p>`}`;
  const list = menu.firstElementChild;
  button.popoverTargetElement = menu;
  select.after(button, menu);

  const options = () => [...list.querySelectorAll('[role="option"]')];
  const setActive = (option) => {
    list.querySelector('.active')?.classList.remove('active');
    option.classList.add('active');
    option.scrollIntoView({ block: 'nearest' });
    list.setAttribute('aria-activedescendant', option.id);
  };
  const pick = (option) => {
    menu.hidePopover();
    button.focus();
    if (select.value === option.dataset.value) return;
    select.value = option.dataset.value;
    showPicked(select);
    select.dispatchEvent(new Event('change'));
  };
  const optionRow = (option, i) => {
    const row = document.createElement('div');
    row.id = `${id}-${i}`;
    row.dataset.value = option.value;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', option.selected);
    row.innerHTML = '<span></span><span class="menu-note"></span>';
    row.firstElementChild.textContent = option.label;
    row.lastElementChild.textContent = note(option.value);
    return row;
  };
  const place = () => {
    const box = button.getBoundingClientRect();
    const above = box.top - 12;
    const below = innerHeight - box.bottom - 12;
    const goesUp = below < menu.scrollHeight && above > below;
    menu.style.minWidth = `${box.width}px`;
    menu.style.maxHeight = `${Math.max(120, goesUp ? above : below)}px`;
    menu.style.top = goesUp ? 'auto' : `${box.bottom + 4}px`;
    menu.style.bottom = goesUp ? `${innerHeight - box.top + 4}px` : 'auto';
    menu.style.left = `${Math.max(12, Math.min(box.left, button.closest('form, section').getBoundingClientRect().right - menu.offsetWidth))}px`;
  };

  menu.addEventListener('beforetoggle', ({ newState }) => {
    if (newState !== 'open') return;
    const all = [...select.options];
    list.replaceChildren(...[...select.children].map((child) => {
      if (child.nodeName === 'OPTION') return optionRow(child, all.indexOf(child));
      const group = document.createElement('div');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', child.label);
      group.innerHTML = '<div class="menu-group small" aria-hidden="true"></div>';
      group.firstElementChild.textContent = child.label;
      group.append(...[...child.children].map((option) => optionRow(option, all.indexOf(option))));
      return group;
    }));
  });
  menu.addEventListener('toggle', ({ newState }) => {
    const isOpen = newState === 'open';
    button.setAttribute('aria-expanded', isOpen);
    for (const [target, type] of [[window, 'resize'], [document, 'scroll']]) {
      target[isOpen ? 'addEventListener' : 'removeEventListener'](type, place, true);
    }
    if (!isOpen) return;
    place();
    list.focus({ preventScroll: true });
    setActive(list.querySelector('[aria-selected="true"]') || options()[0]);
  });
  menu.addEventListener('focusout', ({ relatedTarget }) => {
    // The button closes it by itself, closing here too would make it open again
    if (relatedTarget && relatedTarget !== button && !menu.contains(relatedTarget)) menu.hidePopover();
  });
  menu.addEventListener('click', ({ target }) => {
    if (target.closest('a')) menu.hidePopover();
    const option = target.closest('[role="option"]');
    if (option) pick(option);
  });
  list.addEventListener('pointermove', ({ target }) => {
    const option = target.closest('[role="option"]');
    if (option && !option.classList.contains('active')) setActive(option);
  });
  button.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    menu.showPopover();
  });
  list.addEventListener('keydown', (e) => {
    const all = options();
    const at = all.findIndex((option) => option.classList.contains('active'));
    const moves = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 };
    if (e.key === 'Enter' || e.key === ' ') pick(all[at]);
    else if (Object.hasOwn(moves, e.key)) setActive(all[Math.max(0, Math.min(all.length - 1, moves[e.key]))]);
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // A letter goes to the next option that starts with it
      const next = [...all.slice(at + 1), ...all.slice(0, at + 1)].find((option) => option.textContent.toLowerCase().startsWith(e.key.toLowerCase()));
      if (next) setActive(next);
    } else return;
    e.preventDefault();
  });
  showPicked(select);
}

function showPicked(select) {
  $(`#${select.id}-menu`).textContent = select.selectedOptions[0]?.label || '';
}

// ===== UTILITIES =====
function scrollToBottom() {
  const box = els.messages;
  box.scrollTop = box.scrollHeight;
  // On a phone the whole page scrolls instead
  if (box.scrollHeight <= box.clientHeight && !$('#view-chat').hidden) box.lastElementChild?.lastElementChild.scrollIntoView({ block: 'nearest' });
}

function autoResizeTextarea() {
  els.chatInput.style.height = 'auto';
  els.chatInput.style.height = Math.min(els.chatInput.scrollHeight, 150) + 'px';
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setStatus(container, message, type = '') {
  const className = type === 'error' ? 'status-error' : type === 'success' ? 'status-success' : '';

  container.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
  container.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const messageEl = document.createElement('div');
  messageEl.className = `status-msg ${className}`.trim();
  messageEl.textContent = String(message || '');

  container.innerHTML = '';
  container.appendChild(messageEl);
}

// Offer a choice only when there is one, and keep the current pick if it still exists
function updateSourceFilter() {
  const picked = els.sourceFilter.value;
  const group = (label, type) => {
    const el = document.createElement('optgroup');
    el.label = label;
    el.append(...state.sources.filter((s) => s.type === type).map((s) => new Option(s.name || s.id, s.id)));
    return el;
  };
  els.sourceFilter.replaceChildren(new Option('All sources', ''), ...[group('Only one video', 'video'), group('Only one file', 'file')].filter((g) => g.children.length > 0));
  els.sourceFilter.value = state.sources.some((s) => s.id === picked) ? picked : '';
  showPicked(els.sourceFilter);
  els.sourceFilterRow.hidden = state.sources.length < 2;
}

// The list next to the chat. Clicking one asks about that source only.
function renderSideSources() {
  const picked = els.sourceFilter.value;
  const shown = state.sources.slice(0, SIDE_SOURCES);
  if (picked && !shown.some((s) => s.id === picked)) shown.splice(-1, 1, state.sources.find((s) => s.id === picked));
  els.sideSources.replaceChildren(...shown.map((source) => {
    const li = document.createElement('li');
    li.innerHTML = '<button type="button"><span class="name"></span><span class="length"></span></button>';
    const button = li.firstElementChild;
    button.dataset.sourceId = source.id;
    button.setAttribute('aria-pressed', source.id === picked);
    button.title = 'Ask about this one only';
    li.querySelector('.name').textContent = source.name || source.id;
    li.querySelector('.length').textContent = source.type === 'file' ? fileKind(source.name || '') : (source.duration || '').replace('Unknown', '');
    return li;
  }));
  els.seeAll.textContent = state.sources.length > 0 ? `See all ${state.sources.length}` : 'No sources yet, add some';
}

function onSideSourceClick(event) {
  const { sourceId } = event.target.closest('button')?.dataset || {};
  if (!sourceId) return;
  els.sourceFilter.value = els.sourceFilter.value === sourceId ? '' : sourceId;
  showPicked(els.sourceFilter);
  renderSideSources();
  els.chatInput.focus();
}

function updateKnowledgeStats(sources) {
  state.sources = sources;
  updateSourceFilter();
  renderSideSources();
  const count = describeSources({
    videos: sources.filter((s) => s.type === 'video').length,
    files: sources.filter((s) => s.type === 'file').length,
  });
  els.sourcesReady.hidden = !count;
  els.sourcesReady.textContent = `${count} ready. You can add more here.`;
  $$('.step-number')[1].classList.toggle('done', Boolean(count));
  els.startChat.disabled = !count;
  els.startHint.hidden = Boolean(count);
}

function extractVideoIdFromSource(source) {
  if (source.videoId) return source.videoId;
  if (source.id && source.id.startsWith('video_')) return source.id.slice(6);
  return null;
}

function hydrateVideoItemFromSnapshot(item) {
  const status = item.status || 'pending';
  addVideoItem(item.videoId, item.title || `Video ${item.videoId}`, item.duration || 'Unknown', status);
  updateVideoItem(item.videoId, status, item.message || '');
}

function hydrateFileItemFromSnapshot(item) {
  addFileItem(item.filename || item.id, item.status || 'pending', {
    id: item.id,
    sourceId: item.sourceId,
    chunkCount: item.chunkCount || 0,
    charCount: item.charCount || 0,
    type: item.type || '',
    message: item.message || '',
  });
}

function hydratePendingStates() {
  const playlistItems = state.playlistSnapshot?.pending?.items || [];
  if (playlistItems.length > 0) {
    els.videoList.innerHTML = '';
    playlistItems.forEach(hydrateVideoItemFromSnapshot);
    if (state.playlistSnapshot?.pending?.url) {
      els.playlistUrl.value = state.playlistSnapshot.pending.url;
    }
  }

  const fileItems = state.uploadSnapshot?.pending?.items || [];
  if (fileItems.length > 0) {
    els.fileList.innerHTML = '';
    fileItems.forEach(hydrateFileItemFromSnapshot);
  }
}

function reconcileRowsWithKnownSources(sources) {
  const knownSourceIds = new Set((sources || []).map(s => s.id));

  Array.from(els.videoList.children).forEach((row) => {
    const sourceId = row.dataset.sourceId;
    const status = row.dataset.status;
    if (!sourceId) return;

    if ((status === 'done' || status === 'skipped') && !knownSourceIds.has(sourceId)) {
      const videoId = row.id.replace('video-', '');
      updateVideoItem(videoId, 'held', 'Removed.');
    }
  });

  Array.from(els.fileList.children).forEach((row) => {
    const sourceId = row.dataset.sourceId;
    const status = row.dataset.status;
    if (!sourceId) return;

    if (status === 'done' && !knownSourceIds.has(sourceId)) {
      addFileItem(row.dataset.filename || sourceId, 'failed', {
        id: row.dataset.itemId || '',
        sourceId,
        message: 'Removed. Upload it again to use it.',
      });
    }
  });
}

function hydrateSourceLists(sources) {
  if (!Array.isArray(sources)) return;

  for (const source of sources) {
    if (source.type === 'video') {
      const videoId = extractVideoIdFromSource(source);
      if (!videoId) continue;

      const existing = document.getElementById(`video-${videoId}`);
      if (!existing) {
        addVideoItem(videoId, source.name || `Video ${videoId}`, source.duration || 'Unknown', 'done');
      }
      updateVideoItem(videoId, 'done');
      continue;
    }

    if (source.type === 'file') {
      addFileItem(source.name || source.id, 'done', {
        sourceId: source.id,
        chunkCount: source.chunkCount || 0,
        charCount: source.charCount || 0,
        type: source.fileType || '',
      });
    }
  }
}

function onVideoRowActionClick(event) {
  const retryButton = event.target.closest('.source-retry-btn');
  if (retryButton && retryButton.dataset.videoId) {
    retryPlaylistVideo(retryButton.dataset.videoId, retryButton);
    return;
  }

  const removeButton = event.target.closest('.source-remove-btn');
  if (removeButton) {
    const row = removeButton.closest('.video-item');
    const sourceId = removeButton.dataset.sourceId;
    const sourceType = removeButton.dataset.sourceType;
    if (!sourceId) return;

    const label = row?.querySelector('.video-title')?.textContent?.trim() || sourceId;
    removeKnowledgeSource(sourceId, sourceType, label, row, removeButton);
  }
}

function onFileRowActionClick(event) {
  const retryButton = event.target.closest('.source-retry-btn');
  if (retryButton && retryButton.dataset.itemId) {
    retryUploadedFile(retryButton.dataset.itemId, retryButton);
    return;
  }

  const removeButton = event.target.closest('.source-remove-btn');
  if (removeButton) {
    const row = removeButton.closest('.file-item');
    const sourceId = removeButton.dataset.sourceId;
    const sourceType = removeButton.dataset.sourceType;
    if (!sourceId) return;

    const label = row?.querySelector('.file-name')?.textContent?.trim() || sourceId;
    removeKnowledgeSource(sourceId, sourceType, label, row, removeButton);
  }
}

async function retryPlaylistVideo(videoId, button) {
  const { session } = state;
  button.disabled = true;
  try {
    setStatus(els.playlistStatus, 'Loading this video...');
    const response = await fetch(sessionUrl(`/playlist/retry/${encodeURIComponent(videoId)}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: state.apiKey }),
    });

    const data = await response.json();
    if (!response.ok || data.error) {
      throw new Error(data.error || 'Video retry failed');
    }
    if (state.session !== session) return;

    if (data.item) {
      hydrateVideoItemFromSnapshot(data.item);
    }

    const finalStatus = data.result?.status || data.item?.status;
    const finalMessage = data.result?.message || data.item?.message || '';
    if (finalStatus === 'done') {
      setStatus(els.playlistStatus, 'The video is ready.', 'success');
    } else if (finalStatus === 'failed') {
      setStatus(els.playlistStatus, `This video could not be loaded: ${finalMessage || 'unknown problem'}`, 'error');
    } else {
      setStatus(els.playlistStatus, finalMessage || 'Done.', 'success');
    }

    await refreshKnowledgeAndSnapshots(false);
  } catch (err) {
    if (state.session !== session) return;
    setStatus(els.playlistStatus, `Could not load this video: ${err.message}`, 'error');
    if (isApiKeyIssue(err.message)) handleApiKeyFailure();
  } finally {
    button.disabled = false;
  }
}

async function retryUploadedFile(itemId, button) {
  const { session } = state;
  button.disabled = true;
  try {
    setStatus(els.uploadStatus, 'Loading this file...');
    const response = await fetch(sessionUrl(`/upload/retry/${encodeURIComponent(itemId)}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: state.apiKey }),
    });

    const data = await response.json();
    if (!response.ok || data.error) {
      throw new Error(data.error || 'File retry failed');
    }
    if (state.session !== session) return;

    if (data.item) {
      hydrateFileItemFromSnapshot(data.item);
    }

    const finalStatus = data.item?.status;
    const finalMessage = data.item?.message || '';
    if (finalStatus === 'done') {
      setStatus(els.uploadStatus, 'The file is ready.', 'success');
    } else if (finalStatus === 'failed') {
      setStatus(els.uploadStatus, `This file could not be loaded: ${finalMessage || 'unknown problem'}`, 'error');
    } else {
      setStatus(els.uploadStatus, finalMessage || 'Done.', 'success');
    }

    await refreshKnowledgeAndSnapshots(false);
  } catch (err) {
    if (state.session !== session) return;
    setStatus(els.uploadStatus, `Could not load this file: ${err.message}`, 'error');
    if (isApiKeyIssue(err.message)) handleApiKeyFailure();
  } finally {
    button.disabled = false;
  }
}

async function removeKnowledgeSource(sourceId, sourceType, label, row, button) {
  const thing = sourceType === 'video' ? 'video' : 'file';
  const confirmed = await showConfirmDialog({
    title: `Remove this ${thing}?`,
    message: 'You can no longer ask about it in this session. Your past chats stay.',
    detail: label,
    confirmText: 'Remove',
  });
  if (!confirmed) return;

  button.disabled = true;

  try {
    const response = await fetch(sessionUrl(`/playlist/source/${encodeURIComponent(sourceId)}`), {
      method: 'DELETE',
    });
    const raw = await response.text();
    let data = {};
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      data = {};
    }

    if (!response.ok || data.error) {
      throw new Error(data.error || 'Could not remove this source');
    }

    if (row && sourceType !== 'video') {
      row.remove();
    }

    if (row && sourceType === 'video') {
      const videoId = row.id.replace('video-', '');
      // Retry only works while the server still has this video's playlist loaded
      const canRetry = state.playlistSnapshot?.pending?.items.some((item) => item.videoId === videoId);
      if (!canRetry) {
        row.remove();
      } else {
        updateVideoItem(videoId, 'held', 'Removed.');
      }
    }

    updateKnowledgeStats(data.sources || []);
    await refreshKnowledgeAndSnapshots(false);
    const statusEl = sourceType === 'video' ? els.playlistStatus : els.uploadStatus;
    setStatus(statusEl, `The ${thing} is removed.`, 'success');
  } catch (err) {
    const statusEl = sourceType === 'video' ? els.playlistStatus : els.uploadStatus;
    setStatus(statusEl, `Could not remove this ${thing}: ${err.message}`, 'error');
  } finally {
    button.disabled = false;
  }
}

async function loadSources() {
  const { session } = state;
  if (!session) return;
  try {
    const response = await fetch(sessionUrl('/playlist/sources'));
    const data = await response.json();
    if (state.session !== session) return;
    if (data.sessionName) showSessionName(data.sessionName); // it can come from the first playlist
    hydrateSourceLists(data.sources || []);
    reconcileRowsWithKnownSources(data.sources || []);
    updateKnowledgeStats(data.sources || []);
  } catch (e) { /* ignore on startup */ }
}

// ===== BOOT =====
init();
