import './temp-data.js';
import './fake-services.js';
import test, { before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { parseCommand } from '../../src/commands.js';

process.env.NVIDIA_API_KEY = 'test';

const { default: sessionRoutes } = await import('../routes/sessions.js');
const { momentOf } = await import('../services/find.js');

const realFetch = globalThis.fetch;
let server;
let base;
let sent; // every request to NVIDIA, as one text each
let reply; // what NVIDIA answers, gets the text

before(async () => {
  mock.method(console, 'log', () => {}); // hide the timing lines
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('nvidia.com')) return realFetch(url, options);
    const text = JSON.parse(options.body).messages.map((m) => m.content).join('\n');
    sent.push(text);
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: reply(text) } }] })}\n\ndata: [DONE]\n\n`);
  };
  const app = express();
  app.use(express.json());
  app.use('/sessions', sessionRoutes);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/sessions`;
});
after(() => { globalThis.fetch = realFetch; server.closeAllConnections(); server.close(); });
beforeEach(() => { sent = []; reply = () => 'An idea [S1]'; });

const post = (path, body) => realFetch(base + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const newSession = async (files = {}) => {
  const { session: { id } } = await (await post('', { name: 'Test' })).json();
  const form = new FormData();
  for (const [name, text] of Object.entries(files)) form.append('files', new Blob([text]), name);
  if (Object.keys(files).length > 0) await realFetch(`${base}/${id}/upload/files`, { method: 'POST', body: form });
  return id;
};
const run = async (id, message, extra) => {
  const chatId = extra?.chatId || crypto.randomUUID();
  const res = await post(`/${id}/chat/message`, { message, ...extra, chatId });
  const events = [...(await res.text()).matchAll(/event: (.*)\ndata: (.*)/g)].map(([, event, data]) => [event, JSON.parse(data)]);
  const of = (name) => events.filter(([event]) => event === name).map(([, data]) => data);
  const history = await (await realFetch(`${base}/${id}/chat/history?chatId=${chatId}`)).json();
  return { answer: of('token').map((t) => t.token).join(''), sources: of('sources')[0], error: of('error')[0]?.message, status: of('status').map((s) => s.text), extra: of('extra')[0], history: history.messages };
};
const long = (word) => `${word} start. ${'words to fill the page. '.repeat(2500)}`;
const sourceIds = async (id) => Object.fromEntries((await (await realFetch(`${base}/${id}/playlist/sources`)).json()).sources.map((s) => [s.name, s.id]));

test('only known commands at the start are commands', () => {
  assert.deepEqual(parseCommand('/summarize'), { name: 'summarize', topic: '' });
  assert.deepEqual(parseCommand('  /Summarize   max flow \n'), { name: 'summarize', topic: 'max flow' });
  for (const text of ['summarize this', '/etc/hosts is what?', '/summarizer', '/unknown thing', 'what does /summarize do', '/']) {
    assert.equal(parseCommand(text), null, text);
  }
});

test('/summarize reads every passage of what is picked, and is saved with its sources', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats', 'dogs.txt': 'all about dogs' });
  const all = await run(id, '/summarize');
  assert.match(sent[0], /all about cats/);
  assert.match(sent[0], /all about dogs/);
  assert.equal(all.answer, 'An idea [S1]');
  assert.equal(all.sources.length, 1);
  assert.deepEqual(all.history.map((m) => m.content), ['/summarize', 'An idea [S1]']);

  sent = [];
  await run(id, '/summarize', { sourceId: (await sourceIds(id))['dogs.txt'] });
  assert.doesNotMatch(sent[0], /all about cats/);
});

test('the AI gets everything that was typed, and all sources when they fit', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats', 'dogs.txt': 'all about dogs' });
  for (const command of ['/summarize', '/quiz', '/diagram']) {
    sent = [];
    await run(id, `${command} 3 thngs ablout dogs, simple please`);
    assert.match(sent[0], new RegExp(`typed: ${command} 3 thngs ablout dogs, simple please\\n`));
    assert.match(sent[0], /all about cats[^]*all about dogs/);
  }
});

test('with too much to read at once, a source that is named is read as a whole', async () => {
  const id = await newSession({ 'Graph search lecture.txt': long('first'), 'Cooking soup.txt': long('second') });
  await run(id, '/quiz about the graph search one');
  assert.match(sent[0], /first start/);
  assert.doesNotMatch(sent[0], /second start/);
});

