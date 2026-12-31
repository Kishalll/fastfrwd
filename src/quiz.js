/**
 * A quiz in the chat: one question at a time, then the result
 */

const drawn = (path) => `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}" /></svg>`;
const TICK = drawn('M4 14c2 1.5 3.5 3.5 4.5 6C11 13 15 7 21 3');
const CROSS = drawn('M5 5c5 4 9 8.5 14 14M19 4C14 9 9 14 5 20');

const make = (tag, className, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

function button(label, onClick, look = '') {
  const el = make('button', `btn ${look}`.trim(), label);
  el.type = 'button';
  el.addEventListener('click', onClick);
  return el;
}

function row(entry, margin, ...content) {
  const side = make('div', 'margin');
  side.append(...margin);
  const text = make('div', 'text');
  text.append(...content);
  entry.append(side, text);
  return text;
}

/**
 * @param {Array<{question: string, answers: string[], right: number, why: string}>} quiz
 * @param {{proofOf: Function, onExplain: Function, onMore: Function}} page proofOf returns the elements that lead to the minute of a question
 */
export function renderQuiz(entry, quiz, { proofOf, onExplain, onMore }) {
  function start(questions) {
    const picked = []; // the answer to each question so far
    const ask = () => (picked.length < questions.length ? showQuestion(questions, picked, ask) : showResult(questions, picked));
    ask();
  }

  function showQuestion(questions, picked, next) {
    const { question, answers, right, why } = questions[picked.length];
    entry.replaceChildren();
    const title = make('p', 'quiz-question', question);
    title.tabIndex = -1;
    const list = make('div', 'quiz-answers');
    const result = make('p', 'quiz-said');
    result.setAttribute('role', 'status');
    row(entry, [make('span', 'quiz-count', `${picked.length + 1} of ${questions.length}`)], title, list, result);

    list.append(...answers.map((answer, i) => {
      const el = make('button', 'quiz-answer', answer);
      el.type = 'button';
      el.addEventListener('click', () => {
        picked.push(i);
        [...list.children].forEach((other, j) => {
          other.disabled = true;
          if (j !== right && j !== i) return;
          other.classList.add(j === right ? 'is-right' : 'is-wrong');
          other.insertAdjacentHTML('beforeend', `<span class="quiz-mark">${j === right ? `Right answer${TICK}` : `Your answer${CROSS}`}</span>`);
        });
        result.textContent = i === right ? 'Right.' : 'Not quite.';
        row(entry, proofOf(questions[picked.length - 1]), make('p', '', why));
        const isLast = picked.length === questions.length;
        const buttons = make('div', 'answer-buttons');
        buttons.append(button(isLast ? 'See the result' : 'Next question', next, 'btn-primary'), button('Explain it differently', () => onExplain(question, answers[right])));
        row(entry, [], buttons);
        buttons.firstElementChild.focus({ preventScroll: true });
        buttons.scrollIntoView({ block: 'nearest' });
      });
      return el;
    }));
    if (picked.length > 0) {
      title.focus({ preventScroll: true });
      title.scrollIntoView({ block: 'nearest' });
    }
  }

  function showResult(questions, picked) {
    const missed = questions.filter(({ right }, i) => picked[i] !== right);
    entry.replaceChildren();
    const score = make('p', 'quiz-score', `${questions.length - missed.length} of ${questions.length}`);
    score.tabIndex = -1;
    row(entry, [], score, make('p', '', missed.length === 0 ? 'All right. You know this.' : 'Watch the minutes of the ones you missed, then try them again.'));
    questions.forEach((question, i) => {
      const isRight = picked[i] === question.right;
      const mark = make('span', 'quiz-tick');
      mark.innerHTML = `${isRight ? TICK : CROSS}<span class="hidden-text">${isRight ? 'Right' : 'Missed'}</span>`;
      const line = make('div', 'quiz-line');
      line.append(make('span', isRight ? '' : 'missed', question.question), proofOf(question)[0]);
      row(entry, [mark], line).classList.add('quiz-row');
    });
    const buttons = make('div', 'answer-buttons');
    if (missed.length > 0) buttons.append(button(missed.length === 1 ? 'Ask me the one I missed' : `Ask me the ${missed.length} I missed`, () => start(missed), 'btn-primary'));
    buttons.append(button('New questions', onMore));
    row(entry, [], buttons);
    score.focus({ preventScroll: true });
  }

  start(quiz);
}
