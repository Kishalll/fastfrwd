/**
 * Chat Routes — Streaming AI chat with RAG
 */

import { Router } from 'express';
import vectorStore from '../services/vectorStore.js';
import { processMessage, citedSources, addExchange, getConversation, clearConversation, getConversationStats } from '../services/ragEngine.js';

const router = Router();

/**
 * POST /api/chat/message
 * Send a message and receive a streaming response
 * Body: { message, sessionId, apiKey, sourceId? }
 */
router.post('/message', async (req, res) => {
  const { message, sessionId, apiKey, sourceId } = req.body;

  if (!message) return res.status(400).json({ error: 'Message is required' });
  if (!sessionId) return res.status(400).json({ error: 'Session ID is required' });
  if (!apiKey) return res.status(400).json({ error: 'NVIDIA API key is required' });

  if (sourceId && !vectorStore.hasSource(sourceId)) {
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
    const { stream, passages, timings } = await processMessage(sessionId, message, apiKey, sourceId);

    // Stream the LLM response
    let fullResponse = '';
    let buffer = '';
    const decoder = new TextDecoder();

    const reader = stream.getReader();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop(); // may be cut mid-line, finish it with the next chunk

      for (const line of lines) {
        if (line.startsWith('data: ')) {
          const data = line.slice(6).trim();
          if (data === '[DONE]') continue;

          try {
            const parsed = JSON.parse(data);
            const token = parsed.choices?.[0]?.delta?.content;
            if (token) {
              timings.firstWord ??= elapsed();
              fullResponse += token;
              res.write(`event: token\ndata: ${JSON.stringify({ token })}\n\n`);
            }
          } catch (e) {
            // Skip unparseable chunks
          }
        }
      }
    }

    // Known only now: the sources the answer cited
    const sources = citedSources(fullResponse, passages);
    res.write(`event: sources\ndata: ${JSON.stringify(sources)}\n\n`);
    addExchange(sessionId, message, fullResponse, sources);

    timings.total = elapsed();
    console.log(`Chat timings (ms): ${Object.entries(timings).map(([step, ms]) => `${step} ${ms}`).join(', ')}`);

    // Send completion event
    res.write(`event: done\ndata: ${JSON.stringify({ fullLength: fullResponse.length, timings })}\n\n`);

  } catch (err) {
    res.write(`event: error\ndata: ${JSON.stringify({ message: err.message })}\n\n`);
  }

  res.end();
});

/**
 * GET /api/chat/history?sessionId=...
 * Messages so far, so the page can show them again after a refresh
 */
router.get('/history', (req, res) => {
  const { sessionId } = req.query;
  if (!sessionId) return res.status(400).json({ error: 'Session ID is required' });
  res.json({ messages: getConversation(sessionId).messages });
});

/**
 * POST /api/chat/clear
 * Clear conversation history
 */
router.post('/clear', (req, res) => {
  const { sessionId } = req.body;
  if (sessionId) clearConversation(sessionId);
  res.json({ message: 'Conversation cleared' });
});

/**
 * POST /api/chat/stats
 * Get conversation statistics
 */
router.post('/stats', (req, res) => {
  const { sessionId } = req.body;
  res.json(getConversationStats(sessionId));
});

export default router;