test('several long sources are summarized one group after the other', async () => {
  const id = await newSession({ 'a.txt': long('first'), 'b.txt': long('second') });
  reply = (text) => (text.includes('first start') ? '## a.txt' : '## b.txt');
  const { answer, status } = await run(id, '/summarize');
  assert.equal(sent.length, 2);
  assert.equal(answer, '## a.txt\n\n## b.txt');
  assert.deepEqual(status, ['Summarizing 1 to 1 of 2 sources', 'Summarizing 2 to 2 of 2 sources']);
});

test('one source that is too long is read in parts first', async () => {
  const id = await newSession({ 'book.txt': `${long('first')} ${long('second')}` });
  reply = (text) => (text.includes('words to fill') ? 'note [S1]' : 'the end [S1]');
  const { answer, status } = await run(id, '/summarize');
  assert.equal(sent.length, 3);
  assert.match(sent.at(-1), /note \[S1\]/);
  assert.equal(answer, 'the end [S1]');
  assert.match(status[0], /"book.txt", part 1 of 2/);
});

test('/find lists every place a word is said, without any AI', async () => {
  const id = await newSession({
    'one.txt': 'The bottleneck decides. Later the BOTTLENECKS are gone. A bottle neck is something else.',
    'two.txt': 'Nothing here.',
    'three.txt': 'One <b>bottleneck</b> with *stars* [S9] too.',
  });
  const { answer, sources, history } = await run(id, '/find bottleneck', { engine: 'openai:none' });
  assert.deepEqual(sent, []);
  assert.match(answer, /said 3 times in 2 sources/);
  assert.match(answer, /\*\*bottleneck\*\* decides\. Later the \*\*BOTTLENECKS\*\* are gone/);
  assert.match(answer, /\\<b\\>\*\*bottleneck\*\*/); // shown as it was written
  assert.deepEqual(sources.map((s) => s.source), ['one.txt', 'three.txt']);
  assert.equal(history.length, 2);
});

test('/find keeps short words and terms with symbols apart', async () => {
  const id = await newSession({ 'code.txt': 'C is old. C++ came later. Cats do not code. The set is not reset.' });
  assert.match((await run(id, '/find C++')).answer, /said once in 1 source/);
  assert.match((await run(id, '/find set')).answer, /said once in 1 source/);
});

test('/find needs something to look for, and says when it is not there', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats' });
  assert.match((await run(id, '/find')).error, /like \/find/);
  assert.match((await run(id, '/find submarine')).answer, /Nothing/);
  assert.match((await run(id, '/find sleeping cats')).answer, /not said word for word/);
});

test('the minute of a word lies between the starts of its passage and the next one', () => {
  const chunk = (timestamp, length) => ({ text: 'x'.repeat(length), metadata: { timestamp } });
  const chunks = [chunk('0:00', 2000), chunk('1:40', 2000), chunk('3:20', 1000)];
  assert.equal(momentOf(chunks, 0, 0), '0:00');
  assert.equal(momentOf(chunks, 0, 800), '0:50');
  assert.equal(momentOf(chunks, 1, 1600), '3:20');
  assert.equal(momentOf(chunks, 2, 500, '4:20'), '3:50');
  assert.equal(momentOf(chunks, 2, 500), '3:20'); // the end is not known
  assert.equal(momentOf([chunk('1:00:00', 2000), chunk('1:01:40', 900)], 0, 800), '1:00:50');
  assert.equal(momentOf([chunk(undefined, 900)], 0, 5), undefined); // a file
});

const question = (n, more) => ({ question: `Question ${n}?`, answers: [`right ${n}`, 'b', 'c', 'd'], why: `Because of ${n}.`, source: 1, ...more });

test('/quiz gives five checked questions, with the right answer not always first', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats' });
  reply = () => `Sure! \`\`\`json\n${JSON.stringify({ questions: [
    question(0, { source: 9 }), question(0, { answers: ['a', 'b', 'c'] }), question(0, { answers: ['a', 'a ', 'c', 'd'] }), question(0, { why: '' }),
    ...Array.from({ length: 9 }, (_, i) => question(i + 1)), question(1),
  ] })}\n\`\`\``;
  const { extra: { quiz }, answer, sources, history } = await run(id, '/quiz');
  assert.deepEqual(quiz.map((q) => q.question), [1, 2, 3, 4, 5].map((n) => `Question ${n}?`));
  for (const [i, q] of quiz.entries()) assert.equal(q.answers[q.right], `right ${i + 1}`);
  assert.equal(sources.length, 1);
  assert.match(answer, /Question 3\?[^]*right 3/); // so that later questions can be about it
  assert.deepEqual(history[1].quiz, quiz);

  const places = new Set();
  for (let i = 0; i < 6; i++) for (const q of (await run(id, '/quiz')).extra.quiz) places.add(q.right);
  assert.ok(places.size > 1);
});

