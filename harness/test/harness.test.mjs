import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHarness } from '../index.mjs';
import { realExec, sandboxPath } from '../src/base.mjs';
import { parseInspect } from '../src/checks.mjs';
import { pathProblems } from '../src/roles.mjs';
import { acceptanceProblems } from '../../plugins/kiwistack/scripts/check-run.mjs';

const HOST = 'dev000000.service-now.com';
const SCOPE = 'x_1234_acme_app';

/** A temporary home, app repo and worktrees folder, and a harness whose sbx calls go to `sbx(args, opts)`. */
async function setup({ sbx = () => ({ code: 0, stdout: '', stderr: '' }), resolves = true } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'snowdev-harness-'));
  const home = join(base, 'home');
  const app = join(base, 'app');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ default: 'dev', instances: { dev: { host: HOST, environment: 'dev', scope: SCOPE } } }));
  const calls = [];
  const exec = async (cmd, args = [], opts = {}) => {
    if (cmd === 'git') {
      return realExec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], opts);
    }
    calls.push({ cmd, args });
    if (/sbx/.test(cmd)) return sbx(args, opts);
    return { code: 0, stdout: '', stderr: '' };
  };
  const h = createHarness({
    home,
    env: { ...process.env, LOCALAPPDATA: join(base, 'none') },
    exec,
    now: () => new Date('2026-12-07T10:00:00Z'),
    resolveHost: async (host) => { if (!resolves) throw new Error(`no ${host}`); },
  });
  await h.saveSettings({ appRepo: app, worktrees: join(base, 'worktrees'), kiwiRoot: join(import.meta.dirname, '..', '..') });
  await realExec('git', ['init', app]);
  await realExec('git', ['-C', app, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'start']);
  return { h, calls, base, app };
}

const ACCEPTANCE = `# Acceptance: Equipment requests

Signed off:

## Criteria
### AC1 A requester sees only their own requests
- Given: two users, each with one request
- When: the first user opens the list
- Then: only their own request shows
- Definition: none
- Fact: x_equipment_request has opened_by
- Requirement: story

### AC2 An empty required variable blocks the order
- Given: the catalog item
- When: the user orders without a cost centre
- Then: the order is refused with a message
- Definition: none
- Fact: none
- Requirement: R1

## Not in this story
## Open questions
- Which role approves requests over 2000?
`;

test('parseInspect reads sbx mcp inspect, including the broken registration with empty variables', () => {
  const good = parseInspect('    Name:      kiwi-sn-bench\n    Command:   node C:\\Snow Dev\\plugins\\kiwistack\\mcp\\servicenow\\src\\index.mjs --mode=bench --files-root=C:\\My App --sandbox-root=/work\n');
  assert.equal(good.script, 'C:\\Snow Dev\\plugins\\kiwistack\\mcp\\servicenow\\src\\index.mjs');
  assert.equal(good.mode, 'bench');
  assert.equal(good.filesRoot, 'C:\\My App');
  assert.equal(good.sandboxRoot, '/work');
  const broken = parseInspect('    Command:   node \\plugins\\kiwistack\\mcp\\servicenow\\src\\index.mjs --mode=bench --files-root= --sandbox-root=/work\n');
  assert.equal(broken.filesRoot, '');
  assert.equal(parseInspect('nothing here'), null);
});

