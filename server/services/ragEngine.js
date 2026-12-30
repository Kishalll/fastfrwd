/**
 * RAG Engine — Retrieval Augmented Generation orchestrator
 * Handles the full pipeline: rewrite → search → rerank → augment → stream
 */

import { chatStream, chatComplete } from './nvidia.js';
import { askAgent } from './agents.js';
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

// The tag the model puts after what it used, like [S2] or [S1, S3].
// Plain [2] would be confused with code such as mark[2]
const CITATION = /\s*\[S\d+(?:\s*,\s*S?\d+)*\]/g;

// Store conversation histories per session
const conversations = new Map();

const SYSTEM_PROMPT = `You are an expert teacher and tutor. Your role is to teach concepts from the knowledge base provided below. The student is completely new to this topic.

TEACHING RULES:
1. ALWAYS explain step-by-step, starting from the very basics. Build up gradually.
2. Use simple analogies and real-world examples to make concepts click.
3. After explaining a key concept, ask the student a verification question to check understanding.
4. Include practice problems and worked examples when relevant. Say when an example is your own and not from the sources.
5. Be CONCISE yet THOROUGH — every sentence must add value. No fluff.
6. Every passage has a tag like [S2]. Put the tag right after each thing you took from that passage, including quotes and worked examples. Never tag something the passage does not say.
7. If the passages do not answer the question, start with one sentence telling the student clearly that this is not from "your sources". Then answer the question fully from your general knowledge, whatever the topic is, without any tags. Do not refuse and do not list the sources.
8. Respond in English.
9. Format your responses well — use headings, bullet points, numbered lists, and code blocks where appropriate.
10. When solving problems, show each step clearly and explain WHY each step is taken.
11. If a concept has prerequisites, briefly mention what the student should know first.
12. When listing available sources, list UNIQUE source names only (no duplicates).
13. Transcripts are spoken over pictures you cannot see, so numbers, steps and paths can be missing or garbled. Only state one from a source if a passage clearly gives it. If it does not, say it is not clear from the transcript. Never fill the gap with a guess.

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

// The model sometimes hands "how big is that?" straight back
function isStillVague(rewritten, original) {
  const plain = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return plain(rewritten) === plain(original) && /\b(it|that|this|they|them|those|these)\b/i.test(original);
}

/**
 * Turn a follow-up like "explain that again" into a question that can be searched
 */
export async function toSearchQuestion(history, userMessage, apiKey) {
  if (history.length === 0) return userMessage;

  // Enough to find the topic when the model cannot help
  const lastQuestion = history.findLast(m => m.role === 'user').content;
  const both = `${lastQuestion} ${userMessage}`;
  if (!apiKey) return both;

  const chat = history.slice(-4).map(m => `${m.role}: ${m.content.slice(0, 1000)}`).join('\n\n');
  try {
    const rewritten = await chatComplete([
      {
        role: 'system',
        content: `Rewrite the student's last message as a search question for someone who has not seen the chat.
