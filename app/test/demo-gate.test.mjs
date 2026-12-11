// The demo's furthest story can pass the proof check: its files have the shapes the check reads, so the demo shows
// the steps after it (posting the review, done) and not only a failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDemo } from '../src/demo.mjs';

test('the demo story passes the proof check once its reviewer has run', { timeout: 120_000 }, async () => {
  const d = await createDemo({ delay: 0 });
  try {
    const h = d.harness;
    const slug = (await h.listRuns()).find((r) => r.title === 'Laptop refresh approvals').slug;
    const run = await h.readRun(slug);
    if (typeof h.runGate !== 'function') return; // a harness without steps 4 to 8
    assert.ok(run.pr, 'the seeded story has a recorded pull request');
    const r = await h.startRole(slug, 'reviewer', { onLog: () => {} });
    await r.done;
    const gate = await h.runGate(slug);
    assert.deepEqual(gate.problems, []);
    assert.equal(gate.passed, true);
  } finally { d.dispose(); }
});
