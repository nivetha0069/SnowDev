// Auto-advance's choice of the next step (renderer/steps.js, nextAuto): where it goes on and where it stops for a person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_AUTO_DEV_INSTALLS, nextAuto } from '../renderer/steps.js';
import { qaResults } from '../renderer/verdicts.js';
import { autoNotice, roleNotice } from '../src/notices.mjs';

const at = (m) => `2026-12-11T10:${String(m).padStart(2, '0')}:00.000Z`;
const ok = (m, extra = {}) => ({ code: 0, problems: [], limited: false, finished: at(m), ...extra });
const PASS = { passed: 3, failed: 0, other: 0 };

test('before the build it waits; the developer\'s builds are installed and tested until nothing changes', () => {
  assert.ok(nextAuto({ roles: {} }).wait);
  const built = { roles: { developer: ok(1, { needsInstall: true }), 'tester-1': ok(2) } };
  assert.deepEqual(nextAuto(built), { do: 'install', tree: 'dev' });
  const installed = { ...built, installs: [{ tree: 'dev', at: at(3), commit: 'a' }] };
  assert.deepEqual(nextAuto(installed), { do: 'start', lane: 'developer:test' });
  // The test round changed the app again: install again.
  const again = { ...installed, roles: { ...installed.roles, 'developer:test': ok(4, { needsInstall: true }) } };
  assert.deepEqual(nextAuto(again), { do: 'install', tree: 'dev' });
  // ...but not for ever.
  const many = { ...again, installs: Array.from({ length: MAX_AUTO_DEV_INSTALLS }, (_, i) => ({ tree: 'dev', at: at(3), commit: String(i) })) };
  assert.equal(nextAuto(many).stop, 'loop');
  // Settled: tester 1 not run yet means waiting; then the merge.
  const settled = { roles: { developer: ok(1, { needsInstall: true }), 'developer:test': ok(4) }, installs: [{ tree: 'dev', at: at(3) }] };
  assert.ok(nextAuto(settled).wait);
  assert.deepEqual(nextAuto({ ...settled, roles: { ...settled.roles, 'tester-1': ok(5) } }), { do: 'merge' });
});

test('a result that isn\'t clean stops it: out of tokens, uncommitted changes, an exit code', () => {
  assert.equal(nextAuto({ roles: { developer: ok(1, { limited: true }) } }).stop, 'result');
  assert.equal(nextAuto({ roles: { developer: ok(1), 'tester-1': ok(2, { problems: ['x'] }) } }).stop, 'result');
  const merged = { roles: { developer: ok(1), 'tester-1': ok(2), 'tester-2': ok(6, { code: 1 }) }, merges: [{ at: at(3) }], installs: [{ tree: 'pr', at: at(4) }] };
  assert.equal(nextAuto(merged).stop, 'result', 'a failed tester-2 is not run again');
});

test('after tester 2: fix rounds for failures within their limit, the pull request only when every test passed', () => {
  const base = { roles: { developer: ok(1), 'tester-1': ok(2), 'tester-2': ok(6) }, merges: [{ at: at(3) }], installs: [{ tree: 'pr', at: at(4) }] };
  assert.equal(nextAuto(base, { qa: null }).stop, 'qa');
  assert.equal(nextAuto(base, { qa: { passed: 2, failed: 0, other: 1 } }).stop, 'qa');
  assert.equal(nextAuto(base, { qa: { passed: 0, failed: 0, other: 0 } }).stop, 'qa');
  assert.deepEqual(nextAuto(base, { qa: PASS }), { do: 'open-pr' });
  const failing = { passed: 2, failed: 1, other: 0 };
  assert.deepEqual(nextAuto(base, { qa: failing }), { do: 'start', lane: 'developer:fix' });
  const devFixed = { ...base, roles: { ...base.roles, 'developer:fix1': ok(7) }, fixRounds: { developer: 1 } };
  assert.deepEqual(nextAuto(devFixed, { qa: failing }), { do: 'start', lane: 'tester-1:fix' });
  const bothFixed = { ...devFixed, roles: { ...devFixed.roles, 'tester-1:fix1': ok(8) }, fixRounds: { developer: 1, 'tester-1': 1 } };
  assert.deepEqual(nextAuto(bothFixed, { qa: failing }), { do: 'merge' }, 'then merge again');
  // Out of rounds: a person allows another or takes over.
  const spent = { ...base, fixRounds: { developer: 2 } };
  assert.equal(nextAuto(spent, { qa: failing }).stop, 'rounds');
  assert.deepEqual(nextAuto({ ...spent, extraRounds: [{ role: 'developer' }] }, { qa: failing }), { do: 'start', lane: 'developer:fix' });
});