test('checkSetup catches the empty-variable registration and an instance that no longer resolves', async () => {
  const { h } = await setup({
    resolves: false,
    sbx: (args) => {
      if (args[0] === 'version') return { code: 0, stdout: 'sbx version v0.55.0', stderr: '' };
      if (args[0] === 'mcp' && args[1] === 'inspect') {
        return args[2] === 'kiwi-sn-bench'
          ? { code: 0, stdout: 'Command:   node \\plugins\\kiwistack\\mcp\\servicenow\\src\\index.mjs --mode=bench --files-root= --sandbox-root=/work', stderr: '' }
          : { code: 1, stdout: '', stderr: 'not found' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  const checks = await h.checkSetup();
  const byId = Object.fromEntries(checks.map((c) => [c.id, c]));
  assert.equal(byId.sbx.ok, true);
  assert.equal(byId['mcp-kiwi-sn-bench'].ok, false);
  assert.match(byId['mcp-kiwi-sn-bench'].detail, /server path that doesn't exist/);
  assert.equal(byId['mcp-kiwi-sn-bench'].fix.id, 'register-mcp-kiwi-sn-bench');
  assert.match(byId['mcp-kiwi-sn-readonly'].detail, /Not registered/);
  assert.equal(byId['kiwistack-config'].ok, false);
  assert.match(byId['kiwistack-config'].detail, /doesn't resolve/);
  assert.equal(byId['app-repo'].ok, true);
});

test('applyFix registers a server with the settings paths, in one --args value', async () => {
  const { h, calls, app } = await setup();
  await h.applyFix('register-mcp-kiwi-sn-tester');
  const add = calls.find((c) => c.args[0] === 'mcp' && c.args[1] === 'add');
  assert.deepEqual(add.args.slice(0, 5), ['mcp', 'add', 'kiwi-sn-tester', '--command', 'node']);
  assert.match(add.args[5], /^--args=.*index\.mjs,--mode=tester,--files-root=.*,--sandbox-root=\/work$/);
  assert.ok(add.args[5].includes(`--files-root=${app}`));
  assert.ok(calls.some((c) => c.args[0] === 'mcp' && c.args[1] === 'rm'));
});

test('createRun makes the story branch, the run folder and a crawl brief without private details', async () => {
  const { h, app } = await setup();
  const story = `Equipment requests for ${SCOPE} on https://${HOST}/now\nAsk jane.doe@acme.com. See https://example.org/policy and record 0123456789abcdef0123456789abcdef.`;
  const run = await h.createRun({ story, title: 'Equipment requests' });
  assert.equal(run.slug, 'equipment-requests');
  assert.equal(run.stage, 'new');
  for (const f of ['TASK.md', 'goal.md', 'crawl-brief.md']) assert.ok(run.files[f], `missing ${f}`);
  assert.match(readFileSync(join(run.dir, 'goal.md'), 'utf8'), /Started \(UTC\): 2026-12-07 10:00:00/);
  const brief = await h.readRunFile(run.slug, 'crawl-brief.md');
  for (const leak of [HOST, SCOPE, 'jane.doe@acme.com', '0123456789abcdef0123456789abcdef']) assert.ok(!brief.includes(leak), `brief leaks ${leak}`);
  assert.match(brief, /https:\/\/example\.org\/policy/);
  const branches = (await realExec('git', ['-C', app, 'branch', '--list', 'story/*'])).stdout;
  assert.match(branches, /story\/equipment-requests/);
  assert.equal((await h.listRuns())[0].slug, 'equipment-requests');
  const second = await h.createRun({ story: 'Equipment requests again', title: 'Equipment requests' });
  assert.equal(second.slug, 'equipment-requests-2');
});

test('the crawl brief needs a person to check it, and refuses a brief that still names the instance', async () => {
  const { h } = await setup();
  const run = await h.createRun({ story: 'Leave requests in HR', title: 'Leave requests' });
  await assert.rejects(h.startRole(run.slug, 'crawler'), { code: 'BRIEF_NOT_CHECKED' });
  const brief = await h.readRunFile(run.slug, 'crawl-brief.md');
  await assert.rejects(h.checkCrawlBrief(run.slug, { name: 'Nivetha', text: `${brief}\nOn ${HOST}` }), { code: 'PRIVATE_DETAIL' });
  const ok = await h.checkCrawlBrief(run.slug, { name: 'Nivetha' });
  assert.deepEqual(ok.checked, { name: 'Nivetha', date: '2026-12-07' });
});

test('a run without the crawl records the skip in decisions.md', async () => {
  const { h } = await setup();
  const run = await h.createRun({ story: 'Fix the label on the request form', crawl: false });
  assert.ok(!run.files['crawl-brief.md']);
  assert.match(await h.readRunFile(run.slug, 'decisions.md'), /^Crawl: skipped \(/m);
});

test('sign-off: criteria parse, the line matches the proof gate, and the -dev and -acceptance branches appear', async () => {
  const { h, app } = await setup();
  const run = await h.createRun({ story: 'Equipment requests', crawl: false });
  await assert.rejects(h.readAcceptance(run.slug), { code: 'NO_FILE' });
  await assert.rejects(h.startRole(run.slug, 'developer'), { code: 'NO_FILE' });
  const acc = await h.saveAcceptance(run.slug, ACCEPTANCE);
  assert.deepEqual(acc.criteria.map((c) => c.id), ['AC1', 'AC2']);
  assert.equal(acc.criteria[1].when, 'the user orders without a cost centre');
  assert.deepEqual(acc.openQuestions, ['Which role approves requests over 2000?']);
  assert.equal(acc.signedOff, null);
  assert.equal((await h.readRun(run.slug)).stage, 'criteria');
  await assert.rejects(h.startRole(run.slug, 'developer'), { code: 'NOT_SIGNED_OFF' });

  const signed = await h.signOff(run.slug, { name: 'Nivetha' });
  assert.deepEqual(signed.signedOff, { name: 'Nivetha', date: '2026-12-07' });
  assert.ok(!acceptanceProblems(signed.text, { tests: '' }).some((p) => /not signed off/.test(p)), 'the proof gate must accept the sign-off line');
  const branches = (await realExec('git', ['-C', app, 'branch', '--list', 'story/*'])).stdout;
  assert.match(branches, /story\/equipment-requests-dev/);
  assert.match(branches, /story\/equipment-requests-acceptance/);
  const run2 = await h.readRun(run.slug);
  assert.equal(run2.stage, 'signed-off');
  assert.equal(run2.branches.dev, 'story/equipment-requests-dev');
  await assert.rejects(h.signOff(run.slug, { name: 'Someone else' }), { code: 'SIGNED_OFF' });
  await assert.rejects(h.saveAcceptance(run.slug, ACCEPTANCE), { code: 'SIGNED_OFF' });
  await assert.rejects(h.startRole(run.slug, 'reviewer'), { code: 'NOT_BUILT_YET' });
});

test('sign-off is refused when there are no criteria', async () => {
  const { h } = await setup();
  const run = await h.createRun({ story: 'Equipment requests', crawl: false });
  await h.saveAcceptance(run.slug, '# Acceptance: x\n\nSigned off:\n\n## Criteria\n');
  await assert.rejects(h.signOff(run.slug, { name: 'Nivetha' }), { code: 'NO_CRITERIA' });
});

/** A fake sbx whose "running" step writes files into the role's worktree, as the agent would. */
function fakeSbx(writeFiles) {
  const state = { sandboxes: [] };
  return (args, opts) => {
    if (args[0] === 'ls') return { code: 0, stdout: `SANDBOX AGENT\n${state.sandboxes.join('\n')}`, stderr: '' };
    if (args[0] === 'create') { state.sandboxes.push(args[2]); return { code: 0, stdout: '', stderr: '' }; }
    if (args[0] === 'exec' && (args.includes('claude') || args.includes('codex'))) {
      writeFiles();
      opts.onLine?.('{"type":"assistant","message":"working"}');
      opts.onLine?.('{"type":"result","usage":{"input_tokens":10,"output_tokens":20},"duration_ms":1000,"num_turns":3}');
      return { code: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'mcp' && args[1] === 'inspect') return { code: 1, stdout: '', stderr: 'not found' };
    return { code: 0, stdout: '', stderr: '' };
  };
}

test('startRole runs requirements in its sandbox, points its server at the story worktree, and commits its files', async () => {
  let runDir;
  const { h, calls } = await setup({ sbx: fakeSbx(() => writeFileSync(join(runDir, 'acceptance.md'), ACCEPTANCE)) });
  const run = await h.createRun({ story: 'Equipment requests', crawl: false });
  runDir = run.dir;
  const logs = [];
  const { done } = await h.startRole(run.slug, 'requirements', { onLog: (l) => logs.push(l) });
  const result = await done;
  assert.equal(result.code, 0);
  assert.deepEqual(result.problems, []);

  const add = calls.find((c) => c.args[1] === 'add');
  assert.match(add.args[5], /--mode=readonly/);
  assert.ok(add.args[5].includes(join('equipment-requests', 'story')), 'the server must be pointed at the story worktree');
  const create = calls.find((c) => c.args[0] === 'create');
  assert.deepEqual(create.args.slice(0, 6), ['create', '--name', 'sd-equipment-requests-requirements', '--static-mcp', 'kiwi-sn-readonly', 'claude']);
  assert.ok(create.args.some((a) => a.endsWith(':/work')));
  assert.ok(create.args.some((a) => a.endsWith(':ro')));
  const execCall = calls.find((c) => c.args[0] === 'exec' && c.args.includes('claude'));
  assert.ok(execCall.args.includes('-w'));
  assert.ok(execCall.args.some((a) => /^KIWI_ROOT=/.test(a)));

  const stored = await h.readRun(run.slug);
  assert.equal(stored.stage, 'criteria');
  assert.equal(stored.roles.requirements.code, 0);
  assert.ok(existsSync(join(runDir, 'usage-requirements.json')));
  const log = (await realExec('git', ['-C', join(runDir, '..', '..', '..'), 'log', '--oneline'])).stdout;
  assert.match(log, /requirements: equipment-requests/);
  assert.ok(logs.some((l) => /running requirements/.test(l)));
});

test('startRole leaves changes uncommitted when a role writes outside its paths', async () => {
  let runDir;
  const { h } = await setup({ sbx: fakeSbx(() => writeFileSync(join(runDir, '..', '..', '..', 'sneaky.js'), 'x')) });
  const run = await h.createRun({ story: 'Equipment requests', crawl: false });
  runDir = run.dir;
  const { done } = await h.startRole(run.slug, 'requirements');
  const result = await done;
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /sneaky\.js/);
});

test('pathProblems keeps each role to its own paths', () => {
  const run = '.kiwi/runs/s/';
  assert.deepEqual(pathProblems('tester-1', 's', ['src/fluent/acceptance/ac1.now.ts', `${run}tests.md`]), []);
  assert.equal(pathProblems('tester-1', 's', ['src/fluent/tables/x.now.ts']).length, 1);
  assert.equal(pathProblems('developer', 's', ['src/fluent/acceptance/ac1.now.ts']).length, 1);
  assert.deepEqual(pathProblems('developer', 's', ['src/fluent/tables/x.now.ts', `${run}build.md`]), []);
  assert.equal(pathProblems('tester-2', 's', [`${run}build.md`]).length, 1);
});

test('sandboxPath maps a Windows path the way sbx mounts it', () => {
  assert.equal(sandboxPath({ platform: 'win32' }, 'C:\\Users\\Me\\SnowDev'), '/c/Users/Me/SnowDev');
  assert.equal(sandboxPath({ platform: 'linux' }, '/home/me/SnowDev'), '/home/me/SnowDev');
});
