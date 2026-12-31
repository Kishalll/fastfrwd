/**
 * Session Routes. Everything with sources or chats belongs to one session,
 * so those routes live under /api/sessions/:sessionId
 */

import { Router } from 'express';
import {
  createSession, deleteSession, describeSession, getSession, listSessions,
  removeAllSources, renameSession, touchSession,
} from '../services/sessions.js';
import { getConversation } from '../services/chats.js';
import playlistRoutes, { clearPlaylist, pauseOtherPlaylists } from './playlist.js';
import uploadRoutes, { clearUploads, pauseOtherUploads } from './upload.js';
import chatRoutes from './chat.js';

const router = Router();

router.param('sessionId', (req, res, next, id) => {
  req.session = getSession(id);
  if (!req.session) return res.status(404).json({ error: 'That session no longer exists' });
  next();
});

// Only the open session keeps loading
function openSession(session) {
  pauseOtherPlaylists(session);
  pauseOtherUploads(session);
  touchSession(session);
}

/**
 * GET /api/sessions
 */
router.get('/', (req, res) => {
  res.json({ sessions: listSessions() });
});

/**
 * GET /api/sessions/of-chat/:chatId
 * The session a chat belongs to, for a link to that chat
 */
router.get('/of-chat/:chatId', (req, res) => {
  const session = getSession(getConversation(req.params.chatId).sessionId);
  if (!session) return res.status(404).json({ error: 'That chat no longer exists' });
  res.json({ session: describeSession(session) });
});

/**
 * POST /api/sessions
 * Create a session and open it. Body: { name? }
 */
router.post('/', (req, res) => {
  const session = createSession(req.body.name);
  openSession(session);
  res.json({ session: describeSession(session) });
});

/**
 * DELETE /api/sessions/sources
 * Empty every session. The chats stay.
 */
router.delete('/sources', (req, res) => {
  for (const { id } of listSessions()) {
    clearPlaylist(getSession(id));
    clearUploads(getSession(id));
  }
  removeAllSources();
  res.json({ message: 'All sources cleared' });
});

/**
 * POST /api/sessions/:sessionId/open
 */
router.post('/:sessionId/open', (req, res) => {
  openSession(req.session);
  res.json({ session: describeSession(req.session) });
});

/**
 * PATCH /api/sessions/:sessionId
 * Body: { name }
 */
router.patch('/:sessionId', (req, res) => {
  if (!renameSession(req.session, req.body.name)) return res.status(400).json({ error: 'Give the session a name' });
  res.json({ session: describeSession(req.session) });
});

/**
 * DELETE /api/sessions/:sessionId
 */
router.delete('/:sessionId', (req, res) => {
  clearPlaylist(req.session);
  clearUploads(req.session);
  deleteSession(req.session);
  res.json({ message: 'Session deleted' });
});

router.use('/:sessionId/playlist', playlistRoutes);
router.use('/:sessionId/upload', uploadRoutes);
router.use('/:sessionId/chat', chatRoutes);

export default router;
