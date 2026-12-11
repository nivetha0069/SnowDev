// The install step and the developer's test round, against fake harnesses with and without them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBackend } from '../src/backend.mjs';

function fakeHarness({ installs }) {
  const started = [];
  const h = {
    started,
    startRole: async (slug, role, opts) => {
      started.push({ slug, role, opts: { ...opts, onLog: typeof opts.onLog } });
      opts.onLog('> started');
      return { done: Promise.resolve({ code: 0, problems: [], needsInstall: role === 'developer' && !opts.round }), stop: async () => {} };
    },
  };
  if (installs) h.recordInstall = async (slug, { name }) => ({ commit: 'abc12345def', by: name, at: '2026-12-07T10:00:00.000Z' });
  return h;
}

test('a harness without the install step: no recordInstall, and the test round is refused, not run as a new build', async () => {
  const harness = fakeHarness({ installs: false });
  const b = await createBackend({ harness });
  assert.equal(b.features.installs, false);
  // Scope documents follow the harness on disk (createRun's parameters), not the fake.
  assert.equal(typeof b.features.scope, 'boolean');
  // A harness without roleAgents has no verifier either.
  assert.equal(b.features.verifier, false);
  assert.equal((await b.startRole('s1', 'verifier')).code, 'NOT_IN_HARNESS');
  const r = await b.call('recordInstall', ['s1', { name: 'N' }]);
  assert.equal(r.code, 'NOT_IN_HARNESS');
  const t = await b.startRole('s1', 'developer:test');
  assert.equal(t.code, 'NOT_IN_HARNESS');
  assert.equal(harness.started.length, 0);
  assert.equal((await b.startRole('s1', 'nobody')).code, 'BAD_ROLE');
  await b.close();
});

test('a harness with the install step: recordInstall passes through, and the test round is the developer with round test', async () => {
  const harness = fakeHarness({ installs: true });
  const events = [];
  const b = await createBackend({ harness, send: (e, p) => events.push(p) });
  assert.equal(b.features.installs, true);
  const r = await b.call('recordInstall', ['s1', { name: 'Nivetha' }]);
  assert.deepEqual(r, { ok: true, value: { commit: 'abc12345def', by: 'Nivetha', at: '2026-12-07T10:00:00.000Z' } });

  const first = await b.startRole('s1', 'developer');
  assert.ok(first.ok);
  // The test round works in the developer's worktree, so it starts once the developer has finished.
  await new Promise((res) => setTimeout(res, 20));
  const test = await b.startRole('s1', 'developer:test');
  assert.ok(test.ok, test.message);
  assert.deepEqual(harness.started, [
    { slug: 's1', role: 'developer', opts: { onLog: 'function' } },
    { slug: 's1', role: 'developer', opts: { onLog: 'function', round: 'test' } },
  ]);
  await new Promise((res) => setTimeout(res, 20));
  const sessions = b.roleSessions('s1');
  assert.equal(sessions.developer.result.needsInstall, true);
  assert.equal(sessions['developer:test'].status, 'finished');
  assert.equal(sessions['developer:test'].lines[0].raw, '> started');
  assert.ok(events.some((p) => p.role === 'developer:test' && p.type === 'line'));
  await b.close();
});
