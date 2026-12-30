// Questions are about a video or a note from the notes folder
const sourceOf = ({ video, file }) => (file ? `file_${file}` : `video_${video}`);

/**
 * Compare the passages a search returned with the moments that answer the question.
 * A passage counts when it comes from the right source and contains the labelled quote,
 * so scores stay comparable when the chunk size changes.
 */
export function scoreSearch(passages, moments) {
  const holds = (passage, moment) =>
    passage.metadata.sourceId === sourceOf(moment) && passage.text.includes(moment.quote);

  const first = passages.findIndex((p) => moments.some((m) => holds(p, m)));
  const rightVideos = new Set(moments.map(sourceOf));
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

/**
 * Rough check of a written answer: does it state the key fact, and are the badges right?
 */
export function scoreAnswer({ moments, expect, avoid }, { answer, badges }) {
  const right = new Set(moments.map((m) => m.title));
  return {
    fact: new RegExp(expect, 'i').test(answer) && !(avoid && new RegExp(avoid, 'i').test(answer)),
    rightBadge: badges.some((b) => right.has(b)),
    wrongBadges: badges.filter((b) => !right.has(b)).length,
  };
}

/**
 * Totals over all answers. Off-topic ones should say so and show no badges.
 */
export function summariseAnswers(questions, answers, titles) {
  const find = (q) => answers.find((a) => a.id === q.id);
  const onTopic = questions.filter((q) => q.moments).map((q) => ({
    id: q.id, ...scoreAnswer({ ...q, moments: q.moments.map((m) => ({ title: m.file || titles[m.video] })) }, find(q)),
  }));
  const offTopic = questions.filter((q) => !q.moments).map(find);
  const count = (list, test) => `${list.filter(test).length}/${list.length}`;
  return {
    keyFact: count(onTopic, (r) => r.fact),
    factMissing: onTopic.filter((r) => !r.fact).map((r) => r.id).join(' '),
    rightVideoShown: count(onTopic, (r) => r.rightBadge),
    wrongBadges: Number((onTopic.reduce((n, r) => n + r.wrongBadges, 0) / onTopic.length).toFixed(2)),
    offTopicBadges: offTopic.reduce((n, a) => n + a.badges.length, 0) / offTopic.length,
    offTopicSaysSo: count(offTopic, (a) => /not (from|in|covered|part of)|n't (in|from|covered|have)/i.test(a.answer.slice(0, 400))),
  };
}
