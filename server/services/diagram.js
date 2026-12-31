/**
 * /diagram: the steps of something and what follows what. The page draws it.
 */

import { hint } from './find.js';
import { readJson, spread } from './quiz.js';
import { isTalk, talkInstead } from './talk.js';

const MANY_STEPS = 10; // more are asked for again, but never cut off
const MAX_STEPS = 20;

const TASK = `Turn how something works in the PASSAGES into a flowchart for a student who is new to it.
- Work out from what the student typed what they want to see. There can be typos. Without a topic, pick the most important process or method.
- ${talkInstead('a diagram', '/diagram how ... works')}
- 5 to 8 steps, or 3 to 4 when they ask for a simple one or fewer steps. Every step is one short action or state in plain words, at most 60 letters.
- A decision is a step that ends with a question mark, worded without "not". It has two arrows out with the labels "Yes" and "No", and no other words. Every other step has one arrow out, without a label.
- Describe it for a person, not as code. Instead of "for each neighbour" ask "Is a neighbour left to visit?".
- When something repeats, let an arrow go back to the step where it starts again.
- The last step says what the result is, and has no arrow out. When a decision ends the process, its arrow goes there.
- Before you reply, walk through the arrows once as if you do it yourself. Correct any that would skip a step, or do something twice.
- Every step can be reached from the first one. The first one is where it starts.
- Show how it works in general. Do not walk through the numbers of one example.
- "source" is the number of the passage that clearly says the step, so 2 for [S2]. Leave out a step no passage says. No tags in the texts.
- Transcripts are spoken over pictures you cannot see, so never guess what a picture showed.
- English, no LaTeX.

A diagram is JSON only, nothing before or after it:
{"steps": [{"id": 1, "text": "...", "source": 2}], "arrows": [{"from": 1, "to": 2, "label": ""}]}`;

const isText = (value) => typeof value === 'string' && value.trim() !== '';

// Only steps that come from a passage are kept. What pointed at a step that is left out goes on to the next one.
function readDiagram(text, passages) {
  const { steps, arrows } = readJson(text);
  if (!Array.isArray(steps) || !Array.isArray(arrows) || steps.length > MAX_STEPS) return null;

  const kept = new Map(); // id -> step
  const left = new Set();
  for (const { id, text: label, source } of steps.filter(Boolean)) {
    const number = Number(String(source).match(/\d+/)?.[0]);
    if (isText(label) && passages[number - 1] && !kept.has(String(id))) {
      kept.set(String(id), { text: label.trim().slice(0, 90), source: number });
    } else left.add(String(id));
  }
  let joined = arrows.filter(Boolean).map(({ from, to, label }) => ({ from: String(from), to: String(to), label: isText(label) ? label.replace(/\s*\(.*$/, '').trim().slice(0, 14) : '' }));
  for (const id of left) {
    if (kept.has(id)) continue;
    const after = joined.filter((a) => a.from === id);
    const through = joined.filter((a) => a.to === id).flatMap((a) => after.map((b) => ({ from: a.from, to: b.to, label: a.label })));
    joined = [...joined.filter((a) => a.from !== id && a.to !== id), ...through];
  }

  const ids = [...kept.keys()];
  const seen = new Set();
  const lines = joined
    .map(({ from, to, label }) => ({ from: ids.indexOf(from), to: ids.indexOf(to), label }))
    .filter(({ from, to }) => from >= 0 && to >= 0 && from !== to && !seen.has(`${from} ${to}`) && seen.add(`${from} ${to}`));
  // A step without any arrow says nothing in a diagram
  const linked = ids.filter((_, i) => lines.some((a) => a.from === i || a.to === i));
  if (linked.length < 2) return null;
  const place = new Map(linked.map((id, i) => [ids.indexOf(id), i]));
  return {
    steps: linked.map((id) => kept.get(id)),
    arrows: lines.map(({ from, to, label }) => ({ from: place.get(from), to: place.get(to), label })),
  };
}

export async function* diagram({ typed, passages, ask, describe, minuteOf, onStatus, extra }) {
  const texts = spread(passages.map(describe), (text) => text.length).join('\n\n---\n\n');

  onStatus('Drawing the steps');
  let found = null;
  let request = typed;
  for (let i = 0; i < 2 && !(found?.steps.length <= MANY_STEPS); i++) {
    let text = '';
    for await (const piece of ask(TASK, texts, request)) text += piece;
    if (isTalk(text)) {
      if (found) break; // the long one is still better
      return yield text;
    }
    found = readDiagram(text, passages) || found;
    request = `${typed}\n\nAt most 8 steps. Put small ones together, and leave nothing out at the end.`;
  }
  if (!found) throw hint('I could not turn this into a diagram. Ask once more, or say it a little differently, like /diagram how sorting works.');

  extra.diagram = {
    ...found,
    steps: found.steps.map((step) => ({ ...step, timestamp: minuteOf(passages[step.source - 1], step.text) })),
  };
  yield found.steps.map(({ text, source }, i) => {
    const next = found.arrows.filter((a) => a.from === i).map((a) => `${a.label ? `${a.label}: ` : ''}${a.to + 1}`);
    return `${i + 1}. ${text}${next.length > 0 ? ` (then ${next.join(', ')})` : ''} [S${source}]`;
  }).join('\n');
}
