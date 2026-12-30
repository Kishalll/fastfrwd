/**
 * Keyword search (BM25) and merging of ranked lists
 */

const K1 = 1.2;
const B = 0.75;

// C++ and C# are words of their own. CS-101, x^2 and 50,257 count whole and in parts,
// so "mini batches" still finds "mini-batches".
const WORD = '[\\p{L}\\p{M}\\p{N}_]+';
const TERM = new RegExp(`${WORD}(?:\\+\\+|#)(?!${WORD})|${WORD}(?:[-^.,/]${WORD})*`, 'gu');
const JOIN = /[-^.,/]/;
const words = (text) => (text.toLowerCase().match(TERM) || [])
  .flatMap((term) => (JOIN.test(term) ? [term, ...term.split(JOIN)] : [term]));

/**
 * The words with a symbol in them, such as C++, CS-101 or x^2
 */
export function specialTerms(text) {
  return (text.toLowerCase().match(TERM) || []).filter((term) => /[-^.,/+#]/.test(term));
}

// shortcut: re-reads every chunk per question, cache the word lists if it gets slow
export function bm25Search(chunks, query, topK = 30) {
  const docs = chunks.map((c) => words(`${c.metadata.sourceName} ${c.text}`));
  const avgLen = docs.reduce((sum, d) => sum + d.length, 0) / docs.length;
  const scores = docs.map(() => 0);

  for (const term of new Set(words(query))) {
    const counts = docs.map((d) => d.filter((w) => w === term).length);
    const hits = counts.filter(Boolean).length;
    if (!hits) continue;
    const idf = Math.log(1 + (docs.length - hits + 0.5) / (hits + 0.5));
    counts.forEach((tf, i) => {
      const lengthNorm = 1 - B + (B * docs[i].length) / avgLen;
      scores[i] += (idf * tf * (K1 + 1)) / (tf + K1 * lengthNorm);
    });
  }

  return chunks
    .map((c, i) => ({ ...c, score: scores[i] }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}

// Reciprocal rank fusion: uses positions, so the two score scales never mix
export function mergeRankings(lists, topK = 30) {
  const merged = new Map();
  for (const list of lists) {
    list.forEach((chunk, rank) => {
      const entry = merged.get(chunk.id) || { ...chunk, score: 0 };
      entry.score += 1 / (60 + rank + 1);
      merged.set(chunk.id, entry);
    });
  }
  return [...merged.values()].sort((a, b) => b.score - a.score).slice(0, topK);
}
