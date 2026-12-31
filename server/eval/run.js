/**
 * Search quality test. Uses the real models and real videos, in its own data folder.
 *
 *   npm run eval -- baseline            save the scores as results/baseline.json
 *   npm run eval -- step-b baseline     same, and compare with an earlier run
 *   npm run eval -- try baseline --search-only     no chat calls
 */

import fs from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { scoreSearch, summarise, summariseAnswers } from './score.js';

const here = import.meta.dirname;
const dataDir = join(here, '..', 'data', 'eval');
process.env.FASTFRWD_DATA_DIR = dataDir; // set before the store loads, so real sources are never touched
for (const old of ['chats', 'sessions']) fs.rmSync(join(dataDir, old), { recursive: true, force: true }); // every run starts empty

const { getVideoTranscript } = await import('../services/youtube.js');
const { chunkText } = await import('../services/chunker.js');
const { embedChunks } = await import('../services/indexer.js');
const { default: store } = await import('../services/vectorStore.js');
const { findPassages, toSearchQuestion } = await import('../services/ragEngine.js');
const { parseProvider } = await import('../services/providers.js');
const { addExchange, getConversation } = await import('../services/chats.js');
const { default: sessionRoutes } = await import('../routes/sessions.js');
const { createSession, addSourceTo } = await import('../services/sessions.js');

const args = process.argv.slice(2);
const searchOnly = args.includes('--search-only');
const [name = 'latest', compareWith] = args.filter((a) => !a.startsWith('--'));
const resultPath = (run) => join(here, 'results', `${run}.json`);
const readJson = (path) => JSON.parse(fs.readFileSync(path, 'utf-8'));
const questionsPath = join(here, 'questions.json');
const questions = readJson(questionsPath);

// Captions are downloaded once, so every run searches the same text
async function captionsFor({ id }) {
  const path = join(dataDir, 'captions', `${id}.json`);
  if (!fs.existsSync(path)) {
    const transcript = await getVideoTranscript(id);
    if (!transcript.success) throw new Error(`No captions for ${id}`);
    fs.mkdirSync(join(dataDir, 'captions'), { recursive: true });
    fs.writeFileSync(path, JSON.stringify(transcript));
  }
  return readJson(path);
}

async function buildIndex() {
  store.clear();
  const library = readJson(join(here, 'library.json'));
  const transcripts = await Promise.all(library.map(captionsFor));
  for (const [i, { id, title }] of library.entries()) {
    const sourceId = `video_${id}`;
    const { text, segments } = transcripts[i];
    const chunks = chunkText(text, { sourceId, sourceType: 'video', sourceName: title, videoId: id }, segments);
    store.addSource(sourceId, { type: 'video', name: title }, chunks, await embedChunks(chunks));
  }
  // Short notes with terms that look alike, spoken captions have almost none
  for (const file of fs.readdirSync(join(here, 'notes'))) {
    const sourceId = `file_${file}`;
    const chunks = chunkText(fs.readFileSync(join(here, 'notes', file), 'utf-8'), { sourceId, sourceType: 'file', sourceName: file });
    store.addSource(sourceId, { type: 'file', name: file }, chunks, await embedChunks(chunks));
  }
}

// Ask through the real chat route, so badges and timings are what a user gets
let chatUrl;
async function ask(chatId, message, retries = 3) {
  const res = await fetch(chatUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chatId, message }),
    signal: AbortSignal.timeout(60000),
  });
  const events = [...(await res.text()).matchAll(/event: (.*)\ndata: (.*)/g)].map(([, type, data]) => [type, JSON.parse(data)]);
  const last = (type) => events.findLast(([t]) => t === type)?.[1];
  if (last('error')) {
    // A full run can hit NVIDIA's rate limit, one slow answer beats starting over
    if (retries === 0 || !last('error').outcome === 'limit') throw new Error(last('error').message);
    await new Promise((resolve) => { setTimeout(resolve, 20000); });
    return ask(chatId, message, retries - 1);
  }
  return {
    answer: events.filter(([t]) => t === 'token').map(([, d]) => d.token).join(''),
    badges: last('sources').map((s) => s.source),
    timings: last('done').timings,
  };
}

