// Role output kept on disk: one file per lane, outside the story's worktrees, read back after a restart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackend } from '../src/backend.mjs';
import { createRoleLogs, laneFile, MAX_READ_LINES } from '../src/role-logs.mjs';

const settle = (ms = 30) => new Promise((res) => setTimeout(res, ms));
const tmp = () => mkdtempSync(join(tmpdir(), 'kiwistack-logs-'));

test('a lane id with a colon is a plain file name, and paths can\'t leave the folder', () => {
  assert.equal(laneFile('developer:fix'), 'developer.fix.jsonl');
  assert.throws(() => laneFile('../x'), /Not a lane/);
  const dir = tmp();
  try {
    const logs = createRoleLogs(dir);
    const w = logs.open('..\\..\\evil', 'developer', { started: 'x' });
    w.line('nothing', 1);
    w.end({});
    assert.deepEqual(readdirSync(dir), [], 'a bad slug writes nothing');
    assert.equal(logs.read('../x', 'developer'), null);
    assert.deepEqual(logs.list('../x'), {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the backend saves each lane\'s raw output and reads it back in a new session', async () => {
  const dir = tmp();
  try {
    let finish;
    const harness = {
      allowRound: async () => ({}), // a harness with fix rounds
      startRole: async (_slug, _role, { onLog }) => {
        onLog('> starting the sandbox');
        return { done: new Promise((r) => { finish = r; }).then(() => ({ code: 0, problems: [] })), stop: async () => {} };
      },
    };
    const b = await createBackend({ harness, logDir: dir });
    assert.ok((await b.startRole('s1', 'developer:fix')).ok);
    await settle();
    finish();
    await settle(80);
    await b.close();
    assert.ok(existsSync(join(dir, 's1', 'developer.fix.jsonl')));

    const later = await createBackend({ harness, logDir: dir });
    const list = later.savedLogs('s1');
    assert.ok(list.ok);
    assert.equal(list.value['developer:fix'].count, 1);
    assert.equal(list.value['developer:fix'].end.status, 'finished');
    const one = later.savedLog('s1', 'developer:fix');
    assert.ok(one.ok, one.message);
    assert.equal(one.value.lines[0].raw, '> starting the sandbox');
    assert.deepEqual(one.value.lines[0].entries, [{ kind: 'progress', text: 'starting the sandbox' }]);
    assert.equal(later.savedLog('s1', 'reviewer').code, 'NO_FILE');
    assert.equal(later.savedLog('s1', 'nobody').code, 'BAD_ROLE');
    await later.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a long run reads back its last lines, and a long line is cut', async () => {
  const dir = tmp();
  try {
    const logs = createRoleLogs(dir);
    const w = logs.open('s1', 'tester-1', { started: '2026-12-11T10:00:00.000Z' });
    for (let i = 0; i < MAX_READ_LINES + 50; i++) w.line(`line ${i}`, i);
    w.line('x'.repeat(100_000), 9);
    w.end({ status: 'finished' });
    await settle(150);
    const r = logs.read('s1', 'tester-1');
    assert.equal(r.count, MAX_READ_LINES + 51);
    assert.equal(r.lines.length, MAX_READ_LINES);
    assert.equal(r.lines[0].raw, 'line 51');
    assert.ok(r.lines.at(-1).raw.length < 70_000);
    assert.match(r.lines.at(-1).raw, /…\(cut\)$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
