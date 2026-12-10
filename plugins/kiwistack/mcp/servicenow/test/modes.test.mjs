import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../src/server.mjs';
import { TOOLS } from '../src/tools.mjs';
import { MODES, READ_TOOLS, resolveMode, resolveFileRoots, confineFiles } from '../src/modes.mjs';
import { makeFakeInstance } from './fake-instance.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const listed = async (mode) => {
  const s = createServer({ contextFor: () => ({}), mode });
  const res = await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  return res.result.tools;
};

const call = async (mode, name, args, ctx = {}) => {
  const res = await createServer({ contextFor: () => ctx, mode }).callTool(name, args);
  return { isError: Boolean(res.isError), body: JSON.parse(res.content[0].text) };
};

test('resolveMode reads --mode, then KIWISTACK_MODE, then defaults to full', () => {
  assert.equal(resolveMode({ argv: [], env: {} }), 'full');
  assert.equal(resolveMode({ argv: [], env: { KIWISTACK_MODE: 'Bench' } }), 'bench');
  assert.equal(resolveMode({ argv: ['--mode=tester'], env: { KIWISTACK_MODE: 'bench' } }), 'tester');
  assert.throws(() => resolveMode({ argv: ['--mode=admin'], env: {} }), /Unknown kiwistack mode "admin"/);
});

test('full mode offers every tool, unchanged', async () => {
  const tools = await listed('full');
  assert.deepEqual(tools.map((t) => t.name), TOOLS.map((t) => t.name));
});

test('every read tool exists in the server', () => {
  const names = new Set(TOOLS.map((t) => t.name));
  for (const n of READ_TOOLS) assert.ok(names.has(n), n);
});

test('bench mode drops sn_delete and takes user_approved out of every schema', async () => {
  const tools = await listed('bench');
  assert.ok(!tools.some((t) => t.name === 'sn_delete'));
  assert.ok(tools.some((t) => t.name === 'sn_upsert'));
  for (const t of tools) assert.ok(!('user_approved' in t.inputSchema.properties), t.name);
  // The shared TOOLS list keeps its schemas.
  assert.ok('user_approved' in TOOLS.find((t) => t.name === 'sn_upsert').inputSchema.properties);
});

test('readonly and tester modes offer read tools only, tester adds sn_atf_run_suite', async () => {
  const ro = (await listed('readonly')).map((t) => t.name);
  assert.deepEqual(new Set(ro), READ_TOOLS);
  const tester = (await listed('tester')).map((t) => t.name);
  assert.deepEqual(new Set(tester), new Set([...READ_TOOLS, 'sn_atf_run_suite']));
});

test('a tool outside the mode is refused before any instance call', async () => {
  for (const [mode, name] of [['bench', 'sn_delete'], ['readonly', 'sn_upsert'], ['readonly', 'sn_atf_run_suite'], ['tester', 'sn_ux_build_page']]) {
    const res = await call(mode, name, { table: 'sys_script', sys_id: 'x' });
    assert.ok(res.isError, `${mode} ${name}`);
    assert.equal(res.body.error, 'MODE_REFUSED', `${mode} ${name}`);
  }
  const unknown = await createServer({ contextFor: () => ({}), mode: 'readonly' }).callTool('sn_nope', {});
  assert.match(unknown.content[0].text, /Unknown tool sn_nope/);
});

test('no mode but full lets a call carry user_approved', async () => {
  for (const mode of MODES.filter((m) => m !== 'full')) {
    const res = await call(mode, 'sn_query', { table: 'incident', user_approved: true });
    assert.equal(res.body.error, 'MODE_REFUSED', mode);
  }
  const res = await call('bench', 'sn_upsert', { table: 'incident', values: { short_description: 'x' }, user_approved: true });
  assert.equal(res.body.error, 'MODE_REFUSED');
});

test('readonly allows the update set actions that only read', async () => {
  for (const action of ['create', 'set_current']) {
    const res = await call('readonly', 'sn_update_set', { action, name: 'x' });
    assert.equal(res.body.error, 'MODE_REFUSED', action);
  }
  const fake = makeFakeInstance();
  const res = await call('readonly', 'sn_update_set', { action: 'current' }, fake.ctx);
  assert.ok(!res.isError, JSON.stringify(res.body));
  assert.ok('update_set' in res.body);
});