test('the AI says how many questions are wanted, and never asks the same ones again', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats' });
  reply = () => JSON.stringify({ count: 3, questions: [1, 2, 3, 4, 5].map((n) => question(n)) });
  assert.equal((await run(id, '/quiz three about cats')).extra.quiz.length, 3);

  const chatId = 'same-chat';
  await run(id, '/quiz', { chatId });
  sent = [];
  const { error } = await run(id, '/quiz', { chatId });
  assert.match(sent[0], /Do not ask these again[^]*Question 1\?/);
  assert.equal(error, undefined); // the two spare ones are left
});

test('one badly written question does not cost the others', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats' });
  reply = () => `{"questions": [${JSON.stringify(question(1))}, {"question": "Broken?", "answers": ["a", "b"}, ${JSON.stringify(question(2))}]}`;
  assert.deepEqual((await run(id, '/quiz')).extra.quiz.map((q) => q.question), ['Question 1?', 'Question 2?']);
});

test('a quiz that makes no sense is asked for once more, then it says so', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats' });
  let tries = 0;
  reply = () => (++tries === 1 ? '{"questions": oops}' : JSON.stringify({ questions: [question(1), question(2)] }));
  assert.equal((await run(id, '/quiz')).extra.quiz.length, 2);

  reply = () => '{}';
  const { error, history } = await run(id, '/quiz');
  assert.match(error, /Ask once more/);
  assert.deepEqual(history, []);
});

test('/diagram keeps only steps that come from a passage, and joins what is around the others', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats' });
  const step = (n, more) => ({ id: n, text: `Step ${n}`, source: 1, ...more });
  reply = () => JSON.stringify({
    steps: [step(1), step(2, { source: 7 }), step(3, { text: 'Hungry?' }), step(4), step(5), step(6)],
    arrows: [{ from: 1, to: 2 }, { from: 2, to: 3 }, { from: 3, to: 4, label: 'Yes' }, { from: 3, to: 5, label: 'No' }, { from: 5, to: 1 }, { from: 5, to: 99 }, { from: 4, to: 4 }],
  });
  const { extra: { diagram }, answer, history } = await run(id, '/diagram');
  assert.deepEqual(diagram.steps.map((s) => s.text), ['Step 1', 'Hungry?', 'Step 4', 'Step 5']);
  assert.deepEqual(diagram.arrows, [
    { from: 1, to: 2, label: 'Yes' }, { from: 1, to: 3, label: 'No' }, { from: 3, to: 0, label: '' }, { from: 0, to: 1, label: '' },
  ]);
  assert.match(answer, /2\. Hungry\? \(then Yes: 3, No: 4\) \[S1\]/);
  assert.deepEqual(history[1].diagram, diagram);

  reply = () => JSON.stringify({ steps: [step(1)], arrows: [] });
  assert.match((await run(id, '/diagram')).error, /Ask once more/);
});

test('a diagram with too many steps is asked for again, but never cut off', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats' });
  const chain = (n) => JSON.stringify({
    steps: Array.from({ length: n }, (_, i) => ({ id: i, text: `Step ${i}`, source: 1 })),
    arrows: Array.from({ length: n - 1 }, (_, i) => ({ from: i, to: i + 1 })),
  });
  reply = (text) => chain(/At most 8/.test(text) ? 7 : 13);
  assert.equal((await run(id, '/diagram')).extra.diagram.steps.length, 7);
  reply = () => chain(13);
  assert.equal((await run(id, '/diagram')).extra.diagram.steps.length, 13);
});

test('when the AI talks instead, that is the answer', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats' });
  reply = () => 'Your sources are about cats. Try /diagram how cats land.';
  for (const command of ['/quiz ablout apple', '/diagram on apple', '/summarize apple']) {
    sent = [];
    const { answer, error, extra, history } = await run(id, command);
    assert.equal(answer, 'Your sources are about cats. Try /diagram how cats land.');
    assert.equal(error, undefined);
    assert.equal(extra, undefined);
    assert.equal(sent.length, 1);
    assert.equal(history.length, 2);
  }
});

