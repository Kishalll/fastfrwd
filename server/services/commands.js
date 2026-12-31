/**
 * The commands of the chat, like /summarize. They use the sources differently from a question:
 * all of what is picked, not only the few passages that match.
 */

import { chatStream } from './providers.js';
import { askAgent } from './agents.js';
import { describePassage, findPassages } from './ragEngine.js';
import { find, hint, minuteOf } from './find.js';
import { quiz } from './quiz.js';
import { diagram } from './diagram.js';
import { talkInstead } from './talk.js';
import vectorStore from './vectorStore.js';
import { parseCommand } from '../../src/commands.js';

const PART_CHARS = 80000; // about 20,000 tokens, every AI reads that quickly

const RULES = `RULES:
- Use only what the passages below say. Every passage has a tag like [S2]. Put the tag of the passage right after what you took from it. Never tag something the passage does not say.
- ${talkInstead('a summary', '/summarize ...')}
- Transcripts are spoken over pictures you cannot see, so numbers and steps can be missing or garbled. Leave out what a passage does not clearly say. Never guess.
- Write in English, in plain words, for a student who is new to this.
- Write maths and arrows as plain text, not LaTeX.`;

// Next to the question, or some AIs make something about whatever the sources do cover
const CHECK_FIRST = 'First decide what they mean, and whether their sources explain that. If the sources do not, do not pick another topic: talk to the student instead, as described above.';

const IDEAS = `Then the main ideas, in the order they are taught. Every idea looks exactly like this, with no empty line under the title and the tag only at the end:

**Short title**
One to three sentences. [S2]

No introduction like "Here is", no closing line, no question at the end.`;

const SUMMARY = `Write a summary the student can revise from. Start with one or two sentences that say what it is about, without a heading and without a tag. ${IDEAS} Write 4 to 7 ideas, unless the student asks for more or less.`;

const manySummaries = (names) => `Write a separate summary of each of these ${names.length} sources, in this order. Do not mix them and do not leave one out:
${names.map((name) => `- ${name}`).join('\n')}

Each one starts with its name as a heading, like "## ${names[0]}", and one sentence that says what it is about. ${IDEAS} Write 2 to 4 ideas for each source.`;

const NOTES = `This is one part of something longer. Note its main ideas for a summary that is written later.
One line per idea: what it is, and the tag at the end. At most 12 ideas. Nothing else.`;

// Sources whose name shares the most words with what was typed, at least two: "the Ford Fulkerson video"
function sourcesNamed(text, sourceIds) {
  const wordsOf = (value) => new Set(value.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu));
  const typed = wordsOf(text);
  const shared = vectorStore.getSources()
    .filter(({ id }) => sourceIds.includes(id))
    .map(({ id, name }) => ({ id, count: wordsOf(name).intersection(typed).size }));
  const most = Math.max(...shared.map(({ count }) => count));
  return most < 2 ? [] : shared.filter(({ count }) => count === most).map(({ id }) => id);
}

const inOrder = (passages, sourceIds) => passages.toSorted((a, b) => sourceIds.indexOf(a.metadata.sourceId) - sourceIds.indexOf(b.metadata.sourceId)
  || a.metadata.chunkIndex - b.metadata.chunkIndex);

// Everything when it fits, so the AI can work out itself what is meant. Otherwise what fits the typed text best.
async function pickPassages(text, sourceIds) {
  const everything = inOrder(vectorStore.list(sourceIds), sourceIds);
  if (!text) return { passages: everything, isWhole: true };
  if (everything.reduce((sum, p) => sum + p.text.length, 0) <= PART_CHARS) return { passages: everything, isWhole: false };
  const named = sourcesNamed(text, sourceIds);
  if (named.length > 0) return { passages: inOrder(vectorStore.list(named), sourceIds), isWhole: true };
  return { passages: inOrder(await findPassages(text, undefined, sourceIds), sourceIds), isWhole: false };
}

// The passages an answer was made from. A saved proof has the start of its passage.
function passagesOf({ sources }, sourceIds) {
  const cited = new Set(sources.flatMap(({ sourceId, proofs }) => proofs.map(({ text }) => sourceId + text)));
  return vectorStore.list(sourceIds).filter((p) => cited.has(p.metadata.sourceId + p.text.substring(0, 400)));
}

const FEWER = /,?\s*with fewer steps$/i; // what the "Make it simpler" button adds
const SIMPLER = /^(make (it|this) )?(simpler|shorter)$/i; // the same, typed

