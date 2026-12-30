/**
 * What the search models read for each chunk.
 * Playlists, uploads and the quality test all index through here.
 */

import { generateEmbeddings } from './localModels.js';

/**
 * The title says which lecture a passage belongs to. It is added here only,
 * the stored text stays plain and BM25 reads the title by itself.
 */
export function withTitle(chunk) {
  return `${chunk.metadata.sourceName}\n${chunk.text}`;
}

export function embedChunks(chunks) {
  return generateEmbeddings(chunks.map(withTitle));
}
