/**
 * Chat Routes, for the chats of one session
 */

import { Router } from 'express';
import { parseEngine } from '../services/agents.js';
import { isPaid, isReady, nameOf, parseProvider } from '../services/providers.js';
import { processMessage, citedSources, MODES } from '../services/ragEngine.js';
import { runCommand } from '../services/commands.js';
import { parseCommand } from '../../src/commands.js';
import { addExchange, getConversation, listChats, renameChat, deleteChat } from '../services/chats.js';
import { getSession, sourcesOf, touchSession } from '../services/sessions.js';

const router = Router();

const isInOtherSession = (chatId, session) => {
  const chat = getConversation(chatId);
  return Boolean(chat.id) && chat.sessionId !== session.id;
};

/**
 * POST /api/sessions/:sessionId/chat/message
 * Send a message and receive a streaming response
 * Body: { message, chatId, sourceId?, engine?, mode? }
 * A message like "/summarize max flow" runs that command.
 * engine is "openrouter:some/model" for a provider, or "opencode:some/model" for an AI tool on this computer. NVIDIA answers without it.
 */
router.post('/message', async (req, res) => {
  const { session } = req;
  const { message, chatId, sourceId, engine, mode } = req.body;
  const agent = engine ? parseEngine(engine) : null;
  const provider = agent ? null : parseProvider(engine);
  const command = parseCommand(String(message || ''));

  if (!message) return res.status(400).json({ error: 'Message is required' });
  if (!chatId) return res.status(400).json({ error: 'Chat ID is required' });
  if (!agent && !provider) return res.status(400).json({ error: 'This AI is not available. Pick another one' });
  if (mode && !MODES.has(mode)) return res.status(400).json({ error: 'Unknown mode' });
  if (provider && command?.name !== 'find') {
    if (!isReady(provider.id)) return res.status(400).json({ error: `${nameOf(provider.id)} needs a key first. Add it in Settings` });
    if (req.isGuest && isPaid(provider)) return res.status(403).json({ error: 'This AI costs the owner money, so only they can use it' });
  }

  if (isInOtherSession(chatId, session)) return res.status(404).json({ error: 'That chat belongs to another session' });

  const sourceIds = sourcesOf(session).map(s => s.id);
  if (sourceId && !sourceIds.includes(sourceId)) {
    return res.status(404).json({ error: 'That source is no longer loaded. Pick another one or ask all sources.' });
  }

  // Set up SSE for streaming
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);

  try {
    const onStatus = (text) => res.write(`event: status\ndata: ${JSON.stringify({ text })}\n\n`);
    const { stream, passages, timings, extra = {} } = command
      ? await runCommand(command, { provider, sourceIds, sourceId, agent, onStatus, history: getConversation(chatId).messages })
      : await processMessage(chatId, message, { provider, sourceIds, sourceId, agent, mode });

    let fullResponse = '';
    for await (const token of stream) {
      timings.firstWord ??= elapsed();
      fullResponse += token;
      res.write(`event: token\ndata: ${JSON.stringify({ token })}\n\n`);
    }

    // Known only now: the sources the answer cited
    const sources = citedSources(fullResponse, passages);
    res.write(`event: sources\ndata: ${JSON.stringify(sources)}\n\n`);
    if (Object.keys(extra).length > 0) res.write(`event: extra\ndata: ${JSON.stringify(extra)}\n\n`);
    // The session can be deleted while the answer is written
    if (fullResponse && getSession(session.id)) {
      addExchange(chatId, message, fullResponse, sources, mode, session.id, extra);
      touchSession(session);
    }

    timings.total = elapsed();
    console.log(`Chat timings (ms): ${Object.entries(timings).map(([step, ms]) => `${step} ${ms}`).join(', ')}`);

    // Send completion event
    res.write(`event: done\ndata: ${JSON.stringify({ fullLength: fullResponse.length, timings })}\n\n`);

  } catch (err) {
    res.write(`event: error\ndata: ${JSON.stringify({ message: err.message, isHint: err.isHint, outcome: err.outcome })}\n\n`);
  }

  res.end();
});

/**
 * GET /api/sessions/:sessionId/chat/history?chatId=...
 * The messages and mode of one chat, to show it again
 */
router.get('/history', (req, res) => {
  const { chatId } = req.query;
  if (!chatId) return res.status(400).json({ error: 'Chat ID is required' });
  if (isInOtherSession(chatId, req.session)) return res.status(404).json({ error: 'That chat belongs to another session' });
  const { messages, mode } = getConversation(chatId);
  res.json({ messages, mode });
});

/**
 * GET /api/sessions/:sessionId/chat/chats
 * Saved chats for the list, last used first
 */
router.get('/chats', (req, res) => {
  res.json({ chats: listChats(req.session.id) });
});

/**
 * PATCH /api/sessions/:sessionId/chat/chats/:id
 * Body: { title }
 */
router.patch('/chats/:id', (req, res) => {
  const { id } = req.params;
  if (!getConversation(id).id || isInOtherSession(id, req.session)) return res.status(404).json({ error: 'That chat is gone' });
  const title = renameChat(id, req.body.title);
  if (!title) return res.status(400).json({ error: 'Give the chat a name' });
  res.json({ title });
});

/**
 * DELETE /api/sessions/:sessionId/chat/chats/:id
 */
router.delete('/chats/:id', (req, res) => {
  if (isInOtherSession(req.params.id, req.session) || !deleteChat(req.params.id)) return res.status(404).json({ error: 'That chat is already gone' });
  res.json({ message: 'Chat deleted' });
});

export default router;
