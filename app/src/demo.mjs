// Demo mode: the real harness, over a temporary home, a temporary app repo and a fake `exec` for everything but git.
// So every screen can be shown without a ServiceNow instance, Docker Sandboxes or an agent: the fake sbx keeps its
// own list of servers and sandboxes, and a fake agent run streams made-up lines and writes the files a real role
// would. Nothing here touches ~/.kiwistack or the real sbx.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHarness } from '../../harness/index.mjs';
import { REPO_ROOT, realExec } from '../../harness/src/base.mjs';
import { sandboxName } from '../../harness/src/roles.mjs';
import { commitRunFolder, runPaths, updateMeta } from '../../harness/src/runs.mjs';
import { createRoleLogs } from './role-logs.mjs';

export const DEMO_HOST = 'dev000000.service-now.com';
export const DEMO_SCOPE = 'x_demo_equipment';

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const fail = (stderr) => ({ code: 1, stdout: '', stderr });
const serverScript = (kiwiRoot) => join(kiwiRoot, 'plugins', 'kiwistack', 'mcp', 'servicenow', 'src', 'index.mjs');

export const SAMPLE_ACCEPTANCE = (title) => `# Acceptance: ${title}

Signed off:

## Criteria
### AC1 A requester sees only their own requests
- Given: two employees, each with one open request
- When: the first employee opens "My requests"
- Then: only their own request shows, with its state and the date it was raised
- Definition: "open" means any state before Closed or Cancelled
- Fact: x_demo_request has opened_by and state
- Requirement: story
- Reach: n/a

### AC2 A request over the spending limit goes to a second approver
- Given: a request with a total cost of 2,500
- When: the line manager approves it
- Then: it waits for the cost-centre owner's approval before it is fulfilled
- Definition: the spending limit is 2,000 in the requester's currency
- Fact: approvals are sysapproval_approver records
- Requirement: R2
- Reach: app-only, the second approval applies to this app's requests, not every approval on the instance

### AC3 A cost centre is required to submit
- Given: the request form
- When: the employee submits it without a cost centre
- Then: the form is not submitted and says which field is missing
- Definition: none
- Fact: none
- Requirement: R1
- Reach: app-only, the mandatory cost centre is on this app's form, not the platform's other forms

## Not in this story
- Reporting on request volumes.

## Open questions
- Who approves when the cost-centre owner is the requester?
- Should a cancelled request free its stock straight away?
`;

// The run files below follow the shapes the proof check reads (plugins/kiwistack/scripts/check-run.mjs), so a demo
// story can pass it: every requirement cites a page that was read and has a Confirm line, recon covers it and
// decisions adopts it, and every finding has a Proof line.
/** The now-sdk demo mode runs: no file, the demo's exec answers for it. */
const DEMO_SDK = 'now-sdk (demo)';
/** The demo app repository's origin: made up, and never contacted. */
export const DEMO_ORIGIN = 'https://github.com/example/kiwistack-demo-app.git';

/** What the instance check "reads" in demo mode: no instance is touched (ctx.instanceFacts replaces the read). */
export const DEMO_FACTS = {
  release: { tag: 'glide-australia-02-11-2026__patch5', family: 'Australia', date: '02-11-2026', patch: 5 },
  timezone: 'Europe/London',
  products: [
    { name: 'Service Catalog', scope: 'sn_sc', version: '28.1.0' },
    { name: 'Employee Center', scope: 'sn_ex_sp', version: '6.0.2' },
    { name: 'Hardware Asset Management', scope: 'sn_hamp', version: '12.4.0' },
    { name: 'ITSM Workspace', scope: 'sn_itsm_workspace', version: '7.1.0' },
    { name: 'Virtual Agent', scope: 'sn_va', version: '9.0.3' },
  ],
  notReadable: [],
};
const INSTANCE_MD = `# Instance check

Release: Australia (patch 5), built 02-11-2026
Time zone: Europe/London
Products active: 5

## Products for this story
- Service Catalog 28.1.0: the request form and its approvals run on it
- Hardware Asset Management 12.4.0: laptops are hardware assets with models and stock
- Employee Center 6.0.2: where employees open and follow their requests

## Not readable
- nothing
`;

