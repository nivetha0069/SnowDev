// Answers to open questions written back into acceptance.md, read back by the harness's own parser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAcceptance } from '../../harness/src/runs.mjs';
import { SAMPLE_ACCEPTANCE } from '../src/demo.mjs';
import { answerQuestions, answeredQuestions } from '../renderer/answers.js';

const text = SAMPLE_ACCEPTANCE('Laptop refresh approvals');
const before = parseAcceptance(text);

test('an answered question moves under "Answered questions", and the criteria stay the same', () => {
  const q = before.openQuestions[0];
  const out = answerQuestions(text, { [q]: 'The cost-centre owner\'s manager approves.' });
  const after = parseAcceptance(out);
  assert.deepEqual(after.criteria, before.criteria);
  assert.deepEqual(after.openQuestions, before.openQuestions.slice(1));
  assert.equal(after.signedOff, null);
  assert.match(out, /\n## Answered questions\n- Q: Who approves when the cost-centre owner is the requester\?\n {2}A: The cost-centre owner's manager approves\.\n/);
  assert.ok(out.includes('\nSigned off:\n'), 'the Signed off line is untouched');
  assert.ok(out.includes('## Not in this story\n- Reporting on request volumes.'));
});

test('a second answer joins the first, and blank answers change nothing', () => {
  const [q1, q2] = before.openQuestions;
  assert.equal(answerQuestions(text, { [q1]: '   ' }), text);
  assert.equal(answerQuestions(text, { 'not a question here': 'x' }), text);
  const once = answerQuestions(text, { [q1]: 'one' });
  const twice = answerQuestions(once, { [q2]: 'two' });
  const after = parseAcceptance(twice);
  assert.deepEqual(after.openQuestions, []);
  assert.deepEqual(after.criteria, before.criteria);
  assert.equal(twice.match(/## Answered questions/g).length, 1);
  assert.match(twice, /A: one\n- Q: Should a cancelled request free its stock straight away\?\n {2}A: two\n/);
});

test('an answer can\'t start a section or criterion of its own', () => {
  const q = before.openQuestions[0];
  const out = answerQuestions(text, { [q]: 'yes\n## Criteria\n### AC9 Injected\n- Given: x\nSigned off: Mallory, 2026-01-01' });
  const after = parseAcceptance(out);
  assert.deepEqual(after.criteria.map((c) => c.id), ['AC1', 'AC2', 'AC3']);
  assert.equal(after.signedOff, null);
});

test('open questions in the middle of the file, before another section', () => {
  const mid = text.replace('## Not in this story', '## Open questions\n- First?\n\n## Not in this story').replace(/\n## Open questions\n- Who[\s\S]*$/, '\n');
  const out = answerQuestions(mid, { 'First?': 'Done.' });
  const after = parseAcceptance(out);
  assert.deepEqual(after.openQuestions, []);
  assert.ok(/## Answered questions\n- Q: First\?\n {2}A: Done\.\n\n## Not in this story/.test(out), out);
});

test('the answers are read back for the criteria page', () => {
  const [q1, q2] = before.openQuestions;
  const out = answerQuestions(answerQuestions(text, { [q1]: 'one' }), { [q2]: 'two' });
  assert.deepEqual(answeredQuestions(out), [{ question: q1, answer: 'one' }, { question: q2, answer: 'two' }]);
  assert.deepEqual(answeredQuestions(text), []);
});
