/**
 * Playlist Routes, for the YouTube videos of one session, added as playlists or one by one
 */

import { Router } from 'express';
import { getVideos, getVideoTranscript } from '../services/youtube.js';
import { chunkText } from '../services/chunker.js';
import { embedChunks } from '../services/indexer.js';
import vectorStore from '../services/vectorStore.js';
import { addSourceTo, describeSession, nameIfEmpty, removeSourceFrom, setUnloaded, sourcesOf } from '../services/sessions.js';
import { addToHistory } from '../services/history.js';
import { syncUploadItemOnSourceRemoval } from './upload.js';

const router = Router();

const states = new Map(); // session id -> state

function stateOf(session) {
  if (!states.has(session.id)) {
    const { url = null, title = null, items = [] } = session.unloaded || {}; // from before a restart
    const state = {
      session,
      running: false,
      run: 0, // goes up on every start or stop, so an older job can tell it is outdated
      url,
      title,
      items: items.map(makeItem),
      updatedAt: null,
    };
    markInterruptedAsHeld(state);
    states.set(session.id, state);
  }
  return states.get(session.id);
}

function saveUnloaded(state) {
  if (states.get(state.session.id) !== state) return; // cleared meanwhile
  const items = state.items
    .filter((item) => !['done', 'skipped', 'failed'].includes(item.status) && !item.isRemoved)
    .map(({ videoId, title, duration }) => ({ id: videoId, title, duration }));
  setUnloaded(state.session, items.length > 0 ? { url: state.url, title: state.title, items } : undefined);
}

router.use((req, res, next) => {
  req.state = stateOf(req.session);
  next();
});

function nowIso() {
  return new Date().toISOString();
}

// One playlist loads at a time, so starting one pauses the others
function startRun(state) {
  pauseOtherPlaylists(state.session);
  state.running = true;
  state.updatedAt = nowIso();
  return ++state.run;
}

function stopRun(state) {
  state.running = false;
  state.run++;
}

function setPlaylistMeta(state, url, title) {
  state.url = url;
  state.title = title;
  state.updatedAt = nowIso();
}

export function pauseOtherPlaylists(session) {
  for (const state of states.values()) {
    if (state.session === session) continue;
    stopRun(state);
    markInterruptedAsHeld(state);
  }
}

export function clearPlaylist(session) {
  stopRun(stateOf(session));
  states.delete(session.id);
  setUnloaded(session, undefined);
}

function getSourceId(videoId) {
  return `video_${videoId}`;
}

function makeItem(video) {
  const sourceId = getSourceId(video.id);
  const alreadyDone = vectorStore.hasSource(sourceId);
  const existing = vectorStore.getSources().find(s => s.id === sourceId);
  return {
    videoId: video.id,
    sourceId,
    title: video.title,
    duration: video.duration,
    status: alreadyDone ? 'done' : 'pending',
    message: alreadyDone ? 'Already indexed' : 'Pending',
    chunkCount: existing?.chunkCount || 0,
    updatedAt: nowIso(),
  };
}

function markInterruptedAsHeld(state) {
  for (const item of state.items) {
    if (item.status === 'pending' || item.status === 'processing' || item.status === 'embedding') {
      item.status = 'held';
      item.message = 'Paused. Click Retry to continue.';
      item.updatedAt = nowIso();
    }
  }
  state.updatedAt = nowIso();
}

function setItemStatus(state, videoId, status, message, extra = {}) {
  const item = state.items.find(v => v.videoId === videoId);
  if (!item) return null;
  item.status = status;
  item.message = message || item.message;
  item.updatedAt = nowIso();
  if (extra.chunkCount !== undefined) item.chunkCount = extra.chunkCount;
  return item;
}