const REQUIREMENTS = (title) => `# Requirements: ${title}

## Problem

Requests are approved in email, so nobody can tell which ones were approved, by whom, or against which limit.

## Requirements

### R1 Every request names a cost centre
- Source: https://example.org/finance/cost-centres
- Confirm: the request table has a cost centre field, and it is mandatory on the form.

### R2 Spending over the limit needs a second approval
- Source: https://example.org/finance/approval-limits
- Confirm: an approval rule exists for amounts over the limit, with a second approver.

### R3 Employees can see the state of their own requests
- Source: https://example.org/assets/refresh-policy
- Confirm: the portal lists requests opened by the signed-in user, with their state.

## Not found

- Who may change an approval limit: no page that was read says.

## Pages read

- https://example.org/finance/cost-centres
- https://example.org/finance/approval-limits
- https://example.org/assets/refresh-policy
`;

const RECON = (title) => `# Recon: ${title}

## Facts

- x_demo_request has opened_by, state and cost_centre.
- Approvals use sysapproval_approver.

## Counts

| What | Count |
| --- | --- |
| x_demo_request records | 214 |
| Open requests | 37 |

## Requirements

- R1: cost_centre exists on x_demo_request and is mandatory on the form.
- R2: no approval rule for the second approval yet: the build adds one.
- R3: the portal's "My requests" list already filters on opened_by.
`;

const DOMAIN = (title) => `# Domain: ${title}

## Definitions

- Open: any state before Closed or Cancelled.
- Over the limit: an amount above the cost centre's approval limit.
`;

const DECISIONS = (title) => `# Decisions: ${title}

R1: adopt (the finance policy requires it)
R2: adopt (the approval limits page sets it)
R3: adopt (the portal already has the list; the build only checks it)
`;

const QA = (title) => `# QA: ${title}

## ATF
- AC1 passed
- AC2 passed
- AC3 passed

## Counts

| What | Expected | Found | Match |
| --- | --- | --- | --- |
| Open requests | 37 | 37 | yes |

## States

- A request over the limit waits for its second approval.

## Findings

- None

## Update set

Source audit: ALL_IN_SOURCE
`;

