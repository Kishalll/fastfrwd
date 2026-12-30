// Stands in for services/localModels.js, so tests never download or run a model
export const EMBEDDING_MODEL = 'fake';
export const fake = {};

export function resetFake() {
  fake.failsOn = null; // text that cannot be embedded
  fake.rerankFails = false;
  fake.underrates = null; // passages with this text get a bad score
  fake.embedQueryFails = false;
  fake.searched = []; // every question that was searched
  fake.embedded = []; // every text that was embedded
  fake.reranked = []; // every passage the reranker read
}
resetFake();

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function generateEmbeddings(texts) {
  await wait(150);
  fake.embedded.push(...texts);
  if (fake.failsOn && texts[0].includes(fake.failsOn)) throw new Error('model failed');
  return texts.map(() => [1, 0]);
}

export async function embedQuery(question) {
  fake.searched.push(question);
  if (fake.embedQueryFails) throw new Error('model failed');
  return [1, 0];
}

// Passages sharing a word with the question are relevant, the rest are not
export async function rerank(question, passages) {
  fake.reranked.push(...passages);
  if (fake.rerankFails) throw new Error('model failed');
  const words = question.toLowerCase().split(/\W+/);
  const isRelated = (p) => p.toLowerCase().split(/\W+/).some((w) => words.includes(w));
  return passages.map((p) => (isRelated(p) && !p.includes(fake.underrates) ? 3 : -9));
}