function countItems(items) {
  const counts = {
    total: items.length,
    done: 0,
    failed: 0,
    held: 0,
    pending: 0,
  };

  for (const item of items) {
    if (item.status === 'done' || item.status === 'skipped') counts.done++;
    else if (item.status === 'failed') counts.failed++;
    else if (item.status === 'held') counts.held++;
    else if (item.status === 'pending' || item.status === 'processing' || item.status === 'embedding') counts.pending++;
  }

  return counts;
}

function totalIndexedChunks({ session }) {
  return sourcesOf(session).reduce((sum, source) => sum + (source.chunkCount || 0), 0);
}

function getPendingSnapshot(state) {
  const counts = countItems(state.items);
  const canResume = counts.held > 0 || counts.pending > 0;
  return {
    canResume,
    running: state.running,
    pending: state.url ? {
      url: state.url,
      title: state.title,
      videoCount: counts.total,
      processedVideos: counts.done,
      failedVideos: counts.failed,
      heldVideos: counts.held,
      pendingVideos: counts.pending,
      totalChunks: totalIndexedChunks(state),
      updatedAt: state.updatedAt,
      items: state.items,
    } : null,
  };
}

// Returns null when the job was paused or cleared along the way
async function processVideoItem(state, item, run) {
  const sourceId = getSourceId(item.videoId);
  item.isRemoved = false;

  if (vectorStore.hasSource(sourceId)) {
    addSourceTo(state.session, sourceId);
    setItemStatus(state, item.videoId, 'done', 'Already indexed');
    return { status: 'done', message: 'Already indexed', chunkCount: item.chunkCount || 0 };
  }

  setItemStatus(state, item.videoId, 'processing', 'Fetching transcript...');
  const transcript = await getVideoTranscript(item.videoId);
  if (run !== state.run) return null;

  if (!transcript.success) {
    setItemStatus(state, item.videoId, 'failed', transcript.error || 'Transcript extraction failed');
    return { status: 'failed', message: transcript.error || 'Transcript extraction failed', chunkCount: 0 };
  }

  const chunks = chunkText(transcript.text, {
    sourceId,
    sourceType: 'video',
    sourceName: item.title,
    videoId: item.videoId,
    duration: item.duration,
  }, transcript.segments);

  if (chunks.length === 0) {
    setItemStatus(state, item.videoId, 'failed', 'Transcript was empty after processing');
    return { status: 'failed', message: 'Transcript was empty after processing', chunkCount: 0 };
  }

  setItemStatus(state, item.videoId, 'embedding', `Embedding ${chunks.length} chunks...`);
  const embeddings = await embedChunks(chunks);
  if (run !== state.run) return null;

  vectorStore.addSource(sourceId, {
    type: 'video',
    name: item.title,
    videoId: item.videoId,
    duration: item.duration,
    chunkCount: chunks.length,
    charCount: transcript.charCount,
  }, chunks, embeddings);
  addSourceTo(state.session, sourceId);

  setItemStatus(state, item.videoId, 'done', `✅ ${chunks.length} chunks indexed`, { chunkCount: chunks.length });
  return { status: 'done', message: `✅ ${chunks.length} chunks indexed`, chunkCount: chunks.length };
}

