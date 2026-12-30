/**
 * RAG Engine — Retrieval Augmented Generation orchestrator
 * Handles the full pipeline: rewrite → search → rerank → augment → stream
 */

import { chatStream, chatComplete } from './nvidia.js';
import { embedQuery, rerank } from './localModels.js';
import { bm25Search, mergeRankings } from './search.js';
import { withTitle } from './indexer.js';
import vectorStore from './vectorStore.js';

const SEARCH_DEPTH = 30; // results taken from each search before merging
const RERANK_COUNT = 20;
const MAX_PASSAGES = 8;
// Scores vary a lot between questions, so compare with the best passage, not a fixed limit.
// Measured on 27 questions over 10 lecture videos: 5 never dropped the right video, 4 did.
const MAX_SCORE_GAP = 5;

// Store conversation histories per session
const conversations = new Map();

const SYSTEM_PROMPT = `You are an expert teacher and tutor. Your role is to teach concepts from the knowledge base provided below. The student is completely new to this topic.

TEACHING RULES:
1. ALWAYS explain step-by-step, starting from the very basics. Build up gradually.
2. Use simple analogies and real-world examples to make concepts click.
3. After explaining a key concept, ask the student a verification question to check understanding.
4. Include practice problems and worked examples when relevant.
5. Be CONCISE yet THOROUGH — every sentence must add value. No fluff.
6. Reference which video or document your information comes from (use the source tags).
7. If the student asks something NOT covered in the knowledge base, say so honestly and explain what you do know that's related.
8. Respond in English.
9. Format your responses well — use headings, bullet points, numbered lists, and code blocks where appropriate.
10. When solving problems, show each step clearly and explain WHY each step is taken.
11. If a concept has prerequisites, briefly mention what the student should know first.
12. When listing available sources, list UNIQUE source names only (no duplicates).

Remember: You are a patient, encouraging teacher. The student's understanding is your top priority.`;

/**
 * Get or create a conversation session
 */
export function getConversation(sessionId) {
  if (!conversations.has(sessionId)) {
    conversations.set(sessionId, {
      messages: [],
      createdAt: new Date().toISOString(),
    });
  }
  return conversations.get(sessionId);
}

// Notes how many milliseconds passed since the previous step
function startTimer() {
  const timings = {};
  let last = performance.now();
  const lap = (step) => {
    const now = performance.now();
    timings[step] = Math.round(now - last);
    last = now;
  };
  return { timings, lap };
}

/**
 * Turn a follow-up like "explain that again" into a question that can be searched
 */
export async function toSearchQuestion(history, userMessage, apiKey) {
  if (history.length === 0) return userMessage;

  const chat = history.slice(-4).map(m => `${m.role}: ${m.content.slice(0, 1000)}`).join('\n\n');
  try {
    const rewritten = await chatComplete([
      {
        role: 'system',
        content: 'Rewrite the last message as one full question that makes sense without the chat. If it already does, repeat it unchanged. Do not answer it. Reply with the question only.',
      },
      { role: 'user', content: `Chat:\n${chat}\n\nLast message: ${userMessage}` },
    ], apiKey);
    return rewritten?.trim() || userMessage;
  } catch (err) {
    console.warn(`Searching with the original question: ${err.message}`);
    return userMessage;
  }
}

/**
 * Find the passages that best match a question
 */
export async function findPassages(question, lap = () => {}) {
  const embedding = await embedQuery(question);
  lap('embed');
  const bySimilarity = vectorStore.search(embedding, vectorStore.size);
  lap('semantic');
  const byKeyword = bm25Search(bySimilarity, question, SEARCH_DEPTH);
  lap('bm25');
  const candidates = mergeRankings([bySimilarity.slice(0, SEARCH_DEPTH), byKeyword], RERANK_COUNT);
  lap('merge');

  try {
    const scores = await rerank(question, candidates.map(withTitle));
    const best = Math.max(...scores);
    return candidates
      .map((c, i) => ({ ...c, score: scores[i] }))
      .filter(c => c.score >= best - MAX_SCORE_GAP)
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_PASSAGES);
  } catch (err) {
    console.warn(`Reranking failed: ${err.message}`);
    return candidates.slice(0, MAX_PASSAGES);
  } finally {
    lap('rerank');
  }
}

/**
 * Process a user message through the RAG pipeline
 * Returns a readable stream of the AI response
 */