/** What each fake agent says and does. `files` are written when the run ends, relative to the run's worktrees root. */
function script(role, slug, title) {
  const run = (tree) => join(tree, '.kiwi', 'runs', slug);
  const claude = (steps) => [
    { type: 'system', subtype: 'init', model: 'claude-opus-5-5', tools: ['Read', 'Write', 'Bash'] },
    ...steps.map((s) => (typeof s === 'string'
      ? { type: 'assistant', message: { content: [{ type: 'text', text: s }] } }
      : { type: 'assistant', message: { content: [{ type: 'tool_use', name: s[0], input: s[1] }] } })),
    { type: 'result', subtype: 'success', duration_ms: 182_000, num_turns: steps.length + 2, total_cost_usd: 1.84, usage: { input_tokens: 48_210, output_tokens: 6_034, cache_read_input_tokens: 120_400 } },
  ];
  const codex = (steps) => [
    { type: 'thread.started', thread_id: 'demo' },
    { type: 'turn.started' },
    ...steps.map((s) => (typeof s === 'string'
      ? { type: 'item.completed', item: { type: 'agent_message', text: s } }
      : { type: 'item.completed', item: s })),
    { type: 'turn.completed', usage: { input_tokens: 61_000, cached_input_tokens: 40_000, output_tokens: 7_500 } },
  ];
  switch (role) {
    case 'instance-check': return {
      lines: [
        { type: 'system', subtype: 'init', model: 'claude-sonnet-5-5', tools: ['Read', 'Grep', 'Write'] },
        { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'instance.json' } }] } },
        { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: 'Catalog|Asset|Employee', path: 'instance.json' } }] } },
        { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'instance.md' } }] } },
        { type: 'assistant', message: { content: [{ type: 'text', text: 'Australia (patch 5); 3 products chosen.' }] } },
        { type: 'result', subtype: 'success', duration_ms: 41_000, num_turns: 8, total_cost_usd: 0.13, usage: { input_tokens: 21_400, output_tokens: 1_210, cache_read_input_tokens: 30_100 } },
      ],
      files: { [join('roles', 'instance-check', 'instance.md')]: INSTANCE_MD },
    };
    case 'crawler': return {
      lines: claude([
        ['Read', { file_path: '/work/roles/crawler/CLAUDE.md' }],
        ['Read', { file_path: 'crawl-brief.md' }],
        'The brief names two pages. I will read those first, then look for the finance rules they point to.',
        ['mcp__firecrawl__firecrawl_scrape', { url: 'https://example.org/finance/cost-centres' }],
        ['mcp__firecrawl__firecrawl_scrape', { url: 'https://example.org/finance/approval-limits' }],
        ['mcp__firecrawl__firecrawl_search', { query: 'ServiceNow request fulfillment approvals' }],
        ['Write', { file_path: 'requirements.md' }],
        'Wrote three requirements, each with the page it came from.',
      ]),
      files: { [join('roles', 'crawler', 'requirements.md')]: REQUIREMENTS(title) },
    };
    case 'requirements': return {
      lines: claude([
        ['Read', { file_path: '/work/roles/requirements/CLAUDE.md' }],
        ['Read', { file_path: '/work/.kiwi/runs/x/requirements.md' }],
        ['mcp__kiwi-sn-readonly__sn_schema', { table: 'x_demo_request' }],
        ['mcp__kiwi-sn-readonly__sn_query', { table: 'sysapproval_approver' }],
        'The request table already has opened_by and state, so "my requests" needs no new field.',
        ['Write', { file_path: 'recon.md' }],
        ['Write', { file_path: 'acceptance.md' }],
        'acceptance.md has three criteria and two open questions for the person who signs off.',
      ]),
      files: {
        [join('story', '.kiwi', 'runs', slug, 'recon.md')]: RECON(title),
        [join('story', '.kiwi', 'runs', slug, 'domain.md')]: DOMAIN(title),
        [join('story', '.kiwi', 'runs', slug, 'decisions.md')]: DECISIONS(title),
        [join('story', '.kiwi', 'runs', slug, 'acceptance.md')]: SAMPLE_ACCEPTANCE(title),
      },
    };
    case 'developer': return {
      lines: claude([
        ['Read', { file_path: '/work/roles/developer/CLAUDE.md' }],
        ['Read', { file_path: '/work/.kiwi/runs/x/acceptance.md' }],
        'Building AC1 first: a "My requests" list filtered to the signed-in user.',
        ['Write', { file_path: '/work/src/fluent/tables/request.now.ts' }],
        ['Bash', { command: 'npx now-sdk build' }],
        ['mcp__kiwi-sn-bench__sn_update_set', { action: 'current' }],
        ['Bash', { command: 'npx now-sdk install' }],
        ['Write', { file_path: '/work/.kiwi/runs/x/build.md' }],
        'Built and installed to the dev instance. build.md lists every record.',
      ]),
      files: {
        [join('dev', 'src', 'fluent', 'tables', 'request.now.ts')]: '// Demo build output.\nexport {};\n',
        [join('dev', '.kiwi', 'runs', slug, 'build.md')]: `# Build: ${title}\n\n## Built\n\n- Table x_demo_request: list view "My requests".\n- Business rule: second approval over 2,000.\n`,
      },
    };
    case 'tester-1': return {
      lines: codex([
        { type: 'command_execution', command: "bash -lc 'cat AGENTS.md'", exit_code: 0 },
        { type: 'command_execution', command: "bash -lc 'cat /work/.kiwi/runs/x/acceptance.md'", exit_code: 0 },
        'Writing one ATF test per criterion, from acceptance.md only.',
        { type: 'mcp_tool_call', server: 'kiwi-sn-tester', tool: 'sn_schema' },
        { type: 'file_change', changes: [{ path: '/work/src/fluent/acceptance/ac1.now.ts', kind: 'add' }, { path: '/work/src/fluent/acceptance/ac2.now.ts', kind: 'add' }] },
        { type: 'file_change', changes: [{ path: '/work/.kiwi/runs/x/tests.md', kind: 'add' }] },
        'tests.md lists the three tests and what each one proves.',
      ]),
      files: {
        [join('acceptance', 'src', 'fluent', 'acceptance', 'ac1.now.ts')]: '// Demo acceptance test for AC1.\nexport {};\n',
        [join('acceptance', '.kiwi', 'runs', slug, 'tests.md')]: `# Tests: ${title}\n\n| Criterion | Test |\n| --- | --- |\n| AC1 | ac1.now.ts |\n| AC2 | ac2.now.ts |\n| AC3 | ac3.now.ts |\n`,
      },
    };
    case 'verifier': return {
      lines: [
        { event: 'init', conversation_id: 'demo' },
        { event: 'result', result: { status: 'SUCCESS', response: 'Wrote verify.md.', duration_seconds: 214, num_turns: 9, usage: { input_tokens: 38_400, output_tokens: 5_120, thinking_tokens: 2_870, cache_read_tokens: 21_000, total_tokens: 43_520 } } },
      ],
      files: { [join('pr', '.kiwi', 'runs', slug, 'verify.md')]: VERIFY(title) },
    };
    case 'tester-2': return {
      lines: codex([
        { type: 'mcp_tool_call', server: 'kiwi-sn-tester', tool: 'sn_atf_run_suite' },
        'All three acceptance tests passed on the merged build.',
      ]),
      files: { [join('pr', '.kiwi', 'runs', slug, 'qa.md')]: QA(title) },
    };
    case 'reviewer': return {
      lines: codex([
        { type: 'command_execution', command: 'git diff main...HEAD' },
        'Read diff.patch and the run folder. Wrote review.md, security.md and slop.md.',
      ]),
      files: {
        [join('pr', '.kiwi', 'runs', slug, 'review.md')]: `# Review: ${title}\n\n## Verdict\nShip with fixes\n\n## Findings\n\n### F1 (should) The approval stages have no names\n- Proof: the flow's two approval steps are both labelled "Approval" in the diff.\n`,
        [join('pr', '.kiwi', 'runs', slug, 'security.md')]: `# Security: ${title}\n\n## Verdict\nSafe\n\n## Fixes\n- None\n`,
        [join('pr', '.kiwi', 'runs', slug, 'slop.md')]: `# Slop: ${title}\n\n## Verdict\nClean\n\n## Findings\n- None\n`,
      },
    };
    default: return { lines: codex(['Nothing to do in the demo.']), files: {} };
  }
}