test('bench mode still lets the developer create its kiwi/ update set', async () => {
  const fake = makeFakeInstance();
  const res = await call('bench', 'sn_update_set', { action: 'create', name: 'bench-story' }, fake.ctx);
  assert.ok(!res.isError, JSON.stringify(res.body));
  assert.equal(res.body.update_set.name, 'kiwi/bench-story');
});

test('resolveFileRoots reads flags, then the environment', () => {
  assert.deepEqual(resolveFileRoots({ argv: [], env: {} }), { root: undefined, sandboxRoot: undefined });
  assert.deepEqual(resolveFileRoots({ argv: ['--files-root=/host/app', '--sandbox-root=/work'], env: { KIWISTACK_FILES_ROOT: '/x' } }), { root: '/host/app', sandboxRoot: '/work' });
  assert.deepEqual(resolveFileRoots({ argv: [], env: { KIWISTACK_FILES_ROOT: '/x', KIWISTACK_SANDBOX_ROOT: '/w' } }), { root: '/x', sandboxRoot: '/w' });
});

test('outside full mode, file arguments stay under the files root', () => {
  const host = mkdtempSync(join(tmpdir(), 'kiwi-root-'));
  const app = join(host, 'app');
  mkdirSync(join(app, '.kiwi', 'runs', 's1'), { recursive: true });
  writeFileSync(join(host, 'secrets.env'), 'TOKEN=x');
  const roots = { root: app, sandboxRoot: '/work' };
  const refused = (args) => assert.throws(() => confineFiles('bench', args, roots), (e) => e.code === 'MODE_REFUSED');

  // Full mode is unchanged.
  const anywhere = { out_path: join(host, 'secrets.json') };
  assert.equal(confineFiles('full', anywhere, roots), anywhere);

  // Inside the root, given as the host path or as the sandbox sees it.
  const inside = join(app, '.kiwi', 'runs', 's1', 'audit.json');
  assert.equal(confineFiles('readonly', { out_path: inside }, roots).out_path, inside);
  assert.equal(confineFiles('readonly', { out_path: '/work/.kiwi/runs/s1/audit.json' }, roots).out_path, inside);
  const v = confineFiles('bench', { values_from_files: { script: '/work/src/a.js' } }, roots).values_from_files.script;
  assert.equal(v, join(app, 'src', 'a.js'));

  // Outside it, by host path, by climbing out of the sandbox view, or relative.
  refused({ values_from_files: { script: join(host, 'secrets.env') } });
  refused({ spec_path: '/work/../secrets.env' });
  refused({ bundle_path: join(app, '..', 'secrets.env') });
  assert.throws(() => confineFiles('bench', { out_path: 'audit.json' }, roots), (e) => e.code === 'BAD_INPUT');

  // No files root: file arguments are off, other calls are untouched.
  assert.throws(() => confineFiles('tester', { out_path: inside }, {}), (e) => e.code === 'MODE_REFUSED');
  assert.deepEqual(confineFiles('tester', { table: 'incident' }, {}), { table: 'incident' });
});

test('the server refuses a sandbox-mode file argument before reading the file', async () => {
  const host = mkdtempSync(join(tmpdir(), 'kiwi-root-'));
  mkdirSync(join(host, 'app'));
  writeFileSync(join(host, 'secrets.env'), 'TOKEN=x');
  const fake = makeFakeInstance();
  const s = createServer({ contextFor: () => fake.ctx, mode: 'bench', files: { root: join(host, 'app') } });
  const res = await s.callTool('sn_upsert', { table: 'sys_script_include', values_from_files: { script: join(host, 'secrets.env') } });
  assert.equal(JSON.parse(res.content[0].text).error, 'MODE_REFUSED');
  assert.equal(fake.calls.length, 0);
  // sn_get with out_path inside the root writes there.
  const out = join(host, 'app', 'rec.json');
  fake.put('incident', { sys_id: 'd'.repeat(32), short_description: 'x' });
  const ok = await createServer({ contextFor: () => fake.ctx, mode: 'readonly', files: { root: join(host, 'app') } }).callTool('sn_get', { table: 'incident', sys_id: 'd'.repeat(32), out_path: out });
  assert.ok(!ok.isError, ok.content[0].text);
  assert.ok(existsSync(out));
});
