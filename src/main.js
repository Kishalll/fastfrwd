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
  sessionId: localStorage.getItem('session_id') || crypto.randomUUID(),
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
};
localStorage.setItem('session_id', state.sessionId);
let sourceSyncTimer = null;

// ===== DOM REFS =====
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const els = {
  newChat: $('#new-chat'),
  messages: $('#messages'),
  sideSources: $('#side-sources'),
  seeAll: $('#see-all'),
  chatSlot: $('#chat-slot'),
  startSlot: $('#start-slot'),
  starters: $('#starters'),
  askForm: $('#ask-form'),
  chatInput: $('#chat-input'),
  sendBtn: $('#send-btn'),
  sourceFilterRow: $('#source-filter-row'),
  sourceFilter: $('#source-filter'),
  engine: $('#engine'),
  mode: $('#mode'),
  modeHint: $('#mode-hint'),
  keyReady: $('#key-ready'),
  keyMissing: $('#key-missing'),
  apiKeyInput: $('#api-key-input'),
  apiKeySave: $('#api-key-save'),
  apiHint: $('#api-hint'),
  sourcesReady: $('#sources-ready'),
  startPlaylistUrl: $('#start-playlist-url'),
  startAddPlaylist: $('#start-add-playlist'),
  startUpload: $('#start-upload'),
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
  clearText: $('#clear-text'),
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

const VIEWS = { chat: 'Chat', sources: 'Sources', 'past-chats': 'Past chats', settings: 'Settings' };
const SIDE_SOURCES = 8;
const LONG_QUESTION = 160; // longer ones are not written by hand
// The tag the AI puts after what it used, like [S2] or [S1, S3]
const CITATION = /\s*\[S\d+(?:\s*,\s*S?\d+)*\]/g;

const AI_NOTES = {
  opencode: 'Free models only',
  codex: 'Uses your ChatGPT plan',
  claude: 'Uses your Claude plan',
  antigravity: 'Uses your Google account',
};
const MODE_NOTES = {
  '': 'Normal explains step by step.',
  code: 'Code shows a working example first, then explains it.',
  maths: 'Maths solves it in steps, then checks the result.',
  theory: 'Theory explains the idea in words.',
};

// ===== INIT =====
async function init() {
  setupEventListeners();
  await Promise.all([showChat(state.sessionId), loadChats()]).catch(() => {}); // server not ready yet
  await loadEngines();

  let problem = 'Could not reach the FastFrwd server. Start it, then reload this page.';
  try {
    const config = await (await fetch('/api/config')).json();
    if (config.hasKey && config.isValid) state.apiKey = '__env__'; // marker: key is on the server
    problem = config.hasKey && !config.isValid ? 'The saved NVIDIA key does not work. Paste a new one.' : '';
  } catch (e) { /* server not ready yet */ }

  syncApiKeyDependentUI();
  showView();
  await refreshKnowledgeAndSnapshots(true);
  if (problem) showApiKeyPrompt(problem);
}

// ===== PAGES =====
function showView() {
  const name = Object.hasOwn(VIEWS, location.hash.slice(1)) ? location.hash.slice(1) : 'chat';
  const isStart = name === 'chat' && !els.messages.childElementCount;
  const shown = isStart ? 'start' : name;

  for (const view of $$('.view')) view.hidden = view.id !== `view-${shown}`;
  for (const link of $$('.top nav a')) {
    if (link.hash === `#${shown}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = isStart ? 'FastFrwd' : `${VIEWS[name]} - FastFrwd`;

  // One form for both places, so what is typed and picked stays
  const slot = isStart ? els.startSlot : els.chatSlot;
  if (name === 'chat' && els.askForm.parentElement !== slot) slot.append(els.askForm);
  if (shown === 'chat') scrollToBottom();
  if (shown === 'settings') refreshSettingsKeyStatus();
}

function go(name) {
  if (location.hash !== `#${name}`) history.pushState(null, '', `#${name}`);
  showView();
  window.scrollTo(0, 0);
  $('.view:not([hidden])').focus();
}

// AI tools on this computer that can answer instead of NVIDIA
async function loadEngines() {
  try {
    ({ agents: state.agents } = await (await fetch('/api/chat/engines')).json());
  } catch (e) { /* NVIDIA still works */ }

  els.engine.replaceChildren(new Option('NVIDIA', ''), ...state.agents.map(({ id, name }) => new Option(name, id)));
  // Before the redesign the model was saved along with it, as "codex:gpt-6-luna"
  const saved = (localStorage.getItem('engine') || '').split(':')[0];
  els.engine.value = state.agents.some(({ id }) => id === saved) ? saved : '';
}

function pickedModel({ id, models }) {
  const saved = localStorage.getItem(`model_${id}`);
  return models.includes(saved) ? saved : models[0];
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
      const label = document.createElement('label');
      const select = document.createElement('select');
      select.className = 'field';
      select.append(...agent.models.map((model) => new Option(model.replace(/^opencode\//, ''), model)));
      select.value = pickedModel(agent);
      select.addEventListener('change', () => localStorage.setItem(`model_${agent.id}`, select.value));
      select.setAttribute('aria-label', `Model for ${agent.name}`);
      label.append('Model', select);
      li.append(label);
      return li;
    }),
  );
}

async function refreshKnowledgeAndSnapshots(showResumePrompt) {
  await Promise.all([loadSources(), loadPendingSnapshots()]);
  if (showResumePrompt) maybeShowResumeModal();
}

// Asks for a key on the page that is open: on the start page itself, otherwise in Settings
function showApiKeyPrompt(message) {
  if (!$('#view-start').hidden) {
    setApiHint(message, true);
    els.apiKeyInput.focus();
    return;
  }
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
  const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const parts = [];
  if (hasVideos) parts.push(count(videos.heldVideos + videos.pendingVideos, 'video'));
  if (hasFiles) parts.push(count(files.heldFiles + files.pendingFiles, 'file'));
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
    requests.push(fetch('/api/playlist/defer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: state.apiKey }),
    }));
  }
  if (state.uploadSnapshot?.canResume) {
    requests.push(fetch('/api/upload/defer', {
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
  els.apiKeySave.addEventListener('click', saveApiKey);
  els.apiKeyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveApiKey(); });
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

  // Start page
  els.startAddPlaylist.addEventListener('click', addPlaylistFromStart);
  els.startPlaylistUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') addPlaylistFromStart(); });
  els.startUpload.addEventListener('click', () => els.fileInput.click());
  els.starters.addEventListener('click', handleStarterPromptClick);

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
  els.engine.addEventListener('change', () => localStorage.setItem('engine', els.engine.value));
  els.mode.addEventListener('change', showModeHint);
  els.sourceFilter.addEventListener('change', renderSideSources);
  els.sideSources.addEventListener('click', onSideSourceClick);
  els.newChat.addEventListener('click', startNewChat);
  els.chatList.addEventListener('click', onChatListClick);
}

function addPlaylistFromStart() {
  els.playlistUrl.value = els.startPlaylistUrl.value;
  els.startPlaylistUrl.value = '';
  go('sources');
  loadPlaylist();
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
  els.keyReady.hidden = !hasApiKey();
  els.keyMissing.hidden = hasApiKey();
  $('.step-number').classList.toggle('done', hasApiKey());
  const others = state.agents.map(({ name }) => name).join(', ');
  setApiHint(`The key stays on this computer.${others ? ` No key? Pick one of these under "Answer with" instead: ${others}.` : ''}`);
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

async function saveApiKey() {
  const key = els.apiKeyInput.value.trim();
  if (!key) {
    setApiHint('Paste your NVIDIA key first.', true);
    return;
  }

  els.apiKeySave.disabled = true;
  setApiHint('Checking the key...');
  try {
    await saveApiKeyToServer(key);
    state.apiKey = '__env__';
    els.apiKeyInput.value = '';
    syncApiKeyDependentUI();
  } catch (err) {
    setApiHint(err.message, true);
  } finally {
    els.apiKeySave.disabled = false;
  }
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

function setApiHint(message, isError = false) {
  els.apiHint.textContent = message;
  els.apiHint.classList.toggle('problem', isError);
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
  const url = els.playlistUrl.value.trim();
  if (!url) {
    setStatus(els.playlistStatus, 'Paste a YouTube playlist link first.', 'error');
    els.playlistUrl.focus();
    return;
  }

  const normalizedUrl = normalizePlaylistUrl(url);
  if (!normalizedUrl) {
    setStatus(
      els.playlistStatus,
      'This is not a playlist link. Open the playlist on YouTube and copy that link, it has "list=" in it.',
      'error'
    );
    els.playlistUrl.focus();
    return;
  }

  await streamPlaylistRequest('/api/playlist/load', { url: normalizedUrl, apiKey: state.apiKey });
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
  return streamPlaylistRequest('/api/playlist/resume', { apiKey: state.apiKey });
}

async function resumeFiles() {
  try {
    setStatus(els.uploadStatus, 'Resuming paused file processing...');
    const response = await fetch('/api/upload/resume', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: state.apiKey }),
    });

    const data = await response.json();
    if (!response.ok || data.error) {
      throw new Error(data.error || 'Could not resume paused files');
    }

    if (Array.isArray(data.items)) {
      data.items.forEach(item => hydrateFileItemFromSnapshot(item));
    }

    setStatus(els.uploadStatus, 'Paused files finished processing.', 'success');
    await loadPendingSnapshots();
    await loadSources();
  } catch (err) {
    setStatus(els.uploadStatus, `Could not resume files: ${err.message}`, 'error');
    if (isApiKeyIssue(err.message)) handleApiKeyFailure();
  }
}

async function loadPendingSnapshots() {
  try {
    const [playlistRes, uploadRes] = await Promise.all([
      fetch('/api/playlist/pending'),
      fetch('/api/upload/pending'),
    ]);

    state.playlistSnapshot = playlistRes.ok ? await playlistRes.json() : null;
    state.uploadSnapshot = uploadRes.ok ? await uploadRes.json() : null;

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
    const response = await fetch('/api/playlist/defer', {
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
  const shouldClearList = endpoint === '/api/playlist/load' || endpoint === '/api/playlist/resume';
  let success = false;
  state.playlistPaused = false;
  state.isPlaylistProcessing = true;
  state.playlistAbortController = new AbortController();
  updatePlaylistControls();

  if (shouldClearList) els.videoList.innerHTML = '';
  els.playlistStatus.innerHTML = '';

  try {
    const response = await fetch(endpoint, {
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
      if (done) break;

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
    if (err?.name !== 'AbortError') {
      setStatus(els.playlistStatus, `Could not load this playlist: ${err.message}`, 'error');
      if (isApiKeyIssue(err.message)) {
        handleApiKeyFailure();
      }
    }
  }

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
  if (files.length > 0) go('sources');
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

  // Show file items as pending
  files.forEach(f => addFileItem(f.name, 'pending'));
  setStatus(els.uploadStatus, `Loading ${files.length === 1 ? files[0].name : `${files.length} files`}...`);

  const formData = new FormData();
  formData.append('apiKey', state.apiKey);
  replace.forEach(name => formData.append('replace', name));
  files.forEach(f => formData.append('files', f));

  try {
    const response = await fetch('/api/upload/files', {
      method: 'POST',
      body: formData,
    });

    const data = await response.json();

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
  showView();

  let answer = '';
  try {
    const response = await fetch('/api/chat/message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        sessionId: state.sessionId,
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
    if (pieces === 1) entry.previousElementSibling.scrollIntoView({ block: 'start' });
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
  entry.innerHTML = '<div class="margin"></div><h2></h2>';
  entry.querySelector('h2').textContent = text;
  els.messages.append(entry);
  scrollToBottom();
}

function appendAnswer() {
  const entry = document.createElement('div');
  entry.className = 'entry answer';
  entry.innerHTML = '<div class="margin"></div><div class="text"></div>';
  els.messages.append(entry);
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
  let lastSource;
  entry.replaceChildren(...[...page.childNodes].flatMap((node) => {
    if (!node.textContent.trim() && node.nodeName !== 'HR') return [];
    const margin = document.createElement('div');
    margin.className = 'margin';
    const seen = new Set();
    for (const number of takeCitations(node)) {
      const proof = proofs.get(number);
      const key = proof && `${proof.source.sourceId} ${proof.timestamp}`;
      if (!proof || seen.has(key)) continue;
      seen.add(key);
      margin.append(proofButton(proof));
      if (proof.source.sourceId !== lastSource) margin.append(proofFrom(proof.source.source));
      lastSource = proof.source.sourceId;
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
  from.textContent = name.length > 48 ? `${name.slice(0, 46).trim()}...` : name;
  return from;
}

function showProof({ source, timestamp, text }) {
  const name = document.createElement('strong');
  name.textContent = source.source;
  els.proofSource.replaceChildren(name, ...(timestamp ? [`Video at ${timestamp}`] : []));
  // Passages are cut at a fixed length, so the first and last word are often not whole
  els.proofText.textContent = `"...${text.replace(/\.\.\.$/, '').replace(/^\S+\s|\s\S+$/g, '').trim()}..."`;

  els.proofLink.hidden = source.type !== 'video';
  if (source.type === 'video') {
    const seconds = (timestamp || '0').split(':').reduce((total, part) => total * 60 + Number(part), 0);
    els.proofLink.href = `https://www.youtube.com/watch?v=${encodeURIComponent(source.sourceId.replace(/^video_/, ''))}&t=${seconds}s`;
    els.proofLink.textContent = timestamp ? `Open video at ${timestamp}` : 'Open video';
  }
  els.proof.showModal();
}

// ===== SAVED CHATS =====
function switchToChat(id, { messages, mode }) {
  state.sessionId = id;
  localStorage.setItem('session_id', id);
  els.mode.value = mode || '';
  showModeHint();
  els.messages.replaceChildren();
  for (const { role, content, sources } of messages) {
    if (role === 'user') appendQuestion(content);
    else renderAnswer(appendAnswer(), content, sources);
  }
}

function showModeHint() {
  els.modeHint.textContent = MODE_NOTES[els.mode.value];
}

async function showChat(id) {
  const response = await fetch(`/api/chat/history?sessionId=${encodeURIComponent(id)}`);
  if (!response.ok) throw new Error('the server did not answer');
  switchToChat(id, await response.json());
}

function startNewChat() {
  switchToChat(crypto.randomUUID(), { messages: [] });
  go('chat');
  els.chatInput.focus();
}

async function loadChats() {
  const { chats } = await (await fetch('/api/chat/chats')).json();
  els.chatList.replaceChildren(...chats.map(({ id, title, preview, updatedAt, mode }) => {
    const card = document.createElement('li');
    card.className = 'chat-card';
    card.dataset.chatId = id;
    card.innerHTML = `
      <button type="button" class="chat-open"><span class="chat-title"></span><span class="chat-preview"></span></button>
      <div class="chat-foot"><span></span><button type="button" class="text-btn">Delete</button></div>
    `;
    card.querySelector('.chat-title').textContent = title;
    card.querySelector('.chat-preview').textContent = preview;
    const name = els.mode.querySelector(`option[value="${mode || ''}"]`)?.textContent || 'Normal';
    card.querySelector('.chat-foot span').textContent = `${whenText(updatedAt)}, ${name} mode`;
    card.querySelector('.text-btn').setAttribute('aria-label', `Delete chat: ${title}`);
    return card;
  }));

  const add = document.createElement('li');
  add.className = 'chat-new';
  add.innerHTML = '<button type="button">Start a new chat</button>';
  els.chatList.append(add);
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
  els.chatList.inert = locked;
}

async function onChatListClick(event) {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.closest('.chat-new')) {
    startNewChat();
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

  const response = await fetch(`/api/chat/chats/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!response.ok && response.status !== 404) throw new Error('the chat could not be deleted');
  if (id === state.sessionId) switchToChat(crypto.randomUUID(), { messages: [] });
  await loadChats();
  setStatus(els.chatsStatus, 'Chat deleted.', 'success');
  els.chatList.querySelector('button').focus(); // the button that had focus is gone
}

async function clearAllSourcesFromSettings() {
  const confirmed = await showConfirmDialog({
    title: 'Remove all sources?',
    message: `${countSources(state.sources)} will be removed. Your past chats and your key stay.`,
    confirmText: 'Remove all sources',
  });
  if (!confirmed) return;

  els.settingsClearSources.disabled = true;
  setStatus(els.settingsStatus, 'Removing all sources...');

  try {
    const response = await fetch('/api/playlist/clear', { method: 'DELETE' });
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
    els.settingsClearSources.disabled = state.sources.length === 0;
  }
}

// ===== UTILITIES =====
function scrollToBottom() {
  const box = els.messages;
  box.scrollTop = box.scrollHeight;
  // On a phone the whole page scrolls instead
  if (box.scrollHeight <= box.clientHeight && !$('#view-chat').hidden) box.lastElementChild?.scrollIntoView({ block: 'nearest' });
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
  els.sourceFilterRow.hidden = state.sources.length < 2;
}

function countSources(sources) {
  const count = (type, name) => {
    const n = sources.filter((s) => s.type === type).length;
    return n > 0 ? `${n} ${name}${n === 1 ? '' : 's'}` : '';
  };
  return [count('video', 'video'), count('file', 'file')].filter(Boolean).join(' and ');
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
  renderSideSources();
  els.chatInput.focus();
}

function updateKnowledgeStats(sources) {
  state.sources = sources;
  updateSourceFilter();
  renderSideSources();
  const count = countSources(sources);
  els.sourcesReady.hidden = !count;
  els.sourcesReady.textContent = `${count} ready. You can add more here.`;
  $$('.step-number')[1].classList.toggle('done', Boolean(count));
  els.clearText.textContent = count ? `Removes ${count} from FastFrwd. Your past chats and your key stay.` : 'There is nothing to remove yet.';
  els.settingsClearSources.disabled = !count;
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
  button.disabled = true;
  try {
    setStatus(els.playlistStatus, 'Loading this video...');
    const response = await fetch(`/api/playlist/retry/${encodeURIComponent(videoId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: state.apiKey }),
    });

    const data = await response.json();
    if (!response.ok || data.error) {
      throw new Error(data.error || 'Video retry failed');
    }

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
    setStatus(els.playlistStatus, `Could not load this video: ${err.message}`, 'error');
    if (isApiKeyIssue(err.message)) handleApiKeyFailure();
  } finally {
    button.disabled = false;
  }
}

async function retryUploadedFile(itemId, button) {
  button.disabled = true;
  try {
    setStatus(els.uploadStatus, 'Loading this file...');
    const response = await fetch(`/api/upload/retry/${encodeURIComponent(itemId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: state.apiKey }),
    });

    const data = await response.json();
    if (!response.ok || data.error) {
      throw new Error(data.error || 'File retry failed');
    }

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
    message: 'You can no longer ask about it. Your past chats stay.',
    detail: label,
    confirmText: 'Remove',
  });
  if (!confirmed) return;

  button.disabled = true;

  try {
    const response = await fetch(`/api/playlist/source/${encodeURIComponent(sourceId)}`, {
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
  try {
    const response = await fetch('/api/playlist/sources');
    const data = await response.json();
    hydrateSourceLists(data.sources || []);
    reconcileRowsWithKnownSources(data.sources || []);
    updateKnowledgeStats(data.sources || []);
  } catch (e) { /* ignore on startup */ }
}

// ===== BOOT =====
init();
