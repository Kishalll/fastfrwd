/**
 * Local Models: embeddings and reranking on this computer
 * Downloaded once (about 60 MB), after that no internet or API key is needed
 */

import { join } from 'path';
import { DATA_DIR } from './dataDir.js';

export const EMBEDDING_MODEL = 'Xenova/bge-small-en-v1.5';
const RERANK_MODEL = 'Xenova/ms-marco-MiniLM-L-6-v2';
// This embedding model expects questions, but not passages, to start with this
const QUESTION_PREFIX = 'Represent this sentence for searching relevant passages: ';
const BATCH_SIZE = 8;

let loading = null;

function loadModels() {
  loading ??= (async () => {
    const { env, pipeline, AutoTokenizer, AutoModelForSequenceClassification } = await import('@huggingface/transformers');
    env.cacheDir = join(DATA_DIR, 'models');
    const [embedder, tokenizer, reranker] = await Promise.all([
      pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8' }),
      AutoTokenizer.from_pretrained(RERANK_MODEL),
      AutoModelForSequenceClassification.from_pretrained(RERANK_MODEL, { dtype: 'q8' }),
    ]);
    return { embedder, tokenizer, reranker };
  })().catch((err) => {
    loading = null; // so the next try can download again
    throw new Error(`Could not load the search models. The first run needs internet to download them. (${err.message})`);
  });
  return loading;
}

/**
 * Generate embeddings for an array of texts
 */
export async function generateEmbeddings(texts) {
  const { embedder } = await loadModels();
  const embeddings = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const output = await embedder(texts.slice(i, i + BATCH_SIZE), { pooling: 'cls', normalize: true });
    embeddings.push(...output.tolist());
  }
  return embeddings;
}

/**
 * Generate embedding for a single question
 */
export async function embedQuery(question) {
  const [embedding] = await generateEmbeddings([QUESTION_PREFIX + question]);
  return embedding;
}

/**
 * Score how well each passage answers the question. Higher is better, unrelated ones are far below zero.
 */
export async function rerank(question, passages) {
  const { tokenizer, reranker } = await loadModels();
  const inputs = tokenizer(passages.map(() => question), { text_pair: passages, padding: true, truncation: true });
  const { logits } = await reranker(inputs);
  return logits.tolist().map(([score]) => score);
}
