/**
 * In-Memory Vector Store with cosine similarity search
 * Each source is saved as its own JSON file, so a restart keeps everything
 */

import fs from 'fs';
import { join } from 'path';
import { EMBEDDING_MODEL } from './localModels.js';
import { DATA_DIR } from './dataDir.js';

// Raise this when chunks or the embedded text change, old and new ones do not compare well
const INDEX_VERSION = 2;

export class VectorStore {
  constructor(dir) {
    this.dir = dir;
    /** @type {Map<string, { text: string, embedding: number[], metadata: object }>} */
    this.store = new Map();
    this.sources = new Map(); // sourceId -> source info
    this.load();
  }

  /**
   * Read every saved source back into memory
   */
  load() {
    if (!fs.existsSync(this.dir)) return;

    for (const name of fs.readdirSync(this.dir).filter(f => f.endsWith('.json'))) {
      try {
        const saved = JSON.parse(fs.readFileSync(join(this.dir, name), 'utf-8'));
        // Embeddings from different models cannot be compared
        if (saved.model !== EMBEDDING_MODEL) throw new Error(`made with ${saved.model}`);
        if (saved.version !== INDEX_VERSION) throw new Error('made by an older version, load it again');
        this.register(saved);
      } catch (err) {
        console.warn(`Skipped saved source ${name}: ${err.message}`);
      }
    }
  }

  register({ id, info, chunks }) {
    for (const chunk of chunks) {
      this.store.set(chunk.id, {
        text: chunk.text,
        embedding: chunk.embedding,
        metadata: chunk.metadata,
      });
    }
    this.sources.set(id, info);
  }

  filePath(sourceId) {
    return join(this.dir, `${sourceId}.json`);
  }

  /**
   * Save a source (video or file) with its chunks and embeddings
   */
  addSource(sourceId, sourceInfo, chunks, embeddings) {
    const source = {
      model: EMBEDDING_MODEL,
      version: INDEX_VERSION,
      id: sourceId,
      info: sourceInfo,
      chunks: chunks.map((chunk, i) => ({ ...chunk, embedding: embeddings[i] })),
    };

    // Rename last, so a crash cannot leave a half-written .json file
    fs.mkdirSync(this.dir, { recursive: true });
    const tempPath = `${this.filePath(sourceId)}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(source));
    fs.renameSync(tempPath, this.filePath(sourceId));

    this.register(source);
  }

  /**
   * All chunks, or only those of the given sources
   */
  list(sourceIds) {
    const wanted = sourceIds && new Set(sourceIds);
    return Array.from(this.store, ([id, chunk]) => ({ id, ...chunk }))
      .filter((chunk) => !wanted || wanted.has(chunk.metadata.sourceId));
  }

  /**
   * Search for the top-K most similar chunks to a query embedding
   */
  search(queryEmbedding, topK = 8, sourceIds) {
    return this.list(sourceIds)
      .map(({ embedding, ...chunk }) => ({ ...chunk, similarity: cosineSimilarity(queryEmbedding, embedding) }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, topK);
  }

  /**
   * Get total number of chunks stored
   */
  get size() {
    return this.store.size;
  }

  /**
   * Get all registered sources
   */
  getSources() {
    return Array.from(this.sources.entries()).map(([id, info]) => ({ id, ...info }));
  }

  /**
   * Check if a source already exists
   */
  hasSource(sourceId) {
    return this.sources.has(sourceId);
  }

  /**
   * Remove all chunks for a specific source
   */
  removeSource(sourceId) {
    fs.rmSync(this.filePath(sourceId), { force: true });
    for (const [id] of this.store) {
      if (id.startsWith(sourceId)) {
        this.store.delete(id);
      }
    }
    this.sources.delete(sourceId);
  }

  /**
   * Clear all data
   */
  clear() {
    fs.rmSync(this.dir, { recursive: true, force: true });
    this.store.clear();
    this.sources.clear();
  }
}

/**
 * Cosine similarity between two vectors
 */
function cosineSimilarity(a, b) {
  if (a.length !== b.length) return 0;

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  return denominator === 0 ? 0 : dotProduct / denominator;
}

// Singleton instance
const vectorStore = new VectorStore(join(DATA_DIR, 'sources'));
export default vectorStore;
