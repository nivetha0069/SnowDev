// The role split (roles/README.md): a Fluent story built by the developer, tested by the tester, gated by check-run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../src/server.mjs';
import { newSysId } from '../src/bundle.mjs';
import { makeFakeInstance, SCOPE_ID } from './fake-instance.mjs';
import { checkRun } from '../../../scripts/check-run.mjs';

test('capture_audit with no_update_set lists every change for an SDK install that has no kiwi/ update set', async () => {
  const fake = makeFakeInstance();
  fake.put('sys_script', { sys_id: newSysId(), name: 'Set due date', sys_scope: SCOPE_ID, sys_updated_on: '2026-12-08 10:05:00' });
  fake.put('sys_script', { sys_id: newSysId(), name: 'Old rule', sys_scope: SCOPE_ID, sys_updated_on: '2026-12-01 09:00:00' });
  const s = createServer({ contextFor: () => fake.ctx, mode: 'tester' });
  const call = async (args) => JSON.parse((await s.callTool('sn_update_set', { action: 'capture_audit', since: '2026-12-08 10:00:00', ...args })).content[0].text);

  assert.equal((await call({})).error, 'NO_UPDATE_SET', 'without the flag, no current update set is still an error');
  const r = await call({ no_update_set: true });
  assert.equal(r.verdict, 'LISTED');
  assert.equal(r.changed, 1);
  assert.deepEqual(r.uncaptured.map((u) => u.name), ['Set due date']);
  assert.match(r.next_step, /build\.md/);
  assert.equal((await call({ no_update_set: true, sys_id: 'e'.repeat(32) })).error, 'BAD_INPUT');
});

function splitRun() {
  const dir = mkdtempSync(join(tmpdir(), 'kiwi-split-'));
  const w = (f, t) => writeFileSync(join(dir, f), t);
  w('goal.md', 'Equipment request table with role-based ACLs.\n\nStarted (UTC): 2026-12-08 10:00:00\n');
  w('recon.md', '## Facts\n- sn_cicd is active\n## Counts\n| filter | count |\n|-|-|\n| requests | 0 |\n');
  w('domain.md', '## Definitions\n| term | filter |\n|-|-|\n| requester | opened_by |\n');
  w('decisions.md', 'Crawl: skipped (the story names every field)\n');
  w('acceptance.md', '# Acceptance: equipment request\n\nSigned off: Amit, 2026-12-08\n\n## Criteria\n### AC1 A requester sees their own requests\n- Given: two requests by two users\n### AC2 A user without the role cannot read other requests\n- Given: a request by another user\n## Not in this story\n## Open questions\n');
  w('tests.md', '- AC1: `AC1` in src/fluent/acceptance\n- AC2: `AC2` in src/fluent/acceptance\n');
  w('build.md', '## Built\n- sys_db_object: x_kest_bench_equipment_request (src/fluent/tables.now.ts)\n## ATF\n## Gaps\n- none\n');
  w('qa.md', '## Counts\nNo numbers on screen in this story.\n## States\n- n/a (no page)\n## Update set\n- Source audit: ALL_IN_SOURCE (4 of 4)\n## ATF\n- AC1: passed\n- AC2: passed\n## Findings\n- none\n');
  w('security.md', '## Verdict\nSafe.\n## Fixes\n- none\n');
  w('review.md', 'Verdict: ship.\n## Findings\n- none\n');
  w('slop.md', '## Verdict\nclean\n## Findings\n- none\n');
  return { dir, w };
}

test('the proof gate passes a split Fluent run with no page, no screenshot and no count table', () => {
  assert.deepEqual(checkRun(splitRun().dir), []);
});

test('the proof gate holds a split run to its acceptance criteria', () => {
  const { dir, w } = splitRun();
  w('acceptance.md', '# Acceptance\n\nSigned off:\n\n## Criteria\n### AC1 A requester sees their own requests\n### AC2 No role, no read\n### AC3 Due date is set\n');
  w('qa.md', '## Counts\n## States\n## Update set\n- Source audit: NOT_IN_SOURCE (1 of 4)\n## ATF\n- AC1: passed\n- AC2: failed at step 3\n## Findings\n- none\n');
  writeFileSync(join(dir, 'tests.md'), '');
  let problems = checkRun(dir).join('\n');
  assert.match(problems, /not signed off/);
  assert.match(problems, /AC2 has no passing acceptance test/);
  assert.match(problems, /"## ATF" has no result for AC3/);
  assert.match(problems, /neither fixes nor accounts for them/);
  assert.doesNotMatch(problems, /No screenshot|"## Counts" has no table rows|Missing spec.json/);

  w('acceptance.md', '# Acceptance\n\nSigned off: Amit, 2026-12-08\n\n## Criteria\n### AC1 x\n### AC2 y\n');
  w('fixes.md', '- AC2: accept (the story drops the no-role case; Amit, Dec 8)\n- The record not in source: other run, by the bench admin.\n');
  assert.deepEqual(checkRun(dir), []);
});

test('a split run that builds a page still needs its screenshot and counts', () => {
  const { dir, w } = splitRun();
  w('spec.json', JSON.stringify({ title: 'Equipment requests waiting on you', reasons: [] }));
  const problems = checkRun(dir).join('\n');
  assert.match(problems, /No screenshot/);
  assert.match(problems, /"## Counts" has no table rows/);
});

test('a run without acceptance.md is checked as before', () => {
  const { dir } = splitRun();
  rmSync(join(dir, 'acceptance.md'));
  const problems = checkRun(dir).join('\n');
  assert.match(problems, /Missing spec.json or design.md/);
  assert.match(problems, /No screenshot/);
  assert.match(problems, /no "Capture audit:" line/);
});