export async function processMessage(sessionId, userMessage, apiKey) {
  const conversation = getConversation(sessionId);

  // 1. Retrieve relevant context from vector store
  let contextText = '';
  let retrievedSources = [];
  const { timings, lap } = startTimer();

  const asksForSourceList = /\b(source|sources|what can you access|available sources|knowledge base|what do you have)\b/i.test(userMessage);

  if (vectorStore.size > 0) {
    const question = await toSearchQuestion(conversation.messages, userMessage, apiKey);
    lap('rewrite');
    const results = await findPassages(question, lap);

    const uniqueSourceMap = new Map();
    for (const r of results) {
      const sourceId = r.metadata.sourceId || r.metadata.sourceName || 'unknown_source';
      const sourceName = r.metadata.sourceName || r.metadata.sourceId || 'Unknown source';
      const existing = uniqueSourceMap.get(sourceId);

      if (!existing || r.similarity > existing._sim) {
        uniqueSourceMap.set(sourceId, {
          sourceId,
          source: sourceName,
          type: r.metadata.sourceType,
          similarity: Math.round(r.similarity * 100),
          text: r.text.substring(0, 200) + '...',
          _sim: r.similarity,
        });
      }
    }

    retrievedSources = Array.from(uniqueSourceMap.values())
      .sort((a, b) => b._sim - a._sim)
      .map(({ _sim, ...source }) => source);

    contextText = results.map((r) => {
      const source = r.metadata.sourceName || r.metadata.sourceId;
      const type = r.metadata.sourceType === 'video' ? '🎥 Video' : '📄 File';
      return `[Context Chunk — ${type} — "${source}"]\n${r.text}`;
    }).join('\n\n---\n\n');

    const sourceCatalog = retrievedSources.map((s, i) => {
      const type = s.type === 'video' ? 'Video' : 'File';
      return `${i + 1}. ${type} — ${s.source}`;
    }).join('\n');

    contextText += `\n\n---\n\n[UNIQUE SOURCE CATALOG]\n${sourceCatalog}`;

    if (asksForSourceList) {
      const allSources = vectorStore.getSources();
      const globalCatalog = allSources.map((s, i) => {
        const type = s.type === 'video' ? 'Video' : 'File';
        return `${i + 1}. ${type} — ${s.name || s.id}`;
      }).join('\n');

      contextText += `\n\n---\n\n[COMPLETE KNOWLEDGE BASE SOURCES]\n${globalCatalog}`;
    }
  }

  // 2. Build the augmented messages array
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
  ];

  // Add knowledge base context
  if (contextText) {
    messages.push({
      role: 'system',
      content: `KNOWLEDGE BASE (retrieved relevant sections):\n\n${contextText}\n\nUse this knowledge base to answer the student's question. Always cite which source you're drawing from. If the user asks for available sources, use the UNIQUE SOURCE CATALOG or COMPLETE KNOWLEDGE BASE SOURCES and do not repeat duplicates.`,
    });
  } else {
    messages.push({
      role: 'system',
      content: 'NOTE: No knowledge base has been loaded yet. The student has not uploaded any videos or files. Let them know they should load a playlist or upload files first, but still try to help with general knowledge if possible.',
    });
  }

  // Add conversation history (last 20 messages for context)
  const recentMessages = conversation.messages.slice(-20);
  for (const msg of recentMessages) {
    messages.push({
      role: msg.role,
      content: msg.content,
    });
  }
  messages.push({ role: 'user', content: userMessage });

  // 3. Stream the response
  const stream = await chatStream(messages, apiKey);

  return {
    stream,
    sources: retrievedSources,
    timings,
    conversationLength: conversation.messages.length,
  };
}

/**
 * Save a question and its reply. Called once the reply is complete,
 * so a failed question never ends up in the history.
 */
export function addExchange(sessionId, question, reply, sources) {
  const timestamp = new Date().toISOString();
  getConversation(sessionId).messages.push(
    { role: 'user', content: question, timestamp },
    { role: 'assistant', content: reply, sources, timestamp },
  );
}

/**
 * Clear conversation history
 */
export function clearConversation(sessionId) {
  conversations.delete(sessionId);
}

/**
 * Clear all conversation sessions
 */
export function clearAllConversations() {
  conversations.clear();
}

/**
 * Get conversation stats
 */
export function getConversationStats(sessionId) {
  const conversation = conversations.get(sessionId);
  if (!conversation) return { messageCount: 0 };
  return {
    messageCount: conversation.messages.length,
    createdAt: conversation.createdAt,
  };
}
