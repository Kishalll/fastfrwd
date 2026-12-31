/**
 * Saved chats. Each one is its own JSON file, so a restart keeps them.
 */

import fs from 'fs';
import { join } from 'path';
import { DATA_DIR } from './dataDir.js';

const DIR = join(DATA_DIR, 'chats');
const TITLE_LENGTH = 100;
const PREVIEW_LENGTH = 140;

const chats = new Map(); // id -> { id, sessionId, title?, createdAt, updatedAt, mode, messages }

for (const name of fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(f => f.endsWith('.json')) : []) {
  try {
    const chat = JSON.parse(fs.readFileSync(join(DIR, name), 'utf-8'));
    chats.set(chat.id, chat);
  } catch (err) {
    console.warn(`Skipped saved chat ${name}: ${err.message}`);
  }
}

// The id comes from the page, encoding it keeps the file inside the folder
const filePath = (id) => join(DIR, `${encodeURIComponent(id)}.json`);

function save(chat) {
  // Rename last, so a crash cannot leave a half-written .json file
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(`${filePath(chat.id)}.tmp`, JSON.stringify(chat));
  fs.renameSync(`${filePath(chat.id)}.tmp`, filePath(chat.id));
}

export function getConversation(id) {
  return chats.get(id) || { messages: [] };
}

/**
 * Save a question and its reply. Called once the reply is complete,
 * so a failed question never ends up in the history.
 */
export function addExchange(id, question, reply, sources, mode, sessionId, extra) {
  const timestamp = new Date().toISOString();
  const chat = chats.get(id) || { id, sessionId, createdAt: timestamp, messages: [] };
  chat.updatedAt = timestamp;
  chat.mode = mode;
  chat.messages.push(
    { role: 'user', content: question, timestamp },
    { role: 'assistant', content: reply, sources, timestamp, ...extra },
  );
  chats.set(id, chat);

  try {
    save(chat);
  } catch (err) {
    console.warn(`This chat is gone after a restart, it could not be saved: ${err.message}`);
  }
}

// The text of a quiz holds the right answers, a card must not give them away
const withoutAnswers = ({ content, quiz }) => (quiz ? quiz.map(({ question }) => question).join(' ') : content);

// The start of an answer without its markdown and [S1] tags
function toPreview(answer) {
  return answer
    .replace(/```[^]*?(```|$)/g, ' ')
    .replace(/\s*\[S\d[^\]]*\]/g, '')
    .replace(/^\s*(#+|[-*>]|\d+\.)\s+/gm, '')
    .replace(/[*`_#|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, PREVIEW_LENGTH);
}

/**
 * The chats of one session for the list, last used first
 */
export function listChats(sessionId) {
  return [...chats.values()]
    .filter((chat) => chat.sessionId === sessionId)
    .map(({ id, updatedAt, mode, title, messages }) => ({
      id, updatedAt, mode, title: title || messages[0].content.slice(0, TITLE_LENGTH), preview: toPreview(withoutAnswers(messages[1])),
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// Without a name of its own a chat is called after its first question
export function renameChat(id, title) {
  const chat = chats.get(id);
  const name = String(title || '').trim().slice(0, TITLE_LENGTH);
  if (!chat || !name) return null;
  save({ ...chat, title: name });
  chat.title = name;
  return name;
}

export function deleteChat(id) {
  if (!chats.has(id)) return false;
  fs.rmSync(filePath(id), { force: true });
  return chats.delete(id);
}

export function deleteChatsOf(sessionId) {
  for (const { id } of listChats(sessionId)) deleteChat(id);
}
