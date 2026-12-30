/**
 * Upload Routes, for the files (PDF, DOCX, TXT, MD) of one session
 */

import { Router } from 'express';
import multer from 'multer';
import { createHash } from 'crypto';
import path from 'path';
import fs from 'fs';
import { parseFile, getSupportedExtensions } from '../services/fileParser.js';
import { chunkText } from '../services/chunker.js';
import { embedChunks } from '../services/indexer.js';
import vectorStore from '../services/vectorStore.js';
import { DATA_DIR } from '../services/dataDir.js';
import { addSourceTo, nameIfEmpty, removeSourceFrom, sourcesOf } from '../services/sessions.js';

// Configure multer for file uploads
const uploadDir = path.join(DATA_DIR, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, uniqueSuffix + path.extname(file.originalname));
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB per file
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const supported = getSupportedExtensions();
    if (supported.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported file type: ${ext}. Supported: ${supported.join(', ')}`));
    }
  },
});

const router = Router();

const states = new Map(); // session id -> state

function stateOf(session) {
  if (!states.has(session.id)) {
    states.set(session.id, {
      session,
      running: false,
      run: 0, // goes up on every start or stop, so an older job can tell it is outdated
      items: [],
      updatedAt: null,
    });
  }
  return states.get(session.id);
}

router.use((req, res, next) => {
  req.state = stateOf(req.session);
  next();
});

function nowIso() {
  return new Date().toISOString();
}

function startRun(state) {
  state.running = true;
  state.updatedAt = nowIso();
  return ++state.run;
}

function stopRun(state) {
  state.running = false;
  state.run++;
  state.updatedAt = nowIso();
}

function makeId() {
  return `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function toPublicItem(item) {
  return {
    id: item.id,
    filename: item.filename,
    sourceId: item.sourceId,
    status: item.status,
    message: item.message,
    chunkCount: item.chunkCount,
    charCount: item.charCount,
    type: item.type,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

// notes.pdf becomes notes (2).pdf when that name is taken
function uniqueName(filename, taken) {
  const { name, ext } = path.parse(filename);
  let unique = filename;
  for (let n = 2; taken.has(unique); n++) unique = `${name} (${n})${ext}`;
  return unique;
}

function removeReplaced(state, item) {
  for (const sourceId of item.replaces) {
    removeSourceFrom(state.session, sourceId);
    state.items = state.items.filter(other => other.sourceId !== sourceId);
  }
  item.replaces = [];
}

function cleanupStoredFile(item) {
  if (!item.storedPath) return;
  try {
    if (fs.existsSync(item.storedPath)) fs.unlinkSync(item.storedPath);
  } catch {
    // ignore cleanup errors
  }
  item.storedPath = null;
}

export function syncUploadItemOnSourceRemoval(session, sourceId) {
  const item = stateOf(session).items.find(f => f.sourceId === sourceId);
  if (!item) return;

  setItemStatus(item, 'failed', 'Removed from knowledge base. Re-upload this file to index again.', {
    chunkCount: 0,
  });
}

export function pauseOtherUploads(session) {
  for (const state of states.values()) {
    if (state.session === session) continue;
    stopRun(state);
    markPendingAsHeld(state.items);
  }
}

export function clearUploads(session) {
  const state = stateOf(session);
  stopRun(state);
  state.items.forEach(cleanupStoredFile);
  states.delete(session.id);
}

function setItemStatus(item, status, message, extra = {}) {
  item.status = status;
  if (message) item.message = message;
  item.updatedAt = nowIso();
  if (extra.chunkCount !== undefined) item.chunkCount = extra.chunkCount;
  if (extra.charCount !== undefined) item.charCount = extra.charCount;
  if (extra.type !== undefined) item.type = extra.type;
}

function markPendingAsHeld(items) {
  for (const item of items) {
    if (item.status === 'pending' || item.status === 'processing' || item.status === 'embedding') {
      setItemStatus(item, 'held', 'Paused. Click Retry to continue.');
    }
  }
}

function stateCounts(state) {
  const counts = {
    total: state.items.length,
    done: 0,
    failed: 0,
    held: 0,
    pending: 0,
  };

  for (const item of state.items) {
    if (item.status === 'done') counts.done++;
    else if (item.status === 'failed') counts.failed++;
    else if (item.status === 'held') counts.held++;
    else if (item.status === 'pending' || item.status === 'processing' || item.status === 'embedding') counts.pending++;
  }

  return counts;
}

function getPendingSnapshot(state) {
  const counts = stateCounts(state);
  return {
    canResume: counts.held > 0 || counts.pending > 0,
    running: state.running,
    pending: {
      totalFiles: counts.total,
      doneFiles: counts.done,
      failedFiles: counts.failed,
      heldFiles: counts.held,
      pendingFiles: counts.pending,
      updatedAt: state.updatedAt,
      items: state.items.map(toPublicItem),
    },
  };
}

// Returns null when the job was paused or cleared along the way
async function processFileItem(state, item, run) {
  if (!item.storedPath || !fs.existsSync(item.storedPath)) {
    setItemStatus(item, 'failed', 'Original uploaded file is missing. Re-upload this file to continue.');
    return { status: 'failed', message: item.message };
  }

  const sourceId = item.sourceId;

  setItemStatus(item, 'processing', 'Parsing file...');
  const parsed = await parseFile(item.storedPath, item.filename);
  if (run !== state.run) return null;

  const chunks = chunkText(parsed.content, {
    sourceId,
    sourceType: 'file',
    sourceName: parsed.filename,
    fileType: parsed.type,
  });

  if (chunks.length === 0) {
    setItemStatus(item, 'failed', 'File content was empty after parsing');
    return { status: 'failed', message: item.message };
  }

  setItemStatus(item, 'embedding', `Embedding ${chunks.length} chunks...`);
  const embeddings = await embedChunks(chunks);
  if (run !== state.run) return null;

  vectorStore.addSource(sourceId, {
    type: 'file',
    name: parsed.filename,
    fileType: parsed.type,
    chunkCount: chunks.length,
    charCount: parsed.charCount,
  }, chunks, embeddings);
  addSourceTo(state.session, sourceId);
  removeReplaced(state, item); // only now, so a failed upload never costs the old version

  setItemStatus(item, 'done', `✅ ${chunks.length} chunks indexed`, {
    chunkCount: chunks.length,
    charCount: parsed.charCount,
    type: parsed.type,
  });
  cleanupStoredFile(item);
  return { status: 'done', message: item.message };
}

async function processSpecificItems(state, items, disconnectedRef = { value: false }) {
  const run = startRun(state);
  const isOutdated = () => run !== state.run;

  for (const item of items) {
    if (disconnectedRef.value) {
      markPendingAsHeld([item]);
      continue;
    }

    try {
      await processFileItem(state, item, run);
    } catch (err) {
      if (!isOutdated()) setItemStatus(item, 'failed', err.message || 'File processing failed');
    }
    if (isOutdated()) return;

    if (disconnectedRef.value) {
      markPendingAsHeld(items);
      break;
    }

    await new Promise(r => setTimeout(r, 300));
    if (isOutdated()) return;
  }

  state.running = false;
  state.updatedAt = nowIso();
}

/**
 * POST /api/sessions/:sessionId/upload/files
 * Upload and process only newly uploaded files.
 * A name that is taken gets a number, unless the name is listed in the `replace` field.
 */
router.post('/files', (req, res, next) => {
  upload.array('files', 30)(req, res, function (err) {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    next();
  });
}, async (req, res) => {
  const { state, session } = req;
  if (!req.files || req.files.length === 0) return res.status(400).json({ error: 'No files uploaded' });
  if (state.running) return res.status(409).json({ error: 'File processing is already running' });

  const replaceNames = [].concat(req.body.replace || []);

  // The ID comes from the content, so the same file always maps to the same source
  const created = new Map();
  for (const file of req.files) {
    const sourceId = `file_${createHash('sha256').update(fs.readFileSync(file.path)).digest('hex')}`;
    const filename = Buffer.from(file.originalname, 'latin1').toString('utf8'); // multer reads names as latin1
    const others = sourcesOf(session).filter(s => s.type === 'file' && s.id !== sourceId);
    const replaces = replaceNames.includes(filename) ? others.filter(s => s.name === filename).map(s => s.id) : [];
    const taken = new Set([
      ...others.filter(s => !replaces.includes(s.id)).map(s => s.name),
      ...[...created.values()].map(item => item.filename),
    ]);
    const item = {
      id: makeId(),
      filename: uniqueName(filename, taken),
      replaces,
      storedPath: file.path,
      sourceId,
      status: 'pending',
      message: 'Pending',
      chunkCount: 0,
      charCount: 0,
      type: '',
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };

    const indexed = vectorStore.getSources().find(s => s.id === sourceId);
    if (indexed) {
      addSourceTo(session, sourceId);
      item.filename = indexed.name;
      setItemStatus(item, 'done', 'Already indexed', {
        chunkCount: indexed.chunkCount,
        charCount: indexed.charCount,
        type: indexed.fileType,
      });
    }

    if (indexed || created.has(sourceId)) cleanupStoredFile(item);
    if (!created.has(sourceId)) created.set(sourceId, item);
  }

  // Recent uploads first; unfinished old files stay below
  const isReplaced = item => created.has(item.sourceId);
  state.items.filter(isReplaced).forEach(cleanupStoredFile);
  state.items = [...created.values(), ...state.items.filter(item => !isReplaced(item))];
  state.updatedAt = nowIso();
  [...created.values()].filter(item => item.status === 'done').forEach(item => removeReplaced(state, item));
  nameIfEmpty(session, path.parse([...created.values()][0].filename).name);

  const disconnected = { value: false };
  res.on('close', () => {
    disconnected.value = true;
  });
  req.on('aborted', () => {
    disconnected.value = true;
  });

  const items = [...created.values()];
  await processSpecificItems(state, items.filter(item => item.status === 'pending'), disconnected);

  if (disconnected.value || res.writableEnded) return;

  const counts = stateCounts(state);
  res.json({
    results: items.map(toPublicItem),
    totalSources: sourcesOf(state.session).length,
    counts,
  });
});

/**
 * POST /api/sessions/:sessionId/upload/resume
 * Resume held/pending files only
 */
router.post('/resume', async (req, res) => {
  const { state } = req;
  if (state.running) return res.status(409).json({ error: 'File processing is already running' });

  const targets = state.items.filter(item => item.status === 'held' || item.status === 'pending');
  if (targets.length === 0) return res.status(404).json({ error: 'No interrupted files to resume' });

  await processSpecificItems(state, targets, { value: false });

  res.json({
    resumed: targets.length,
    items: targets.map(toPublicItem),
    totalSources: sourcesOf(state.session).length,
    counts: stateCounts(state),
  });
});

/**
 * POST /api/sessions/:sessionId/upload/retry/:itemId
 * Retry one failed/held file
 */
router.post('/retry/:itemId', async (req, res) => {
  const { state } = req;
  const itemId = req.params.itemId;

  if (state.running) return res.status(409).json({ error: 'File processing is already running' });

  const item = state.items.find(f => f.id === itemId);
  if (!item) return res.status(404).json({ error: 'File item not found' });

  if (!['failed', 'held', 'pending'].includes(item.status)) {
    return res.status(400).json({ error: 'Only failed or held files can be retried' });
  }

  const run = startRun(state);
  try {
    await processFileItem(state, item, run);
  } catch (err) {
    if (run === state.run) setItemStatus(item, 'failed', err.message || 'Retry failed');
  } finally {
    if (run === state.run) stopRun(state);
  }

  res.json({
    item: toPublicItem(item),
    totalSources: sourcesOf(state.session).length,
    counts: stateCounts(state),
  });
});

/**
 * POST /api/sessions/:sessionId/upload/defer
 * Move interrupted pending items to held state
 */
router.post('/defer', (req, res) => {
  stopRun(req.state);
  markPendingAsHeld(req.state.items);
  res.json(getPendingSnapshot(req.state));
});

/**
 * GET /api/sessions/:sessionId/upload/pending
 */
router.get('/pending', (req, res) => {
  res.json(getPendingSnapshot(req.state));
});

export default router;