/** The verifier's report: AC2's test passes without ever approving anything. */
export const VERIFY = (title) => `# Verification: ${title}

Verdict: 2 of 3 passing tests prove their criterion

| Criterion | Test | Result | Why, in one line |
| --- | --- | --- | --- |
| AC1 | src/fluent/acceptance/ac1.now.ts | proves | submits as two users and checks each sees only their own request |
| AC2 | src/fluent/acceptance/ac2.now.ts | doesn't prove | sets the approval state directly instead of approving as the second approver |
| AC3 | src/fluent/acceptance/ac3.now.ts | proves | opens the list as the requester and checks the state column |

## Findings
### V1 (must) AC2's test never approves the request
- Where: src/fluent/acceptance/ac2.now.ts, step 4
- Proof: the step sets approval = approved on the record; no approver acts on it.
- Expected: the second approver opens the approval and approves it, and the request moves on.
- Fix: impersonate the second approver and approve through the approval record.

## Not proven
- AC3 may pass on an empty list; the test data always has one request.
`;

/** The fake sbx: servers, sandboxes and agent runs, kept in memory. */
function fakeSbx({ settings, delay }) {
  const servers = new Map();
  const sandboxes = new Set();
  // Each sandbox's sbx agent (claude, codex or shell) for sbx ls, and the ones that are stopped.
  const kinds = new Map();
  const stopped = new Set();
  // Gemini (agy) sandboxes: the first check finds it not signed in, as a new sandbox would be; after that it is, as if
  // the person had signed in from a terminal. Muse is never installed, so it always needs setting up by hand.
  const agyAsked = new Set();
  const withNode = new Set();
  const running = new Map();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  const inspectLine = (name, mode, filesRoot, script = serverScript(settings().kiwiRoot)) =>
    `    Name:      ${name}\n    Command:   node ${script} --mode=${mode} --files-root=${filesRoot} --sandbox-root=${settings().sandboxRoot}\n`;

  function seedServers() {
    const s = settings();
    servers.set('kiwi-sn-readonly', inspectLine('kiwi-sn-readonly', 'readonly', s.appRepo));
    // The registration that broke for real: sbx was given empty variables, so the path is relative and --files-root empty.
    servers.set('kiwi-sn-bench', '    Name:      kiwi-sn-bench\n    Command:   node \\plugins\\kiwistack\\mcp\\servicenow\\src\\index.mjs --mode=bench --files-root= --sandbox-root=/work\n');
    servers.set('firecrawl', '    Name:      firecrawl\n    Command:   npx -y firecrawl-mcp\n');
  }

  /** Finds the run a sandbox belongs to, from its name. */
  function runOf(name) {
    const { worktrees } = settings();
    const roles = ['instance-check', 'tester-1', 'tester-2', 'crawler', 'requirements', 'developer', 'reviewer', 'verifier'];
    for (const d of existsSync(worktrees) ? readdirSync(worktrees) : []) {
      for (const role of roles) {
        for (const agent of [undefined, 'claude', 'codex', 'agy', 'muse']) {
          if (sandboxName(d, role, agent) === name) return { role, slug: d };
        }
      }
    }
    return { role: null, slug: null };
  }

  async function agent(name, opts, model = null) {
    const { role, slug } = runOf(name);
    if (!slug) return fail(`demo: no run for sandbox ${name}`);
    const root = join(settings().worktrees, slug);
    let title = slug;
    try { title = JSON.parse(readFileSync(join(root, 'run.json'), 'utf8')).title; } catch { /* keep the slug */ }
    const { lines, files } = script(role, slug, title);
    let killed = false;
    let wake = () => {};
    const kill = () => { killed = true; wake(); };
    running.set(name, kill);
    opts.onSpawn?.({ kill });
    try {
      for (const o of lines) {
        await new Promise((r) => { wake = r; setTimeout(r, delay); });
        if (killed) return { code: 137, stdout: '', stderr: 'stopped' };
        // A Claude run says its model on its first line: the one asked for, else the script's.
        opts.onLine?.(JSON.stringify(model && o.type === 'system' && o.subtype === 'init' ? { ...o, model } : o));
      }
      for (const [rel, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        writeFileSync(join(root, rel), text);
      }
      return ok();
    } finally {
      running.delete(name);
    }
  }

  async function sbx(args, opts = {}) {
    const [a, b, c] = args;
    if (a === 'version') return ok('sbx version v0.55.0 (demo: no real sandboxes)');
    if (a === 'ls') return ok(`SANDBOX                                  AGENT    STATUS\n${[...sandboxes].map((n) => `${n}  ${kinds.get(n) || 'claude'}   ● ${stopped.has(n) ? 'stopped' : 'running'}`).join('\n')}`);
    if (a === 'mcp' && b === 'inspect') return servers.has(c) ? ok(servers.get(c)) : fail(`server ${c} not found`);
    if (a === 'mcp' && b === 'rm') { servers.delete(c); return ok(); }
    if (a === 'mcp' && b === 'add') {
      const value = (args.find((x) => x.startsWith('--args=')) || '').slice('--args='.length);
      const [script, ...rest] = value.split(',');
      const get = (k) => (rest.find((x) => x.startsWith(`--${k}=`)) || '').slice(k.length + 3);
      servers.set(c, inspectLine(c, get('mode'), get('files-root'), script));
      return ok();
    }
    if (a === 'create') {
      const name = args[args.indexOf('--name') + 1];
      opts.onLine?.(`Creating sandbox ${name} (demo)…`);
      await wait(delay * 2);
      sandboxes.add(name);
      kinds.set(name, args[args.indexOf('--static-mcp') + 2] || 'claude');
      opts.onLine?.(`Sandbox ${name} is ready.`);
      return ok();
    }
    if (a === 'stop') { running.get(b)?.(); return ok(); }
    if (a === 'exec') {
      // Running a command in a stopped sandbox starts it, as sbx does.
      for (const x of args.slice(1, 5)) stopped.delete(x);
      // An agent run: sbx exec -w <folder> [-e ...] <sandbox> <agent command>.
      if (b === '-w') {
        const name = args.find((x, i) => i > 0 && sandboxes.has(x));
        // The model on the command line (claude --model, codex -m), so the feed shows the one the run chose.
        const at = args.findIndex((x) => x === '--model' || x === '-m');
        return agent(name, opts, at > 0 ? args[at + 1] : null);
      }
      const name = b === '-u' ? args[3] : b;
      const tool = args[2] || '';
      if (args[2] === 'test' && args[3] === '-x') return /\/agy$/.test(args[4] || '') ? ok() : fail('');
      if (/\/agy$/.test(tool) && args[3] === 'models') {
        if (!agyAsked.has(name)) { agyAsked.add(name); return fail('Not signed in. Run agy to sign in.'); }
        return ok('gemini-4-neon-high\ngemini-4-neon-low\n');
      }
      if (args.some((x) => /command -v node/.test(x))) return withNode.has(name) ? ok('/usr/bin/node\n/usr/bin/now-sdk') : fail('');
      if (args.some((x) => /apt-get/.test(x))) {
        for (const l of ['Reading package lists... (demo)', 'Setting up nodejs ... (demo)', 'added 212 packages: @servicenow/sdk (demo)']) {
          await wait(delay);
          opts.onLine?.(l);
        }
        withNode.add(name);
        return ok();
      }
      return ok();
    }
    return ok();
  }

  /** Sandboxes a story already has, as if its roles had run: [name, sbx agent, stopped?]. */
  const seedSandboxes = (list) => {
    for (const [name, kind, isStopped] of list) {
      sandboxes.add(name);
      kinds.set(name, kind);
      if (isStopped) stopped.add(name);
    }
  };

  return { sbx, seedServers, seedSandboxes, servers, sandboxes };
}

/**
 * Builds a demo harness. `delay` is the pause between fake agent lines, in ms. Returns { harness, base, dispose }.
 * The temporary folder has a space in its name, so Windows paths with spaces get exercised every time.
 */
export async function createDemo({ delay = 450, seed = true, base } = {}) {
  // The long form of the temp folder: Windows often gives an 8.3 short name (C:\Users\NAME~1\...).
  base = base || mkdtempSync(join(realpathSync.native(tmpdir()), 'kiwistack demo '));
  const home = join(base, 'home');
  const appRepo = join(base, 'app repo');
  const worktrees = join(base, 'story worktrees');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({
    default: 'dev',
    instances: { dev: { host: DEMO_HOST, environment: 'dev', scope: DEMO_SCOPE } },
  }, null, 2));

  let settings = null;
  const fake = fakeSbx({ settings: () => settings, delay });
  const exec = async (cmd, args = [], opts = {}) => {
    // Nothing reaches a remote: a push (the pull request step), fetch or pull answers here without the network.
    if (cmd === 'git' && args.some((a) => ['push', 'fetch', 'pull', 'ls-remote'].includes(a))) {
      if (args.includes('push')) opts.onLine?.('To https://github.com/example/kiwistack-demo-app.git (demo: nothing is pushed)');
      return ok('');
    }
    if (cmd === 'git') return realExec('git', ['-c', 'user.name=kiwistack demo', '-c', 'user.email=demo@kiwistack.invalid', ...args], opts);
    if (/sbx/i.test(cmd)) return fake.sbx(args, opts);
    if (/^where(\.exe)?$|^which$/.test(cmd)) return args[0] === 'claude' ? ok('C:\\Program Files\\Claude\\claude.exe (demo)') : fail('not found');
    if (/powershell/i.test(cmd)) return ok('1');
    if (cmd === 'winget') { await new Promise((r) => setTimeout(r, delay)); return ok('Successfully installed (demo)'); }
    // now-sdk on this computer (the install lane): its credential list, and an install that touches no instance.
    if (cmd === process.execPath && args[0] === DEMO_SDK) {
      if (args[1] === 'auth') return ok(`[now-sdk] Listing all credentials: \n*[demo]\n      host = https://${DEMO_HOST}\n      type = oauth\n      default = Yes\n`);
      if (args[1] === 'install') {
        for (const line of ['[now-sdk] Installing the application (demo: no instance is touched)', '[now-sdk] Uploading the package', '[now-sdk] Installed']) {
          await new Promise((r) => setTimeout(r, delay));
          opts.onLine?.(line);
        }
        return ok('Installed (demo)');
      }
    }
    // gh: no pull request is really opened.
    if (cmd === 'gh') {
      if (args[0] === 'pr' && args[1] === 'list') return ok(demoPr || '');
      if (args[0] === 'pr' && args[1] === 'create') { demoPr = 'https://github.com/example/kiwistack-demo-app/pull/1'; return ok(`${demoPr}\n`); }
      if (args[0] === 'pr' && args[1] === 'comment') return ok('');
      if (args[0] === 'repo') return ok('main');
    }
    return ok();
  };
  let demoPr = null;
  const harness = createHarness({
    home,
    env: { ...process.env, LOCALAPPDATA: join(base, 'no-local-app-data'), KIWISTACK_HOME: home },
    exec,
    resolveHost: async () => {},
    // The instance check reads these instead of an instance.
    instanceFacts: async () => DEMO_FACTS,
    // An install checks this made-up instance instead of the kiwistack guard's, and runs a now-sdk that isn't there.
    installGuard: async () => ({ host: DEMO_HOST }),
    sdkIn: () => DEMO_SDK,
  });
  settings = await harness.saveSettings({ kiwiRoot: REPO_ROOT, appRepo, worktrees, signer: 'Alex Morgan', sdkAlias: 'demo' });
  // Keep the fake sbx's view of the settings current when the person changes them.
  const save = harness.saveSettings;
  harness.saveSettings = async (partial) => (settings = await save(partial));

  await realExec('git', ['init', '-b', 'main', appRepo]);
  await exec('git', ['-C', appRepo, 'commit', '--allow-empty', '-m', 'Start the app repository']);
  // Its origin names a made-up GitHub repository that is never contacted (exec above answers pushes), with main as
  // its default branch.
  await realExec('git', ['-C', appRepo, 'remote', 'add', 'origin', DEMO_ORIGIN]);
  await realExec('git', ['-C', appRepo, 'update-ref', 'refs/remotes/origin/main', 'main']);
  await realExec('git', ['-C', appRepo, 'remote', 'set-head', 'origin', 'main']);
  fake.seedServers();
  if (seed) {
    await seedRuns(harness, base);
    // The story furthest along has its sandboxes already: the Codex ones signed in, Gemini's (the verifier's) not yet,
    // and the developer's stopped, for the sign-ins card in Settings.
    const laptops = (await harness.listRuns()).find((r) => r.title === 'Laptop refresh approvals');
    if (laptops && harness.sandboxesOf) {
      fake.seedSandboxes([
        [sandboxName(laptops.slug, 'developer', 'claude'), 'claude', true],
        [sandboxName(laptops.slug, 'tester-1', 'codex'), 'codex', false],
        [sandboxName(laptops.slug, 'tester-2', 'codex'), 'codex', true],
        [sandboxName(laptops.slug, 'verifier', 'agy'), 'shell', false],
      ]);
    }
  }

  return {
    harness,
    base,
    fake,
    dispose: () => { try { rmSync(base, { recursive: true, force: true }); } catch { /* a worktree may still be open */ } },
  };
}