// The diagram a message can be about: the one with the same topic, or else the last one
function diagramBefore(topic, history) {
  const about = (text) => text.replace(FEWER, '').trim().toLowerCase();
  const diagrams = history.flatMap((message, i) => (message.diagram ? [{ ...message, about: about(parseCommand(history[i - 1].content)?.topic || '') }] : []));
  const same = diagrams.findLast((d) => d.about === about(` ${topic}`));
  const last = same || diagrams.at(-1);
  return { last, simplify: Boolean(same) && FEWER.test(` ${topic}`) || Boolean(last) && SIMPLER.test(topic) };
}

// Groups of what fits in one go. Something longer gets a group of its own.
function pack(items, sizeOf) {
  const groups = [];
  let size = Infinity;
  for (const item of items) {
    size += sizeOf(item);
    if (size > PART_CHARS) {
      groups.push([]);
      size = sizeOf(item);
    }
    groups.at(-1).push(item);
  }
  return groups;
}

const join = (texts) => texts.join('\n\n---\n\n');

// Several sources get a summary each, so they can be written one group after the other
async function* summarize({ typed, passages, isWhole, ask, onStatus }) {
  const texts = new Map(passages.map((p, i) => [p, describePassage(p, i + 1)]));
  const sources = !isWhole ? [passages] : [...Map.groupBy(passages, (p) => p.metadata.sourceId).values()];
  const groups = pack(sources, (source) => source.reduce((sum, p) => sum + texts.get(p).length, 0));

  let written = 0;
  for (const group of groups) {
    const parts = pack(group.flat(), (p) => texts.get(p).length).map((part) => join(part.map((p) => texts.get(p))));
    const names = group.map(([first]) => first.metadata.sourceName);
    if (parts.length > 1) {
      const notes = [];
      for (const [i, part] of parts.entries()) {
        onStatus(`Reading "${names[0]}", part ${i + 1} of ${parts.length}`);
        notes.push(await all(ask(`${RULES}\n\n${NOTES}`, part, 'Note the main ideas.')));
      }
      parts.splice(0, Infinity, `Notes on every part of "${names[0]}", with the tags of its passages:\n\n${join(notes)}`);
    }
    onStatus(sources.length > 1 ? `Summarizing ${written + 1} to ${written + group.length} of ${sources.length} sources` : 'Writing the summary');
    if (written > 0) yield '\n\n';
    const task = sources.length > 1 ? manySummaries(names) : SUMMARY;
    yield* ask(`${RULES}\n\n${task}`, parts[0], typed);
    written += group.length;
  }
}

async function all(stream) {
  let text = '';
  for await (const piece of stream) text += piece;
  return text;
}

const COMMANDS = { summarize, quiz, diagram };

/**
 * Run a command. Returns the same as processMessage: a stream of text, and the passages its [S2] tags stand for.
 * extra gets filled along the way with what the page needs besides the text, like the questions of a quiz.
 */
export async function runCommand({ name, topic }, { provider, agent, sourceIds, sourceId, history = [], onStatus = () => {} }) {
  const searchIn = sourceId ? [sourceId] : sourceIds;
  if (searchIn.length === 0) throw hint(`Add a video or file first, then use /${name}.`);

  if (name === 'find') {
    const { text, passages } = await find(topic, searchIn);
    return { stream: [text], passages, extra: {}, timings: {} };
  }

  let { passages, isWhole } = await pickPassages(topic, searchIn);
  // "with fewer steps" is about the last diagram, and searching for those words does not find what it was about
  let { last, simplify } = name === 'diagram' && topic ? diagramBefore(topic, history) : {};
  if (last) {
    const before = passagesOf(last, searchIn);
    if (before.length === 0) last = null; // its source is gone or not picked
    const ids = new Set(passages.map((p) => p.id));
    passages = inOrder([...passages, ...before.filter((p) => !ids.has(p.id))], searchIn);
  }
  const names = vectorStore.getSources().filter(({ id }) => searchIn.includes(id)).map((source) => `- ${source.name}`).join('\n');
  const ask = async function* (task, context, request) {
    const messages = [
      { role: 'system', content: task },
      { role: 'system', content: `THE STUDENT'S SOURCES:\n${names}\n\nPASSAGES from them:\n\n${context}` },
      { role: 'user', content: request },
    ];
    yield* agent ? askAgent(agent, messages, { passages, sourceIds: searchIn }) : await chatStream(messages, provider);
  };
  const extra = {};
  return { stream: COMMANDS[name]({ typed: topic ? `The student typed: /${name} ${topic}\n\n${CHECK_FIRST}` : `The student typed: /${name}`, passages, isWhole, ask, describe: (p, i) => describePassage(p, i + 1), minuteOf, onStatus, history, last: last?.diagram, simplify, extra }), passages, extra, timings: {} };
}