test('a qa.md in the tester\'s own shape (plain AC lines, disabled tests, a FAIL verdict) starts the fix rounds', () => {
  const base = { roles: { developer: ok(1), 'tester-1': ok(2), 'tester-2': ok(6) }, merges: [{ at: at(3) }], installs: [{ tree: 'pr', at: at(4) }] };
  const qa = qaResults('# QA\n\n**Verdict: FAIL.** The merge was installed.\n\n## ATF\n\n- Developer suite passed 5 of 5.\n\n'
    + 'AC1: failed at step 4 (Unable to find element).\nAC2: passed\nAC5: disabled (breach unverified).\n\n## Findings\n');
  assert.deepEqual(nextAuto(base, { qa }), { do: 'start', lane: 'developer:fix' });
  // Only the verdict says it fails: still the fix rounds, never the pull request.
  const verdictOnly = { passed: 0, failed: 0, other: 0, verdict: 'fail' };
  assert.deepEqual(nextAuto(base, { qa: verdictOnly }), { do: 'start', lane: 'developer:fix' });
  assert.match(nextAuto({ ...base, fixRounds: { developer: 2 } }, { qa: verdictOnly }).text, /found that the build fails/);
  // Disabled tests alone aren't failures to fix: a person decides, told which.
  const disabled = nextAuto(base, { qa: { passed: 2, failed: 0, other: 1, verdict: null } });
  assert.equal(disabled.stop, 'qa');
  assert.match(disabled.text, /disabled 1 acceptance test .*fixes\.md/);
  assert.equal(nextAuto(base, { qa: { passed: 3, failed: 0, other: 0, verdict: 'fail' } }).do, 'start');
});

test('after the pull request: reviewer, the verifier when chosen, the gate; a failed gate and posting stop it', () => {
  const pr = { roles: { developer: ok(1), 'tester-1': ok(2), 'tester-2': ok(6) }, merges: [{ at: at(3) }], installs: [{ tree: 'pr', at: at(4) }], pr: { at: at(7), url: 'u' } };
  assert.deepEqual(nextAuto(pr, { qa: PASS }), { do: 'start', lane: 'reviewer' });
  const reviewed = { ...pr, roles: { ...pr.roles, reviewer: ok(8) } };
  assert.deepEqual(nextAuto(reviewed, { qa: PASS }), { do: 'gate' });
  assert.deepEqual(nextAuto(reviewed, { qa: PASS, verifier: true }), { do: 'start', lane: 'verifier' });
  assert.equal(nextAuto({ ...reviewed, roles: { ...reviewed.roles, reviewer: ok(8, { code: 2 }) } }, { qa: PASS }).stop, 'result');
  assert.equal(nextAuto({ ...reviewed, gate: { at: at(9), passed: false } }, { qa: PASS }).stop, 'gate');
  assert.equal(nextAuto({ ...reviewed, gate: { at: at(9), passed: true } }, { qa: PASS }).stop, 'post-review');
  assert.ok(nextAuto({ ...reviewed, gate: { at: at(9), passed: true }, pr: { ...reviewed.pr, reviewPosted: at(10) } }, { qa: PASS }).done);
});

