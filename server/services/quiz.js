/**
 * /quiz: questions with four answers, each from a passage of the sources
 */

import { hint } from './find.js';
import { isTalk, talkInstead } from './talk.js';

const DEFAULT_COUNT = 5;
const MAX_COUNT = 20;
const MAX_CHARS = 80000; // spread over everything, a quiz does not need all of it

const TASK = `Write a quiz that checks whether a student understood the PASSAGES.
- Work out from what the student typed what it should be about and how many questions they want. There can be typos. Without a topic it is about everything, without a number they want ${DEFAULT_COUNT}, and never more than ${MAX_COUNT}.
- "count" is how many they want. Write two questions more than that.
- ${talkInstead('a quiz', '/quiz ...')}
- Ask about ideas, reasons and results, not about names, the speaker or the video itself.
- A question must make sense on its own: the student does not see the passages. Give every number it needs. Never write "in the video", "the passage" or "the example".
- Every question has 4 short answers. The first one is right. The other 3 are wrong for sure, but are mistakes a student could really make. All 4 look alike in length and style.
- "why" explains in one or two simple sentences why the right answer is right, also without mentioning the passage.
- "source" is the number of the passage that clearly says it, so 2 for [S2]. No tags in the texts.
- Transcripts are spoken over pictures you cannot see. Only ask what a passage clearly says, never guess a number.
- Take the questions from different passages, from easy to hard. English, plain words, no LaTeX.

A quiz is JSON only, nothing before or after it:
{"count": 5, "questions": [{"question": "...", "answers": ["right", "wrong", "wrong", "wrong"], "why": "...", "source": 2}]}`;

// Evenly spread, so a long lecture is not only asked about its start
export function spread(passages, sizeOf) {
  const total = passages.reduce((sum, p) => sum + sizeOf(p), 0);
  const step = Math.max(1, total / MAX_CHARS);
  return passages.filter((_, i) => Math.floor(i / step) !== Math.floor((i - 1) / step));
}

const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isText = (value) => typeof value === 'string' && value.trim() !== '';

export function readJson(text) {
  try {
    return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  } catch {
    return {};
  }
}

// AIs make mistakes, so only questions that can be answered are kept
function readQuestions(text, passages, asked) {
  // One badly written question must not cost the others
  const list = readJson(text).questions || (text.match(/\{[^{}]*\}/g) || []).map(readJson);
  const questions = [];
  for (const { question, answers, why, source } of Array.isArray(list) ? list.filter(Boolean) : []) {
    const number = Number(String(source).match(/\d+/)?.[0]);
    const isUsable = isText(question) && isText(why) && passages[number - 1]
      && Array.isArray(answers) && answers.length === 4 && answers.every(isText)
      && answers.every((answer, i) => answers.findIndex((other) => same(other, answer)) === i)
      && ![...asked, ...questions.map((q) => q.question)].some((other) => same(other, question));
    if (isUsable) questions.push({ question: question.trim(), why: why.trim(), source: number, ...shuffle(answers.map((a) => a.trim())) });
  }
  return questions;
}

function shuffle([right, ...wrong]) {
  const place = Math.floor(Math.random() * 4);
  return { answers: wrong.toSpliced(place, 0, right), right: place };
}

export async function* quiz({ typed, passages, ask, describe, minuteOf, onStatus, history, extra }) {
  const asked = history.flatMap((message) => message.quiz || []).map(({ question }) => question);
  const texts = spread(passages.map(describe), (text) => text.length).join('\n\n---\n\n');
  const request = asked.length === 0 ? typed : `${typed}\n\nDo not ask these again, not in other words either:\n${asked.map((question) => `- ${question}`).join('\n')}`;

  onStatus('Writing the questions');
  let questions = [];
  for (let i = 0; i < 2 && questions.length === 0; i++) {
    let text = '';
    for await (const piece of ask(TASK, texts, request)) text += piece;
    if (isTalk(text)) return yield text;
    const count = Number(/"count"\s*:\s*"?(\d+)/.exec(text)?.[1]) || DEFAULT_COUNT;
    questions = readQuestions(text, passages, asked).slice(0, Math.min(count, MAX_COUNT));
  }
  if (questions.length === 0) {
    throw hint(asked.length > 0
      ? 'I have no new questions about this. Try another topic, or start a new chat to get the same ones again.'
      : 'I could not make a good quiz of this. Ask once more, or name a topic, like /quiz sorting.');
  }

  extra.quiz = questions.map((q) => ({ ...q, timestamp: minuteOf(passages[q.source - 1], `${q.question} ${q.why}`) }));
  yield questions.map(({ question, answers, right, why, source }, i) => `${i + 1}. ${question}\nRight answer: ${answers[right]}\n${why} [S${source}]`).join('\n\n');
}
