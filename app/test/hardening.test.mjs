// Phase 1 hardening: the harness's node commands on the computer's own node, the log cap, and a feed that never throws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHostExec, hostNode, npmBeside } from '../src/host-exec.mjs';
import { createBackend } from '../src/backend.mjs';
import { describeLine } from '../src/feed.mjs';

const settle = () => new Promise((res) => setTimeout(res, 20));

test('under Electron, the harness\'s "this node" and npm run on the host\'s node; other commands are untouched', async () => {
  const calls = [];
  const base = async (cmd, args) => { calls.push([cmd, ...args]); return { code: 0, stdout: '', stderr: '' }; };
  const exec = createHostExec({ base, self: 'C:\\kiwistack\\kiwistack.exe', electron: true, findNode: () => 'C:\\node\\node.exe', findNpm: () => 'C:\\node\\npm-cli.js' });
  await exec('C:\\kiwistack\\kiwistack.exe', ['sdk.js', 'build']);
  await exec('npm', ['ci']);
  await exec('git', ['status']);
  assert.deepEqual(calls, [
    ['C:\\node\\node.exe', 'sdk.js', 'build'],
    ['C:\\node\\node.exe', 'C:\\node\\npm-cli.js', 'ci'],
    ['git', 'status'],
  ]);
});

test('with no node on the computer, a node command fails with a plain reason instead of starting kiwistack again', async () => {
  let ran = false;
  const exec = createHostExec({ base: async () => { ran = true; return { code: 0 }; }, self: 'kiwistack.exe', electron: true, findNode: () => null });
  const r = await exec('kiwistack.exe', ['x.js']);
  assert.equal(r.code, -1);
  assert.match(r.stderr, /Node\.js isn't installed/);
  assert.equal(ran, false);
  const n = await createHostExec({ base: async () => ({ code: 0 }), self: 'kiwistack.exe', electron: true, findNode: () => 'C:\\n\\node.exe', findNpm: () => null })('npm', ['ci']);
  assert.match(n.stderr, /npm wasn't found/);
});

test('under plain Node.js (the CLI, these tests) the exec is the harness\'s own', () => {
  const base = async () => ({ code: 0 });
  assert.equal(createHostExec({ base, electron: false }), base);
});

test('the host\'s node is found on PATH, and npm beside it', () => {
  const files = new Set(['C:\\Tools\\node.exe', 'C:\\Tools\\node_modules\\npm\\bin\\npm-cli.js']);
  const exists = (p) => files.has(p.replace(/\//g, '\\'));
  assert.equal(hostNode({ PATH: 'C:\\Windows;"C:\\Tools";' }, 'win32', exists)?.replace(/\//g, '\\'), 'C:\\Tools\\node.exe');
  assert.equal(hostNode({ PATH: 'C:\\Windows' }, 'win32', exists), null);
  assert.equal(npmBeside('C:\\Tools\\node.exe', exists)?.replace(/\//g, '\\'), 'C:\\Tools\\node_modules\\npm\\bin\\npm-cli.js');
});

test('a role\'s log keeps its last 3,000 lines, however long the run', async () => {
  const lines = Array.from({ length: 3200 }, (_, i) => `> line ${i}`);
  const harness = {
    startRole: async (_slug, _role, opts) => {
      for (const l of lines) opts.onLog(l);
      return { done: Promise.resolve({ code: 0, agent: 'claude', problems: [] }), stop: async () => {} };
    },
  };
  const b = await createBackend({ harness });
  await b.startRole('s1', 'developer');
  await settle();
  const kept = b.roleSessions('s1').developer.lines;
  assert.equal(kept.length, 3000);
  assert.equal(kept[0].raw, '> line 200');
  assert.equal(kept.at(-1).raw, '> line 3199');
  await b.close();
});

test('the feed never throws on what an agent prints, and keeps odd lines out of the summary', () => {
  const odd = ['', '{', '{"type":', 'null', '[]', '42', '{"type":"assistant","message":null}', '{"type":"assistant","message":{"content":"x"}}',
    '{"type":"user","message":{"content":[{"type":"tool_result","content":null}]}}', '{"type":"result"}', '{"__proto__":{"x":1}}',
    '<script>alert(1)</script>', '\u0000\u001b[31m'];
  for (const raw of odd) {
    const entries = describeLine(raw);
    assert.ok(Array.isArray(entries), raw);
    for (const e of entries) assert.equal(typeof e.text, 'string', raw);
  }
});