// The rewrite is saved once, so later runs compare the search and not the model's wording
async function saveRewrites() {
  for (const q of questions.filter((x) => x.after && !x.searchAs)) {
    const first = questions.find((x) => x.id === q.after);
    const chatId = `rewrite-${q.id}`;
    await ask(chatId, first.question);
    q.searchAs = await toSearchQuestion(getConversation(chatId).messages, q.question, parseProvider(''));
    fs.writeFileSync(questionsPath, `${JSON.stringify(questions, null, 2)}\n`);
  }
}

async function runSearches() {
  const rows = [];
  for (const q of questions.filter((x) => x.moments)) {
    rows.push({ id: q.id, type: q.type, ...scoreSearch(await findPassages(q.searchAs || q.question, undefined, session.sourceIds), q.moments) });
  }
  return rows;
}

async function runAnswers() {
  const rows = [];
  for (const q of questions) {
    const chatId = `answer-${q.id}`;
    if (q.after) {
      const first = rows.find((r) => r.id === q.after); // asked earlier in this run
      addExchange(chatId, questions.find((x) => x.id === q.after).question, first.answer, [], '', session.id);
    }
    rows.push({ id: q.id, type: q.type, ...await ask(chatId, q.question) });
  }
  return rows;
}

const median = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];

const session = createSession('Quality test');
const app = express().use(express.json(), sessionRoutes);
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => { server.once('listening', resolve); });
chatUrl = `http://127.0.0.1:${server.address().port}/${session.id}/chat/message`;
const log = console.log;
console.log = () => {}; // the route logs a timing line per question

await buildIndex();
for (const { id } of store.getSources()) addSourceTo(session, id);
if (!searchOnly) await saveRewrites();
const searches = await runSearches();
const answers = searchOnly ? [] : await runAnswers();
server.close();
console.log = log;

const titles = Object.fromEntries(readJson(join(here, 'library.json')).map((v) => [v.id, v.title]));
const broad = searches.filter((r) => r.type === 'broad');
const offTopic = answers.filter((r) => r.type === 'off-topic');
const timings = {};
for (const step of new Set(answers.flatMap((r) => Object.keys(r.timings)))) {
  const values = answers.map((r) => r.timings[step]);
  timings[step] = { median: median(values), slowest: Math.max(...values) };
}
const result = {
  chunks: store.size,
  scores: {
    ...summarise(searches),
    broadMoments: `${broad.reduce((n, r) => n + r.found, 0)}/${broad.reduce((n, r) => n + r.moments, 0)}`,
    ...(searchOnly ? {} : summariseAnswers(questions, answers, titles)),
  },
  ranks: Object.fromEntries(searches.map((r) => [r.id, r.rank])),
  timings,
  offTopic: offTopic.map(({ id, badges, answer }) => ({ id, badges, answer: answer.slice(0, 400) })),
};
fs.mkdirSync(join(here, 'results'), { recursive: true });
fs.writeFileSync(resultPath(name), `${JSON.stringify(result, null, 2)}\n`);

// Full answers stay in the ignored data folder, for reading and checking by hand
if (!searchOnly) fs.writeFileSync(join(dataDir, `answers-${name}.json`), JSON.stringify(answers, null, 2));

const before = compareWith && readJson(resultPath(compareWith));
console.table(Object.fromEntries(Object.entries(result.scores).map(([key, value]) => [
  key, before ? { [compareWith]: before.scores[key], [name]: value } : { [name]: value },
])));
console.table(Object.fromEntries(searches.map((r) => [
  `Q${r.id} ${r.type}`, { ...(before && { [compareWith]: before.ranks[r.id] }), [name]: r.rank, found: `${r.found}/${r.moments}`, wrongVideos: r.wrongVideos },
])));
if (!searchOnly) console.table(timings);
