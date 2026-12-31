/**
 * Sessions. One session is one subject, with its own sources and chats.
 * Each one is its own JSON file. A source used by two sessions is stored once.
 */

import fs from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { DATA_DIR } from './dataDir.js';
import vectorStore from './vectorStore.js';
import { listChats, deleteChatsOf } from './chats.js';

const DIR = join(DATA_DIR, 'sessions');
const NAME_LENGTH = 80;

const sessions = new Map(); // id -> { id, name, cover, createdAt, updatedAt, sourceIds, unloaded? }

for (const name of fs.existsSync(DIR) ? fs.readdirSync(DIR).filter(f => f.endsWith('.json')) : []) {
  try {
    const session = JSON.parse(fs.readFileSync(join(DIR, name), 'utf-8'));
    sessions.set(session.id, session);
  } catch (err) {
    console.warn(`Skipped saved session ${name}: ${err.message}`);
  }
}

const filePath = (id) => join(DIR, `${id}.json`);
const cleanName = (name) => String(name || '').trim().slice(0, NAME_LENGTH);

function save(session) {
  // A job can still finish after its session was deleted
  if (sessions.get(session.id) !== session) return;
  // Rename last, so a crash cannot leave a half-written .json file
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(`${filePath(session.id)}.tmp`, JSON.stringify(session));
  fs.renameSync(`${filePath(session.id)}.tmp`, filePath(session.id));
}

// A number, the page turns it into a colour. The first sessions were made without one.
const coverOf = (session) => session.cover ?? 0;

export function createSession(name) {
  const now = new Date().toISOString();
  const cover = Math.max(-1, ...[...sessions.values()].map(coverOf)) + 1;
  const session = { id: randomUUID(), name: cleanName(name), cover, createdAt: now, updatedAt: now, sourceIds: [] };
  sessions.set(session.id, session);
  save(session);
  return session;
}

export const getSession = (id) => sessions.get(id);

export function touchSession(session) {
  session.updatedAt = new Date().toISOString();
  save(session);
}

export function renameSession(session, name) {
  if (!cleanName(name)) return false;
  session.name = cleanName(name);
  save(session);
  return true;
}

// A session started without a name takes the one of its first playlist or file
export function nameIfEmpty(session, name) {
  if (!session.name) renameSession(session, name);
}

export function describeSession(session) {
  const sources = sourcesOf(session);
  return {
    id: session.id,
    name: session.name || 'New session',
    cover: coverOf(session),
    updatedAt: session.updatedAt,
    videos: sources.filter(s => s.type === 'video').length,
    files: sources.filter(s => s.type === 'file').length,
    chats: listChats(session.id).length,
  };
}

/**
 * All sessions for the list, last used first
 */
export function listSessions() {
  return [...sessions.values()].map(describeSession).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function sourcesOf(session) {
  const known = new Map(vectorStore.getSources().map(source => [source.id, source]));
  return session.sourceIds.filter(id => known.has(id)).map(id => known.get(id));
}

export function addSourceTo(session, sourceId) {
  if (session.sourceIds.includes(sourceId)) return;
  session.sourceIds.push(sourceId);
  save(session);
}

/**
 * Take a source out of a session. It is only deleted when no other session uses it.
 */
export function removeSourceFrom(session, sourceId) {
  session.sourceIds = session.sourceIds.filter(id => id !== sourceId);
  save(session);
  if (![...sessions.values()].some(other => other.sourceIds.includes(sourceId))) vectorStore.removeSource(sourceId);
}

export function deleteSession(session) {
  for (const sourceId of session.sourceIds) removeSourceFrom(session, sourceId);
  deleteChatsOf(session.id);
  fs.rmSync(filePath(session.id), { force: true });
  sessions.delete(session.id);
}

/**
 * Keep the videos that are not loaded yet, so they can continue after a restart
 * @param {{url: string, title: string, items: Array}|undefined} unloaded
 */
export function setUnloaded(session, unloaded) {
  if (!unloaded && !session.unloaded) return;
  session.unloaded = unloaded;
  save(session);
}

export function removeAllSources() {
  vectorStore.clear();
  for (const session of sessions.values()) {
    session.sourceIds = [];
    save(session);
  }
}
