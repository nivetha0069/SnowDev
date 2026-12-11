// Starting a role: prepare its working folder, point its ServiceNow server at its worktree, create its sandbox,
// run the agent headless, then check what it changed and commit it.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AGENTS, HarnessError, git, loadSettings, sandboxPath, saveSettings, sbxPath } from './base.mjs';
import { AGENT_SPECS, agentCommand, modelRequested, prepareAgent, readUsageLine, signInStatus, usageRecord } from './agents.mjs';
import { registerServer } from './checks.mjs';
import { collectInstanceFacts, chosenProducts, factsJson, fillBrief, releaseLine } from './instance.mjs';
import { redact } from './runs.mjs';
import { briefChecked, changedFiles, commitRunFolder, devCommit, fixRoundLimit, lastInstall, readAcceptance, readRun, runPaths, sameAppAs, treeCommit, updateMeta } from './runs.mjs';

export const ROLES = {
  // The instance check runs first. The harness reads the instance's release and installed ServiceNow products (reads
  // only, no model); a smaller model with no instance and no web picks the products that matter for the story. Both
  // go into instance.md and the crawl brief, so the crawler searches the right release.
  'instance-check': { agent: 'claude', model: 'claude-sonnet-5-5', server: null, folder: 'instance-check', tree: null },
  crawler: { agent: 'claude', server: null, folder: 'crawler', tree: null },
  requirements: { agent: 'claude', server: 'kiwi-sn-readonly', folder: 'requirements', tree: 'story' },
  // sdkLogin: the developer gets a now-sdk login when the kiwistack instance has an "sdk" block (see sdkLoginEnv).
  // Without one it only builds, and the person installs from the host.
  developer: { agent: 'claude', server: 'kiwi-sn-bench', folder: 'developer', tree: 'dev', node: true, sdkLogin: true },
  'tester-1': { agent: 'codex', server: 'kiwi-sn-tester', folder: 'tester', tree: 'acceptance', node: true },
  // tester-2 proves the merged branch (the pr worktree) once the person has installed it; tester-1 and tester-2 share
  // the kiwi-sn-tester registration, so never run them at the same time.
  'tester-2': { agent: 'codex', server: 'kiwi-sn-tester', folder: 'tester', tree: 'pr', node: true, afterMerge: true },
  // The reviewer reads the pull request: the pr worktree, once a pull request is recorded for it (recordPr).
  reviewer: { agent: 'codex', server: 'kiwi-sn-readonly', folder: 'reviewer', tree: 'pr', needsPr: true },
  // The verifier checks that each passing acceptance test really proves its criterion, on a third model: Gemini 4 Neon
  // by default, or Muse Wonder (--agent muse). Advisory: verify.md doesn't count towards the gate.
  verifier: { agent: 'agy', server: 'kiwi-sn-readonly', folder: 'verifier', tree: 'pr', needsPr: true, needsQa: true },
};

/**
 * Which changed paths a role may leave behind (roles/README.md, "Mounts and credentials"). Paths are relative to the
 * worktree, with forward slashes.
 */
export function pathProblems(role, slug, paths) {
  const run = `.kiwi/runs/${slug}/`;
  const allowed = {
    requirements: (p) => p.startsWith(run),
    developer: (p) => !p.startsWith('src/fluent/acceptance/'),
    'tester-1': (p) => p.startsWith('src/fluent/acceptance/') || p === `${run}tests.md`,
    'tester-2': (p) => p === `${run}qa.md`,
    reviewer: (p) => p.startsWith(run),
    verifier: (p) => p === `${run}verify.md`,
    'instance-check': (p) => [`${run}instance.json`, `${run}instance.md`, `${run}crawl-brief.md`].includes(p),
  }[role];
  if (!allowed) return [];
  return paths.filter((p) => !allowed(p)).map((p) => `${role} changed ${p}, which isn't its to change.`);
}

/** The file an agent reads its instructions from. */
const ROLE_FILE = Object.fromEntries(Object.entries(AGENT_SPECS).map(([a, s]) => [a, s.file]));

/** The agent a role runs on: startRole's { agent }, else settings.agents[role], else the role's default. */
export function agentFor(role, settings, override = null) {
  const agent = override || settings.agents?.[role] || ROLES[role].agent;
  if (!AGENTS.includes(agent)) throw new HarnessError('BAD_INPUT', `No agent called ${agent}. Agents: ${AGENTS.join(', ')}.`);
  return agent;
}

/** Every role's default agent and the one it runs on now, for a picker. */
export function roleAgents(ctx) {
  const settings = loadSettings(ctx);
  return {
    agents: [...AGENTS],
    // What each agent is, and whether it has been run end to end here, for a picker's labels.
    // models: what a run may choose for a role on that agent (setRunModel); empty means the agent's default only.
    about: Object.fromEntries(AGENTS.map((a) => [a, { label: AGENT_SPECS[a].label, proven: AGENT_SPECS[a].proven, models: AGENT_SPECS[a].models.map((m) => ({ ...m })) }])),
    // model: the model the role asks for on its default agent when the run chooses none (null: the agent's own default).
    roles: Object.fromEntries(Object.keys(ROLES).map((r) => [r, { default: ROLES[r].agent, current: agentFor(r, settings), model: ROLES[r].model || null }])),
  };
}