Replace every word that points back at the chat, such as it, that, they, those, there or "the first one", with the name of the thing it stands for. Name the topic too if the message leaves it out.
Example: after a chat about photosynthesis, "why does it need that?" becomes "Why does photosynthesis need sunlight?"
If the message starts a new topic, repeat it unchanged. Do not answer it. Reply with the question only.`,
      },
      { role: 'user', content: `Chat:\n${chat}\n\nLast message: ${userMessage}` },
    ], apiKey);
    if (!rewritten?.trim() || isStillVague(rewritten, userMessage)) return both;
    return rewritten.trim();
  } catch (err) {
    console.warn(`Searching with the last two questions: ${err.message}`);
    return both;
  }
}

/**
 * Search by meaning and by keyword. Without the search model, keywords have to do.
 */
async function findCandidates(question, lap, sourceId) {
  let bySimilarity;
  try {
    const embedding = await embedQuery(question);
    lap('embed');
    bySimilarity = vectorStore.search(embedding, vectorStore.size, sourceId);
    lap('semantic');
  } catch (err) {
    console.warn(`Searching by keyword only: ${err.message}`);
    const chunks = vectorStore.list(sourceId);
    const byKeyword = bm25Search(chunks, question, RERANK_COUNT);
    lap('bm25');
    // "quiz me" matches no keyword but still needs something to work with
    return byKeyword.length > 0 ? byKeyword : chunks.slice(0, RERANK_COUNT);
  }

  const byKeyword = bm25Search(bySimilarity, question, SEARCH_DEPTH);
  lap('bm25');
  const candidates = mergeRankings([bySimilarity.slice(0, SEARCH_DEPTH), byKeyword], RERANK_COUNT);
  lap('merge');
  return candidates;
}

/**
 * Find the passages that best match a question, in all sources or in one
 */
export async function findPassages(question, lap = () => {}, sourceId) {
  const candidates = await findCandidates(question, lap, sourceId);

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

export function describePassage({ metadata, text }, number) {
  return `[S${number}] ${sourceLabel(metadata.sourceType, metadata.sourceName)}\n${text}`;
}

const sourceLabel = (type, name) => `${type === 'video' ? 'Video' : 'File'} "${name}"`;

/**
 * Process a user message through the RAG pipeline. Pass a sourceId to search only that source,
 * and an agent to have an AI tool on this computer write the answer.
 * Returns a readable stream of the AI response
 */
export async function processMessage(sessionId, userMessage, apiKey, sourceId, agent) {
  const conversation = getConversation(sessionId);

  // 1. Retrieve relevant context from vector store
  let contextText = '';
  let passages = [];
  const { timings, lap } = startTimer();

  const asksForSourceList = /\b(source|sources|what can you access|available sources|knowledge base|what do you have)\b/i.test(userMessage);

  if (vectorStore.size > 0) {
    const question = await toSearchQuestion(conversation.messages, userMessage, agent ? null : apiKey);
    lap('rewrite');
    passages = await findPassages(question, lap, sourceId);

    contextText = passages.map((p, i) => describePassage(p, i + 1)).join('\n\n---\n\n');

    if (asksForSourceList) {
      const allSources = vectorStore.getSources();
      const globalCatalog = allSources.map((s) => sourceLabel(s.type, s.name || s.id)).join('\n');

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
      content: `KNOWLEDGE BASE (retrieved relevant sections):\n\n${contextText}\n\nUse these passages to answer the student's question and tag what you take from them. If the user asks for available sources, use the COMPLETE KNOWLEDGE BASE SOURCES.`,
    });
  } else {
    messages.push({
      role: 'system',
      content: 'NOTE: No knowledge base has been loaded yet. The student has not uploaded any videos or files. Let them know they should load a playlist or upload files first, but still try to help with general knowledge if possible.',
    });
  }

  if (sourceId) {
    const { name } = vectorStore.getSources().find(s => s.id === sourceId);
    messages.push({ role: 'system', content: `The student only wants to ask about "${name}".` });
  }

  // Add conversation history (last 20 messages for context)
  const recentMessages = conversation.messages.slice(-20);
  for (const msg of recentMessages) {
    messages.push({
      role: msg.role,
      content: msg.content.replace(CITATION, ''), // the numbers belong to an older search
    });
  }
  messages.push({ role: 'user', content: userMessage });

  // 3. Stream the response
  const stream = agent ? askAgent(agent, messages, { passages, sourceId }) : await chatStream(messages, apiKey);

  return {
    stream,
    passages,
    timings,
    conversationLength: conversation.messages.length,
  };
}

/**
 * The sources a finished answer really used, going by its [S2] tags
 */
export function citedSources(answer, passages) {
  const cited = (answer.match(CITATION) || []).flatMap(tag => tag.match(/\d+/g).map(Number));
  const sources = new Map();

  for (const number of [...new Set(cited)].sort((a, b) => a - b)) {
    const passage = passages[number - 1];
    if (!passage) continue;

    const { sourceId, sourceName, sourceType } = passage.metadata;
    // Unknown when only keyword search was available
    const similarity = passage.similarity === undefined ? null : Math.round(passage.similarity * 100);
    const source = sources.get(sourceId) || { sourceId, source: sourceName, type: sourceType, numbers: [], similarity: null };
    source.numbers.push(number);
    if (!source.text || similarity > source.similarity) {
      source.similarity = similarity;
      source.text = passage.text.substring(0, 200) + '...';
    }
    sources.set(sourceId, source);
  }
  return [...sources.values()];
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
