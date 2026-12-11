// Steps 4 to 8: the merge as a lane, one writer per worktree, the guarded review post, the next-step logic, and what
// a notification says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBackend } from '../src/backend.mjs';
import { roleNotice } from '../src/notices.mjs';
import { afterBuild, fixRoundsOf, pastOf } from '../renderer/steps.js';

const settle = (ms = 20) => new Promise((res) => setTimeout(res, ms));

/** A fake harness whose roles and merge finish only when the test says so. */
function fakeHarness({ pr = { url: 'https://github.com/o/r/pull/1' } } = {}) {
  const gates = [];
  const later = () => { let open; const p = new Promise((r) => { open = r; }); gates.push(open); return p; };
  const h = {
    posted: [],
    recordInstall: async () => ({}),
    roleAgents: async () => ({ agents: ['claude', 'codex'], roles: {} }),
    allowRound: async () => ({}),
    recordPr: async () => ({}),
    runGate: async () => ({ passed: true, problems: [] }),
    readRun: async () => ({ pr }),
    postReview: async (slug) => { h.posted.push(slug); return { url: pr.url }; },
    mergeRun: async (_slug, { onLog }) => { onLog('> merging story/s1-dev'); await later(); return { commit: 'abc', built: true }; },
    startRole: async () => ({ done: later().then(() => ({ code: 0, problems: [] })), stop: async () => {} }),
    finishAll: () => { while (gates.length) gates.shift()(); },
  };
  return h;
}

test('the merge runs as a lane with a streamed log, and can\'t be stopped half-way', async () => {
  const harness = fakeHarness();
  const b = await createBackend({ harness });
  assert.equal(b.features.steps, true);
  const r = await b.startRole('s1', 'merge');
  assert.ok(r.ok, r.message);
  await settle();
  assert.equal(b.roleSessions('s1').merge.lines[0].raw, '> merging story/s1-dev');
  assert.equal((await b.stopRole('s1', 'merge')).code, 'CANT_STOP');
  harness.finishAll();
  await settle();
  const s = b.roleSessions('s1').merge;
  assert.equal(s.status, 'finished');
  assert.equal(s.result.merge.commit, 'abc');
  await b.close();
});