const STORIES = {
  laptops: `As an IT asset manager I want laptop refresh requests to go through one approval flow, so that we stop buying laptops nobody approved.

Laptops older than four years can be refreshed. See https://example.org/assets/refresh-policy`,
  leave: `As an employee I want to see my leave balance on the employee portal, so that I don't have to ask HR.

Balances come from the HR profile. Rules: https://example.org/hr/leave-rules`,
  equipment: `As a hiring manager I want to order equipment for a new starter in one request, so that everything is ready on their first day.

Today this is done on ${DEMO_SCOPE} at https://${DEMO_HOST}/now/nav/ui/classic and by emailing jordan.lee@example.com.
Finance rules: https://example.org/finance/cost-centres and https://example.org/finance/approval-limits`,
  label: 'The "Requested for" label on the equipment form should read "Who is this for?".',
};

/** Four runs at different stages, so the list, the run view and every tab have something to show. */
async function seedRuns(h, base) {
  const write = (slug, tree, name, text) => {
    const dir = runPaths(h.ctx, slug).runDir(tree);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  const finished = (slug, roles) => updateMeta(h.ctx, slug, (m) => {
    for (const r of roles) m.roles[r] = { code: 0, finished: new Date().toISOString(), problems: [] };
  });

  // Furthest along: built, tests written, QA and review files present.
  const a = await h.createRun({ story: STORIES.laptops, title: 'Laptop refresh approvals' });
  write(a.slug, 'story', 'instance.json', `${JSON.stringify(DEMO_FACTS, null, 2)}\n`);
  write(a.slug, 'story', 'instance.md', INSTANCE_MD);
  await h.checkCrawlBrief(a.slug, { name: 'Alex Morgan' });
  write(a.slug, 'story', 'requirements.md', REQUIREMENTS('Laptop refresh approvals'));
  write(a.slug, 'story', 'recon.md', RECON('Laptop refresh approvals'));
  write(a.slug, 'story', 'domain.md', DOMAIN('Laptop refresh approvals'));
  write(a.slug, 'story', 'decisions.md', DECISIONS('Laptop refresh approvals'));
  await h.saveAcceptance(a.slug, SAMPLE_ACCEPTANCE('Laptop refresh approvals').replace(/## Open questions[\s\S]*$/, '## Open questions\n'));
  await h.signOff(a.slug, { name: 'Alex Morgan' });
  write(a.slug, 'dev', 'build.md', '# Build: Laptop refresh approvals\n\n## Built\n\n- Flow: laptop refresh approval, with a second approval over the limit.\n');
  write(a.slug, 'acceptance', 'tests.md', '# Tests: Laptop refresh approvals\n\n| Criterion | Test |\n| --- | --- |\n| AC1 | ac1.now.ts |\n');
  const qa = QA('Laptop refresh approvals');
  const merges = typeof h.mergeRun === 'function' && typeof h.recordPr === 'function';
  if (!merges) write(a.slug, 'dev', 'qa.md', qa);
  await commitRunFolder(h.ctx, a.slug, 'dev', 'Demo: build and QA');
  await commitRunFolder(h.ctx, a.slug, 'acceptance', 'Demo: tests');
  finished(a.slug, ['instance-check', 'crawler', 'requirements', 'developer', 'tester-1']);
  if (merges) {
    // A harness with the merge step: merged, proved by tester-2, a pull request recorded, and the verifier's report.
    await h.mergeRun(a.slug, { onLog: () => {} });
    write(a.slug, 'pr', 'qa.md', qa);
    await commitRunFolder(h.ctx, a.slug, 'pr', 'Demo: QA');
    await h.recordPr(a.slug, { url: 'https://github.com/example/equipment-app/pull/7' });
    write(a.slug, 'pr', 'verify.md', VERIFY('Laptop refresh approvals'));
    write(a.slug, 'pr', 'usage-verifier.json', `${JSON.stringify({ agent: 'agy', model: 'gemini-4-neon-high', usage: { input_tokens: 38_400, output_tokens: 5_120, thinking_tokens: 2_870, cache_read_tokens: 21_000, total_tokens: 43_520 }, cost_usd: null, duration_ms: 214_000, num_turns: 9 }, null, 2)}\n`);
    await commitRunFolder(h.ctx, a.slug, 'pr', 'Demo: verification');
    finished(a.slug, ['tester-2']);
    // Tester 2's output, as if it ran in an earlier session of the app: its lane offers to show it.
    const ended = new Date();
    const began = new Date(ended.getTime() - 9 * 60_000);
    const saved = createRoleLogs(join(base, 'role-logs')).open(a.slug, 'tester-2', { started: began.toISOString(), agent: 'codex' });
    const lines = [
      '> creating the sandbox sd-' + a.slug + '-tester-2',
      JSON.stringify({ type: 'thread.started', thread_id: 'demo' }),
      JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'kiwi-sn-tester', tool: 'sn_atf_run_suite' } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'All three acceptance tests passed on the merged build. Wrote qa.md.' } }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 61_000, cached_input_tokens: 40_000, output_tokens: 7_500 } }),
      '> committed qa.md on the pull request branch',
    ];
    lines.forEach((l, i) => saved.line(l, began.getTime() + (i + 1) * 60_000));
    saved.end({ ended: ended.toISOString(), status: 'finished', agent: 'codex' });
    updateMeta(h.ctx, a.slug, (m) => { m.roles.verifier = { code: 0, agent: 'agy', finished: new Date().toISOString(), problems: [] }; });
  }

  // Waiting for sign-off, with open questions.
  const b = await h.createRun({ story: STORIES.leave, title: 'Leave balance on the employee portal' });
  write(b.slug, 'story', 'instance.json', `${JSON.stringify(DEMO_FACTS, null, 2)}\n`);
  write(b.slug, 'story', 'instance.md', INSTANCE_MD);
  await h.checkCrawlBrief(b.slug, { name: 'Alex Morgan' });
  write(b.slug, 'story', 'requirements.md', REQUIREMENTS('Leave balance on the employee portal'));
  await h.saveAcceptance(b.slug, SAMPLE_ACCEPTANCE('Leave balance on the employee portal'));
  finished(b.slug, ['instance-check', 'crawler', 'requirements']);

  // Crawl skipped.
  await h.createRun({ story: STORIES.label, title: 'Clearer label on the equipment form', crawl: false });

  // Newest: just started, its brief not checked yet; the story named the instance, the scope and an email address.
  await h.createRun({ story: STORIES.equipment, title: 'Equipment for new starters' });
}
