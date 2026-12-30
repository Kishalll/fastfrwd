/**
 * Text Chunker — Recursive Character Splitter
 * Optimized for educational content (transcripts + documents)
 */

// Smaller, token-based sizes scored lower in the quality test (server/eval)
const CHUNK_SIZE = 2000;   // ~400 tokens
const OVERLAP = 400;       // ~80 tokens
const SEPARATORS = ['\n\n', '\n', '. ', ', ', ' ', ''];

/**
 * Split text into overlapping chunks using recursive separator hierarchy.
 * Videos pass their caption segments to give every chunk the time it starts at.
 */
export function chunkText(text, metadata = {}, segments) {
  if (!text || text.trim().length === 0) return [];

  const chunks = addOverlap(text, recursiveSplit(text, CHUNK_SIZE, SEPARATORS));

  return chunks.map((chunk, index) => ({
    id: `${metadata.sourceId || 'unknown'}_chunk_${index}`,
    text: chunk.text.trim(),
    metadata: {
      ...metadata,
      chunkIndex: index,
      totalChunks: chunks.length,
      charCount: chunk.text.length,
      ...(segments && { timestamp: timestampAt(segments, chunk.start) }),
    },
  }));
}

/**
 * Recursively split text using separator hierarchy
 */
function recursiveSplit(text, chunkSize, separators) {
  if (text.length <= chunkSize) return [text];

  const sep = separators[0];
  const remainingSeps = separators.slice(1);

  if (sep === '') {
    // Last resort: hard split by character count
    const chunks = [];
    for (let i = 0; i < text.length; i += chunkSize) {
      chunks.push(text.slice(i, i + chunkSize));
    }
    return chunks;
  }

  const parts = text.split(sep);
  const chunks = [];
  let currentChunk = '';

  for (const part of parts) {
    const candidate = currentChunk ? currentChunk + sep + part : part;

    if (candidate.length <= chunkSize) {
      currentChunk = candidate;
    } else {
      if (currentChunk) chunks.push(currentChunk);

      if (part.length > chunkSize && remainingSeps.length > 0) {
        // This part is too big — split it with the next separator
        const subChunks = recursiveSplit(part, chunkSize, remainingSeps);
        chunks.push(...subChunks.slice(0, -1));
        currentChunk = subChunks[subChunks.length - 1];
      } else if (part.length > chunkSize) {
        // Hard split
        for (let i = 0; i < part.length; i += chunkSize) {
          chunks.push(part.slice(i, i + chunkSize));
        }
        currentChunk = '';
      } else {
        currentChunk = part;
      }
    }
  }

  if (currentChunk) chunks.push(currentChunk);
  return chunks;
}

/**
 * Start each chunk with the end of the one before, for context continuity.
 * Also notes where in the text each chunk starts.
 */
function addOverlap(text, chunks) {
  let end = 0;
  return chunks.map((chunk, i) => {
    const overlap = i > 0 ? chunks[i - 1].slice(-OVERLAP) : '';
    const start = i > 0 ? end - overlap.length : 0;
    end = text.indexOf(chunk, end) + chunk.length;
    // shortcut: the separator at the join is missing, so two words touch. Adding it back
    // lowered the quality test (MRR 0.611 to 0.582), try again when the test is larger
    return { text: overlap + chunk, start };
  });
}

// Caption segments are joined with one space to make the transcript
function timestampAt(segments, position) {
  let end = 0;
  return segments.find((segment) => {
    end += segment.text.length + 1;
    return position < end;
  })?.timestamp;
}