test('one writer per worktree: no merge while a fix round runs, no tester 2 beside tester 1', async () => {
  const harness = fakeHarness();
  const b = await createBackend({ harness });
  assert.ok((await b.startRole('s1', 'developer:fix')).ok);
  const merge = await b.startRole('s1', 'merge');
  assert.equal(merge.code, 'BUSY');
  assert.match(merge.message, /The developer's fix round is running/);
  assert.ok((await b.startRole('s1', 'tester-1')).ok, 'tester 1 has its own worktree');
  assert.equal((await b.startRole('s1', 'tester-2')).code, 'BUSY', 'tester 1 and 2 share a registration');
  assert.ok((await b.startRole('s2', 'merge')).ok, 'another story is not busy');
  harness.finishAll();
  await settle();
  assert.ok((await b.startRole('s1', 'merge')).ok, 'free again once the fix round ended');
  harness.finishAll();
  await settle();
  await b.close();
});

test('the review is posted only on the pull request the person confirmed', async () => {
  const harness = fakeHarness();
  const b = await createBackend({ harness });
  assert.equal((await b.postReview('s1', 'https://github.com/o/r/pull/2')).code, 'PR_CHANGED');
  assert.deepEqual(harness.posted, []);
  assert.ok((await b.postReview('s1', 'https://github.com/o/r/pull/1')).ok);
  assert.deepEqual(harness.posted, ['s1']);
  assert.equal((await b.call('postReview', ['s1'])).code, 'BAD_CALL', 'not callable without the check');
  await b.close();
});

test('no fix rounds or merge on a harness without them', async () => {
  const b = await createBackend({ harness: { startRole: async () => ({ done: Promise.resolve({ code: 0 }), stop: async () => {} }) } });
  assert.equal((await b.startRole('s1', 'merge')).code, 'NOT_IN_HARNESS');
  assert.equal((await b.startRole('s1', 'developer:fix')).code, 'NOT_IN_HARNESS');
  await b.close();
});

const at = (m) => `2026-12-11T10:${String(m).padStart(2, '0')}:00.000Z`;
const done = (m) => ({ code: 0, finished: at(m), problems: [] });

test('the next step follows the times: merge, install, tester 2, pull request, reviewer, gate', () => {
  const run = { roles: { developer: done(1), 'tester-1': done(2) }, merges: [], installs: [] };
  assert.equal(afterBuild({ roles: { developer: done(1) } }).step, 'building');
  assert.equal(afterBuild(run).step, 'merge');
  run.merges = [{ commit: 'm1', at: at(3) }];
  assert.equal(afterBuild(run).step, 'install-pr');
  run.installs = [{ tree: 'dev', at: at(4) }];
  assert.equal(afterBuild(run).step, 'install-pr', 'a dev install is not the merged build');
  run.installs.push({ tree: 'pr', at: at(4) });
  assert.equal(afterBuild(run).step, 'tester-2');
  run.roles['tester-2'] = done(5);
  assert.equal(afterBuild(run).step, 'record-pr');
  run.pr = { url: 'u', at: at(6) };
  assert.equal(afterBuild(run).step, 'reviewer');
  run.roles.reviewer = done(7);
  assert.equal(afterBuild(run).step, 'gate');
  run.gate = { passed: false, at: at(8) };
  assert.equal(afterBuild(run).step, 'gated');
  // A fix round after the gate: merge again, and everything after the merge again.
  run.roles['developer:fix1'] = done(9);
  assert.equal(afterBuild(run).step, 'merge-again');
  run.merges.push({ commit: 'm2', at: at(10) });
  assert.equal(afterBuild(run).step, 'install-pr');
  run.installs.push({ tree: 'pr', at: at(11) });
  run.roles['tester-2'] = done(12);
  assert.equal(afterBuild(run).step, 'record-pr-again');
  run.pr = { url: 'u', at: at(13) };
  run.roles.reviewer = done(14);
  run.gate = { passed: true, at: at(15) };
  assert.equal(afterBuild(run).step, 'post-review');
  assert.equal(afterBuild(run, { postReview: false }).step, 'done');
  run.pr.reviewPosted = at(16);
  assert.equal(afterBuild(run).step, 'done');
});

test('a result that ran out of tokens or left changes unsaved doesn\'t count', () => {
  const run = { roles: { developer: { ...done(1), limited: true }, 'tester-1': done(2) } };
  assert.equal(afterBuild(run).step, 'building');
  run.roles.developer = { ...done(1), problems: ['outside its paths'] };
  assert.equal(afterBuild(run).step, 'building');
});

test('fix-round lanes read their latest numbered round and the rounds left', () => {
  const run = { roles: { 'developer:fix1': done(1), 'developer:fix2': { ...done(2), code: 1 } }, fixRounds: { developer: 1 }, extraRounds: [{ role: 'developer' }] };
  assert.equal(pastOf(run, 'developer:fix').round, 2);
  assert.equal(pastOf(run, 'developer:fix').code, 1);
  assert.equal(pastOf(run, 'tester-1:fix'), null);
  assert.deepEqual(fixRoundsOf(run, 'developer'), { used: 1, limit: 3 });
});

test('notifications: what needs the person, and nothing for a stop they asked for', () => {
  assert.match(roleNotice('s1', 'developer', { status: 'finished', result: { needsInstall: true } }).body, /install the build/);
  assert.match(roleNotice('s1', 'merge', { status: 'finished', result: {} }).title, /merge is done/);
  assert.equal(roleNotice('s1', 'tester-1', { status: 'failed', error: { code: 'NOT_SIGNED_IN' } }).title, 'Tester 1 needs a sign-in');
  assert.equal(roleNotice('s1', 'reviewer', { status: 'limited', result: {} }).bad, true);
  assert.equal(roleNotice('s1', 'reviewer', { status: 'stopped' }), null);
});
