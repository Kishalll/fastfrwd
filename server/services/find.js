/**
 * /find: every place where something is said. No AI is asked, so it is quick and free.
 */

import vectorStore from './vectorStore.js';
import { findPassages } from './ragEngine.js';

const MAX_HITS = 20;
const MIN_SCORE = -5; // 8 topics that no lecture covers scored below -6, covered ones mostly above -3
const OVERLAP = 400; // same as in chunker.js, every passage starts with the end of the one before

// Something the student can fix, no AI went wrong
export const hint = (message) => Object.assign(new Error(message), { isHint: true });

const toSeconds = (clock) => clock.split(':').reduce((total, part) => total * 60 + Number(part), 0);
const toClock = (seconds) => {
  const [h, m, s] = [seconds / 3600, (seconds / 60) % 60, seconds % 60].map(Math.floor);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};

/**
 * The minute a position in a passage is said. Only the start of each passage is known, so this counts letters between two starts.
 */
export function momentOf(chunks, index, position, duration) {
  const { text, metadata: { timestamp } } = chunks[index];
  if (!timestamp) return undefined;
  const next = chunks[index + 1];
  const end = next ? next.metadata.timestamp : /^[\d:]+$/.test(duration || '') && duration;
  if (!end) return timestamp;
  const length = next ? text.length - OVERLAP : text.length;
  const start = toSeconds(timestamp);
  return toClock(start + Math.min(1, position / length) * Math.max(0, toSeconds(end) - start));
}

// "max flow" with any space between, and longer forms like "flows". Short words only match whole, or "set" would find "settle".
function toPattern(topic) {
  const words = topic.split(/\s+/).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const last = topic.split(/\s+/).at(-1);
  if (/^\p{L}{5,}s$/u.test(last)) words[words.length - 1] = words.at(-1).slice(0, -1);
  const ending = /^\p{L}{4,}$/u.test(last) ? '\\p{L}*' : '(?![\\p{L}\\p{N}+#])';
  return new RegExp(`(?<![\\p{L}\\p{N}])${words.join('[^\\p{L}\\p{N}]+')}${ending}`, 'giu');
}

const escape = (text) => text.replace(/[\\`*_{}[\]<>#|~]/g, '\\$&');

// The words around a place, with what was looked for in bold
function quote(text, from, pattern) {
  let start = Math.max(0, from - 70);
  let end = Math.min(text.length, from + 120);
  if (start > 0) start = text.indexOf(' ', start) + 1;
  if (end < text.length) end = text.lastIndexOf(' ', end);
  const words = text.slice(start, end);
  let line = '';
  let last = 0;
  for (const match of words.matchAll(pattern)) {
    line += `${escape(words.slice(last, match.index))}**${escape(match[0])}**`;
    last = match.index + match[0].length;
  }
  return { end, plain: words, line: `${start > 0 ? '...' : ''}${line}${escape(words.slice(last))}${end < text.length ? '...' : ''}`.replace(/\s+/g, ' ') };
}

function findWords(pattern, sourceIds) {
  const hits = [];
  let count = 0;
  for (const chunks of Map.groupBy(vectorStore.list(sourceIds), (chunk) => chunk.metadata.sourceId).values()) {
    chunks.sort((a, b) => a.metadata.chunkIndex - b.metadata.chunkIndex);
    chunks.forEach((chunk, i) => {
      let shownUntil = i > 0 ? OVERLAP : 0;
      for (const { index } of chunk.text.matchAll(pattern)) {
        if (i > 0 && index < OVERLAP) continue; // already found in the passage before
        count++;
        if (index < shownUntil && hits.length > 0) continue; // in the quote above
        const { end, plain, line } = quote(chunk.text, index, pattern);
        shownUntil = end;
        const timestamp = momentOf(chunks, i, index, chunk.metadata.duration);
        hits.push({ line, passage: { ...chunk, text: plain, metadata: { ...chunk.metadata, timestamp } } });
      }
    });
  }
  return { hits, count };
}

// Any of the words in a text, without the short ones
function anyWord(text) {
  const words = text.match(/\p{L}{5,}/gu) || text.match(/\p{L}{3,}/gu) || [text];
  return new RegExp(words.map((word) => toPattern(word).source).join('|'), 'giu');
}

// The part of a passage with the most different words of the topic
function bestPlace(text, pattern, size) {
  const places = [...text.matchAll(pattern)].map((match) => [match.index, match[0].toLowerCase()]);
  const near = (from) => new Set(places.filter(([place]) => place >= from && place < from + size).map(([, word]) => word)).size;
  return places.map(([place]) => place).toSorted((a, b) => near(b) - near(a))[0] ?? Math.min(OVERLAP, text.length / 2);
}

const momentAt = ({ metadata: { sourceId, chunkIndex, duration } }, place) => momentOf(
  vectorStore.list([sourceId]).sort((a, b) => a.metadata.chunkIndex - b.metadata.chunkIndex), chunkIndex, place, duration,
);

/**
 * The minute in a passage where something is explained, going by the words they share
 */
export const minuteOf = (passage, explanation) => momentAt(passage, bestPlace(passage.text, anyWord(explanation), 400));

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const listed = (hits) => hits.map(({ line }, i) => `${line} [S${i + 1}]`).join('\n\n');

/**
 * @returns {{text: string, passages: Array}} the list as markdown, and the passages its [S2] tags stand for
 */
export async function find(topic, sourceIds) {
  const wanted = topic.replace(/^["']|["']$/g, '').trim();
  if (!wanted) throw hint('Write what to look for, like /find bottleneck.');

  const pattern = toPattern(wanted);
  const { hits, count } = findWords(pattern, sourceIds);
  if (count > 0) {
    const places = new Set(hits.map(({ passage }) => passage.metadata.sourceId)).size;
    const shown = hits.slice(0, MAX_HITS);
    const more = hits.length > MAX_HITS ? ` These are the first ${MAX_HITS} places. To see more, pick one source under "Ask about".` : '';
    return {
      text: `"${escape(wanted)}" is said ${count === 1 ? 'once' : `${count} times`} in ${plural(places, 'source')}.${more}\n\n${listed(shown)}`,
      passages: shown.map(({ passage }) => passage),
    };
  }

  // Nobody used these words, but it can still be explained somewhere
  const related = (await findPassages(wanted, undefined, sourceIds)).filter(({ score }) => score > MIN_SCORE).slice(0, 4);
  if (related.length === 0) return { text: `Nothing about "${escape(wanted)}" was found in your sources.`, passages: [] };
  const words = anyWord(wanted);
  const parts = related.map((passage) => {
    const place = bestPlace(passage.text, words, 120);
    const { plain, line } = quote(passage.text, place, words);
    return { line, passage: { ...passage, text: plain, metadata: { ...passage.metadata, timestamp: momentAt(passage, place) } } };
  });
  return {
    text: `"${escape(wanted)}" is not said word for word. These parts come closest:\n\n${listed(parts)}`,
    passages: parts.map(({ passage }) => passage),
  };
}