/**
 * Chooses the model a role runs on in this run; null goes back to the role's default. Only a model one of the agents
 * offers (AGENT_SPECS[agent].models) is accepted. The developer's test and fix rounds use the developer's choice.
 * startRole refuses (MODEL_NOT_FOR_AGENT) when the agent the role runs on doesn't offer the chosen model.
 */
export function setRunModel(ctx, slug, role, model) {
  if (!ROLES[role]) throw new HarnessError('BAD_INPUT', `No role called ${role}. Roles: ${Object.keys(ROLES).join(', ')}.`);
  readRun(ctx, slug);
  if (model != null && !AGENTS.some((a) => AGENT_SPECS[a].models.some((m) => m.id === model))) {
    throw new HarnessError('BAD_INPUT', `No agent here offers a model called ${model}.`);
  }
  updateMeta(ctx, slug, (m) => {
    const models = { ...m.models };
    if (model == null) delete models[role];
    else models[role] = model;
    m.models = models;
  });
  return readRun(ctx, slug).models;
}

/** Switches the agent a role runs on from now on; null (or its default) puts it back on its default. */
export function setRoleAgent(ctx, role, agent) {
  if (!ROLES[role]) throw new HarnessError('BAD_INPUT', `No role called ${role}. Roles: ${Object.keys(ROLES).join(', ')}.`);
  if (agent && !AGENTS.includes(agent)) throw new HarnessError('BAD_INPUT', `No agent called ${agent}. Agents: ${AGENTS.join(', ')}.`);
  const agents = { ...loadSettings(ctx).agents };
  if (!agent || agent === ROLES[role].agent) delete agents[role];
  else agents[role] = agent;
  saveSettings(ctx, { agents });
  return roleAgents(ctx);
}

/**
 * A sandbox is made for one agent, so a role on an agent other than its default gets a sandbox of its own.
 * Names are cut short for sbx. A run name that doesn't fit keeps its first part plus a hash of the whole name,
 * so two runs whose names start the same never share a sandbox (and its folders). Short names are unchanged.
 */
export function sandboxName(slug, role, agent = ROLES[role]?.agent) {
  const full = `sd-${slug}`;
  const base = full.length <= 40 ? full
    : `${full.slice(0, 33).replace(/-+$/, '')}-${createHash('sha256').update(String(slug)).digest('hex').slice(0, 6)}`;
  return base + `-${role}` + (agent && agent !== ROLES[role]?.agent ? `-${agent}` : '');
}

