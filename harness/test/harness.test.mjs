import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHarness } from '../index.mjs';
import { realExec, sandboxPath } from '../src/base.mjs';
import { parseInspect } from '../src/checks.mjs';
import { pathProblems, sandboxName, sandboxOfOtherRun } from '../src/roles.mjs';
import { foreignNative } from '../src/runs.mjs';
import { chosenProducts, factsJson, fillBrief, parseBuildTag } from '../src/instance.mjs';
import { AGENT_SPECS, agentCommand } from '../src/agents.mjs';
import * as auto from '../src/auto.mjs';
import { acceptanceProblems } from '../../plugins/kiwistack/scripts/check-run.mjs';

const HOST = 'dev000000.service-now.com';
const SCOPE = 'x_1234_acme_app';

/** A temporary home, app repo and worktrees folder, and a harness whose sbx calls go to `sbx(args, opts)`. */
async function setup({ sbx = () => ({ code: 0, stdout: '', stderr: '' }), resolves = true, sdkLoginEnv = async () => null, instanceFacts = null, host = null, extra = {}, push = null } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'snowdev-harness-'));
  const home = join(base, 'home');
  const app = join(base, 'app');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ default: 'dev', instances: { dev: { host: HOST, environment: 'dev', scope: SCOPE } } }));
  const calls = [];
  const exec = async (cmd, args = [], opts = {}) => {
    if (cmd === 'git') {
      // push(args): where a test's pushes really go (its origin names a GitHub repository that isn't contacted).
      if (args.includes('push')) { calls.push({ cmd, args }); if (push) args = push(args); }
      return realExec('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], opts);
    }
    calls.push({ cmd, args });
    if (/sbx/.test(cmd)) return sbx(args, opts);
    // host(cmd, args, opts): node and gh on this computer, for the tests that need them.
    return (host && (await host(cmd, args, opts))) || { code: 0, stdout: '', stderr: '' };
  };
  const h = createHarness({
    home,
    env: { ...process.env, LOCALAPPDATA: join(base, 'none') },
    exec,
    now: () => new Date('2026-12-07T10:00:00Z'),
    resolveHost: async (host) => { if (!resolves) throw new Error(`no ${host}`); },
    sdkLoginEnv,
    ...(instanceFacts ? { instanceFacts } : {}),
    ...extra,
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
  await assert.rejects(h.startRole(run.slug, 'crawler'), { code: 'NO_INSTANCE_CHECK' });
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

test('a scope document stands in for the story, turns the crawl off, and reaches the requirements prompt', async () => {
  const { h, calls } = await setup({ sbx: fakeSbx(() => {}) });
  await assert.rejects(h.createRun({ scope: { name: 'brd.docx', text: '  ' } }), { code: 'BAD_INPUT' });
  const run = await h.createRun({ title: 'Contracts', scope: { name: 'brd.docx', text: '# Contracts\n\nRequest a contract.' } });
  assert.equal(run.crawl, false);
  assert.deepEqual((await h.readRun(run.slug)).scope, { name: 'brd.docx' });
  assert.match(await h.readRunFile(run.slug, 'scope.md'), /Request a contract\./);
  assert.match(await h.readRunFile(run.slug, 'TASK.md'), /brd\.docx/);
  assert.match(await h.readRunFile(run.slug, 'decisions.md'), /Crawl: skipped \(the run works from a scope document/);
  await (await h.startRole(run.slug, 'requirements')).done;
  const execCall = calls.find((c) => c.args[0] === 'exec' && c.args.includes('claude'));
  assert.match(execCall.args.at(-4), /scope\.md in the run folder.*stories\.md.*## Not in this story/s);
});

test('a scope run can turn the crawl on: the brief is written from the document, redacted, and still needs checking', async () => {
  const { h } = await setup();
  const run = await h.createRun({ title: 'Stories', crawl: true, scope: { name: 'stories.md', text: `## S1 Intake\nAs an employee, I want to report an issue on ${HOST}, so that it is fixed.` } });
  assert.equal(run.crawl, true);
  const brief = await h.readRunFile(run.slug, 'crawl-brief.md');
  assert.match(brief, /## S1 Intake/);
  assert.doesNotMatch(brief, new RegExp(HOST.replace(/\./g, '\\.')));
  await assert.rejects(h.startRole(run.slug, 'crawler'), { code: 'NO_INSTANCE_CHECK' });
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
  await assert.rejects(h.startRole(run.slug, 'reviewer'), { code: 'NO_PR' });
  await assert.rejects(h.startRole(run.slug, 'tester-2'), { code: 'NO_BRANCH' }, 'tester-2 needs a merge first');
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
    if (args[0] === 'exec' && args.includes('login')) return { code: 0, stdout: 'Logged in using ChatGPT', stderr: '' };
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
  assert.ok(execCall.args.includes('ENABLE_CLAUDEAI_MCP_SERVERS=false'), 'a role must not get the person\'s claude.ai connectors');

  // A second run reuses the sandbox, so its server must be reloaded to pick up the new registration and code.
  calls.length = 0;
  await (await h.startRole(run.slug, 'requirements')).done;
  assert.ok(!calls.some((c) => c.args[0] === 'create'));
  const unload = calls.findIndex((c) => c.args[1] === 'unload' && c.args.includes('kiwi-sn-readonly'));
  const load = calls.findIndex((c) => c.args[1] === 'load' && c.args.includes('sd-equipment-requests-requirements'));
  const exec = calls.findIndex((c) => c.args[0] === 'exec' && c.args.includes('claude'));
  assert.ok(unload >= 0 && load > unload && exec > load, 'unload, then load, then run the agent');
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

/** A signed-off run, ready for the developer and tester-1. */
async function signedRun(h) {
  const run = await h.createRun({ story: 'Equipment requests', crawl: false });
  await h.saveAcceptance(run.slug, ACCEPTANCE);
  await h.signOff(run.slug, { name: 'Nivetha' });
  return run;
}

test('the developer gets a now-sdk login and is told to install and test, when one is configured', async () => {
  const login = { SN_SDK_NODE_ENV: 'SN_SDK_CI_INSTALL', SN_SDK_AUTH_TYPE: 'oauth', SN_SDK_INSTANCE_URL: `https://${HOST}`, SN_SDK_OAUTH_CLIENT_ID: 'id', SN_SDK_OAUTH_CLIENT_SECRET: 'secret' };
  const { h, calls } = await setup({ sbx: fakeSbx(() => {}), sdkLoginEnv: async () => login });
  const run = await signedRun(h);
  const logs = [];
  await (await h.startRole(run.slug, 'developer', { onLog: (l) => logs.push(l) })).done;
  const execCall = calls.find((c) => c.args[0] === 'exec' && c.args.includes('claude'));
  for (const [k, v] of Object.entries(login)) assert.ok(execCall.args.includes(`${k}=${v}`), `${k} must reach the agent`);
  assert.match(execCall.args.at(-4), /now-sdk install, then run your suite with sn_atf_run_suite/);
  assert.ok(!logs.some((l) => l.includes('secret')), 'the login must never be logged');
});

test('without a now-sdk login the developer only builds', async () => {
  const { h, calls } = await setup({ sbx: fakeSbx(() => {}) });
  const run = await signedRun(h);
  await (await h.startRole(run.slug, 'developer')).done;
  const execCall = calls.find((c) => c.args[0] === 'exec' && c.args.includes('claude'));
  assert.ok(!execCall.args.some((a) => a.startsWith('SN_SDK_')));
  assert.match(execCall.args.at(-4), /do not run now-sdk install/);
});

test('install, record, test round: the developer tests only the commit that is installed', async () => {
  let devTree;
  let writeSource = true;
  const { h, calls } = await setup({ sbx: fakeSbx(() => {
    if (!writeSource) return;
    mkdirSync(join(devTree, 'src', 'fluent'), { recursive: true });
    writeFileSync(join(devTree, 'src', 'fluent', 'table.now.ts'), `// ${Date.now()}`);
  }) });
  const run = await signedRun(h);
  devTree = join(run.dir, '..', '..', '..', '..', 'dev');

  // Without a login, a build that changes source needs the person to install it.
  const build = await (await h.startRole(run.slug, 'developer')).done;
  assert.equal(build.needsInstall, true);
  await assert.rejects(h.startRole(run.slug, 'developer', { round: 'test' }), { code: 'NOT_INSTALLED' });
  await assert.rejects(h.startRole(run.slug, 'tester-1', { round: 'test' }), { code: 'BAD_INPUT' });

  // An install of an uncommitted tree matches no commit, so it can't be recorded.
  writeFileSync(join(devTree, 'src', 'fluent', 'hand-fix.now.ts'), '// fix');
  await assert.rejects(h.recordInstall(run.slug, { name: 'Nivetha' }), { code: 'DIRTY' });
  await realExec('git', ['-C', devTree, 'add', '-A']);
  await realExec('git', ['-C', devTree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'hand fix']);

  const installed = await h.recordInstall(run.slug, { name: 'Nivetha' });
  assert.match(installed.commit, /^[0-9a-f]{40}$/);
  assert.equal((await h.readRun(run.slug)).installs.length, 1);

  writeSource = false;
  calls.length = 0;
  const round = await (await h.startRole(run.slug, 'developer', { round: 'test' })).done;
  const execCall = calls.find((c) => c.args[0] === 'exec' && c.args.includes('claude'));
  assert.match(execCall.args.at(-4), new RegExp(`test round: the person installed your commit ${installed.commit.slice(0, 8)}`));
  assert.equal(round.needsInstall, false, 'a round that changed no source needs no install');
  assert.ok((await h.readRun(run.slug)).roles['developer:test']);
});

test("now-sdk's .now/ build cache does not stop a role's work being committed", async () => {
  let tree;
  const { h } = await setup({ sbx: fakeSbx(() => {
    mkdirSync(join(tree, 'src', 'fluent', 'acceptance'), { recursive: true });
    writeFileSync(join(tree, 'src', 'fluent', 'acceptance', 'ac1.now.ts'), '// test');
    mkdirSync(join(tree, '.now'), { recursive: true });
    writeFileSync(join(tree, '.now', 'bom.json'), '{}');
    mkdirSync(join(tree, 'src', 'fluent', 'generated'), { recursive: true });
    writeFileSync(join(tree, 'src', 'fluent', 'generated', 'keys.ts'), '// ids');
  }) });
  const run = await signedRun(h);
  tree = join(run.dir, '..', '..', '..', '..', 'acceptance');
  const result = await (await h.startRole(run.slug, 'tester-1')).done;
  assert.deepEqual(result.problems, []);
  assert.ok(!existsSync(join(tree, 'src', 'fluent', 'generated', 'keys.ts')), "the tester's generated keys.ts is put back, not committed");
});

test('tester-1 switched to Claude gets its own sandbox, its role file as CLAUDE.md, and a warning about independence', async () => {
  const { h, calls } = await setup({ sbx: fakeSbx(() => {}) });
  const run = await signedRun(h);
  const logs = [];
  const r = await (await h.startRole(run.slug, 'tester-1', { agent: 'claude', onLog: (l) => logs.push(l) })).done;
  assert.equal(r.agent, 'claude');
  const create = calls.find((c) => c.args[0] === 'create');
  assert.equal(create.args[2], 'sd-equipment-requests-tester-1-claude');
  assert.equal(create.args[5], 'claude');
  const execCall = calls.find((c) => c.args[0] === 'exec' && c.args.includes('claude'));
  assert.ok(execCall.args.includes('-p') && execCall.args.includes('ENABLE_CLAUDEAI_MCP_SERVERS=false'));
  assert.match(execCall.args.at(-4), /Your role file is CLAUDE\.md/);
  const roleDir = join(run.dir, '..', '..', '..', '..', 'roles', 'tester-1');
  assert.match(readFileSync(join(roleDir, 'CLAUDE.md'), 'utf8'), /^# Role: tester/m);
  assert.ok(logs.some((l) => /same agent as the developer/.test(l)));
  assert.equal((await h.readRun(run.slug)).roles['tester-1'].agent, 'claude');
  await assert.rejects(h.startRole(run.slug, 'tester-1', { agent: 'gemini' }), { code: 'BAD_INPUT' });
});

test('an agent out of tokens is reported as limited, with the agent to switch to', async () => {
  const sbx = (args, opts) => {
    if (args[0] === 'ls') return { code: 0, stdout: 'SANDBOX AGENT\n', stderr: '' };
    if (args[0] === 'exec' && args.includes('login')) return { code: 0, stdout: 'Logged in', stderr: '' };
    if (args[0] === 'exec' && args.includes('codex')) {
      opts.onLine?.('{"type":"error","message":"You\'ve hit your usage limit. Try again in 3 hours."}');
      return { code: 1, stdout: '', stderr: '' };
    }
    if (args[0] === 'mcp' && args[1] === 'inspect') return { code: 1, stdout: '', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const { h } = await setup({ sbx });
  const run = await signedRun(h);
  const logs = [];
  const r = await (await h.startRole(run.slug, 'tester-1', { onLog: (l) => logs.push(l) })).done;
  assert.equal(r.limited, true);
  assert.equal(r.agent, 'codex');
  assert.ok(logs.some((l) => /codex is out of tokens.*--agent claude/.test(l)));
});

test('a Codex run leaves its usage too: turns added up, with its time and no price', async () => {
  const sbx = (args, opts) => {
    if (args[0] === 'ls') return { code: 0, stdout: 'SANDBOX AGENT\n', stderr: '' };
    if (args[0] === 'exec' && args.includes('login')) return { code: 0, stdout: 'Logged in', stderr: '' };
    if (args[0] === 'exec' && args.includes('codex')) {
      opts.onLine?.('{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":80,"output_tokens":7}}');
      opts.onLine?.('{"type":"turn.completed","usage":{"input_tokens":50,"cached_input_tokens":40,"output_tokens":3}}');
      return { code: 0, stdout: '', stderr: '' };
    }
    if (args[0] === 'mcp' && args[1] === 'inspect') return { code: 1, stdout: '', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const { h } = await setup({ sbx });
  const run = await signedRun(h);
  const logs = [];
  await (await h.startRole(run.slug, 'tester-1', { onLog: (l) => logs.push(l) })).done;
  const file = join(run.dir.replace(/([\\/])story([\\/])/, '$1acceptance$2'), 'usage-tester-1.json');
  const u = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(u.agent, 'codex');
  assert.deepEqual(u.usage, { input_tokens: 150, cached_input_tokens: 120, output_tokens: 10 });
  assert.equal(u.num_turns, 2);
  assert.equal(u.cost_usd, null);
  assert.equal(typeof u.duration_ms, 'number');
  assert.ok(logs.some((l) => /usage: codex, \d+ min, 10 output tokens, no price/.test(l)));
});

test('setRoleAgent switches a role from now on, and "default" puts it back', async () => {
  const { h } = await setup({ sbx: fakeSbx(() => {}) });
  assert.equal((await h.roleAgents()).roles['tester-1'].current, 'codex');
  assert.equal((await h.setRoleAgent('tester-1', 'claude')).roles['tester-1'].current, 'claude');
  assert.deepEqual((await h.loadSettings()).agents, { 'tester-1': 'claude' });
  assert.equal((await h.setRoleAgent('tester-1', null)).roles['tester-1'].current, 'codex');
  assert.deepEqual((await h.loadSettings()).agents, {});
  await assert.rejects(h.setRoleAgent('tester-1', 'gemini'), { code: 'BAD_INPUT' });
  await assert.rejects(h.saveSettings({ agents: { reviewer: 'gemini' } }), { code: 'BAD_INPUT' });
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

test('record-pr saves the diff, the reviewer then runs on the pr worktree, and post-review comments through gh', async () => {
  let runDir;
  const { h, calls, app, base } = await setup({ sbx: fakeSbx(() => {
    writeFileSync(join(runDir, 'security.md'), '# Security review\n\n## Verdict\n\nsafe with fixes\n\n## This build\n');
    writeFileSync(join(runDir, 'slop.md'), '# Slop\n\nVerdict: one should finding\n');
    writeFileSync(join(runDir, 'review.md'), 'Verdict: changes requested, no criterion has a passing test\n\n## Findings\n');
  }) });
  const run = await signedRun(h);
  const url = 'https://github.com/acme/app/pull/1';
  await assert.rejects(h.startRole(run.slug, 'reviewer'), { code: 'NO_PR' });
  await assert.rejects(h.runGate(run.slug), { code: 'NO_PR' });
  await assert.rejects(h.recordPr(run.slug, { url }), { code: 'NO_BRANCH' });

  // The person cuts the pr branch from dev (the acceptance merge is left out here) and opens the pull request.
  const prTree = join(base, 'worktrees', run.slug, 'pr');
  runDir = join(prTree, '.kiwi', 'runs', run.slug);
  const baseBranch = (await realExec('git', ['-C', app, 'rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  await realExec('git', ['-C', app, 'worktree', 'add', '-b', `story/${run.slug}-pr`, prTree, `story/${run.slug}-dev`]);
  mkdirSync(join(prTree, 'src', 'fluent'), { recursive: true });
  writeFileSync(join(prTree, 'src', 'fluent', 'table.now.ts'), '// the table');
  writeFileSync(join(prTree, 'package-lock.json'), '{}');
  await assert.rejects(h.recordPr(run.slug, { url, base: baseBranch }), { code: 'DIRTY' });
  await realExec('git', ['-C', prTree, 'add', '-A']);
  await realExec('git', ['-C', prTree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'build']);
  await assert.rejects(h.recordPr(run.slug, { url: 'pull request one', base: baseBranch }), { code: 'BAD_INPUT' });

  const pr = await h.recordPr(run.slug, { url, base: baseBranch });
  assert.match(pr.commit, /^[0-9a-f]{40}$/);
  assert.equal(pr.branch, `story/${run.slug}-pr`);
  const diff = readFileSync(join(runDir, 'diff.patch'), 'utf8');
  assert.match(diff, /src\/fluent\/table\.now\.ts/);
  assert.doesNotMatch(diff, /package-lock\.json/, 'the lock file stays out of the diff the reviewer reads');
  assert.equal((await h.readRun(run.slug)).pr.url, url);
  await assert.rejects(h.runGate(run.slug), { code: 'NO_FILE' }, 'the gate waits for the reviewer');

  const review = await (await h.startRole(run.slug, 'reviewer')).done;
  assert.deepEqual(review.problems, []);
  const create = calls.find((c) => c.args[0] === 'create' && c.args.includes('codex'));
  assert.ok(create.args.some((a) => a.startsWith(prTree)), 'the reviewer sandbox mounts the pr worktree');
  const committed = (await realExec('git', ['-C', prTree, 'show', '--stat', '--format=', 'HEAD'])).stdout;
  assert.match(committed, /review\.md/);

  const posted = await h.postReview(run.slug);
  const gh = calls.find((c) => c.cmd === 'gh');
  assert.deepEqual(gh.args.slice(0, 4), ['pr', 'comment', url, '--body']);
  assert.match(posted.body, /Review: Verdict: changes requested/);
  assert.match(posted.body, /Security: safe with fixes/);
  assert.match(posted.body, /not an approval/);

  // The gate runs check-run.mjs on the pr run folder. This one has no build.md, qa.md and so on, so it fails, writes
  // the problems to gate.txt, commits it, and the run shows as gated, not done.
  const gate = await h.runGate(run.slug);
  assert.equal(gate.passed, false);
  assert.ok(gate.problems.some((x) => /Missing build\.md/.test(x)));
  const gateText = readFileSync(join(runDir, 'gate.txt'), 'utf8');
  assert.match(gateText, /^FAIL\n/);
  assert.match((await realExec('git', ['-C', prTree, 'show', '--stat', '--format=', 'HEAD'])).stdout, /gate\.txt/);
  const after = await h.readRun(run.slug);
  assert.equal(after.stage, 'gated');
  assert.equal(after.gate.passed, false);
});

/** Commits everything in a worktree, as a role or a person would. */
async function commitAll(tree, message) {
  await realExec('git', ['-C', tree, 'add', '-A']);
  await realExec('git', ['-C', tree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', message]);
}

/** Writes a file in a worktree, making its folders. */
function put(tree, path, text) {
  mkdirSync(join(tree, ...path.split('/').slice(0, -1)), { recursive: true });
  writeFileSync(join(tree, ...path.split('/')), text);
}

test('merge cuts -pr from dev, merges the acceptance tests in, builds on the host, and keeps conflicts for a person', async () => {
  const { h, calls, base } = await setup();
  const run = await signedRun(h);
  const trees = Object.fromEntries(['dev', 'acceptance', 'pr'].map((t) => [t, join(base, 'worktrees', run.slug, t)]));
  put(trees.dev, 'package.json', '{"name":"app"}');
  put(trees.dev, 'src/fluent/table.now.ts', '// table');
  await commitAll(trees.dev, 'developer');
  put(trees.acceptance, 'src/fluent/acceptance/ac1.now.ts', '// AC1');
  await commitAll(trees.acceptance, 'tester-1');

  put(trees.dev, 'src/fluent/wip.now.ts', '// not committed');
  await assert.rejects(h.mergeRun(run.slug), { code: 'DIRTY' });
  await realExec('git', ['-C', trees.dev, 'clean', '-fq']);

  const merged = await h.mergeRun(run.slug);
  assert.equal(merged.built, true);
  assert.equal(merged.tree, trees.pr);
  assert.ok(existsSync(join(trees.pr, 'src', 'fluent', 'table.now.ts')) && existsSync(join(trees.pr, 'src', 'fluent', 'acceptance', 'ac1.now.ts')));
  const builds = calls.filter((c) => c.cmd === process.execPath).map((c) => c.args.at(-1));
  assert.deepEqual(builds, ['ci', 'build'], 'npm ci (no node_modules yet), then now-sdk build');
  const stored = await h.readRun(run.slug);
  assert.equal(stored.branches.pr, `story/${run.slug}-pr`);
  assert.equal(stored.merges.length, 1);
  assert.equal(stored.merges[0].commit, merged.commit);

  // The build's ids conflict on every later merge; the merge keeps the installed ids and adds the incoming new ones.
  put(trees.pr, 'src/fluent/generated/keys.ts', keysFile([['acc_suite', 'a1'], ['dev_test', 'd1']], []));
  await commitAll(trees.pr, 'pr build');
  put(trees.dev, 'src/fluent/generated/keys.ts', keysFile([['dev_test', 'd1'], ['dev_new', 'd2']], []));
  await commitAll(trees.dev, 'developer fix');
  mkdirSync(join(trees.pr, 'node_modules'), { recursive: true });
  calls.length = 0;
  const again = await h.mergeRun(run.slug);
  const keys = readFileSync(join(trees.pr, 'src', 'fluent', 'generated', 'keys.ts'), 'utf8');
  assert.ok(['a1', 'd1', 'd2'].every((id) => keys.includes(`id: '${id}'`)), 'the acceptance ids survive the merge');
  assert.deepEqual(calls.filter((c) => c.cmd === process.execPath).map((c) => c.args.at(-1)), ['build'], 'dependencies in place: build only');
  assert.equal((await h.readRun(run.slug)).merges.at(-1).commit, again.commit);

  // Packages a sandbox installed in the pr worktree (tester 2's, for Linux) can't build here: npm ci again first.
  const other = process.platform === 'linux' ? 'win32' : 'linux';
  put(trees.pr, `node_modules/@napi-rs/keyring-${other}-x64-gnu/package.json`, '{}');
  put(trees.dev, 'src/fluent/another.now.ts', '// another change');
  await commitAll(trees.dev, 'developer again');
  calls.length = 0;
  await h.mergeRun(run.slug);
  assert.deepEqual(calls.filter((c) => c.cmd === process.execPath).map((c) => c.args.at(-1)), ['ci', 'build'], 'foreign packages: npm ci, then build');
  rmSync(join(trees.pr, 'node_modules', '@napi-rs'), { recursive: true, force: true });

  // Any other conflict is undone and left to a person.
  put(trees.pr, 'src/fluent/table.now.ts', '// changed on pr');
  await commitAll(trees.pr, 'hand edit on pr');
  put(trees.dev, 'src/fluent/table.now.ts', '// changed on dev');
  await commitAll(trees.dev, 'developer change');
  await assert.rejects(h.mergeRun(run.slug), { code: 'MERGE_CONFLICT' });
  assert.equal((await realExec('git', ['-C', trees.pr, 'status', '--porcelain'])).stdout.trim(), '', 'the failed merge leaves the pr worktree clean');
});

test('tester-2 proves only the installed merge, and the fix rounds hand its qa.md to the developer and tester-1', async () => {
  let role = null;
  let trees;
  const { h, calls, base } = await setup({ sbx: fakeSbx(() => {
    const run = (t) => join(trees[t], '.kiwi', 'runs', slug);
    if (role === 'tester-2') writeFileSync(join(run('pr'), 'qa.md'), '# QA\n\n## Findings\n- Owner: developer. AC2 fails.\n- Owner: tester. AC1 reads the wrong field.\n');
    if (role === 'developer') put(trees.dev, 'src/fluent/table.now.ts', `// fixed ${Date.now()}`);
    if (role === 'tester-1') {
      put(trees.acceptance, 'src/fluent/acceptance/ac1.now.ts', `// AC1 fixed ${Date.now()}`);
      writeFileSync(join(run('acceptance'), 'tests.md'), '# Tests\n\n## Fix round 1\n- AC1: Fixed\n');
    }
  }) });
  const run = await signedRun(h);
  const slug = run.slug;
  trees = Object.fromEntries(['dev', 'acceptance', 'pr'].map((t) => [t, join(base, 'worktrees', slug, t)]));
  const start = async (r, opts = {}) => { role = r; return (await h.startRole(slug, r, opts)).done; };

  await assert.rejects(h.startRole(slug, 'tester-2'), { code: 'NO_BRANCH' });
  await assert.rejects(h.startRole(slug, 'developer', { round: 'fix' }), { code: 'NO_FILE' });
  await assert.rejects(h.startRole(slug, 'tester-1', { round: 'test' }), { code: 'BAD_INPUT' });
  // A decision taken after sign-off lives on the dev branch.
  put(trees.dev, `.kiwi/runs/${slug}/decisions.md`, '# Decisions\n\n- D-17 Act on app records only.\n');
  await commitAll(trees.dev, 'D-17');
  const merged = await h.mergeRun(slug);

  await assert.rejects(h.startRole(slug, 'tester-2'), { code: 'NOT_INSTALLED' });
  await h.recordInstall(slug, { name: 'Nivetha', tree: 'dev' });
  await assert.rejects(h.startRole(slug, 'tester-2'), { code: 'NOT_INSTALLED' }, 'a dev install is not an install of the merge');
  const install = await h.recordInstall(slug, { name: 'Nivetha', tree: 'pr' });
  assert.equal(install.tree, 'pr');
  assert.equal(install.commit, merged.commit);
  await assert.rejects(h.recordInstall(slug, { name: 'Nivetha', tree: 'story' }), { code: 'BAD_INPUT' });

  calls.length = 0;
  const qa = await start('tester-2');
  assert.deepEqual(qa.problems, []);
  const add = calls.find((c) => c.args[1] === 'add' && /kiwi-sn-tester/.test(c.args.join(' ')));
  assert.ok(add.args.join(' ').includes(trees.pr), 'the tester server reads the pr worktree');
  const create = calls.find((c) => c.args[0] === 'create');
  assert.ok(create.args.some((a) => a.startsWith(trees.pr)), 'the tester-2 sandbox mounts the pr worktree');
  const execCall = calls.find((c) => c.args[0] === 'exec' && c.args.includes('codex') && c.args.includes('--json'));
  assert.match(execCall.args.at(-1), new RegExp(`phase 2: .*commit ${merged.commit.slice(0, 8)}`));
  assert.match((await realExec('git', ['-C', trees.pr, 'show', '--stat', '--format=', 'HEAD'])).stdout, /qa\.md/);
  assert.equal((await h.readRun(slug)).stage, 'testing');

  // tester-2 committed its qa.md, so the pr worktree moved on, but the app on the instance didn't: it can start again
  // (say after running out of tokens) without the same build installed again, and still proves the installed commit.
  calls.length = 0;
  const again = await start('tester-2');
  assert.deepEqual(again.problems, []);
  const againCall = calls.find((c) => c.args[0] === 'exec' && c.args.includes('codex') && c.args.includes('--json'));
  assert.match(againCall.args.at(-1), new RegExp(`phase 2: .*commit ${merged.commit.slice(0, 8)}`));
  // A change to the app itself does need the new build installed.
  put(trees.pr, 'src/fluent/changed.now.ts', '// changed after the install');
  await commitAll(trees.pr, 'an app change');
  await assert.rejects(h.startRole(slug, 'tester-2'), { code: 'NOT_INSTALLED' });
  await realExec('git', ['-C', trees.pr, 'reset', '-q', '--hard', 'HEAD~1']);

  // The dev test round still wants a dev install of dev's current commit; the pr install doesn't count.
  put(trees.dev, 'src/fluent/other.now.ts', '// later');
  await commitAll(trees.dev, 'later');
  await assert.rejects(h.startRole(slug, 'developer', { round: 'test' }), { code: 'NOT_INSTALLED' });

  calls.length = 0;
  const dev = await start('developer', { round: 'fix' });
  assert.deepEqual(dev.problems, []);
  assert.ok(existsSync(join(trees.dev, '.kiwi', 'runs', slug, 'qa.md')), 'qa.md reaches the developer');
  const devPrompt = calls.find((c) => c.args[0] === 'exec' && c.args.includes('claude')).args.at(-4);
  assert.match(devPrompt, /fix round 1 of 2/);
  assert.match(devPrompt, new RegExp(`proved the merged commit ${install.commit.slice(0, 8)}`), 'the round names the installed commit, not the qa.md commit');
  assert.match(devPrompt, /Owner: developer/);
  const devLog = (await realExec('git', ['-C', trees.dev, 'log', '--format=%s', '-3'])).stdout;
  assert.match(devLog, /Findings from tester-2 for developer's fix round/);
  assert.ok(existsSync(join(trees.dev, '.kiwi', 'runs', slug, 'usage-developer-fix1.json')));

  const tester = await start('tester-1', { round: 'fix' });
  assert.deepEqual(tester.problems, [], 'the handed-over qa.md and decisions.md are committed before tester-1 runs');
  assert.match(readFileSync(join(trees.acceptance, '.kiwi', 'runs', slug, 'decisions.md'), 'utf8'), /D-17/);
  assert.ok(existsSync(join(trees.acceptance, '.kiwi', 'runs', slug, 'qa.md')));

  const stored = await h.readRun(slug);
  assert.deepEqual(stored.fixRounds, { developer: 1, 'tester-1': 1 });
  assert.ok(stored.roles['developer:fix1'] && stored.roles['tester-1:fix1']);

  await start('developer', { round: 'fix' });
  await assert.rejects(h.startRole(slug, 'developer', { round: 'fix' }), { code: 'ROUNDS_SPENT' });

  // A person can allow one more round; it is recorded, and the prompt counts it.
  await assert.rejects(h.allowRound(slug, { role: 'developer', name: ' ' }), { code: 'BAD_INPUT' });
  await assert.rejects(h.allowRound(slug, { role: 'tester-2', name: 'Nivetha' }), { code: 'BAD_INPUT' });
  await h.allowRound(slug, { role: 'developer', name: 'Nivetha' });
  assert.deepEqual((await h.readRun(slug)).extraRounds.map((x) => [x.role, x.by]), [['developer', 'Nivetha']]);
  calls.length = 0;
  await start('developer', { round: 'fix' });
  assert.match(calls.find((c) => c.args[0] === 'exec' && c.args.includes('claude')).args.at(-4), /fix round 3 of 3/);
  await assert.rejects(h.startRole(slug, 'developer', { round: 'fix' }), { code: 'ROUNDS_SPENT' });

  // After the rounds, merge again: both branches' fixes reach -pr.
  const second = await h.mergeRun(slug);
  assert.match(readFileSync(join(trees.pr, 'src', 'fluent', 'acceptance', 'ac1.now.ts'), 'utf8'), /AC1 fixed/);
  assert.match(readFileSync(join(trees.pr, 'src', 'fluent', 'table.now.ts'), 'utf8'), /fixed/);
  assert.notEqual(second.commit, merged.commit);
});

test('a Codex sandbox that is not signed in is refused before the agent runs, with the command to sign in', async () => {
  const base = fakeSbx(() => {});
  const { h, calls } = await setup({ sbx: (args, opts) => (args[0] === 'exec' && args.includes('login') ? { code: 1, stdout: 'Not logged in', stderr: '' } : base(args, opts)) });
  const run = await signedRun(h);
  await assert.rejects((await h.startRole(run.slug, 'tester-1')).done, (e) => e.code === 'NOT_SIGNED_IN' && /codex login --device-auth/.test(e.message) && /codex login --device-auth$/.test(e.command));
  assert.ok(!calls.some((c) => c.args[0] === 'exec' && c.args.includes('--json')), 'the agent never ran');
});

test('a keys.ts conflict keeps the installed ids and adds the incoming branch\'s new ones', async () => {
  const { mergeKeys } = await import('../src/runs.mjs');
  const ours = keysFile([['acc_suite', 'a1'], ['dev_test', 'd1']], [['incident', 'c1']]);
  const theirs = keysFile([['dev_test', 'd1'], ['dev_new', 'd2']], [['incident', 'cX'], ['folder', 'c2']]);
  const merged = mergeKeys(ours, theirs);
  assert.ok(merged, 'both copies are in the shape now-sdk writes');
  for (const id of ['a1', 'd1', 'd2', 'c1', 'c2']) assert.match(merged, new RegExp(`id: '${id}'`), `${id} is kept`);
  assert.doesNotMatch(merged, /id: 'cX'/, 'a record both sides know keeps the installed id');
  assert.equal(merged.match(/id: 'd1'/g).length, 1, 'no entry twice');
  assert.equal(mergeKeys('not keys', theirs), null, 'an unknown shape is left to a person');
});

/** keys.ts in the shape now-sdk writes: explicit [key, id] pairs, composite [name, id] pairs. */
function keysFile(explicit, composite) {
  return [
    "import '@servicenow/sdk/global'", '', 'declare global {', '    namespace Now {', '        namespace Internal {',
    '            interface Keys extends KeysRegistry {', '                explicit: {',
    ...explicit.flatMap(([k, id]) => [`                    ${k}: {`, "                        table: 'sys_atf_test'", `                        id: '${id}'`, '                    }']),
    '                }', '                composite: [',
    ...composite.flatMap(([t, id]) => ['                    {', "                        table: 'sys_documentation'", `                        id: '${id}'`, '                        key: {', `                            name: '${t}'`, '                        }', '                    },']),
    '                ]', '            }', '        }', '    }', '}', ''].join('\n');
}

/** A signed-off run with a recorded pull request and a qa.md, ready for the reviewer or the verifier. */
async function reviewedRun(h, app, base) {
  const run = await signedRun(h);
  const prTree = join(base, 'worktrees', run.slug, 'pr');
  const runDir = join(prTree, '.kiwi', 'runs', run.slug);
  const baseBranch = (await realExec('git', ['-C', app, 'rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  await realExec('git', ['-C', app, 'worktree', 'add', '-b', `story/${run.slug}-pr`, prTree, `story/${run.slug}-dev`]);
  mkdirSync(join(prTree, 'src', 'fluent', 'acceptance'), { recursive: true });
  writeFileSync(join(prTree, 'src', 'fluent', 'acceptance', 'ac1.now.ts'), '// AC1 test');
  await realExec('git', ['-C', prTree, 'add', '-A']);
  await realExec('git', ['-C', prTree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'build']);
  await h.recordPr(run.slug, { url: 'https://github.com/acme/app/pull/1', base: baseBranch });
  return { run, prTree, runDir };
}

/** An sbx fake for shell-sandbox agents: agy starts uninstalled and signed out until `state` says otherwise. */
function shellSbx(state, writeFiles) {
  const base = fakeSbx(writeFiles);
  return (args, opts) => {
    if (args[0] === 'policy') { state.allowed.push(args.at(-1)); return { code: 0, stdout: '', stderr: '' }; }
    if (args[0] !== 'exec') return base(args, opts);
    const cmd = args.slice(2).join(' ');
    if (cmd.startsWith('test -x')) return { code: state.installed[cmd.split('/').pop()] ? 0 : 1, stdout: '', stderr: '' };
    if (cmd.includes('agy-install.sh')) { state.installed.agy = true; return { code: 0, stdout: '', stderr: '' }; }
    if (cmd.includes('mcp_config.json')) { state.mcp = cmd; return { code: 0, stdout: '', stderr: '' }; }
    if (/agy models$/.test(cmd)) return state.signedIn ? { code: 0, stdout: state.models || 'gemini-4-neon-high\tGemini 4 Neon (High)\n', stderr: '' } : { code: 1, stdout: '', stderr: 'authentication required' };
    if (args.some((a) => /\/(agy|muse)$/.test(a))) {
      writeFiles();
      state.ran = args;
      opts.onLine?.('{"event":"init","conversation_id":"c1"}');
      opts.onLine?.('{"event":"result","result":{"status":"SUCCESS","response":"done","duration_seconds":90,"num_turns":4,"usage":{"input_tokens":1200,"output_tokens":340,"thinking_tokens":50,"cache_read_tokens":800,"total_tokens":1540}}}');
      return { code: 0, stdout: '', stderr: '' };
    }
    return base(args, opts);
  };
}

test('the verifier runs on agy: installs it for its own sandbox, needs a sign-in, reaches the MCP gateway and records usage', async () => {
  let runDir;
  const state = { installed: {}, allowed: [], signedIn: false };
  const { h, calls, app, base } = await setup({ sbx: shellSbx(state, () => writeFileSync(join(runDir, 'verify.md'), '# Verification\n\nVerdict: 1 of 1 passing tests prove their criterion\n')) });
  const ready = await reviewedRun(h, app, base);
  runDir = ready.runDir;
  await assert.rejects(h.startRole(ready.run.slug, 'verifier'), { code: 'NO_FILE' }, 'no qa.md yet');
  writeFileSync(join(runDir, 'qa.md'), '# QA\n\n## ATF\n- AC1 passed\n');
  await realExec('git', ['-C', ready.prTree, 'add', '-A']);
  await realExec('git', ['-C', ready.prTree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'qa']);

  await assert.rejects((await h.startRole(ready.run.slug, 'verifier')).done,
    (e) => e.code === 'NOT_SIGNED_IN' && /Google OAuth/.test(e.message) && /^sbx exec -it \S+-verifier \/home\/agent\/\.local\/bin\/agy$/.test(e.command));
  const create = calls.find((c) => c.args[0] === 'create');
  assert.ok(create.args.includes('shell'), 'agy runs in a plain shell sandbox');
  assert.ok(create.args.includes('kiwi-sn-readonly'));
  assert.ok(state.installed.agy, 'the harness installed agy');
  assert.deepEqual(state.allowed, ['antigravity.google:443', 'antigravity-cli-auto-updater-974169037036.us-central1.run.app:443']);
  assert.ok(calls.filter((c) => c.args[0] === 'policy').every((c) => c.args.includes('--sandbox')), 'hosts are allowed for that sandbox only');
  assert.match(state.mcp, /MCP_GATEWAY_URL/);
  assert.equal(state.ran, undefined, 'the agent never ran signed out');

  // Signed in with an account that doesn't offer Neon: refused, not run on the wrong model.
  state.signedIn = true;
  state.models = 'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\n';
  await assert.rejects((await h.startRole(ready.run.slug, 'verifier')).done, (e) => e.code === 'NOT_SIGNED_IN' && /\/logout/.test(e.message));
  assert.equal(state.ran, undefined);
  delete state.models;

  const logs = [];
  const result = await (await h.startRole(ready.run.slug, 'verifier', { onLog: (l) => logs.push(l) })).done;
  assert.equal(result.code, 0);
  assert.equal(result.agent, 'agy');
  assert.deepEqual(result.problems, []);
  assert.equal(calls.filter((c) => c.args.some((a) => a.includes('agy-install.sh'))).length, 1, 'installed once');
  assert.ok(state.ran.includes('--model') && state.ran.includes('gemini-4-neon-high'));
  assert.ok(state.ran.includes('--dangerously-skip-permissions'));
  const usage = JSON.parse(readFileSync(join(runDir, 'usage-verifier.json'), 'utf8'));
  assert.equal(usage.agent, 'agy');
  assert.equal(usage.model, 'gemini-4-neon-high');
  assert.equal(usage.usage.output_tokens, 340);
  assert.equal(usage.duration_ms, 90000);
  assert.equal(usage.cost_usd, null);
  assert.ok(logs.some((l) => /usage: agy, 2 min, 340 output tokens, no price/.test(l)));
  assert.match((await realExec('git', ['-C', ready.prTree, 'show', '--stat', '--format=', 'HEAD'])).stdout, /verify\.md/);
  assert.equal(pathProblems('verifier', 's', ['.kiwi/runs/s/review.md']).length, 1, 'the verifier writes only verify.md');
});

test('the verifier switches to muse, which a person installs: refused until it is there, then run without the ServiceNow server', async () => {
  let runDir;
  const state = { installed: {}, allowed: [], signedIn: true };
  const { h, app, base } = await setup({ sbx: shellSbx(state, () => writeFileSync(join(runDir, 'verify.md'), 'Verdict: 0 of 1 passing tests prove their criterion\n')) });
  const ready = await reviewedRun(h, app, base);
  runDir = ready.runDir;
  writeFileSync(join(runDir, 'qa.md'), '# QA\n\n## ATF\n- AC1 passed\n');
  await realExec('git', ['-C', ready.prTree, 'add', '-A']);
  await realExec('git', ['-C', ready.prTree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'qa']);

  const about = (await h.setRoleAgent('verifier', 'muse'));
  assert.equal(about.roles.verifier.current, 'muse');
  assert.equal(about.about.muse.proven, false);
  assert.equal(about.about.agy.label, 'Gemini 4 Neon (Antigravity CLI)');
  await assert.rejects((await h.startRole(ready.run.slug, 'verifier')).done, (e) => e.code === 'NOT_SET_UP' && /muse-wonder-1\.0/.test(e.message) && /^sbx exec -it \S+ sh$/.test(e.command));
  assert.deepEqual(state.allowed, [], 'the harness never opens the network for muse');

  state.installed.muse = true;
  const logs = [];
  const result = await (await h.startRole(ready.run.slug, 'verifier', { onLog: (l) => logs.push(l) })).done;
  assert.equal(result.agent, 'muse');
  assert.ok(state.ran.includes('exec') && state.ran.includes('--json'));
  assert.ok(logs.some((l) => /muse is not connected to the ServiceNow server/.test(l)));
  assert.ok(logs.some((l) => /not been run end to end/.test(l)));
  // Back to Neon from now on.
  assert.equal((await h.setRoleAgent('verifier', null)).roles.verifier.current, 'agy');
});

test('sandboxesOf lists a run\'s sandboxes without starting them, and checks sign-ins only when asked', async () => {
  const state = { installed: { agy: true }, allowed: [], signedIn: false };
  const sbxFake = shellSbx(state, () => {});
  const { h, calls } = await setup({ sbx: (args, opts) => {
    if (args[0] === 'ls') {
      return { code: 0, stdout: 'SANDBOX AGENT STATUS\n' +
        'sd-equipment-requests-tester-1 codex ○ stopped\nsd-equipment-requests-verifier shell ● running\nsd-equipment-requests-verifier-muse shell ○ stopped\n', stderr: '' };
    }
    return sbxFake(args, opts);
  } });
  const run = await h.createRun({ story: 'Equipment requests', crawl: false });
  const list = await h.sandboxesOf(run.slug);
  assert.ok(!calls.some((c) => c.args[0] === 'exec'), 'nothing is started');
  const verifier = list.find((r) => r.role === 'verifier' && r.agent === 'agy');
  assert.deepEqual({ exists: verifier.exists, status: verifier.status, current: verifier.current, signedIn: verifier.signedIn },
    { exists: true, status: 'running', current: true, signedIn: null });
  assert.ok(list.some((r) => r.role === 'verifier' && r.agent === 'muse' && !r.current && r.status === 'stopped'), 'a sandbox on another agent is listed too');
  assert.equal(list.find((r) => r.role === 'developer').exists, false);

  const checked = await h.sandboxesOf(run.slug, { check: true });
  const v = checked.find((r) => r.role === 'verifier' && r.agent === 'agy');
  assert.equal(v.signedIn, false);
  assert.match(v.command, /^sbx exec -it sd-equipment-requests-verifier \/home\/agent\/\.local\/bin\/agy$/);
  assert.equal(checked.find((r) => r.role === 'tester-1').signedIn, true, 'the fake Codex is signed in');
  assert.equal(checked.find((r) => r.role === 'verifier' && r.agent === 'muse').setUp, false);
  assert.equal(checked.find((r) => r.role === 'developer').signedIn, null, 'a missing sandbox is not checked');
});

test('the instance check reads the build tag and fills the brief with the release and chosen products, never custom apps', () => {
  assert.deepEqual(parseBuildTag('glide-australia-02-11-2026__patch5cw49-11-25-2026'), { family: 'Australia', date: '02-11-2026', patch: 5 });
  assert.deepEqual(parseBuildTag('something else'), { family: null, date: null, patch: null });
  const md = '# Instance check\n\n## Products for this story\n- ITSM Workspace 1.0.0: agents work incidents here\n- x_9999_client_app 1.0: custom\n- Made-up Product 2.0: invented\n- ITSM Workspace 1.0.0: again\n\n## Not readable\n- nothing\n';
  const products = [{ name: 'ITSM Workspace', scope: 'sn_itsm_workspace', version: '1.0.0' }, { name: 'ITSM', scope: 'sn_itsm', version: '2.0' }];
  // Only products in the facts, as name and version: the model's reasons and anything invented stay out of the brief.
  assert.deepEqual(chosenProducts(md, products), ['ITSM Workspace 1.0.0']);
  assert.deepEqual(JSON.parse(factsJson({ release: { family: 'Australia' }, timezone: 'UTC', notReadable: [], products })).products, products);
  const brief = 'Checked by:\n\nRelease family: <from sn_instance_info, e.g. Zurich>\nURLs:\n- none given\n';
  const once = fillBrief(brief, { release: { family: 'Australia', patch: 5 }, products: chosenProducts(md, products) });
  assert.match(once.text, /^Release family: Australia \(patch 5\)$/m);
  assert.match(once.text, /^Installed products:\n- ITSM Workspace 1\.0\.0/m);
  // Filling again replaces the list rather than adding a second one.
  const twice = fillBrief(once.text, { release: { family: 'Australia', patch: 5 }, products: ['Employee Center 6.0'] });
  assert.equal((twice.text.match(/Installed products:/g) || []).length, 1);
  assert.match(twice.text, /- Employee Center 6\.0\n/);
  assert.doesNotMatch(twice.text, /ITSM Workspace/);
});

test('startRole runs the instance check on Sonnet with the facts the harness read, and the crawler waits for it', async () => {
  let roleDir;
  const facts = {
    release: { tag: 'glide-australia-02-11-2026__patch5', family: 'Australia', date: '02-11-2026', patch: 5 },
    timezone: 'Europe/London',
    products: [{ name: 'ITSM Workspace', scope: 'sn_itsm_workspace', version: '1.0.0' }],
    notReadable: [],
  };
  const { h, calls } = await setup({
    instanceFacts: async () => facts,
    sbx: fakeSbx(() => writeFileSync(join(roleDir, 'instance.md'),
      `# Instance check\n\nRelease: Australia (patch 5)\n\n## Products for this story\n- ITSM Workspace 1.0.0: agents work incidents\n- Report for ${HOST}\n\n## Not readable\n- nothing\n`)),
  });
  const run = await h.createRun({ story: 'Leave requests in HR', title: 'Leave requests' });
  roleDir = join(h.ctx.home, '..', 'worktrees', run.slug, 'roles', 'instance-check');
  await h.checkCrawlBrief(run.slug, { name: 'Nivetha' });
  const logs = [];
  const result = await (await h.startRole(run.slug, 'instance-check', { onLog: (l) => logs.push(l) })).done;
  assert.equal(result.code, 0);
  assert.deepEqual(result.problems, []);
  const exec = calls.find((c) => c.args[0] === 'exec' && c.args.includes('claude'));
  assert.equal(exec.args[exec.args.indexOf('--model') + 1], 'claude-sonnet-5-5');
  assert.ok(!calls.some((c) => c.args[0] === 'create' && c.args.includes('kiwi-sn-readonly')), 'the instance check gets no ServiceNow server');
  assert.deepEqual(JSON.parse(await h.readRunFile(run.slug, 'instance.json')), facts);
  const brief = await h.readRunFile(run.slug, 'crawl-brief.md');
  assert.match(brief, /^Release family: Australia \(patch 5\)$/m);
  assert.match(brief, /^- ITSM Workspace 1\.0\.0$/m);
  assert.doesNotMatch(brief, /agents work incidents|Report for/);
  assert.ok(!brief.includes(HOST), 'a line that is not a product never reaches the brief');
  // The brief changed after it was checked, so it needs checking again before the crawl.
  assert.match(brief, /^Checked by:\s*$/m);
  assert.ok(logs.some((l) => /check it again/.test(l)));
  assert.equal((await h.readRun(run.slug)).stage, 'instance-checked');
  await assert.rejects(h.startRole(run.slug, 'crawler'), { code: 'BRIEF_NOT_CHECKED' });
});

test('sandbox names stay apart for runs whose names start the same, and a sandbox of another run is refused', async () => {
  assert.equal(sandboxName('equipment-requests', 'requirements'), 'sd-equipment-requests-requirements', 'short names are unchanged');
  const a = sandboxName('stories-example-itsm-app-example-cla-2', 'requirements');
  const b = sandboxName('stories-example-itsm-app-example-claude', 'requirements');
  assert.notEqual(a, b);
  assert.equal(a, sandboxName('stories-example-itsm-app-example-cla-2', 'requirements'), 'the same run always gets the same name');
  assert.ok(a.length <= 'sd-'.length + 37 + '-requirements'.length);
  const row = (dirs) => `sd-x-requirements   claude   ○ stopped           ${dirs.join(', ')}    2h`;
  assert.equal(sandboxOfOtherRun(row(['C:\\wt\\old\\roles\\requirements', 'C:\\wt\\old\\story:/work', 'C:\\SnowDev:ro']), 'C:\\wt\\new\\roles\\requirements'), true);
  assert.equal(sandboxOfOtherRun(row(['C:\\My Folder\\roles\\requirements', 'C:\\My Folder\\story:/work']), 'c:/my folder/roles/requirements/'), false);
  assert.equal(sandboxOfOtherRun('sd-x-requirements claude', 'C:\\wt'), false, 'no folders listed: nothing to compare');

  // A sandbox with this name already exists, but with another run's folders attached.
  let runDir;
  const base = fakeSbx(() => writeFileSync(join(runDir, 'acceptance.md'), ACCEPTANCE));
  let lsRow = null;
  const { h, calls } = await setup({ sbx: (args, opts) => (args[0] === 'ls' && lsRow ? { code: 0, stdout: `SANDBOX AGENT STATUS WORKSPACE\n${lsRow}`, stderr: '' } : base(args, opts)) });
  const run = await h.createRun({ story: 'Equipment requests', crawl: false });
  runDir = run.dir;
  await (await h.startRole(run.slug, 'requirements')).done;
  const roleDir = calls.find((c) => c.args[0] === 'create').args[6];
  lsRow = `sd-equipment-requests-requirements   claude   ○ stopped           C:\\elsewhere\\roles\\requirements, C:\\elsewhere\\story:/work    2h`;
  await assert.rejects((await h.startRole(run.slug, 'requirements')).done, { code: 'SANDBOX_OF_OTHER_RUN' });
  // Its own folders: reused as before.
  lsRow = `sd-equipment-requests-requirements   claude   ○ stopped           ${roleDir}, C:\\wt\\story:/work    2h`;
  assert.equal((await (await h.startRole(run.slug, 'requirements')).done).code, 0);
});

test('a run chooses the model for a role: it reaches the command line, is recorded, and must suit the agent', async () => {
  let runDir;
  const { h, calls } = await setup({ sbx: fakeSbx(() => writeFileSync(join(runDir, 'acceptance.md'), ACCEPTANCE)) });
  const run = await h.createRun({ story: 'Equipment requests', crawl: false });
  runDir = run.dir;
  const agentRun = () => calls.filter((c) => c.args[0] === 'exec' && c.args.includes('-p')).at(-1).args;

  // The models on offer come from the harness, per agent.
  const ra = await h.roleAgents();
  assert.deepEqual(ra.about.claude.models.map((m) => m.id), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']);
  assert.deepEqual(ra.about.agy.models, []);
  assert.equal(ra.roles['instance-check'].model, 'claude-sonnet-5-5');
  assert.equal(ra.roles.requirements.model, null);

  // No choice: the role's default, so no --model for requirements.
  assert.equal((await (await h.startRole(run.slug, 'requirements')).done).code, 0);
  assert.ok(!agentRun().includes('--model'));
  assert.equal((await h.readRun(run.slug)).roles.requirements.model, null);

  // Haiku for this run's requirements role.
  assert.deepEqual(await h.setRunModel(run.slug, 'requirements', 'claude-haiku-5-5'), { requirements: 'claude-haiku-5-5' });
  const logs = [];
  const result = await (await h.startRole(run.slug, 'requirements', { onLog: (l) => logs.push(l) })).done;
  assert.equal(result.model, 'claude-haiku-5-5');
  const args = agentRun();
  assert.equal(args[args.indexOf('--model') + 1], 'claude-haiku-5-5');
  assert.equal((await h.readRun(run.slug)).roles.requirements.model, 'claude-haiku-5-5');
  assert.equal(JSON.parse(readFileSync(join(runDir, 'usage-requirements.json'), 'utf8')).model_requested, 'claude-haiku-5-5');
  assert.ok(logs.some((l) => /model: claude-haiku-5-5 \(chosen for this run\)/.test(l)));

  // A model no agent offers is refused; one for another agent is refused at the start, before anything runs.
  await assert.rejects(h.setRunModel(run.slug, 'requirements', 'gpt-made-up'), { code: 'BAD_INPUT' });
  await assert.rejects(h.setRunModel(run.slug, 'nobody', null), { code: 'BAD_INPUT' });
  await h.setRunModel(run.slug, 'requirements', 'gpt-6-sol');
  const before = calls.length;
  await assert.rejects(h.startRole(run.slug, 'requirements'), { code: 'MODEL_NOT_FOR_AGENT' });
  assert.equal(calls.length, before, 'nothing ran');

  // A one-run switch to an agent without the chosen model (out of tokens: "Start again on Codex") runs on that agent's
  // default, says so, and keeps the choice.
  await h.setRunModel(run.slug, 'requirements', 'claude-opus-5-5');
  const switched = [];
  const once = await (await h.startRole(run.slug, 'requirements', { agent: 'codex', onLog: (l) => switched.push(l) })).done;
  assert.equal(once.code, 0);
  assert.equal(once.model, null);
  const codexRun = calls.filter((c) => c.args[0] === 'exec' && c.args.includes('codex') && c.args.includes('--json')).at(-1).args;
  assert.ok(!codexRun.includes('-m') && !codexRun.includes('claude-opus-5-5'));
  assert.ok(switched.some((l) => /doesn't offer claude-opus-5-5/.test(l)));
  assert.deepEqual((await h.readRun(run.slug)).models, { requirements: 'claude-opus-5-5' });

  // Cleared: back to the default.
  assert.deepEqual(await h.setRunModel(run.slug, 'requirements', null), {});
  assert.equal((await (await h.startRole(run.slug, 'requirements')).done).code, 0);
  assert.ok(!agentRun().includes('--model'));

  // Codex takes -m; agy keeps its own model; the list never offers agy another.
  assert.deepEqual(agentCommand('codex', 'x', { model: 'gpt-6-sol' }).slice(-3), ['-m', 'gpt-6-sol', 'x']);
  assert.ok(!agentCommand('codex', 'x').includes('-m'));
  assert.ok(agentCommand('agy', 'x', { model: 'claude-opus-5-5' }).includes(AGENT_SPECS.agy.model));
});

const AUTH_LIST = '[now-sdk] Listing all credentials: \n[pdi]\n      host = https://dev000000.service-now.com\n      type = basic\n' +
  '      default = No\n*[uat]\n      host = https://uat000000.service-now.com\n      type = oauth\n      default = Yes\n';

test('installTree installs a clean worktree with the configured alias, only on the instance the guard checked', async () => {
  let guard = { host: HOST };
  let installCode = 0;
  let lockLacksThisPlatform = false;
  const npmRuns = [];
  const { h, calls, base } = await setup({
    extra: { installGuard: async () => { if (guard instanceof Error) throw guard; return guard; } },
    host: async (cmd, args, opts) => {
      // npm ci in the host copy: puts a now-sdk there.
      if ((cmd === 'npm' || /npm-cli\.js$/.test(args[0] || '')) && args.includes('ci')) {
        npmRuns.push(opts.cwd);
        put(opts.cwd, 'node_modules/@servicenow/sdk/bin/index.js', '// now-sdk for this computer');
        const other = process.platform === 'linux' ? 'win32' : 'linux';
        put(opts.cwd, `node_modules/@napi-rs/keyring-${lockLacksThisPlatform ? other : process.platform}-x64/package.json`, '{}');
        return { code: 0, stdout: 'added 1 package', stderr: '' };
      }
      if (args.includes('auth') && args.includes('--list')) return { code: 0, stdout: AUTH_LIST, stderr: '' };
      if (args.includes('install')) return { code: installCode, stdout: 'installed', stderr: installCode ? 'boom' : '' };
      return null;
    },
  });
  const run = await signedRun(h);
  const dev = join(base, 'worktrees', run.slug, 'dev');
  const installs = () => calls.filter((c) => c.args.includes('install'));

  await assert.rejects(h.installTree(run.slug, { name: 'Sam' }), { code: 'NO_SDK_ALIAS' });
  await h.saveSettings({ sdkAlias: 'pdi' });
  await assert.rejects(h.installTree(run.slug, { name: 'Sam' }), { code: 'NO_SDK' });
  // The developer's build: its package files, and node_modules its Linux sandbox installed (no Windows parts).
  put(dev, 'package.json', '{ "name": "app", "dependencies": { "@servicenow/sdk": "4.14.2" } }\n');
  put(dev, 'package-lock.json', '{ "lockfileVersion": 3 }\n');
  put(dev, '.gitignore', 'node_modules/\n');
  await commitAll(dev, 'packages');
  put(dev, 'node_modules/@servicenow/sdk/bin/index.js', '// now-sdk the sandbox installed');
  put(dev, 'node_modules/@napi-rs/keyring-linux-x64-gnu/index.js', '');

  // The alias must install to the instance the guard checks, and the guard must pass.
  await h.saveSettings({ sdkAlias: 'uat' });
  await assert.rejects(h.installTree(run.slug, { name: 'Sam' }), { code: 'ALIAS_MISMATCH' });
  await h.saveSettings({ sdkAlias: 'nope' });
  await assert.rejects(h.installTree(run.slug, { name: 'Sam' }), { code: 'NO_SDK_ALIAS' });
  await h.saveSettings({ sdkAlias: 'pdi' });
  guard = Object.assign(new Error('production'), { code: 'PRODUCTION' });
  await assert.rejects(h.installTree(run.slug, { name: 'Sam' }), { code: 'PRODUCTION' });
  guard = { host: `https://${HOST.toUpperCase()}/` };
  assert.deepEqual(await h.installTarget(run.slug), { alias: 'pdi', aliasHost: HOST, host: HOST });

  // A dirty tree matches no commit.
  put(dev, 'src/fluent/x.now.ts', '// x');
  await assert.rejects(h.installTree(run.slug, { name: 'Sam' }), { code: 'DIRTY' });
  await commitAll(dev, 'x');
  assert.equal(installs().length, 0, 'nothing was installed by a refused call');

  // A failed install records nothing.
  installCode = 1;
  await assert.rejects(h.installTree(run.slug, { name: 'Sam' }), { code: 'INSTALL_FAILED' });
  assert.equal((await h.readRun(run.slug)).installs.length, 0);

  // A confirmed target that changed is refused.
  installCode = 0;
  await assert.rejects(h.installTree(run.slug, { name: 'Sam', expect: { alias: 'pdi', host: 'other.service-now.com' } }), { code: 'TARGET_CHANGED' });
  // Turned on before the target was known: it stops to have it confirmed, and installs nothing.
  await assert.rejects(h.installTree(run.slug, { name: 'Sam', expect: { alias: null, host: null } }), { code: 'TARGET_CHANGED', message: /before the install target was known/ });
  assert.equal(installs().length, 1, 'only the failed install ran');

  const logs = [];
  const entry = await h.installTree(run.slug, { name: 'Sam', automatic: 'Sam', expect: { alias: 'pdi', host: HOST }, onLog: (l) => logs.push(l) });
  const call = installs().at(-1);
  assert.deepEqual(call.args.slice(-3), ['install', '--auth', 'pdi']);
  assert.equal(entry.tree, 'dev');
  assert.equal(entry.automatic, 'Sam');
  assert.equal((await h.readRun(run.slug)).installs.at(-1).automatic, 'Sam');
  assert.ok(logs.some((l) => /now-sdk install --auth pdi .*automatic/.test(l)));

  // now-sdk ran from this computer's own copy, never the worktree's (sandbox-installed) one, with the worktree as
  // its project; npm ci ran once in that copy for this lock file.
  const sdkCalls = calls.filter((c) => c.cmd === process.execPath && /sdk[\\/]bin[\\/]index\.js$/.test(c.args[0] || ''));
  assert.ok(sdkCalls.length > 0);
  const hostCopy = join(base, 'home', 'host-sdk', run.slug, 'dev');
  assert.ok(sdkCalls.every((c) => c.args[0].startsWith(hostCopy)), sdkCalls.map((c) => c.args[0]).join(' '));
  assert.deepEqual(npmRuns, [hostCopy]);
  assert.equal(readFileSync(join(hostCopy, 'package-lock.json'), 'utf8'), '{ "lockfileVersion": 3 }\n');
  // A new lock file: npm ci again before the next install.
  put(dev, 'package-lock.json', '{ "lockfileVersion": 3, "packages": {} }\n');
  await commitAll(dev, 'lock');
  await h.installTree(run.slug, { name: 'Sam' });
  assert.equal(npmRuns.length, 2);

  // A lock file without this computer's native packages (npm/cli#4828): refused, nothing installed, not cached.
  rmSync(hostCopy, { recursive: true, force: true });
  lockLacksThisPlatform = true;
  const before = installs().length;
  await assert.rejects(h.installTree(run.slug, { name: 'Sam' }), { code: 'NO_SDK', message: /no native packages for this computer/ });
  assert.equal(installs().length, before);
  assert.equal(existsSync(join(hostCopy, '.stamp')), false);
  lockLacksThisPlatform = false;
  await h.installTree(run.slug, { name: 'Sam' });
  assert.equal(npmRuns.length, 4, 'tried again, then installed');
});

test('foreignNative: packages a sandbox installed for another platform are found; this platform\'s, or none, are fine', () => {
  const dir = mkdtempSync(join(tmpdir(), 'snowdev-native-'));
  assert.equal(foreignNative(dir), null, 'no node_modules');
  put(dir, 'node_modules/@servicenow/sdk/package.json', '{}');
  assert.equal(foreignNative(dir), null, 'no native parts at all');
  const other = process.platform === 'linux' ? 'win32' : 'linux';
  put(dir, `node_modules/@napi-rs/keyring-${other}-x64-gnu/package.json`, '{}');
  put(dir, `node_modules/@swc/core-${other}-x64-gnu/package.json`, '{}');
  assert.deepEqual(foreignNative(dir), [`@napi-rs/keyring-${other}-x64-gnu`, `@swc/core-${other}-x64-gnu`]);
  put(dir, `node_modules/@swc/core-${process.platform}-${process.arch}/package.json`, '{}');
  assert.equal(foreignNative(dir), null, 'this platform\'s part is there too');
});

test('ghRepoOf reads the GitHub repository from https, ssh and scp-style remotes, and nothing from a path', () => {
  assert.equal(auto.ghRepoOf('https://github.com/owner/app.git'), 'owner/app');
  assert.equal(auto.ghRepoOf('https://github.com/owner/app'), 'owner/app');
  assert.equal(auto.ghRepoOf('git@github.com:owner/app.git'), 'owner/app');
  assert.equal(auto.ghRepoOf('ssh://git@github.com/owner/app.git'), 'owner/app');
  assert.equal(auto.ghRepoOf('https://git.example.com/team/app.git'), 'git.example.com/team/app');
  assert.equal(auto.ghRepoOf('C:\\repos\\origin.git'), null);
  assert.equal(auto.ghRepoOf('/srv/git/origin.git'), null);
  assert.equal(auto.ghRepoOf(''), null);
});

test('openPr pushes the pr branch to origin and opens or reuses its pull request; auto-advance is recorded', async () => {
  let openUrl = '';
  let bare = null;
  const ORIGIN = 'https://github.com/owner/app.git';
  const { h, calls, base, app } = await setup({
    push: (args) => args.map((a) => (a === 'origin' ? bare : a)),
    host: async (cmd, args) => {
      if (cmd !== 'gh') return null;
      if (args[1] === 'list') return { code: 0, stdout: openUrl, stderr: '' };
      if (args[1] === 'create') { openUrl = 'https://github.com/owner/app/pull/7'; return { code: 0, stdout: `${openUrl}\n`, stderr: '' }; }
      return null;
    },
  });
  // origin names a GitHub repository; its pushes go to a bare repository here, with the app's branch as its default.
  bare = join(base, 'origin.git');
  await realExec('git', ['init', '--bare', bare]);
  await realExec('git', ['-C', app, 'remote', 'add', 'origin', ORIGIN]);
  const main = (await realExec('git', ['-C', app, 'rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  await realExec('git', ['-C', app, 'push', '-q', bare, main]);
  await realExec('git', ['-C', app, 'update-ref', `refs/remotes/origin/${main}`, main]);
  await realExec('git', ['-C', app, 'remote', 'set-head', 'origin', main]);

  const run = await signedRun(h);
  await assert.rejects(h.openPr(run.slug), { code: 'NO_BRANCH' });
  await h.mergeRun(run.slug);
  assert.deepEqual(await h.prTargetOf(run.slug), { remote: ORIGIN, repo: 'owner/app', base: main, branch: `story/${run.slug}-pr` });
  // Refusals push nothing and open nothing: another remote than confirmed, none confirmed, a dirty tree.
  const pushes = () => calls.filter((c) => c.cmd === 'git' && c.args.includes('push') || c.cmd === 'gh' && c.args[1] === 'create');
  await assert.rejects(h.openPr(run.slug, { expect: { remote: 'https://github.com/someone/else.git' } }), { code: 'TARGET_CHANGED' });
  await assert.rejects(h.openPr(run.slug, { expect: { remote: null } }), { code: 'TARGET_CHANGED', message: /before the remote was known/ });
  const prTree = join(base, 'worktrees', run.slug, 'pr');
  put(prTree, 'src/fluent/y.now.ts', '// y');
  await assert.rejects(h.openPr(run.slug), { code: 'DIRTY' });
  rmSync(join(prTree, 'src', 'fluent', 'y.now.ts'));
  // origin that isn't GitHub, or pushes elsewhere than it fetches from: gh couldn't be pinned to it.
  await realExec('git', ['-C', app, 'remote', 'set-url', '--push', 'origin', 'https://github.com/someone/else.git']);
  await assert.rejects(h.openPr(run.slug), { code: 'NO_REMOTE', message: /pushes to/ });
  await realExec('git', ['-C', app, 'remote', 'set-url', '--delete', '--push', 'origin', 'https://github.com/someone/else.git']);
  // The same repository fetched over https and pushed over ssh is fine.
  await realExec('git', ['-C', app, 'remote', 'set-url', '--push', 'origin', 'git@github.com:owner/app.git']);
  assert.equal((await h.prTargetOf(run.slug)).repo, 'owner/app');
  await realExec('git', ['-C', app, 'remote', 'set-url', '--delete', '--push', 'origin', 'git@github.com:owner/app.git']);
  await realExec('git', ['-C', app, 'remote', 'set-url', 'origin', bare]);
  await assert.rejects(h.openPr(run.slug), { code: 'NO_REMOTE', message: /isn't a GitHub repository/ });
  await realExec('git', ['-C', app, 'remote', 'set-url', 'origin', ORIGIN]);
  assert.equal(pushes().length, 0, 'a refused call pushed nothing and opened nothing');

  const pr = await h.openPr(run.slug, { automatic: 'Sam' });
  assert.equal(pr.url, 'https://github.com/owner/app/pull/7');
  assert.equal((await realExec('git', ['-C', bare, 'rev-parse', '--verify', `refs/heads/story/${run.slug}-pr`])).code, 0, 'the branch is on origin');
  const create = calls.find((c) => c.cmd === 'gh' && c.args[1] === 'create');
  // gh is pinned to origin's repository, so another remote can't take the pull request.
  assert.deepEqual(create.args.slice(2, 8), ['--repo', 'owner/app', '--base', main, '--head', `story/${run.slug}-pr`]);
  assert.ok(calls.filter((c) => c.cmd === 'gh').every((c) => c.args.includes('--repo')));
  assert.match(create.args.at(-1), /auto-advance \(turned on by Sam\)/);
  assert.equal((await h.readRun(run.slug)).pr.automatic, 'Sam');
  assert.ok(existsSync(join(base, 'worktrees', run.slug, 'pr', '.kiwi', 'runs', run.slug, 'diff.patch')));

  // A second call reuses the open pull request.
  const creates = calls.filter((c) => c.args[1] === 'create').length;
  await h.openPr(run.slug);
  assert.equal(calls.filter((c) => c.args[1] === 'create').length, creates);

  // Auto-advance: who turned it on, what they confirmed, and each automatic step.
  await assert.rejects(h.setAutoAdvance(run.slug, { on: true }), { code: 'BAD_INPUT' });
  const on = await h.setAutoAdvance(run.slug, { on: true, name: 'Sam', verifier: true, alias: 'pdi', host: HOST, remote: ORIGIN });
  assert.deepEqual({ on: on.on, by: on.by, verifier: on.verifier, alias: on.alias }, { on: true, by: 'Sam', verifier: true, alias: 'pdi' });
  await h.noteAutoStep(run.slug, { step: 'install dev', detail: 'abc' });
  await h.setAutoAdvance(run.slug, { on: false, name: 'Sam' });
  const r = await h.readRun(run.slug);
  assert.equal(r.autoAdvance.on, false);
  assert.deepEqual(r.autoLog.map((x) => [x.step, x.by]), [['turned on', 'Sam'], ['install dev', 'Sam'], ['turned off', 'Sam']]);
});
