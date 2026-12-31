import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { createBookRing } from './bookRing.js';
import { parseYoutubeLink } from './youtubeLink.js';
import { pathTo, readPath } from './paths.js';
import { COMMANDS, parseCommand } from './commands.js';
import { createCommandMenu } from './commandMenu.js';
import { createChatMarks } from './chatMarks.js';
import { renderQuiz } from './quiz.js';
import { drawDiagram, toPicture } from './diagram.js';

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
  isNewChat: true, // no question asked yet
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
  sideNewChat: $('#side-new-chat'),
  newSession: $('#new-session'),
  sessionTitles: $$('#session-title, #side-title'), // at the top, and in the list of the Chat page
  bookRing: $('#book-ring'),
  ringHint: $('#ring-hint'),
  sessionList: $('#session-list'),
  sessionsStatus: $('#sessions-status'),
  undoArea: $('#undo-area'),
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
  historyList: $('#history-list'),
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

const bookRing = createBookRing(els.bookRing, els.sessionList);

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const VIEWS = { home: 'Home', sessions: 'Sessions', 'new-session': 'New session', chat: 'Chat', sources: 'Sources', 'past-chats': 'Chats', settings: 'Settings' };
const IN_SESSION = ['chat', 'sources', 'past-chats'];
const SIDE_SOURCES = 8;
// Neighbours look different, and none is close to the green of the page
const COVERS = ['#27408b', '#b3262b', '#d9a11f', '#7cae3a', '#6b3f8f', '#c4581a', '#3d8fc4', '#c7437a', '#74cba6', '#2b2f3a'];
const DOUBLE_CLICK_MS = 350;
const UNDO_MS = 5000;
const PINNED_HEIGHT = 48; // the strip that stays of a question, same as in style.css
const LONG_QUESTION = 160; // longer ones are not written by hand
const COPY_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="12" rx="2" /><path d="M15 5V4a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h1" /></svg>';
// The tag the AI puts after what it used, like [S2] or [S1, S3]
const CITATION = /\s*\[S\d+(?:\s*,\s*S?\d+)*\]/g;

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

// ===== MOTION =====
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)'; // same as in style.css
const EASE_IN_OUT = 'cubic-bezier(0.77, 0, 0.175, 1)';
const lessMotion = matchMedia('(prefers-reduced-motion: reduce)');
const root = document.documentElement;
const isStill = () => lessMotion.matches || root.classList.contains('by-key');
let moving = null; // the running change between two looks of the page

// Changes the page with a short fade. style.css knows which parts move for each kind.
async function withMotion(kind, change) {
  // The end of an answer has nothing to do with the last key
  if (!document.startViewTransition || (kind !== 'answer' && root.classList.contains('by-key'))) return change();
  const move = lessMotion.matches ? 'page' : kind;
  root.dataset.move = move;
  const transition = document.startViewTransition(() => {
    change();
    if (move === 'page') root.dataset.move = 'page-new';
  });
  moving = transition;
  transition.ready.catch(() => {}); // the next click came first
  transition.finished.finally(() => {
    if (moving !== transition) return;
    moving = null;
    delete root.dataset.move;
  });
  await transition.updateCallbackDone;
}

// Something new comes to its place from a little way off
function arrive(el, from = '0 16px', delay = 0) {
  el.animate([{ opacity: 0, translate: lessMotion.matches ? 'none' : from }, {}], { duration: 260, delay, easing: EASE_OUT, fill: 'backwards' });
}
const inTurn = (i, step) => Math.min(i, 8) * step;

async function dropOut(el) {
  if (!isStill()) await el.animate([{}, { opacity: 0, translate: '0 90px' }], { duration: 200, easing: 'ease-in', fill: 'forwards' }).finished;
}

async function foldAway(row) {
  if (!isStill()) {
    row.style.overflow = 'clip';
    await row.animate([
      { height: `${row.offsetHeight}px`, minHeight: 0 },
      { height: 0, minHeight: 0, paddingBlock: 0, borderWidth: 0, opacity: 0 },
    ], { duration: 200, easing: EASE_OUT }).finished;
  }
  row.remove();
}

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
const pathOf = (name) => pathTo(name, { sessionId: state.session?.id, chatId: !state.isNewChat && state.chatId });

// Shows the page of the address, with its session and chat
async function showView(kind = 'page') {
  const path = location.pathname;
  const asked = readPath(path);
  if (!asked) return replaceView('home');
  const { name, sessionId, chatId } = asked;
  if (state.isStreaming) {
    // Switching away while an answer is written would lose sight of it
    const isOther = chatId ? chatId !== state.chatId : sessionId && (name === 'chat' || sessionId !== state.session.id);
    if (isOther || name === 'new-session') return go('chat');
  }

  await finishDelete(); // the message belongs to the page it was on
  const before = state.session;
  try {
    if (IN_SESSION.includes(name)) await openAsked(asked);
  } catch (err) {
    if (location.pathname !== path) return;
    await replaceView('sessions');
    setStatus(els.sessionsStatus, `Could not open this link: ${err.message}`, 'error');
    return;
  }
  if (location.pathname !== path) return; // the next click was faster

  const current = $('.view:not([hidden])');
  if (!current || current.id === `view-${name}`) putView(name);
  else await withMotion(kind, () => { if (location.pathname === path) putView(name); }); // it starts a moment later

  if (!sessionId && !chatId || state.session === before) return;
  await moving?.finished; // the pop-up would open behind the growing book
  maybeShowResumeModal();
}

function replaceView(name) {
  history.replaceState(null, '', pathOf(name));
  return showView();
}