test('notices: a lane auto-advance goes on from says nothing; a stop says it needs you', () => {
  assert.equal(roleNotice('s', 'developer', { status: 'finished', autoOn: true, result: { needsInstall: true } }), null);
  assert.match(roleNotice('s', 'developer', { status: 'finished', result: { needsInstall: true } }).title, /needs you/);
  assert.equal(roleNotice('s', 'install', { status: 'failed', autoOn: true, error: { code: 'INSTALL_FAILED' } }).bad, true);
  assert.match(autoNotice({ slug: 's', kind: 'stopped', code: 'gate', text: 'x', notify: true }).title, /needs you/);
  assert.equal(autoNotice({ slug: 's', kind: 'running', text: 'x' }), null);
});

// The driver (src/auto.mjs) over a fake harness: what it starts, and when it starts nothing.
import { createAutoAdvance } from '../src/auto.mjs';

function fakeDriver(run) {
  const started = [];
  const sent = [];
  let gate = null; // a promise readRun waits for, to hold a step mid-decision
  const harness = {
    readRun: async () => { if (gate) await gate; return structuredClone(run); },
    readRunFile: async () => '',
    setAutoAdvance: async (slug, o) => { run.autoAdvance = o.on ? { on: true, by: o.name } : { ...run.autoAdvance, on: false, stopped: o.stopped || null }; return run.autoAdvance; },
    noteAutoStep: async () => {},
    runGate: async () => ({}),
  };
  let running = false;
  const driver = createAutoAdvance({
    harness, features: {}, busy: () => running, send: (p) => sent.push(p),
    startLane: async (slug, lane, opts) => { started.push([lane, opts]); return { ok: true }; },
  });
  return { driver, started, sent, run, hold: (p) => { gate = p; }, setRunning: (v) => { running = v; } };
}
const tick = () => new Promise((r) => setTimeout(r, 10));

test('the driver: a stop turns it off, and a lane that ends afterwards starts nothing', async () => {
  const f = fakeDriver({ slug: 's', roles: { developer: ok(1, { limited: true }) }, autoAdvance: { on: true, by: 'Sam' } });
  await f.driver.step('s');
  assert.equal(f.started.length, 0);
  assert.equal(f.run.autoAdvance.on, false, 'stopped: off in run.json');
  assert.equal(f.run.autoAdvance.stopped.code, 'result');
  // The person starts the developer again by hand; when it finishes cleanly, auto-advance stays off.
  f.run.roles.developer = ok(2, { needsInstall: true });
  await f.driver.ended({ slug: 's', role: 'developer', status: 'finished' });
  await tick();
  assert.equal(f.started.length, 0);
});

test('the driver: a lane that ends while a step is being decided is looked at afterwards, not dropped', async () => {
  const f = fakeDriver({ slug: 's', roles: { developer: ok(1, { needsInstall: true }) }, autoAdvance: { on: true, by: 'Sam', alias: 'a', host: 'h' } });
  let release;
  f.hold(new Promise((r) => { release = r; }));
  const first = f.driver.step('s'); // reading the run: held
  await tick();
  f.driver.ended({ slug: 's', role: 'tester-1', status: 'finished' }); // ends meanwhile
  f.hold(null);
  release();
  await first;
  assert.deepEqual(f.started.map(([l, o]) => [l, o.tree, o.automatic, o.expect]), [['install', 'dev', 'Sam', { alias: 'a', host: 'h' }]]);
  // The second look happens: here the fake recorded no install, so it would install again with nothing new, and stops.
  await tick();
  assert.equal(f.started.length, 1);
  assert.equal(f.run.autoAdvance.stopped?.code, 'repeat', 'the lane that ended mid-decision was looked at');
});

test('the driver: turning off works with no name, and says a running lane finishes first', async () => {
  const f = fakeDriver({ slug: 's', roles: {}, autoAdvance: { on: true, by: 'Sam' } });
  f.setRunning(true);
  await f.driver.set('s', { on: false, name: null });
  assert.equal(f.run.autoAdvance.on, false);
  assert.match(f.sent.at(-1).text, /finishes first/);
});
