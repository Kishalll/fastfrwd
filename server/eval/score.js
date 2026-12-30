/**
 * Compare the passages a search returned with the moments that answer the question.
 * A passage counts when it comes from the right video and contains the labelled quote,
 * so scores stay comparable when the chunk size changes.
 */
export function scoreSearch(passages, moments) {
  const holds = (passage, { video, quote }) =>
    passage.metadata.sourceId === `video_${video}` && passage.text.includes(quote);

  const first = passages.findIndex((p) => moments.some((m) => holds(p, m)));
  const rightVideos = new Set(moments.map((m) => `video_${m.video}`));
  const shown = new Set(passages.map((p) => p.metadata.sourceId));

  return {
    rank: first === -1 ? null : first + 1,
    found: moments.filter((m) => passages.some((p) => holds(p, m))).length,
    moments: moments.length,
    wrongVideos: [...shown].filter((id) => !rightVideos.has(id)).length,
  };
}

/**
 * Hit rates, mean reciprocal rank and unrelated videos per question
 */
export function summarise(rows) {
  const average = (value) => Number((rows.reduce((sum, r) => sum + value(r), 0) / rows.length).toFixed(3));
  const within = (limit) => average((r) => (r.rank !== null && r.rank <= limit ? 1 : 0));
  return {
    top1: within(1),
    top3: within(3),
    sent: within(Infinity),
    mrr: average((r) => (r.rank ? 1 / r.rank : 0)),
    wrongVideos: average((r) => r.wrongVideos),
  };
}