test('the card of a quiz chat shows its questions, not the answers', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats' });
  reply = () => JSON.stringify({ questions: [question(1), question(2)] });
  await run(id, '/quiz');
  const { chats: [{ preview }] } = await (await realFetch(`${base}/${id}/chat/chats`)).json();
  assert.equal(preview, 'Question 1? Question 2?');
});

test('"with fewer steps" changes the last diagram, with what it was made from', async () => {
  const id = await newSession({ 'cats.txt': `${long('cats')}${long('dogs')}The secret landing trick.` });
  const chatId = crypto.randomUUID();
  let from;
  reply = (text) => {
    from = Number(/\[S(\d+)\](?:(?!\[S\d)[^])*secret landing trick/.exec(text)?.[1]);
    const texts = /Cat falls/.test(text) ? ['Cat falls', 'Cat lands'] : ['Cat falls', 'Cat looks', 'Cat turns', 'Cat stretches', 'Cat lands'];
    return JSON.stringify({ steps: texts.map((step, i) => ({ id: i, text: step, source: from })), arrows: texts.slice(1).map((_, i) => ({ from: i, to: i + 1 })) });
  };
  await run(id, '/diagram', { chatId });
  assert.ok(from > 8, 'the search alone would not find it');

  sent = [];
  const { extra } = await run(id, '/diagram with fewer steps', { chatId });
  assert.match(sent[0], /1\. Cat falls\n2\. Cat looks\n3\. Cat turns/);
  assert.match(sent[0], /secret landing trick/);
  assert.equal(extra.diagram.steps.length, 2);

  sent = [];
  await run(id, '/diagram with fewer steps');
  assert.doesNotMatch(sent[0], /Cat falls/, 'a diagram of another chat');
});

test('"with fewer steps" really gives fewer, or says that it cannot', async () => {
  const id = await newSession({ 'cats.txt': 'all about cats' });
  const chain = (n, word) => JSON.stringify({
    steps: Array.from({ length: n }, (_, i) => ({ id: i, text: `${word} ${i}`, source: 1 })),
    arrows: Array.from({ length: n - 1 }, (_, i) => ({ from: i, to: i + 1 })),
  });
  const start = async () => {
    const chatId = crypto.randomUUID();
    reply = () => chain(8, 'Land');
    await run(id, '/diagram how cats land', { chatId });
    reply = () => chain(5, 'Purr');
    await run(id, '/diagram how cats purr', { chatId });
    sent = [];
    return chatId;
  };

  // The same diagram again is not simpler, so it is asked once more
  let chatId = await start();
  reply = () => chain(sent.length === 1 ? 8 : 6, 'Land');
  const shorter = await run(id, '/diagram how cats land with fewer steps', { chatId });
  assert.equal(shorter.extra.diagram.steps.length, 6);
  assert.match(sent[0], /1\. Land 0/);
  assert.doesNotMatch(sent[0], /Purr 0/, 'the button belongs to the first diagram');

  chatId = await start();
  reply = () => chain(8, 'Land');
  const same = await run(id, '/diagram how cats land with fewer steps', { chatId });
  assert.equal(sent.length, 2);
  assert.equal(same.extra, undefined);
  assert.match(same.answer, /already as simple/);
  assert.equal(same.error, undefined);

  // Typed, it is about the last one, and four steps are the end
  chatId = await start();
  reply = () => chain(4, 'Purr');
  assert.equal((await run(id, '/diagram make it simpler', { chatId })).extra.diagram.steps.length, 4);
  assert.match(sent[0], /1\. Purr 0/);
  sent = [];
  assert.match((await run(id, '/diagram simpler', { chatId })).answer, /already as simple/);
  assert.equal(sent.length, 0);
  reply = () => chain(8, 'Land');

  // Asking the same again, or something new, may give any number of steps
  assert.equal((await run(id, '/diagram how cats land', { chatId })).extra.diagram.steps.length, 8);
  assert.equal((await run(id, '/diagram how cats eat with fewer steps', { chatId })).extra.diagram.steps.length, 8);
});

test('without sources a command says what to do', async () => {
  const { error, history } = await run(await newSession(), '/summarize');
  assert.match(error, /Add a video or file/);
  assert.deepEqual(history, []);
});