// Loads the session and chat of an address, unless they are open already
async function openAsked({ name, sessionId, chatId }) {
  if (chatId && chatId === state.chatId && state.session) return;
  const id = sessionId || (await api('GET', `/api/sessions/of-chat/${chatId}`)).session.id;
  if (state.session?.id !== id) await openSession(id, chatId);
  else if (chatId) await showChat(chatId);
  if (name === 'chat' && !chatId && !state.isNewChat) switchToChat(crypto.randomUUID(), { messages: [] });
}

function putView(name) {
  if (name === 'new-session' && !state.isDraft) {
    leaveSession();
    state.isDraft = true;
  }
  if (IN_SESSION.includes(name)) state.isDraft = false;

  for (const view of $$('.view')) view.hidden = view.id !== `view-${name}`;
  for (const el of $$('.in-session')) el.hidden = !IN_SESSION.includes(name);
  $('#nav-app').hidden = IN_SESSION.includes(name);
  for (const link of $$('.top nav a, .brand')) {
    if (link.dataset.view === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = name === 'home' ? 'FastFrwd' : `${VIEWS[name]} - FastFrwd`;

  // The loading status shows on whichever page the sources are added from
  const isNew = name === 'new-session';
  (isNew ? $('#new-loading-slot') : $('#playlist-loading-slot')).append($('#playlist-loading'));
  (isNew ? $('#new-loading-slot') : $('#upload-status-slot')).append(els.uploadStatus);

  if (name === 'chat') scrollToBottom();
  if (name === 'settings') {
    refreshSettingsKeyStatus();
    loadHistory();
  }
  if (name === 'settings') loadSessions();
  if (name === 'sessions') {
    els.sessionList.replaceChildren(); // or the books of last time show for a moment
    els.sessionsStatus.replaceChildren();
    loadSessions().then(() => {
      for (const book of els.sessionList.children) arrive(book, '0 40px', book.style.getPropertyValue('--distance') * 50);
    });
  }
}

const go = (name, kind) => openPath(pathOf(name), kind);

async function openPath(path, kind) {
  if (location.pathname !== path) history.pushState(null, '', path);
  await showView(kind);
  window.scrollTo(0, 0);
  $('.view:not([hidden])')?.focus();
}

// Links inside the app switch the page without loading it again. In a new tab they work like any link.
function onLinkClick(e) {
  const link = e.target.closest('a');
  if (!link || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  if (link.target || link.origin !== location.origin || !readPath(link.pathname)) return;
  e.preventDefault();
  if (link.pathname === location.pathname) return;
  if (link === els.newSession) state.isDraft = false; // always an empty form
  openPath(link.pathname);
}

// The links to the pages of the open session and chat
function updateLinks() {
  if (!state.session) return;
  for (const link of $$('a[data-view]')) link.href = pathOf(link.dataset.view);
}

// ===== SESSIONS =====
async function api(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    keepalive: method === 'DELETE', // the page can be closing
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || 'the server did not answer');
  return data;
}

// Where the sources and chats of the open session live on the server
const sessionUrl = (path = '') => `/api/sessions/${state.session.id}${path}`;

function setSession(session) {
  state.session = session;
  showSessionName(session.name);
  updateLinks();
}

function showSessionName(name) {
  state.session.name = name;
  for (const title of els.sessionTitles) if (!title.isContentEditable) title.textContent = name; // not while it is being changed
  els.sourcesOwner.textContent = name;
  els.pastTitle.textContent = `Chats in ${name}`;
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
 * Load a session, with one of its chats or the last used one ready on the Chat page
 */
async function openSession(id, chatId) {
  const path = location.pathname;
  const { session } = await api('POST', `/api/sessions/${id}/open`);
  if (location.pathname !== path) return;
  leaveSession();
  setSession(session);
  const [chats] = await Promise.all([loadChats(), refreshKnowledgeAndSnapshots(false)]);
  if (state.session !== session) return;
  const newest = chats[0]?.id;
  if (chatId || newest) await showChat(chatId || newest).catch(() => newest && showChat(newest));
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

// Nothing of the first link or files could be loaded: do not leave an empty session on the shelf.
// The New session page keeps what was typed, and makes another one on the next try.
async function dropEmptyDraft() {
  const { session } = state;
  const rows = [...els.videoList.children, ...els.fileList.children];
  if (!state.isDraft || !session || state.isPlaylistProcessing || state.sources.length > 0) return;
  if (rows.some((row) => row.dataset.status !== 'failed')) return; // the other one is still loading, or paused
  try {
    await api('DELETE', sessionUrl());
  } catch { return; }
  if (state.session !== session) return;
  Object.assign(state, { session: null, playlistSnapshot: null, uploadSnapshot: null, playlistPaused: false });
  els.videoList.replaceChildren();
  els.fileList.replaceChildren();
  updatePlaylistControls();
}

// On the New session page there is no list that shows what is wrong with a video or file
const firstProblem = (list) => ($('#view-new-session').hidden ? '' : list.querySelector('.row-problem:not(:empty)')?.textContent || '');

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

// The book at the given place comes to the middle, first is the last used one
async function loadSessions(place = 0) {
  let sessions = [];
  try {
    ({ sessions } = await api('GET', '/api/sessions'));
    sessions = sessions.filter(({ id }) => !deletedIds.has(id));
  } catch (err) {
    setStatus(els.sessionsStatus, `Could not load your sessions: ${err.message}`, 'error');
  }
  els.settingsClearSources.disabled = !sessions.some(({ videos, files }) => videos + files > 0);
  els.sessionList.replaceChildren(...sessions.map((session) => {
    const li = document.createElement('li');
    li.dataset.sessionId = session.id;
    li.append(sessionCard(session));
    return li;
  }));

  const add = document.createElement('li');
  add.className = 'session-new';
  add.innerHTML = '<a href="/new-session"><span class="plus" aria-hidden="true"></span>New session</a>';
  els.sessionList.append(add);
  for (const button of els.bookRing.querySelectorAll('.ring-btn')) button.hidden = sessions.length === 0;
  els.ringHint.textContent = sessions.length > 0 ? `${plural(sessions.length, 'session')}. ` : '';
  bookRing.show(Math.min(place, Math.max(0, sessions.length - 1)));
}

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const describeSources = ({ videos, files }) => [videos && plural(videos, 'video'), files && plural(files, 'file')].filter(Boolean).join(' and ');

function sessionCard(session) {
  const { id, name, updatedAt, chats } = session;
  const card = document.createElement('div');
  card.className = 'session-card';
  card.style.setProperty('--book', COVERS[session.cover % COVERS.length]);
  card.innerHTML = `
    <button type="button" class="btn" data-action="open">Open</button>
    <div class="book-label">
      <h2 class="hand renamable" tabindex="0" title="Double-click to rename"></h2>
      <p><span>Sources</span><span class="sources"></span></p>
      <p><span>Chats</span><span class="chats"></span></p>
      <p><span>Last used</span><span class="used"></span></p>
      <button type="button" class="text-btn" data-action="delete">Delete</button>
    </div>
  `;
  const title = card.querySelector('h2');
  title.textContent = name;
  card.querySelector('.sources').textContent = describeSources(session).replace(' and ', ', ') || 'None yet';
  card.querySelector('.chats').textContent = chats || 'None yet';
  card.querySelector('.used').textContent = whenText(updatedAt);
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

const openFromList = ({ id }) => openPath(pathTo('past-chats', { sessionId: id }), 'book');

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

async function deleteFromList({ id, name, ...session }) {
  const holds = [describeSources(session), session.chats && plural(session.chats, 'chat')].filter(Boolean).join(' and ');
  const confirmed = await showConfirmDialog({
    title: 'Delete this session?',
    message: `${holds ? `Its ${holds} are deleted too.` : 'It is still empty.'} Your other sessions stay.`,
    detail: name,
    confirmText: 'Delete session',
  });
  if (!confirmed) return;

  if (state.session?.id === id) leaveSession();
  deletedIds.add(id);
  const place = bookRing.front();
  const book = els.sessionList.querySelector('.front');
  await dropOut(book);
  await reloadBooks(place);
  offerUndo({ id, what: 'session', path: `/api/sessions/${id}`, bringBack: () => reloadBooks(place), reload: loadSessions, status: els.sessionsStatus });
}

// The books that stay move to their new places. One that changes sides would fly across, so it only fades in.
async function reloadBooks(place) {
  const before = new Map([...els.sessionList.children].map((li) => {
    const { transform, opacity } = getComputedStyle(li);
    return [li.dataset.sessionId, { offset: li.style.getPropertyValue('--offset'), look: { transform, opacity } }];
  }));
  await loadSessions(place);
  for (const li of isStill() ? [] : els.sessionList.children) {
    const { offset, look } = before.get(li.dataset.sessionId) || {};
    if (!look) {
      arrive(li, '0 40px');
      continue;
    }
    const isNear = Math.abs(offset - li.style.getPropertyValue('--offset')) < 1.6;
    li.animate([isNear ? look : { opacity: 0 }, {}], { duration: 280, easing: EASE_IN_OUT });
  }
  els.sessionList.inert = false;
  els.sessionList.querySelector('.front :is(button, a)').focus(); // the button that had focus is gone
}

// ===== UNDO =====
// The server only hears about a deleted session or chat when the time to undo is over
const deletedIds = new Set();
let undoable = null; // what the Undo button that shows now brings back

function offerUndo(deleted) {
  finishDelete(); // the one before
  const box = document.createElement('div');
  box.className = 'undo';
  box.innerHTML = `
    <p></p>
    <button type="button" class="btn undo-btn"><i></i><span>Undo</span></button>
    <button type="button" class="undo-close" aria-label="Close"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M2 2l12 12M14 2L2 14" /></svg></button>
  `;
  box.querySelector('p').textContent = deleted.what === 'chat' ? 'Chat deleted.' : 'Session deleted.';
  els.undoArea.replaceChildren(box);
  arrive(box);

  // What is left in the button is the time that is left. It waits for a mouse or the keyboard on the message.
  const timer = box.querySelector('i').animate([{ transform: 'none' }, { transform: 'scaleX(0)' }], { duration: UNDO_MS, fill: 'forwards' });
  timer.onfinish = finishDelete;
  undoable = { ...deleted, timer };
  const wait = () => { if (undoable?.timer === timer) timer.pause(); };
  const goOn = () => { if (undoable?.timer === timer && !box.matches(':hover, :focus-within')) timer.play(); };
  for (const type of ['pointerenter', 'focusin']) box.addEventListener(type, wait);
  for (const type of ['pointerleave', 'focusout']) box.addEventListener(type, () => setTimeout(goOn));
  box.querySelector('.undo-btn').addEventListener('click', async () => {
    const { id, bringBack } = closeUndo() || {};
    if (!id) return;
    deletedIds.delete(id);
    await bringBack();
  });
  box.querySelector('.undo-close').addEventListener('click', finishDelete);
}

function closeUndo() {
  const closed = undoable;
  if (!closed) return null;
  undoable = null;
  closed.timer.pause();
  const box = els.undoArea.firstElementChild;
  box.inert = true;
  box.animate([{}, { opacity: 0 }], { duration: isStill() ? 0 : 140, fill: 'forwards' }).onfinish = () => box.remove();
  return closed;
}

async function finishDelete() {
  const { id, what, path, reload, status } = closeUndo() || {};
  if (!id) return;
  try {
    await api('DELETE', path);
  } catch (err) {
    deletedIds.delete(id);
    await reload().catch(() => {}); // it is still there
    setStatus(status, `Could not delete the ${what}: ${err.message}`, 'error');
  }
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
async function showApiKeyPrompt(message) {
  await go('settings');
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
  window.addEventListener('popstate', () => showView()); // back and forward
  document.addEventListener('click', onLinkClick);
  window.addEventListener('pagehide', finishDelete);
  for (const type of ['keydown', 'pointerdown']) {
    window.addEventListener(type, () => root.classList.toggle('by-key', type === 'keydown'), true);
  }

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

  // Sessions
  els.sessionName.addEventListener('change', saveDraftName);
  for (const title of els.sessionTitles) {
    makeRenamable(title, () => {
      if (!state.session) return null;
      const { id, name } = state.session;
      return { name, save: (newName) => renameSession(id, newName) };
    });
  }
  els.newAddPlaylist.addEventListener('click', loadPlaylist);
  els.newPlaylistUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') loadPlaylist(); });
  els.newUpload.addEventListener('click', () => els.fileInput.click());
  els.startChat.addEventListener('click', async () => { await go('chat'); els.chatInput.focus(); });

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
  els.dropZone.addEventListener('dragleave', (e) => {
    if (!els.dropZone.contains(e.relatedTarget)) els.dropZone.classList.remove('dragover'); // not when moving over its text
  });
  els.dropZone.addEventListener('drop', handleFileDrop);
  els.fileList.addEventListener('click', onFileRowActionClick);

  // Chat
  createCommandMenu(els.chatInput, $('#command-menu')); // before the next ones, it uses Enter first
  els.askForm.addEventListener('submit', (e) => { e.preventDefault(); sendMessage(); });
  els.chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  });
  els.chatInput.addEventListener('input', autoResizeTextarea);
  els.sideToggle.addEventListener('click', () => withMotion('side', () => showSide(els.sideToggle.getAttribute('aria-expanded') === 'false')));
  showSide(localStorage.getItem('side') !== 'closed');
  // On a phone the page scrolls, not the messages. Capture sees both.
  document.addEventListener('scroll', () => { pinFrame ||= requestAnimationFrame(shrinkQuestions); }, { capture: true, passive: true });
  els.engine.addEventListener('change', () => {
    localStorage.setItem('engine', els.engine.value);
    syncApiKeyDependentUI();
  });
  els.sourceFilter.addEventListener('change', renderSideSources);
  addMenu(els.sourceFilter);
  addMenu(els.engine, { note: modelName, footer: 'Models of the other AIs can be changed in <a href="/settings">Settings</a>.' });
  addMenu(els.mode, { note: (mode) => MODE_NOTES[mode] });
  els.sideSources.addEventListener('click', onSideSourceClick);
  els.starters.addEventListener('click', handlePromptClick);
  els.messages.addEventListener('click', handlePromptClick);
  chatMarks = createChatMarks(els.messages, $('#chat-marks'), isStill);
  els.starters.firstElementChild.append(...COMMANDS.filter(({ short }) => short).map(({ name, short }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.prompt = `/${name} `; // a topic can follow
    button.innerHTML = '<b></b><span></span>';
    button.firstElementChild.textContent = `/${name}`;
    button.lastElementChild.textContent = short;
    return button;
  }));
  els.newChat.addEventListener('click', startNewChat);
  els.sideNewChat.addEventListener('click', startNewChat);
  els.sideChats.addEventListener('click', onChatListClick);
  els.chatList.addEventListener('click', onChatListClick);
}

// Buttons in a new chat, and commands an answer suggests. The student can still change it.
function handlePromptClick(event) {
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

// ===== VIDEO HISTORY =====
async function loadHistory() {
  let history;
  try {
    ({ history } = await api('GET', '/api/history'));
  } catch (err) {
    setStatus(els.settingsStatus, `Could not load the video history: ${err.message}`, 'error');
    return;
  }
  els.historyList.replaceChildren(...history.map(({ id, url, title, videos, addedAt }) => {
    const row = document.createElement('li');
    row.innerHTML = `
      <div><a target="_blank" rel="noopener"></a><p class="small"></p></div>
      <div class="history-actions">
        <button type="button" class="text-btn" data-action="use">Use again</button>
        <button type="button" class="text-btn" data-action="remove">Remove</button>
      </div>
    `;
    const link = row.querySelector('a');
    link.href = url;
    link.textContent = title;
    row.querySelector('p').textContent = `${url.includes('/playlist?') ? `Playlist, ${plural(videos, 'video')}` : 'Video'}. ${whenText(addedAt)}`;
    const [use, remove] = row.querySelectorAll('button');
    use.after(copyButton('Copy link', `Copy link: ${title}`, { text: url }));
    use.title = 'Start a new session with it';
    for (const button of [use, remove]) button.setAttribute('aria-label', `${button.textContent}: ${title}`);
    use.addEventListener('click', async () => {
      state.isDraft = false; // an empty form
      await go('new-session');
      els.newPlaylistUrl.value = url;
      els.newAddPlaylist.focus();
    });
    remove.addEventListener('click', async () => {
      try {
        await api('DELETE', `/api/history/${id}`);
        await foldAway(row);
      } catch (err) {
        setStatus(els.settingsStatus, `Could not remove it: ${err.message}`, 'error');
      }
    });
    return row;
  }));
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

  const link = parseYoutubeLink(url);
  if (!link) {
    setStatus(els.playlistStatus, 'This is not a YouTube video or playlist link.', 'error');
    field.focus();
    return;
  }
  const { videoId, playlistId } = link;
  // A video opened from a playlist has both in its link
  const whole = videoId && playlistId ? await showConfirmDialog({
    title: 'This video is part of a playlist',
    message: 'Add the whole playlist, or only this video?',
    tone: 'normal',
    confirmText: 'Whole playlist',
    altText: 'Only this video',
  }) : playlistId && true;
  if (whole === false) return;

  try {
    await ensureSession();
  } catch (err) {
    setStatus(els.playlistStatus, `Could not start the session: ${err.message}`, 'error');
    return;
  }
  setStatus(els.playlistStatus, 'Looking up the link...');
  const isLoaded = await streamPlaylistRequest('/playlist/load', {
    url: whole === true ? `https://www.youtube.com/playlist?list=${playlistId}` : `https://www.youtube.com/watch?v=${videoId}`,
    apiKey: state.apiKey,
  });
  await dropEmptyDraft();
  if (isLoaded && state.session && field.value.trim() === url) field.value = ''; // ready for the next one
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
  const title = next.querySelector('.video-title').textContent;
  setStatus(els.playlistStatus, total === 1 ? `Loading "${title}"` : `Loading video ${done + 1} of ${total}: ${title}`);
  els.playlistProgress.hidden = false;
  const count = Math.min(total, 30);
  const boxes = els.playlistProgress.children;
  if (boxes.length !== count) els.playlistProgress.replaceChildren(...Array.from({ length: count }, () => document.createElement('i')));
  [...boxes].forEach((box, i) => box.classList.toggle('full', i < Math.round((done / total) * count)));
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
      setStatus(els.playlistStatus, `Could not load this link: ${err.message}`, 'error');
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
    setStatus(els.playlistStatus, data.videoCount === 1 ? `Found "${data.title}".` : `Found ${data.videoCount} videos in "${data.title}".`);
    data.videos.forEach((v, i) => {
      arrive(addVideoItem(v.id, v.title, v.duration, v.status || 'pending'), '0 10px', inTurn(i, 30));
      if (v.message) updateVideoItem(v.id, v.status || 'pending', v.message);
    });
    showLoading(data.processed, data.videoCount);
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
    const { processedVideos: ready, failedVideos: failed } = data;
    const parts = [
      ready > 0 && `Done, ${plural(ready, 'video')} ${ready === 1 ? 'is' : 'are'} ready.`,
      failed > 0 && `${plural(failed, 'video')} could not be loaded, see ${$('#view-sources').hidden ? 'Sources' : 'below'}.`,
    ];
    const problem = ready === 0 && firstProblem(els.videoList);
    setStatus(els.playlistStatus, problem ? `Could not load this link: ${problem}` : parts.filter(Boolean).join(' '), ready > 0 ? 'success' : 'error');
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
  return item;
}

function updateVideoItem(videoId, status, message) {
  const item = document.getElementById(`video-${videoId}`);
  if (!item) return;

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
  const isJustReady = status === 'done' && item.dataset.status && item.dataset.status !== 'done';
  item.dataset.status = status;
  if (isJustReady && !lessMotion.matches) statusEl.animate([{ scale: 0.8, opacity: 0.4 }, { scale: 1.12, opacity: 1, offset: 0.6 }, { scale: 1 }], { duration: 320, easing: 'ease-out' });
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
  files.forEach((f, i) => arrive(addFileItem(f.name, 'pending'), '0 10px', inTurn(i, 30)));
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
    const problem = successCount === 0 && firstProblem(els.fileList);
    if (problem) setStatus(els.uploadStatus, `Could not load ${files.length === 1 ? 'the file' : 'the files'}: ${problem}`, 'error');
    else setStatus(els.uploadStatus,
      successCount === data.results.length ? 'Done, ready to ask about.' : `${successCount} of ${data.results.length} files are ready, see below.`,
      'success'
    );
    await refreshKnowledgeAndSnapshots(false);
  } catch (err) {
    if (state.session !== session) return;
    if (isApiKeyIssue(err.message)) {
      handleApiKeyFailure();
    }
    files.forEach(f => addFileItem(f.name, 'failed', { message: err.message }));
    setStatus(els.uploadStatus, `Could not upload files: ${err.message}`, 'error');
  } finally {
    await dropEmptyDraft();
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
    item.innerHTML = `
      <span class="file-name"></span>
      <span class="video-duration"></span>
      <span class="row-status"></span>
      <button type="button" class="text-btn source-retry-btn"></button>
      <button type="button" class="text-btn source-remove-btn" data-source-type="file">Remove</button>
      <p class="row-problem"></p>
    `;
    els.fileList.prepend(item);
  }

  if (info?.id) item.dataset.itemId = info.id;
  if (info?.sourceId) {
    item.dataset.sourceId = info.sourceId;
    item.dataset.sourceType = 'file';
  }

  item.querySelector('.file-name').textContent = filename;
  item.querySelector('.video-duration').textContent = fileKind(filename);
  showRowStatus(item, status, info?.message);

  const { sourceId, itemId } = item.dataset;
  const retry = item.querySelector('.source-retry-btn');
  retry.hidden = !((status === 'failed' || status === 'held') && itemId);
  retry.disabled = false;
  retry.dataset.itemId = itemId || '';
  retry.textContent = status === 'held' ? 'Load' : 'Try again';
  retry.setAttribute('aria-label', `${retry.textContent}: ${filename}`);
  const remove = item.querySelector('.source-remove-btn');
  remove.hidden = !(status === 'done' && sourceId);
  remove.disabled = false;
  remove.dataset.sourceId = sourceId || '';
  remove.setAttribute('aria-label', `Remove: ${filename}`);
  return item;
}

function fileKind(filename) {
  const ext = filename.split('.').pop().toUpperCase();
  return ext === 'DOCX' ? 'Word' : ext;
}

// ===== CHAT =====
async function sendMessage() {
  const message = els.chatInput.value.trim();
  if (!message || state.isStreaming) return;
  if (!els.engine.value && parseCommand(message)?.name !== 'find' && !requireApiKey()) return; // finding needs no AI

  state.isStreaming = true;
  lockChats(true);
  els.sendBtn.disabled = true;
  els.chatInput.value = '';
  els.chatInput.style.height = 'auto';

  // With its first question a chat gets its own address
  const wasNew = state.isNewChat;
  const setNew = (isNew) => {
    const path = pathOf('chat');
    state.isNewChat = isNew;
    updateLinks();
    if (location.pathname === path) history.replaceState(null, '', pathOf('chat'));
  };
  setNew(false);

  appendQuestion(message);
  const entry = appendAnswer();
  arrive(entry.previousElementSibling.querySelector('h2'), '0 28px');
  arrive(entry, '0 0', 140);
  const live = entry.querySelector('.text');
  live.className = 'text waiting';
  live.setAttribute('role', 'status');
  live.textContent = state.sources.length > 0 ? 'Searching your sources' : 'Thinking';

  let answer = '';
  let note; // below the text, while more of it is on its way
  const showStep = (text) => {
    if (!answer) {
      live.textContent = text;
      return;
    }
    if (!note) {
      note = document.createElement('div');
      note.className = 'text waiting';
      const margin = document.createElement('div');
      margin.className = 'margin';
      entry.append(margin, note);
    }
    note.textContent = text;
  };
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
    let extra;
    let problem = '';
    let isHint = false;
    let frame = 0;
    let pieces = 0;
    for await (const { event, data } of readEvents(response.body)) {
      if (event === 'sources') sources = data;
      if (event === 'extra') extra = data;
      if (event === 'error') ({ message: problem, isHint = false } = data);
      if (event === 'status') showStep(data.text);
      if (event !== 'token') continue;
      answer += data.token;
      pieces++;
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        showLive(live, answer);
      });
    }
    cancelAnimationFrame(frame);

    if (!answer) throw Object.assign(new Error(problem || 'no answer came back'), { isHint });
    const finish = () => {
      renderAnswer(entry, answer, sources, extra);
      entry.querySelectorAll('.margin > *').forEach((proof, i) => arrive(proof, '10px 0', 160 + inTurn(i, 40)));
    };
    const atBottom = isAtBottom();
    if ($('#view-chat').hidden) finish();
    else await withMotion('answer', finish);
    if (problem) { // it broke off halfway, so nothing was saved
      if (wasNew) setNew(true);
      entry.insertAdjacentHTML('beforeend', '<div class="margin"></div><div class="text problem" role="alert"></div>');
      entry.lastElementChild.textContent = `It stopped here: ${problem.replace(/[.\s]+$/, '')}. This answer is not saved, ask again.`;
    }
    // It came in one piece: start reading at the question, not at the end
    if (pieces === 1 && atBottom) entry.parentElement.scrollIntoView({ block: 'start' });
  } catch (err) {
    if (wasNew) setNew(true); // nothing was saved
    showProblem(entry, err.message, err.isHint);
    if (isApiKeyIssue(err.message)) handleApiKeyFailure();
  }

  state.isStreaming = false;
  els.sendBtn.disabled = false;
  lockChats(false);
  loadChats().catch(() => {}); // the answer is on screen, the list can wait
  if (!$('#view-chat').hidden) els.chatInput.focus({ preventScroll: true });
}

// Asks something else than what is in the field, which stays
function askNow(text) {
  if (state.isStreaming) return;
  const draft = els.chatInput.value;
  els.chatInput.value = text;
  sendMessage();
  if (!state.isStreaming) return; // the key is missing
  els.chatInput.value = draft;
  autoResizeTextarea();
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
  const command = parseCommand(text)?.name;
  for (const el of [entry.querySelector('h2'), entry.querySelector('.pinned')]) {
    el.textContent = text;
    if (!command) continue;
    const name = document.createElement('span');
    name.className = 'cmd';
    name.textContent = `/${command}`;
    el.replaceChildren(name, text.trim().slice(name.textContent.length));
  }
  // The question stays pinned as long as its own turn is on screen
  const turn = document.createElement('section');
  turn.className = 'turn';
  if (command) turn.dataset.command = command;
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
let pinFrame = 0;
let chatMarks;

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
  els.sideToggle.title = isOpen ? 'Hide this list' : 'Show chats and sources';
  els.sideToggle.setAttribute('aria-label', els.sideToggle.title);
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

// Not for someone who is on the way to an older question
function isAtBottom() {
  const box = els.messages;
  return box.scrollHeight - box.scrollTop - box.clientHeight < 80 && !chatMarks.isJumping();
}

// Follow the text only for someone who is reading at the bottom
function showLive(live, answer) {
  const atBottom = isAtBottom();
  live.className = 'text live';
  live.textContent = answer.replace(CITATION, '');
  if (atBottom) scrollToBottom();
}

function showProblem(entry, message, isHint) {
  entry.innerHTML = '<div class="margin"></div><div class="text problem" role="alert"></div>';
  if (isHint) { // nothing went wrong
    entry.querySelector('.text').classList.remove('problem');
    entry.querySelector('.text').textContent = message;
  } else entry.querySelector('.text').textContent = message.includes('(429)')
    ? 'NVIDIA is busy. Wait a minute, or choose another AI under "Answer with".'
    : `That did not work: ${message.replace(/[.\s]+$/, '')}. Try again, or choose another AI under "Answer with".`;
  scrollToBottom();
}

// A command on a line of its own, like "/diagram how sorting works", is a suggestion to click
function linkCommands(entry) {
  const isEdge = (node) => !node || node.nodeName === 'BR';
  const texts = document.createTreeWalker(entry, NodeFilter.SHOW_TEXT);
  const found = [];
  while (texts.nextNode()) {
    const node = texts.currentNode;
    if (isEdge(node.previousSibling) && isEdge(node.nextSibling) && parseCommand(node.data)?.topic) found.push(node);
  }
  for (const node of found) {
    const button = document.createElement('button');
    Object.assign(button, { type: 'button', className: 'suggestion', textContent: node.data.trim() });
    button.dataset.prompt = button.textContent;
    node.replaceWith(button);
  }
}

/**
 * One row per paragraph, with the proof for that paragraph in the margin
 */
function renderAnswer(entry, markdown, sources = [], { quiz, diagram } = {}) {
  const proofs = new Map(sources.flatMap((source) => {
    // Chats saved before the redesign only know the numbers
    const list = source.proofs || source.numbers.map((number) => ({ number, text: source.text }));
    return list.map((proof) => [proof.number, { ...proof, source }]);
  }));

  const question = entry.previousElementSibling.querySelector('h2').textContent;
  if (quiz) {
    renderQuiz(entry, quiz, {
      proofOf: ({ source, timestamp }) => {
        const proof = proofs.get(source);
        return [proofButton({ ...proof, timestamp }), proofFrom(proof.source.source)];
      },
      onExplain: (asked, right) => askNow(`Explain this in a different way: ${asked} The right answer is: ${right}`),
      onMore: () => askNow(question),
    });
    return;
  }
  if (diagram) {
    renderDiagram(entry, diagram, question, ({ source, timestamp }) => showProof({ ...proofs.get(source), timestamp }));
    return;
  }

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

  const html = [...entry.querySelectorAll('.text')].map((text) => text.innerHTML).join('');
  linkCommands(entry); // after the html, which is for copying
  const copy = copyButton('Copy', 'Copy this answer', { text: markdown.replace(CITATION, ''), html });
  copy.firstElementChild.className = 'copy-answer';
  copy.firstElementChild.insertAdjacentHTML('afterbegin', COPY_ICON);
  const margin = document.createElement('div');
  margin.className = 'margin';
  const row = document.createElement('div');
  row.className = 'answer-buttons';
  row.append(copy);
  const { name, topic } = parseCommand(question) || {};
  const next = { summarize: ['Quiz me on this', `/quiz ${topic}`], find: [`Explain ${topic}`, `Explain ${topic}`] }[name];
  if (next && sources.length > 0) {
    const button = document.createElement('button');
    Object.assign(button, { type: 'button', className: 'btn', textContent: next[0] });
    button.addEventListener('click', () => askNow(next[1].trim()));
    row.append(button);
  }
  entry.append(margin, row);
}

function renderDiagram(entry, diagram, question, onMinute) {
  const { topic } = parseCommand(question);
  entry.innerHTML = `
    <div class="margin"></div><div class="text diagram-box"></div>
    <div class="margin"></div><div class="text"><p>Click a step to see the minute it is explained.</p></div>
    <div class="margin"></div><div class="answer-buttons"><button type="button" class="btn">Save as picture</button><button type="button" class="btn">Make it simpler</button></div>
  `;
  entry.querySelector('.diagram-box').append(drawDiagram(diagram, onMinute));
  const [save, simpler] = entry.querySelectorAll('.btn');
  save.addEventListener('click', async () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await toPicture(diagram, topic));
    link.download = `${topic.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 60) || 'Diagram'}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  });
  simpler.hidden = diagram.steps.length <= 4;
  simpler.addEventListener('click', () => askNow(`/diagram ${topic.replace(/,?\s*with fewer steps$/i, '')} with fewer steps`.replace(/\s+/g, ' ')));
}

// The result is said next to the button: inside it a screen reader would not read it out
function copyButton(label, name, { text, html }) {
  const box = document.createElement('span');
  box.className = 'copy';
  box.innerHTML = '<button type="button" class="text-btn"></button><span role="status"></span>';
  const [button, result] = box.children;
  button.textContent = label;
  button.setAttribute('aria-label', name);
  let timer;
  button.addEventListener('click', async () => {
    try {
      // Word and Docs take the formatted one, text fields the other
      if (html && window.ClipboardItem) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        })]);
      } else await navigator.clipboard.writeText(text);
      result.textContent = 'Copied';
    } catch {
      result.textContent = 'Could not copy';
    }
    clearTimeout(timer);
    timer = setTimeout(() => { result.textContent = ''; }, 2000);
  });
  return box;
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
  state.isNewChat = messages.length === 0;
  updateLinks();
  els.mode.value = mode || '';
  showPicked(els.mode);
  els.messages.replaceChildren();
  for (const { role, content, sources, quiz, diagram } of messages) {
    if (role === 'user') appendQuestion(content);
    else renderAnswer(appendAnswer(), content, sources, { quiz, diagram });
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
  const path = location.pathname;
  const response = await fetch(sessionUrl(`/chat/history?chatId=${encodeURIComponent(id)}`));
  if (!response.ok) throw new Error('the server did not answer');
  const chat = await response.json();
  if (state.session === session && location.pathname === path) switchToChat(id, chat);
}

async function startNewChat() {
  switchToChat(crypto.randomUUID(), { messages: [] });
  await go('chat');
  els.chatInput.focus();
}

function nameChatCard(card, title) {
  card.querySelector('.chat-title').textContent = title;
  card.querySelector('.text-btn').setAttribute('aria-label', `Delete chat: ${title}`);
}

async function loadChats() {
  const { session } = state;
  const { chats: saved } = await (await fetch(sessionUrl('/chat/chats'))).json();
  if (state.session !== session) return [];
  const chats = saved.filter(({ id }) => !deletedIds.has(id));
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
    const setTip = () => { button.title = `${chat.title}. Double-click to rename.`; }; // long names are cut off
    setTip();
    makeRenamable(button, () => ({
      name: chat.title,
      save: async (newTitle) => {
        ({ title: chat.title } = await api('PATCH', `/api/sessions/${session.id}/chat/chats/${encodeURIComponent(id)}`, { title: newTitle }));
        const card = [...els.chatList.children].find((el) => el.dataset.chatId === id);
        if (card) nameChatCard(card, chat.title);
        setTip();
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
  els.sideNewChat.disabled = locked;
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
      history.pushState(null, '', pathTo('chat', button.dataset));
      await showView();
    }
    if (!els.sideChats.querySelector('.renamable')) els.chatInput.focus();
    return;
  }

  const card = button.closest('.chat-card');
  els.chatsStatus.innerHTML = '';
  try {
    if (button.classList.contains('chat-open')) {
      await openPath(pathTo('chat', card.dataset));
    } else {
      await removeChat(card);
    }
  } catch (err) {
    setStatus(els.chatsStatus, `That did not work: ${err.message}`, 'error');
  }
}

async function removeChat(card) {
  const id = card.dataset.chatId;
  const confirmed = await showConfirmDialog({
    title: 'Delete this chat?',
    message: 'Its questions and answers are deleted too. Your videos and files stay.',
    detail: card.querySelector('.chat-title').textContent,
    confirmText: 'Delete chat',
  });
  if (!confirmed) return;

  const path = sessionUrl(`/chat/chats/${encodeURIComponent(id)}`);
  deletedIds.add(id);
  const instead = id === state.chatId && crypto.randomUUID();
  if (instead) switchToChat(instead, { messages: [] });
  await dropOut(card);
  await reloadChatCards();
  offerUndo({
    id,
    what: 'chat',
    path,
    bringBack: async () => {
      if (instead && state.chatId === instead) await showChat(id);
      await reloadChatCards();
    },
    reload: loadChats,
    status: els.chatsStatus,
  });
}

// The cards that stay move to their new places
async function reloadChatCards() {
  const before = new Map([...els.chatList.children].map((card) => [card.dataset.chatId, card.getBoundingClientRect()]));
  await loadChats();
  for (const card of isStill() ? [] : els.chatList.children) {
    const old = before.get(card.dataset.chatId);
    const now = card.getBoundingClientRect();
    if (!old) arrive(card, '0 40px');
    else card.animate([{ translate: `${old.x - now.x}px ${old.y - now.y}px` }, {}], { duration: 280, easing: EASE_IN_OUT });
  }
  els.chatList.querySelector('button').focus(); // the button that had focus is gone
}

async function clearAllSourcesFromSettings() {
  const confirmed = await showConfirmDialog({
    title: 'Remove all sources?',
    message: 'Every session loses its videos and files. Your chats and your key stay.',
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
    menu.style.transformOrigin = goesUp ? 'bottom left' : 'top left'; // grows out of the button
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
    button.title = `${source.name || source.id}. Click to ask about this one only.`;
    li.querySelector('.name').textContent = source.name || source.id;
    li.querySelector('.length').textContent = source.type === 'file' ? fileKind(source.name || '') : (source.duration || '').replace('Unknown', '');
    return li;
  }));
  els.seeAll.hidden = state.sources.length > 0 && state.sources.length <= SIDE_SOURCES;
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
  const row = addVideoItem(item.videoId, item.title || `Video ${item.videoId}`, item.duration || 'Unknown', status);
  updateVideoItem(item.videoId, status, item.message || '');
  return row;
}

function hydrateFileItemFromSnapshot(item) {
  return addFileItem(item.filename || item.id, item.status || 'pending', {
    id: item.id,
    sourceId: item.sourceId,
    chunkCount: item.chunkCount || 0,
    charCount: item.charCount || 0,
    type: item.type || '',
    message: item.message || '',
  });
}

// Rows that are there already stay, so what moves in them is not cut off
function hydratePendingStates() {
  els.videoList.prepend(...(state.playlistSnapshot?.pending?.items || []).map(hydrateVideoItemFromSnapshot));
  els.fileList.prepend(...(state.uploadSnapshot?.pending?.items || []).map(hydrateFileItemFromSnapshot).reverse());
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
    message: 'You can no longer ask about it in this session. Your chats stay.',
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

    // The server lists a file uploaded since it started as removed, so it can be uploaded again. That row stays.
    if (row && sourceType !== 'video' && !state.uploadSnapshot?.pending?.items.some((item) => item.sourceId === sourceId)) {
      await foldAway(row);
    }

    if (row && sourceType === 'video') {
      const videoId = row.id.replace('video-', '');
      // Retry only works while the server still has this video's playlist loaded
      const canRetry = state.playlistSnapshot?.pending?.items.some((item) => item.videoId === videoId);
      if (!canRetry) {
        await foldAway(row);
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