/** True when an sbx ls row lists folders and none of them is this role's folder: the sandbox belongs to another run. */
export function sandboxOfOtherRun(row, roleDir) {
  const norm = (x) => x.trim().replace(/:(\/work|ro)$/, '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  // sbx ls pads its columns with two or more spaces; the workspace column is a comma-separated list of folders.
  const column = row.split(/\s{2,}/).find((c) => /^(?:[A-Za-z]:[\\/]|\/)/.test(c.trim()));
  if (!column) return false;
  return !column.split(/,\s*/).map(norm).includes(norm(roleDir));
}

/**
 * A run's sandboxes, one row per role on the agent it runs on now, plus any it has on other agents:
 * { role, agent, sandbox, exists, status, signedIn, setUp, command }. status is sbx's ("running", "stopped") or null
 * when the sandbox doesn't exist yet. Without { check: true } nothing is started and signedIn is null. With it, each
 * existing sandbox is asked whether its agent can run (a stopped one starts for that). command is the terminal
 * command that signs it in or sets it up. Claude signs in through sbx's account-wide secret, so its signedIn stays null.
 */
export async function sandboxesOf(ctx, slug, { check = false } = {}) {
  readRun(ctx, slug);
  const settings = loadSettings(ctx);
  const sbx = sbxPath(ctx);
  const rows = new Map();
  for (const line of (await ctx.exec(sbx, ['ls'])).stdout.split(/\r?\n/).slice(1)) {
    // A row reads "NAME AGENT ● running ...": the status is the word after the dot.
    const [name, agent] = line.trim().split(/\s+/);
    if (name) rows.set(name, { sbxAgent: agent, status: line.match(/\b(running|stopped|starting|stopping|created|paused)\b/)?.[1] ?? null });
  }
  const out = [];
  for (const role of Object.keys(ROLES)) {
    const current = agentFor(role, settings);
    for (const agent of AGENTS) {
      const sandbox = sandboxName(slug, role, agent);
      const row = rows.get(sandbox);
      if (!row && agent !== current) continue;
      const entry = { role, agent, current: agent === current, sandbox, exists: Boolean(row), status: row?.status ?? null, signedIn: null, setUp: null, command: null };
      if (check && row) Object.assign(entry, await signInStatus(ctx, sbx, sandbox, agent));
      out.push(entry);
    }
  }
  return out;
}

/** The rounds a role can be started for, beyond its first run. */
export const ROUNDS = { developer: ['test', 'fix'], 'tester-1': ['fix'] };

/** Fix rounds per role before a person takes over (roles/README.md, step 7). */
export const MAX_FIX_ROUNDS = 2;

/** What an agent prints when its plan's tokens have run out. */
const LIMIT = /usage[_ ]limit|hit your (usage )?limit|rate_limit_exceeded|insufficient_quota|quota exceeded|out of (tokens|credits)/i;

function prompt(ctx, role, slug, settings, roleDirInBox, { agent = ROLES[role].agent, sdkLogin = false, testRound = null, fixRound = null, merged = null, scope = false } = {}) {
  const run = `${settings.sandboxRoot}/.kiwi/runs/${slug}`;
  const kiwi = sandboxPath(ctx, settings.kiwiRoot);
  const file = ROLE_FILE[agent];
  const common = `Your role file is ${file} in your working folder (${roleDirInBox}): read it first and follow it. ` +
    `KIWI_ROOT is ${kiwi}. The app repo is ${settings.sandboxRoot}; the run folder is ${run}. ` +
    `Give every file argument to a sn_* tool as an absolute path under ${settings.sandboxRoot}.`;
  return {
    'instance-check': `Your role file is CLAUDE.md in your working folder (${roleDirInBox}): read it first and follow it. ` +
      'Read instance.json in your working folder, and crawl-brief.md there if there is one. Write instance.md next to them, then stop.',
    crawler: `Your role file is CLAUDE.md in your working folder (${roleDirInBox}): read it first and follow it. KIWI_ROOT is ${kiwi}. ` +
      `Your brief is crawl-brief.md in your working folder. Write requirements.md next to it, then stop.`,
    requirements: scope
      ? `${common} This run starts from a scope document: scope.md in the run folder, which you read whole. ` +
        'Split it into user stories in stories.md, each with the scope sections it comes from, then write recon.md, domain.md, ' +
        'decisions.md and acceptance.md covering every story. List what cannot be built on this instance under ## Not in this story, ' +
        'each with its reason. Then stop.'
      : `${common} Write recon.md, domain.md, decisions.md and acceptance.md in the run folder, then stop.`,
    developer: fixRound ? `${common} This is fix round ${fixRound.n} of ${fixRound.of}: tester-2 proved the merged commit ${fixRound.commit.slice(0, 8)} ` +
      'on the instance and wrote qa.md, which is now in your run folder. Follow "Fix rounds" in your role file: triage every proven ' +
      'finding into fixes.md. Fix the findings marked Owner: developer; list those marked Owner: tester as the tester\'s, and leave ' +
      'src/fluent/acceptance/ alone. Run now-sdk build until clean and update build.md.' +
      (sdkLogin
        ? ' now-sdk is logged in to the instance: install, run your suite with sn_atf_run_suite, then stop.'
        : ' You cannot install: if you changed source, start the ## ATF section of build.md with "Needs another install: <why>". Then stop.')
      : testRound ? `${common} This is a test round: the person installed your commit ${testRound.slice(0, 8)} on the instance. ` +
      'Run your suite with sn_atf_run_suite, read every failure, and check with read-only queries what no test covers. ' +
      'Fix what fails in the source and run now-sdk build until clean. You cannot install: if you changed source, say so at the top of ' +
      'the ## ATF section of build.md as "Needs another install: <why>". Update the ## ATF results in build.md, then stop.'
      : `${common} Build the story to acceptance.md and write build.md in the run folder, then stop.` +
      (sdkLogin
        ? ' now-sdk is logged in to the instance through environment variables: install with now-sdk install, then run your suite with sn_atf_run_suite and fix what fails before you stop.'
        : ' This sandbox has no instance login for now-sdk: run npm install and now-sdk build until the build is clean, ' +
          'but do not run now-sdk install. The person installs from the host after you stop; say in build.md what to check once it is installed.'),
    'tester-1': fixRound
      ? `${common} This is fix round ${fixRound.n} of ${fixRound.of} for your acceptance tests: tester-2 ran them on the merged commit ` +
        `${fixRound.commit.slice(0, 8)} and wrote qa.md, which is now in your run folder with the current decisions.md. ` +
        'Follow "Fix rounds" in your role file, then stop.'
      : `${common} This is phase 1: write the acceptance tests and tests.md, then stop.`,
    'tester-2': `${common} This is phase 2: the harness merged your acceptance branch into the developer's branch (commit ` +
      `${(merged || '').slice(0, 8)}), built it, and the person installed that commit on the instance. There is no CI yet, so there is ` +
      'no ci.log: say so under ## ATF. Prove the build and write qa.md, then stop.',
    reviewer: `${common} Write security.md, slop.md and review.md in the run folder, then stop.`,
    verifier: `${common} Check every passing acceptance test against its criterion and write verify.md in the run folder, then stop.`,
  }[role];
}

/**
 * The now-sdk login for the default kiwistack instance, as environment variables, or null when the instance has no
 * "sdk" block. "oauth" uses a client credentials OAuth client (no MFA prompt; the SDK's CI guide says how to set one
 * up). "basic" uses the instance's username and password, which fails on an account with MFA. ctx.sdkLoginEnv
 * replaces this in tests.
 */
async function sdkLoginEnv(ctx, settings) {
  if (ctx.sdkLoginEnv) return ctx.sdkLoginEnv();
  const src = join(settings.kiwiRoot, 'plugins', 'kiwistack', 'mcp', 'servicenow', 'src', 'config.mjs');
  const { loadConfig, resolveInstance, secret } = await import(pathToFileURL(src).href);
  const loaded = loadConfig();
  const inst = resolveInstance(loaded);
  if (!inst.sdk) return null;
  const base = { SN_SDK_NODE_ENV: 'SN_SDK_CI_INSTALL', SN_SDK_INSTANCE_URL: `https://${inst.host}` };
  if (inst.sdk.auth === 'oauth') {
    return {
      ...base,
      SN_SDK_AUTH_TYPE: 'oauth',
      SN_SDK_OAUTH_CLIENT_ID: secret(loaded, inst.sdk.client_id_env, 'now-sdk OAuth client id'),
      SN_SDK_OAUTH_CLIENT_SECRET: secret(loaded, inst.sdk.client_secret_env, 'now-sdk OAuth client secret'),
    };
  }
  return {
    ...base,
    SN_SDK_AUTH_TYPE: 'basic',
    SN_SDK_USER: secret(loaded, inst.auth?.username_env, 'ServiceNow username'),
    SN_SDK_USER_PWD: secret(loaded, inst.auth?.password_env, 'ServiceNow password'),
  };
}

/**
 * Copies the role's instruction file and settings into its working folder. The file goes in under the name the agent
 * reads (CLAUDE.md or AGENTS.md), whichever name the role keeps it under.
 */
function prepareRoleFolder(ctx, slug, role, settings, agent = ROLES[role].agent) {
  const p = runPaths(ctx, slug);
  const dir = p.roleDir(role);
  const src = join(settings.kiwiRoot, 'roles', ROLES[role].folder);
  mkdirSync(join(dir, '.claude'), { recursive: true });
  for (const f of ['CLAUDE.md', 'AGENTS.md']) if (existsSync(join(src, f))) copyFileSync(join(src, f), join(dir, f));
  const own = ROLE_FILE[agent];
  const other = [...new Set(Object.values(ROLE_FILE))].find((f) => f !== own && existsSync(join(src, f)));
  if (!existsSync(join(src, own)) && other) copyFileSync(join(src, other), join(dir, own));
  if (existsSync(join(src, 'settings.json'))) copyFileSync(join(src, 'settings.json'), join(dir, '.claude', 'settings.json'));
  if (role === 'crawler') copyFileSync(join(p.runDir('story'), 'crawl-brief.md'), join(dir, 'crawl-brief.md'));
  if (role === 'instance-check') {
    // The role sees the facts and, when the run has one, the crawl brief (already stripped of private details).
    copyFileSync(join(p.runDir('story'), 'instance.json'), join(dir, 'instance.json'));
    const brief = join(p.runDir('story'), 'crawl-brief.md');
    if (existsSync(brief)) copyFileSync(brief, join(dir, 'crawl-brief.md'));
    rmSync(join(dir, 'instance.md'), { force: true });
  }
  return dir;
}

function preconditions(ctx, slug, role, round) {
  const run = readRun(ctx, slug);
  const p = runPaths(ctx, slug);
  if (role === 'crawler') {
    if (!run.crawl) throw new HarnessError('NO_CRAWL', 'The crawl is off for this run.');
    if (!existsSync(join(p.runDir('story'), 'instance.md'))) {
      throw new HarnessError('NO_INSTANCE_CHECK', 'Run the instance check first: it puts the instance\'s release and installed products in the crawl brief, so the crawler reads the right docs.');
    }
    const brief = readFileSync(join(p.runDir('story'), 'crawl-brief.md'), 'utf8');
    if (!briefChecked(brief)) throw new HarnessError('BRIEF_NOT_CHECKED', 'A person has to check the crawl brief first: it is all the crawler sees, so it must carry nothing private.');
  }
  if (role === 'developer' || role === 'tester-1') {
    const acc = readAcceptance(ctx, slug);
    if (!acc.signedOff) throw new HarnessError('NOT_SIGNED_OFF', 'acceptance.md is not signed off. Nothing gets built from criteria nobody has agreed to.');
    if (!existsSync(p.tree(ROLES[role].tree))) throw new HarnessError('NO_BRANCH', `The ${ROLES[role].tree} worktree is missing; sign-off creates it.`);
  }
  if (round && !(ROUNDS[role] || []).includes(round)) {
    throw new HarnessError('BAD_INPUT', `${role} has no "${round}" round. Rounds: ${Object.entries(ROUNDS).map(([r, list]) => `${r} ${list.join(', ')}`).join('; ')}.`);
  }
  if (round === 'fix') {
    if (!existsSync(join(p.runDir('pr'), 'qa.md'))) throw new HarnessError('NO_FILE', 'A fix round works from tester-2\'s qa.md, and there is none yet: merge, install, record it and start tester-2 first.');
    const done = run.fixRounds?.[role] || 0;
    if (done >= fixRoundLimit(run, role, MAX_FIX_ROUNDS)) {
      throw new HarnessError('ROUNDS_SPENT', `${role} has had ${done} fix rounds. That is the limit: a person takes over from here (roles/README.md, step 7), ` +
        `or allows one more round with allow-round ${slug} ${role}.`);
    }
  }
  if (ROLES[role].needsPr) {
    if (!run.pr) throw new HarnessError('NO_PR', `${role} reads a pull request. Open one for the merged branch and record it first (record-pr).`);
    if (!existsSync(p.tree(ROLES[role].tree))) throw new HarnessError('NO_BRANCH', 'The pr worktree is missing.');
  }
  if (ROLES[role].needsQa && !existsSync(join(p.runDir('pr'), 'qa.md'))) {
    throw new HarnessError('NO_FILE', `${role} checks the tests tester-2 ran, and there is no qa.md in the pr worktree yet: start tester-2 first.`);
  }
  if (ROLES[role].afterMerge && !existsSync(p.tree('pr'))) {
    throw new HarnessError('NO_BRANCH', `${role} proves the merged branch, and there is none yet: merge first (node harness/cli.mjs merge ${slug}).`);
  }
  return run;
}

/**
 * Starts one role. Returns { done, stop } at once; done resolves { code, problems } when the agent stops and its
 * changes are checked and committed. onLog gets every line of progress.
 */
export async function startRole(ctx, slug, role, { onLog = () => {}, round = null, agent: override = null, automatic = null } = {}) {
  if (!ROLES[role]) throw new HarnessError('BAD_INPUT', `No role called ${role}. Roles: ${Object.keys(ROLES).join(', ')}.`);
  const settings = loadSettings(ctx);
  const agent = agentFor(role, settings, override);
  const run = preconditions(ctx, slug, role, round);
  // The run's choice of model for the role, else the role's own (only on its default agent), else the agent's default.
  // A choice the agent doesn't offer is refused, except on a one-run switch ({ agent }, for example after running out
  // of tokens): that run goes on the other agent's own default and says so, and the choice stays for the next run.
  let chosen = run.models?.[role] || null;
  let skipped = null;
  if (chosen && !AGENT_SPECS[agent].models.some((m) => m.id === chosen)) {
    if (!override) {
      throw new HarnessError('MODEL_NOT_FOR_AGENT', `This run asks for ${chosen} for ${role}, which ${AGENT_SPECS[agent].label} doesn't offer. ` +
        `Choose one of its models (or the default) for ${role}, or switch it back to the agent that offers ${chosen}.`);
    }
    skipped = chosen;
    chosen = null;
  }
  const model = chosen || (agent === ROLES[role].agent ? ROLES[role].model : null) || null;
  const requested = modelRequested(agent, model);
  // A test round tests what is on the instance, so the installed commit must be the dev worktree's current one.
  let testRound = null;
  if (round === 'test') {
    const head = await devCommit(ctx, slug);
    const last = lastInstall(run.installs, 'dev');
    if (!last || !(await sameAppAs(ctx, runPaths(ctx, slug).tree('dev'), last.commit, head))) {
      throw new HarnessError('NOT_INSTALLED', `Install the developer's commit ${head.slice(0, 8)} and record it first${last ? ` (the last recorded install was ${last.commit.slice(0, 8)})` : ''}.`);
    }
    testRound = last.commit;
  }
  // tester-2 proves what is on the instance, so the installed commit must be the pr worktree's current one.
  let merged = null;
  if (ROLES[role].afterMerge) {
    const head = await treeCommit(ctx, slug, 'pr');
    const last = lastInstall(run.installs, 'pr');
    if (!last || !(await sameAppAs(ctx, runPaths(ctx, slug).tree('pr'), last.commit, head))) {
      throw new HarnessError('NOT_INSTALLED', `Install the merged commit ${head.slice(0, 8)} from the pr worktree and record it first ` +
        `(record-install ${slug} --tree pr)${last ? `; the last recorded pr install was ${last.commit.slice(0, 8)}` : ''}.`);
    }
    merged = last.commit;
  }
  // A fix round gets tester-2's qa.md (and, for tester-1, the decisions taken since sign-off, which live on the dev
  // branch), committed on the role's branch before it starts, so its own changes stay within its paths.
  let fixRound = null;
  if (round === 'fix') {
    const p0 = runPaths(ctx, slug);
    const tree = ROLES[role].tree;
    const dirty = await changedFiles(ctx, p0.tree(tree));
    if (dirty.length) throw new HarnessError('DIRTY', `The ${tree} worktree has uncommitted changes (${dirty.slice(0, 5).join(', ')}). Commit or discard them first.`);
    mkdirSync(p0.runDir(tree), { recursive: true });
    copyFileSync(join(p0.runDir('pr'), 'qa.md'), join(p0.runDir(tree), 'qa.md'));
    if (role === 'tester-1' && existsSync(join(p0.runDir('dev'), 'decisions.md'))) {
      copyFileSync(join(p0.runDir('dev'), 'decisions.md'), join(p0.runDir(tree), 'decisions.md'));
    }
    await commitRunFolder(ctx, slug, tree, `Findings from tester-2 for ${role}'s fix round`);
    // The commit tester-2 proved is the installed one; the pr worktree has moved on by the commit holding qa.md.
    fixRound = { n: (run.fixRounds?.[role] || 0) + 1, of: fixRoundLimit(run, role, MAX_FIX_ROUNDS), commit: lastInstall(run.installs, 'pr')?.commit || await treeCommit(ctx, slug, 'pr') };
  }
  const spec = ROLES[role];
  const sbx = sbxPath(ctx);
  const p = runPaths(ctx, slug);
  const name = sandboxName(slug, role, agent);
  let child = null;
  let stopped = false;

  const step = async (label, args, opts = {}) => {
    onLog(`> ${label}`);
    const r = await ctx.exec(sbx, args, { onLine: onLog, onSpawn: (c) => { child = c; }, ...opts });
    if (stopped) throw new HarnessError('STOPPED', `${role} was stopped.`);
    return r;
  };

  const done = (async () => {
    let facts = null;
    if (role === 'instance-check') {
      onLog('> reading the instance: release and installed ServiceNow products (reads only)');
      facts = await collectInstanceFacts(ctx, settings);
      writeFileSync(join(p.runDir('story'), 'instance.json'), factsJson(facts));
      onLog(`> release ${releaseLine(facts.release) || 'unknown'}, ${facts.products.length} ServiceNow products active` +
        (facts.notReadable.length ? `; couldn't read ${facts.notReadable.map((n) => n.split(':')[0]).join(', ')}` : ''));
    }
    const roleDir = prepareRoleFolder(ctx, slug, role, settings, agent);
    if (agent !== spec.agent) onLog(`> ${role} runs on ${agent} this time (its default is ${spec.agent})`);
    // The testers and the reviewer are on another model than the builder so they don't share its blind spots.
    const builder = agentFor('developer', settings);
    if (role !== 'developer' && ROLES[role].agent !== ROLES.developer.agent && agent === builder) {
      onLog(`! ${role} runs on ${agent}, the same agent as the developer: its findings are not independent of the build`);
    }
    const tree = spec.tree ? p.tree(spec.tree) : null;
    if (spec.server) {
      onLog(`> pointing ${spec.server} at ${tree}`);
      await registerServer(ctx, spec.server, tree);
    }
    let staticMcp = spec.server || 'none';
    if (role === 'crawler') {
      if ((await ctx.exec(sbx, ['mcp', 'inspect', 'firecrawl'])).code === 0) staticMcp = 'firecrawl';
      // Without Firecrawl the crawler can only try plain fetches, which most sites refuse: say so before it runs.
      else onLog('! no "firecrawl" server is registered with sbx, so the crawler has no way to read pages. Add it (see the setup check), or expect a brief with nothing sourced');
    }

    const row = (await ctx.exec(sbx, ['ls'])).stdout.split(/\r?\n/).find((l) => l.split(/\s+/)[0] === name);
    const exists = Boolean(row);
    if (exists && sandboxOfOtherRun(row, roleDir)) {
      throw new HarnessError('SANDBOX_OF_OTHER_RUN', `Sandbox ${name} already exists with another run's folders attached, so ${role} won't run in it. ` +
        `Remove it (sbx rm --force ${name}) and start ${role} again.`);
    }
    if (!exists) {
      const mounts = [roleDir, ...(tree ? [`${tree}:${settings.sandboxRoot}`] : []), `${settings.kiwiRoot}:ro`];
      const r = await step(`creating sandbox ${name}`, ['create', '--name', name, '--static-mcp', staticMcp, AGENT_SPECS[agent].sbx, ...mounts], { timeout: 10 * 60_000 });
      if (r.code !== 0) throw new HarnessError('SBX_FAILED', `Creating the sandbox failed: ${(r.stderr || r.stdout).trim()}`);
    } else if (staticMcp !== 'none') {
      // A sandbox's gateway keeps its server process running between runs. Reload it, so this run gets the
      // registration made above and the current server code, not whatever the sandbox started with.
      await step(`reloading ${staticMcp} in ${name}`, ['mcp', 'unload', staticMcp, '--sandbox', name]);
      const r = await step(`loading ${staticMcp} into ${name}`, ['mcp', 'load', staticMcp, '--sandbox', name]);
      if (r.code !== 0) throw new HarnessError('SBX_FAILED', `Loading ${staticMcp} into ${name} failed: ${(r.stderr || r.stdout).trim()}`);
    }

    if (spec.node) {
      const has = await ctx.exec(sbx, ['exec', name, 'sh', '-c', 'command -v node && command -v now-sdk']);
      if (has.code !== 0) {
        const r = await step('installing Node.js and the ServiceNow SDK in the sandbox',
          // A new sandbox runs its own apt-get at start and holds the lock for a while: wait for it first.
          ['exec', '-u', 'root', name, 'sh', '-c', 'i=0; while pgrep -x apt-get >/dev/null || pgrep -x dpkg >/dev/null; do i=$((i+1)); [ $i -gt 300 ] && break; sleep 2; done; ' +
            'apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs npm && npm install -g --cache /tmp/npm-root-cache @servicenow/sdk' +
            // Installing as root can leave the agent's npm cache owned by root, which breaks npm install in the repo.
            ' && { [ ! -d /home/agent/.npm ] || chown -R 1000:1000 /home/agent/.npm; }'], { timeout: 20 * 60_000 });
        if (r.code !== 0) throw new HarnessError('SETUP_FAILED', 'Installing Node.js or the ServiceNow SDK in the sandbox failed; see the log.');
      }
    }

    // Each sandbox signs in to its model once, by hand. A new sandbox isn't, and its agent would only retry and fail,
    // so check first and say how to sign in. agy is installed first, and pointed at the sandbox's ServiceNow server.
    await prepareAgent(ctx, sbx, name, agent, { role, staticMcp, step, onLog });

    const inBox = sandboxPath(ctx, roleDir);
    const login = spec.sdkLogin ? await sdkLoginEnv(ctx, settings) : null;
    if (spec.sdkLogin) onLog(login ? '> now-sdk login: passed to the agent' : '> now-sdk login: none configured, the developer builds only');
    const text = prompt(ctx, role, slug, settings, inBox, { agent, sdkLogin: !!login, testRound, fixRound, merged, scope: Boolean(run.scope) });
    const env = ['-e', `KIWI_ROOT=${sandboxPath(ctx, settings.kiwiRoot)}`];
    // A role sees only the servers its sandbox was given, never the person's claude.ai connectors (mail, calendar).
    if (agent === 'claude') env.push('-e', 'ENABLE_CLAUDEAI_MCP_SERVERS=false');
    if (login) {
      // now-sdk install reads these when SN_SDK_NODE_ENV is SN_SDK_CI_INSTALL. They come from the kiwistack secrets of
      // the default instance, go only into this role's agent process, and are never logged.
      for (const [k, v] of Object.entries(login)) env.push('-e', `${k}=${v}`);
    }
    const agentArgs = agentCommand(agent, text, { model });
    if (skipped) onLog(`! ${AGENT_SPECS[agent].label} doesn't offer ${skipped}, chosen for ${role} in this run: this run uses ${agent}'s default`);
    onLog(`> model: ${requested || `${agent}'s default`}${chosen ? ' (chosen for this run)' : ''}`);
    let limitLine = null;
    // Usage as each agent reports it: Claude's final result line (with a price), Codex's turns, agy's result event.
    const tally = {};
    const started = Date.now();
    const r = await step(`running ${role}`, ['exec', '-w', inBox, ...env, name, ...agentArgs], {
      timeout: 2 * 60 * 60_000,
      onLine: (line) => {
        onLog(line);
        readUsageLine(agent, line, tally);
        if (!limitLine && LIMIT.test(line)) limitLine = line;
      },
    });
    const elapsed = Date.now() - started;
    // Out of tokens: the agent stopped early, so say which agent to switch to. Its partial work stays in the worktree
    // for the next agent to pick up.
    const limited = Boolean(limitLine) && (r.code !== 0 || tally.result?.is_error === true);
    const others = AGENTS.filter((a) => a !== agent);
    if (limited) onLog(`! ${agent} is out of tokens. Start ${role} again on ${others.join(' or ')}: startRole(..., { agent: '${others[0]}' }), or node harness/cli.mjs start ${slug} ${role} --agent ${others[0]}`);

    // The crawler writes next to its brief; the run folder gets a copy.
    if (role === 'crawler' && existsSync(join(roleDir, 'requirements.md'))) {
      copyFileSync(join(roleDir, 'requirements.md'), join(p.runDir('story'), 'requirements.md'));
    }
    // The instance check: its notes go to the run folder, and the release and chosen products into the crawl brief.
    // A brief someone already checked has changed, so it needs checking again.
    if (role === 'instance-check') {
      const md = join(roleDir, 'instance.md');
      if (existsSync(md)) {
        copyFileSync(md, join(p.runDir('story'), 'instance.md'));
        const briefFile = join(p.runDir('story'), 'crawl-brief.md');
        if (existsSync(briefFile)) {
          const before = readFileSync(briefFile, 'utf8');
          const products = chosenProducts(readFileSync(md, 'utf8'), facts.products).map((l) => redact(ctx, l));
          let { text: after, changed } = fillBrief(before, { release: facts.release, products });
          if (changed && briefChecked(before)) {
            after = after.replace(/^Checked by:.*$/m, 'Checked by:');
            onLog('! the crawl brief changed after it was checked: check it again before the crawl');
          }
          if (changed) writeFileSync(briefFile, after);
        }
      } else onLog('! the instance check wrote no instance.md');
    }
    // A crawl that opened no page still exits 0. Count what it sourced, so "finished" does not hide an empty crawl.
    let sourced = null;
    if (role === 'crawler') {
      const file = join(p.runDir('story'), 'requirements.md');
      const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const section = (text.split(/^## Requirements\s*$/m)[1] || '').split(/^## /m)[0];
      sourced = (section.match(/https?:\/\//g) || []).length;
      if (!sourced) onLog('! the crawler sourced nothing: requirements.md cites no page under "## Requirements"');
    }
    const runDir = p.runDir(spec.tree || 'story');
    // Every run leaves its usage, whatever the agent: tokens, time and, where the agent gives one, the list price.
    const usage = usageRecord(agent, tally, elapsed);
    // The model asked for (null: the CLI's own default). What the log reports it ran on stays as the agent wrote it.
    if (usage) usage.model_requested = requested;
    // A round keeps its own usage file, so a round never overwrites the first run's numbers.
    const key = testRound ? `${role}:test` : fixRound ? `${role}:fix${fixRound.n}` : role;
    if (usage) {
      writeFileSync(join(runDir, `usage-${key.replace(':', '-')}.json`), JSON.stringify(usage, null, 2) + '\n');
      const u = usage.usage || {};
      onLog(`> usage: ${agent}, ${Math.round(usage.duration_ms / 60000)} min, ${(u.output_tokens ?? 0).toLocaleString('en-US')} output tokens` +
        (usage.cost_usd != null ? `, $${usage.cost_usd.toFixed(2)} at list price` : ', no price in its log'));
    }

    const wt = p.tree(spec.tree || 'story');
    // A tester's now-sdk build rewrites src/fluent/generated/ (keys.ts, the SDK's id map). That folder is the
    // developer's, and the build after the merge regenerates it, so the tester's copy is put back, not committed.
    if (role.startsWith('tester')) {
      const generated = (await changedFiles(ctx, wt)).filter((f) => f.startsWith('src/fluent/generated/'));
      for (const f of generated) {
        const tracked = (await git(ctx, wt, ['ls-files', '--error-unmatch', f])).code === 0;
        if (tracked) await git(ctx, wt, ['checkout', 'HEAD', '--', f]);
        else rmSync(join(wt, f), { force: true });
      }
      if (generated.length) onLog(`> put back ${generated.join(', ')}: the developer owns generated ids`);
    }
    // Ignored files count (the run folder is often ignored), except dependencies and build output (.now/ is
    // now-sdk's build cache).
    const changed = await changedFiles(ctx, wt, { ignored: true });
    const problems = pathProblems(role, slug, changed);
    // Source the developer changed without installing it itself: the person has to install before a test round.
    const needsInstall = role === 'developer' && !login && changed.some((f) => !f.startsWith(`.kiwi/runs/${slug}/`));
    if (problems.length) {
      onLog(`! not committing: ${problems.join(' ')}`);
    } else {
      await commitRunFolder(ctx, slug, spec.tree || 'story', `${role}: ${slug}`);
    }
    updateMeta(ctx, slug, (m) => {
      m.roles = { ...m.roles, [key]: { code: r.code, agent, model: requested, ...(automatic ? { automatic } : {}), finished: ctx.now().toISOString(), problems, needsInstall, limited, ...(sourced === null ? {} : { sourced }) } };
      // Only a round the agent finished counts against the limit: one cut short by its usage limit or an API error
      // (a non-zero exit) is started again, and its partial work stays committed for the next run to pick up.
      if (fixRound && r.code === 0 && !limited) m.fixRounds = { ...m.fixRounds, [role]: fixRound.n };
    });
    onLog(`> ${role}${testRound ? ' test round' : fixRound ? ` fix round ${fixRound.n}` : ''} finished with code ${r.code}${problems.length ? ', changes left uncommitted' : ''}`);
    if (needsInstall && !problems.length) {
      onLog(fixRound
        ? `> next: merge (node harness/cli.mjs merge ${slug}), install the pr worktree, record it with --tree pr, then start tester-2`
        : `> needs an install: run now-sdk install${settings.sdkAlias ? ` --auth ${settings.sdkAlias}` : ''} in ${p.tree('dev')}, record it, then start the developer's test round`);
    }
    return { code: r.code, agent, model: requested, problems, needsInstall, limited, ...(sourced === null ? {} : { sourced }) };
  })();

  return {
    done,
    stop: async () => {
      stopped = true;
      child?.kill();
      await ctx.exec(sbx, ['stop', name]);
    },
  };
}
