// ---- 5. criteria and sign-off ------------------------------------------------------------------------------------
import { api } from '../api.js';
import { actionButton, h, msg, toast } from '../dom.js';
import { go } from '../nav.js';
import { state } from '../state.js';
import { notInStory } from './run.js';
import { answerQuestions, answeredQuestions } from '../answers.js';

export async function tabCriteria(body, ctx) {
  const { run } = ctx;
  let acc;
  try { acc = await api.readAcceptance(run.slug); } catch (e) {
    if (e.code === 'NO_FILE') {
      body.append(h('div.card.empty', { id: 'criteria-empty' }, h('h2', 'No criteria yet'),
        h('p', 'The requirements role writes them into acceptance.md. Start it on the Roles tab; this page fills in when it finishes.'),
        h('button.btn.primary', { type: 'button', onclick: () => go({ name: 'run', slug: run.slug, tab: 'board' }) }, 'Open Roles')));
    } else body.append(msg('bad', 'The criteria could not be read', e.message));
    return;
  }
  const settings = state.settings || await api.loadSettings();
  const signed = acc.signedOff;
  body.append(signed
    ? msg('good', `Signed off by ${signed.name} on ${signed.date}`, 'The criteria are fixed. The developer and the tester work from exactly this text.')
    : msg('info', 'Not signed off yet', 'Read every criterion. Nothing gets built until someone signs off, and after that the criteria can\'t change.'));

  // Each open question with a box for its answer; saving moves it under "Answered questions" (answers.js).
  const answers = new Map();
  let answersTyped = false;
  const answerStatus = h('div');
  /** The edited text with the typed answers in it; refuses if a question someone answered is gone from the text. */
  const withAnswers = () => {
    const out = answerQuestions(editor.value, answers);
    const saved = new Set(answeredQuestions(out).map((x) => x.question));
    const lost = [...answers].filter(([q, a]) => a.trim() && !saved.has(q)).map(([q]) => q);
    if (lost.length) throw new Error(`The answer to "${lost[0]}" has nowhere to go: that question is no longer under "Open questions" in the text. Put it back, or clear the answer.`);
    return out;
  };
  const saveAnswers = actionButton('Save the answers', 'Saving…', 'primary', async () => {
    answerStatus.replaceChildren();
    try {
      // One write path: the text as edited below, with the answers written into it.
      await api.saveAcceptance(run.slug, withAnswers());
      toast('Answers saved into acceptance.md.');
      await go({ name: 'run', slug: run.slug, tab: 'criteria' });
    } catch (e) { answerStatus.replaceChildren(msg('bad', 'Not saved', e.message)); }
  }, { disabled: true, id: 'save-answers' });
  const answersWhy = h('span.muted.small');
  if (acc.openQuestions.length) {
    const items = acc.openQuestions.map((q, i) => {
      if (signed) return h('li', q);
      const box = h('textarea', { rows: 2, id: `answer-${i + 1}`, 'aria-label': `Your answer to: ${q}`, placeholder: 'Your answer' });
      box.addEventListener('input', () => {
        answers.set(q, box.value);
        answersTyped = [...answers.values()].some((v) => v.trim());
        updateSign();
      });
      return h('li.question', h('label', { for: `answer-${i + 1}` }, q), box);
    });
    body.append(h('div.msg.note', { id: 'open-questions' }, h('h3', `${acc.openQuestions.length} open ${acc.openQuestions.length === 1 ? 'question' : 'questions'}`),
      h('p', signed ? 'These were still open at sign-off.' : 'Answer these before you sign off. Each answer is saved into acceptance.md under "Answered questions", where the developer and the testers read it. If an answer changes a criterion, change the criterion too, in the text below.'),
      h('ol.questions', items),
      signed ? null : h('div.btn-row', saveAnswers, answersWhy), answerStatus));
  }

  const answered = answeredQuestions(acc.text);
  if (answered.length) {
    body.append(h('div.card.answered', { id: 'answered-questions' }, h('h3', `${answered.length} answered ${answered.length === 1 ? 'question' : 'questions'}`),
      h('dl.kv', answered.map((x) => [h('dt', x.question), h('dd', x.answer || '—')]))));
  }

  const left = notInStory(acc.text);
  if (left?.length) {
    body.append(h('div.msg.bad.not-in-story', { id: 'not-in-story' },
      h('h3', `Not in this story: ${left.length} ${left.length === 1 ? 'thing' : 'things'} won't be built`),
      h('p', signed ? 'These were left out at sign-off.' : 'The requirements role can\'t build these from the scope. Read them before you sign off: signing off agrees they are left out.'),
      h('ul.left-out', left.map((t) => h('li', t)))));
  } else if (left) {
    body.append(msg('good', 'Nothing left out', 'The "Not in this story" list in acceptance.md is empty: everything in scope is in the criteria.'));
  }

  if (!acc.criteria.length) {
    body.append(h('div.card.empty', h('h2', 'No criteria in the file'), h('p', 'acceptance.md has no "### AC1 …" sections yet, so there is nothing to sign off. Add them in the text below.')));
  }
  const show = (v) => v && !/^(none|n\/a|-)$/i.test(v.trim());
  for (const [i, c] of acc.criteria.entries()) {
    const extra = [['Definition', c.definition], ['Fact', c.fact], ['Requirement', c.requirement], ['Reach', c.reach]].filter(([, v]) => show(v));
    body.append(h(`div.criterion.c${(i % 3) + 1}`, { 'data-ac': c.id },
      h('div.criterion-head', h('span.ac-id', c.id), h('span.criterion-title', c.title)),
      h('dl.gwt', h('dt.given', 'Given'), h('dd', c.given || '—'), h('dt.when', 'When'), h('dd', c.when || '—'), h('dt.then', 'Then'), h('dd', c.then || '—')),
      extra.length ? h('dl.extra', extra.map(([k, v]) => [h('dt', k), h('dd', v)])) : null));
  }

  // The raw text, editable until sign-off.
  const editor = h('textarea.code', { rows: 22, spellcheck: 'false', value: acc.text, readonly: signed ? true : null, id: 'acceptance-text' });
  let dirty = false;
  const editStatus = h('div');
  const saveBtn = actionButton('Save changes', 'Saving…', 'primary', async () => {
    editStatus.replaceChildren();
    try {
      await api.saveAcceptance(run.slug, withAnswers());
      await go({ name: 'run', slug: run.slug, tab: 'criteria' });
    } catch (e) { editStatus.replaceChildren(msg('bad', 'Not saved', e.message)); }
  }, { disabled: true });
  editor.addEventListener('input', () => { dirty = editor.value !== acc.text; updateSign(); });
  body.append(h('div.card', h('details.edit', h('summary', signed ? 'Read the text of acceptance.md' : 'Edit the text of acceptance.md'),
    h('p.muted.small', signed ? 'Signed off, so it can no longer change. To change the criteria, start a new story.' : 'Each criterion is a "### AC1 Title" heading with "- Given:", "- When:" and "- Then:" lines. Leave the "Signed off:" line as it is: the button below fills it in.'),
    editor, signed ? null : h('div.btn-row', saveBtn), editStatus)));

  // The sign-off bar.
  const name = h('input', { type: 'text', value: settings.signer || '', placeholder: 'Your name', id: 'sign-name', 'aria-label': 'Your name' });
  const why = h('span.muted.small');
  const result = h('div');
  const confirmRow = h('div.row.confirm', { hidden: true });
  const signBtn = h('button.btn.gold', { type: 'button', id: 'sign-off' }, 'Sign off');
  function updateSign() {
    const reason = signed ? `Already signed off by ${signed.name}.`
      : !acc.criteria.length ? 'There are no criteria to sign off.'
        : answersTyped ? 'Save your answers first.'
          : dirty ? 'Save your changes to the text first.'
            : !name.value.trim() ? 'Type your name to sign off.' : '';
    // Either button saves both: the edited text with the typed answers written in.
    saveBtn.disabled = !dirty && !answersTyped;
    saveAnswers.disabled = !answersTyped && !dirty;
    answersWhy.textContent = answersTyped && dirty ? 'Saving keeps your changes to the text as well.' : '';
    signBtn.disabled = Boolean(reason);
    why.textContent = reason || `${acc.criteria.length} ${acc.criteria.length === 1 ? 'criterion' : 'criteria'}${acc.openQuestions.length ? `, ${acc.openQuestions.length} open ${acc.openQuestions.length === 1 ? 'question' : 'questions'}` : ''}${left?.length ? `, ${left.length} not in this story` : ''}.`;
    if (reason) confirmRow.hidden = true;
  }
  name.addEventListener('input', updateSign);
  signBtn.addEventListener('click', () => {
    confirmRow.replaceChildren(
      h('span', `Sign off as ${name.value.trim()}? The criteria are then fixed${left?.length ? `, the ${left.length} ${left.length === 1 ? 'item' : 'items'} under "Not in this story" stay out` : ''}, and the developer's and the tester's branches are created.`),
      actionButton('Yes, sign off', 'Signing off…', 'primary', async () => {
        try {
          await api.signOff(run.slug, { name: name.value.trim() });
          toast('Signed off. The developer and the tester can start.');
          if (!settings.signer) await api.saveSettings({ signer: name.value.trim() }).then((s) => { state.settings = s; }).catch(() => {});
          await go({ name: 'run', slug: run.slug, tab: 'criteria' });
        } catch (e) { confirmRow.hidden = true; result.replaceChildren(msg('bad', 'Not signed off', e.message)); }
      }),
      h('button.btn', { type: 'button', onclick: () => { confirmRow.hidden = true; } }, 'Cancel'));
    confirmRow.hidden = false;
  });
  updateSign();
  if (!signed) body.append(h('div.signbar', h('div.row', name, signBtn, why), h('div', confirmRow), result));
  else body.append(h('div.btn-row', h('button.btn.primary', { type: 'button', onclick: () => go({ name: 'run', slug: run.slug, tab: 'board' }) }, 'Go to Roles')));
}