// Loads the waiting videos of a batch. The counts it reports are about that batch only.
// A new link goes into the history once one of its videos is ready.
async function streamPlaylistItems({ req, res, run, batch, newLink }) {
  const { state } = req;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  let disconnected = res.destroyed;
  const isOutdated = () => run !== state.run;
  res.on('close', () => {
    disconnected = true;
  });
  req.on('aborted', () => {
    disconnected = true;
  });

  const send = (event, data) => {
    if (disconnected || res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  let isListed = !newLink;
  const list = () => {
    if (!isListed) addToHistory(newLink, { title: state.title, videos: batch.length });
    isListed = true;
  };

  const counts = countItems(batch);
  if (counts.done > 0) list();
  send('playlist', {
    title: state.title,
    videoCount: counts.total,
    processed: counts.done + counts.failed,
    videos: state.items.map(v => ({
      id: v.videoId,
      title: v.title,
      duration: v.duration,
      status: v.status,
      message: v.message,
    })),
  });

  try {
    let runTotalChunks = 0;

    for (const item of batch) {
      if (item.status !== 'pending') continue;

      if (disconnected) {
        markInterruptedAsHeld(state);
        return;
      }

      let result;
      try {
        result = await processVideoItem(state, item, run);
      } catch (err) {
        if (isOutdated()) return;
        setItemStatus(state, item.videoId, 'failed', err.message);
        result = { status: 'failed', message: err.message, chunkCount: 0 };
      }
      saveUnloaded(state);
      if (isOutdated()) return;

      if (result.status === 'done') {
        runTotalChunks += result.chunkCount || 0;
        list();
      }

      const progressCounts = countItems(batch);
      send('progress', {
        videoId: item.videoId,
        title: item.title,
        status: result.status,
        message: result.message,
        processed: progressCounts.done + progressCounts.failed,
        total: progressCounts.total,
        chunkCount: result.chunkCount,
        runTotalChunks,
        totalSourcesInStore: sourcesOf(state.session).length,
        totalChunksInStore: totalIndexedChunks(state),
      });

      await new Promise(r => setTimeout(r, 300));
      if (isOutdated()) return;
    }

    const endCounts = countItems(batch);
    send('complete', {
      playlistTitle: state.title,
      totalVideos: endCounts.total,
      processedVideos: endCounts.done,
      failedVideos: endCounts.failed,
      heldVideos: endCounts.held,
      pendingVideos: endCounts.pending,
      runTotalChunks,
      totalChunks: totalIndexedChunks(state),
      totalSourcesInStore: sourcesOf(state.session).length,
      totalChunksInStore: totalIndexedChunks(state),
      storeSize: totalIndexedChunks(state),
    });
  } catch (err) {
    send('error', { message: err.message || 'Playlist processing failed' });
  } finally {
    if (!isOutdated()) {
      state.running = false;
      state.updatedAt = nowIso();
    }
    res.end();
  }
}

/**
 * POST /api/sessions/:sessionId/playlist/load
 * Body: { url } of a playlist or a single video. The videos are added to the ones already there.
 */
router.post('/load', async (req, res) => {
  const { state, session } = req;
  const { url } = req.body;

  if (!url) return res.status(400).json({ error: 'A YouTube link is required' });
  if (state.running) return res.status(409).json({ error: 'Another playlist is currently being processed' });

  const run = startRun(state);
  let batch;
  try {
    const playlist = await getVideos(url);
    const isPaused = run !== state.run;
    const isGone = states.get(session.id) !== state;
    if (isPaused && (isGone || state.running)) return res.status(409).json({ error: 'Playlist loading was cancelled' });

    setPlaylistMeta(state, url, playlist.title || 'Unknown Playlist');
    nameIfEmpty(session, playlist.title);
    batch = playlist.videos.map(makeItem);
    const added = new Set(batch.map((item) => item.videoId));
    state.items = [...state.items.filter((item) => !added.has(item.videoId)), ...batch];
    // Another session may have loaded some of these videos before
    for (const item of batch) if (item.status === 'done') addSourceTo(session, item.sourceId);
    saveUnloaded(state);
    if (isPaused) {
      markInterruptedAsHeld(state);
      return res.status(409).json({ error: 'Loading was paused' });
    }
  } catch (err) {
    if (run === state.run) stopRun(state);
    return res.status(400).json({ error: err.message });
  }

  await streamPlaylistItems({ req, res, run, batch, newLink: url });
});

/**
 * POST /api/sessions/:sessionId/playlist/resume
 */
router.post('/resume', async (req, res) => {
  const { state } = req;
  markInterruptedAsHeld(state);
  const held = state.items.filter(item => item.status === 'held');
  if (!state.url || held.length === 0) {
    return res.status(404).json({ error: 'No interrupted playlist found to resume' });
  }

  for (const item of held) setItemStatus(state, item.videoId, 'pending', 'Pending');
  await streamPlaylistItems({ req, res, run: startRun(state), batch: state.items });
});

/**
 * POST /api/sessions/:sessionId/playlist/defer
 * Move interrupted pending items to held state
 */
router.post('/defer', (req, res) => {
  stopRun(req.state);
  markInterruptedAsHeld(req.state);
  res.json(getPendingSnapshot(req.state));
});

/**
 * POST /api/sessions/:sessionId/playlist/retry/:videoId
 */
router.post('/retry/:videoId', async (req, res) => {
  const { state } = req;
  const videoId = req.params.videoId;

  if (state.running) return res.status(409).json({ error: 'Playlist is currently processing' });

  const item = state.items.find(v => v.videoId === videoId);
  if (!item) return res.status(404).json({ error: 'Video not found in playlist state' });

  const { run } = state;
  try {
    const result = await processVideoItem(state, item, run);
    if (!result) return res.status(409).json({ error: 'Retry was cancelled' });
    saveUnloaded(state);
    state.updatedAt = nowIso();
    return res.json({
      item,
      result,
      pending: getPendingSnapshot(state).pending,
      totalChunks: totalIndexedChunks(state),
      totalSources: sourcesOf(state.session).length,
    });
  } catch (err) {
    if (run !== state.run) return res.status(409).json({ error: 'Retry was cancelled' });
    setItemStatus(state, videoId, 'failed', err.message || 'Retry failed');
    saveUnloaded(state);
    state.updatedAt = nowIso();
    return res.status(500).json({ error: err.message || 'Retry failed', item });
  }
});

/**
 * GET /api/sessions/:sessionId/playlist/pending
 */
router.get('/pending', (req, res) => {
  res.json(getPendingSnapshot(req.state));
});

/**
 * GET /api/sessions/:sessionId/playlist/debug-sources
 * Debug endpoint for source/chunk consistency checks
 */
router.get('/debug-sources', (req, res) => {
  const sources = vectorStore.getSources();
  const chunkCountsBySource = {};

  for (const [, entry] of vectorStore.store) {
    const sourceId = entry?.metadata?.sourceId;
    if (!sourceId) continue;
    chunkCountsBySource[sourceId] = (chunkCountsBySource[sourceId] || 0) + 1;
  }

  res.json({
    totalSources: sources.length,
    totalChunks: vectorStore.size,
    sources,
    chunkCountsBySource,
  });
});

/**
 * GET /api/sessions/:sessionId/playlist/sources
 */
router.get('/sources', (req, res) => {
  res.json({
    sources: sourcesOf(req.session),
    sessionName: describeSession(req.session).name,
    totalChunks: totalIndexedChunks(req.state),
  });
});

/**
 * DELETE /api/sessions/:sessionId/playlist/source/:sourceId
 */
router.delete('/source/:sourceId', (req, res) => {
  const { state, session } = req;
  const sourceId = req.params.sourceId;
  if (!sourceId) return res.status(400).json({ error: 'Source ID is required' });

  if (!session.sourceIds.includes(sourceId)) {
    return res.status(404).json({ error: 'Source not found' });
  }

  removeSourceFrom(session, sourceId);

  if (sourceId.startsWith('video_')) {
    const videoId = sourceId.slice(6);
    const item = state.items.find(v => v.videoId === videoId);
    if (item) {
      item.status = 'held';
      item.isRemoved = true;
      item.chunkCount = 0;
      item.message = 'Removed from knowledge base. Click Retry to index again.';
      item.updatedAt = nowIso();
    }
  } else if (sourceId.startsWith('file_')) {
    syncUploadItemOnSourceRemoval(session, sourceId);
  }

  res.json({
    message: 'Source removed from knowledge base',
    removedSourceId: sourceId,
    sources: sourcesOf(session),
    totalChunks: totalIndexedChunks(state),
  });
});

export default router;
