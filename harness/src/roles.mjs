// Starting a role: prepare its working folder, point its ServiceNow server at its worktree, create its sandbox,
// run the agent headless, then check what it changed and commit it.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HarnessError, git, loadSettings, sandboxPath, sbxPath } from './base.mjs';
import { registerServer } from './checks.mjs';
import { briefChecked, commitRunFolder, readAcceptance, readRun, runPaths, updateMeta } from './runs.mjs';

export const ROLES = {
  crawler: { agent: 'claude', server: null, folder: 'crawler', tree: null },
  requirements: { agent: 'claude', server: 'kiwi-sn-readonly', folder: 'requirements', tree: 'story' },
  developer: { agent: 'claude', server: 'kiwi-sn-bench', folder: 'developer', tree: 'dev', node: true },
  'tester-1': { agent: 'codex', server: 'kiwi-sn-tester', folder: 'tester', tree: 'acceptance', node: true },
  'tester-2': { agent: 'codex', server: 'kiwi-sn-tester', folder: 'tester', tree: 'dev', node: true, afterMerge: true },
  reviewer: { agent: 'codex', server: 'kiwi-sn-readonly', folder: 'reviewer', tree: 'dev', afterMerge: true },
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
  }[role];
  if (!allowed) return [];
  return paths.filter((p) => !allowed(p)).map((p) => `${role} changed ${p}, which isn't its to change.`);
}

function changedPaths(porcelain) {
  return porcelain.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop());
}

export function sandboxName(slug, role) {
  return `sd-${slug}`.slice(0, 40).replace(/-+$/, '') + `-${role}`;
}

function prompt(ctx, role, slug, settings, roleDirInBox) {
  const run = `${settings.sandboxRoot}/.kiwi/runs/${slug}`;
  const kiwi = sandboxPath(ctx, settings.kiwiRoot);
  const file = ROLES[role].agent === 'codex' ? 'AGENTS.md' : 'CLAUDE.md';
  const common = `Your role file is ${file} in your working folder (${roleDirInBox}): read it first and follow it. ` +
    `KIWI_ROOT is ${kiwi}. The app repo is ${settings.sandboxRoot}; the run folder is ${run}. ` +
    `Give every file argument to a sn_* tool as an absolute path under ${settings.sandboxRoot}.`;
  return {
    crawler: `Your role file is CLAUDE.md in your working folder (${roleDirInBox}): read it first and follow it. KIWI_ROOT is ${kiwi}. ` +
      `Your brief is crawl-brief.md in your working folder. Write requirements.md next to it, then stop.`,
    requirements: `${common} Write recon.md, domain.md, decisions.md and acceptance.md in the run folder, then stop.`,
    developer: `${common} Build the story to acceptance.md and write build.md in the run folder, then stop.`,
    'tester-1': `${common} This is phase 1: write the acceptance tests and tests.md, then stop.`,
    'tester-2': `${common} This is phase 2: prove the build and write qa.md, then stop.`,
    reviewer: `${common} Write security.md, slop.md and review.md in the run folder, then stop.`,
  }[role];
}

/** Copies the role's instruction file and settings into its working folder. */
function prepareRoleFolder(ctx, slug, role, settings) {
  const p = runPaths(ctx, slug);
  const dir = p.roleDir(role);
  const src = join(settings.kiwiRoot, 'roles', ROLES[role].folder);
  mkdirSync(join(dir, '.claude'), { recursive: true });
  for (const f of ['CLAUDE.md', 'AGENTS.md']) if (existsSync(join(src, f))) copyFileSync(join(src, f), join(dir, f));
  if (existsSync(join(src, 'settings.json'))) copyFileSync(join(src, 'settings.json'), join(dir, '.claude', 'settings.json'));
  if (role === 'crawler') copyFileSync(join(p.runDir('story'), 'crawl-brief.md'), join(dir, 'crawl-brief.md'));
  return dir;
}

function preconditions(ctx, slug, role) {
  const run = readRun(ctx, slug);
  const p = runPaths(ctx, slug);
  if (role === 'crawler') {
    if (!run.crawl) throw new HarnessError('NO_CRAWL', 'The crawl is off for this run.');
    const brief = readFileSync(join(p.runDir('story'), 'crawl-brief.md'), 'utf8');
    if (!briefChecked(brief)) throw new HarnessError('BRIEF_NOT_CHECKED', 'A person has to check the crawl brief first: it is all the crawler sees, so it must carry nothing private.');
  }
  if (role === 'developer' || role === 'tester-1') {
    const acc = readAcceptance(ctx, slug);
    if (!acc.signedOff) throw new HarnessError('NOT_SIGNED_OFF', 'acceptance.md is not signed off. Nothing gets built from criteria nobody has agreed to.');
    if (!existsSync(p.tree(ROLES[role].tree))) throw new HarnessError('NO_BRANCH', `The ${ROLES[role].tree} worktree is missing; sign-off creates it.`);
  }
  if (ROLES[role].afterMerge) throw new HarnessError('NOT_BUILT_YET', `${role} runs after the harness merges the tester's branch into the developer's and opens the pull request. That step isn't built yet.`);
  return run;
}

/**
 * Starts one role. Returns { done, stop } at once; done resolves { code, problems } when the agent stops and its
 * changes are checked and committed. onLog gets every line of progress.
 */
export function startRole(ctx, slug, role, { onLog = () => {} } = {}) {
  if (!ROLES[role]) throw new HarnessError('BAD_INPUT', `No role called ${role}. Roles: ${Object.keys(ROLES).join(', ')}.`);
  const settings = loadSettings(ctx);
  preconditions(ctx, slug, role);
  const spec = ROLES[role];
  const sbx = sbxPath(ctx);
  const p = runPaths(ctx, slug);
  const name = sandboxName(slug, role);
  let child = null;
  let stopped = false;

  const step = async (label, args, opts = {}) => {
    onLog(`> ${label}`);
    const r = await ctx.exec(sbx, args, { onLine: onLog, onSpawn: (c) => { child = c; }, ...opts });
    if (stopped) throw new HarnessError('STOPPED', `${role} was stopped.`);
    return r;
  };

  const done = (async () => {
    const roleDir = prepareRoleFolder(ctx, slug, role, settings);
    const tree = spec.tree ? p.tree(spec.tree) : null;
    if (spec.server) {
      onLog(`> pointing ${spec.server} at ${tree}`);
      await registerServer(ctx, spec.server, tree);
    }
    let staticMcp = spec.server || 'none';
    if (role === 'crawler' && (await ctx.exec(sbx, ['mcp', 'inspect', 'firecrawl'])).code === 0) staticMcp = 'firecrawl';

    const exists = (await ctx.exec(sbx, ['ls'])).stdout.split(/\r?\n/).some((l) => l.split(/\s+/)[0] === name);
    if (!exists) {
      const mounts = [roleDir, ...(tree ? [`${tree}:${settings.sandboxRoot}`] : []), `${settings.kiwiRoot}:ro`];
      const r = await step(`creating sandbox ${name}`, ['create', '--name', name, '--static-mcp', staticMcp, spec.agent, ...mounts], { timeout: 10 * 60_000 });
      if (r.code !== 0) throw new HarnessError('SBX_FAILED', `Creating the sandbox failed: ${(r.stderr || r.stdout).trim()}`);
    }

    if (spec.node) {
      const has = await ctx.exec(sbx, ['exec', name, 'sh', '-c', 'command -v node && command -v now-sdk']);
      if (has.code !== 0) {
        const r = await step('installing Node.js and the ServiceNow SDK in the sandbox',
          ['exec', '-u', 'root', name, 'sh', '-c', 'apt-get update && apt-get install -y nodejs npm && npm install -g @servicenow/sdk'], { timeout: 20 * 60_000 });
        if (r.code !== 0) throw new HarnessError('SETUP_FAILED', 'Installing Node.js or the ServiceNow SDK in the sandbox failed; see the log.');
      }
    }

    const inBox = sandboxPath(ctx, roleDir);
    const text = prompt(ctx, role, slug, settings, inBox);
    const env = ['-e', `KIWI_ROOT=${sandboxPath(ctx, settings.kiwiRoot)}`];
    const agentArgs = spec.agent === 'codex'
      ? ['codex', 'exec', '--json', '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', text]
      : ['claude', '-p', text, '--output-format', 'stream-json', '--verbose'];
    let result = null;
    const r = await step(`running ${role}`, ['exec', '-w', inBox, ...env, name, ...agentArgs], {
      timeout: 2 * 60 * 60_000,
      onLine: (line) => {
        onLog(line);
        if (line.startsWith('{"type":"result"')) { try { result = JSON.parse(line); } catch { /* not JSON after all */ } }
      },
    });

    // The crawler writes next to its brief; the run folder gets a copy.
    if (role === 'crawler' && existsSync(join(roleDir, 'requirements.md'))) {
      copyFileSync(join(roleDir, 'requirements.md'), join(p.runDir('story'), 'requirements.md'));
    }
    const runDir = p.runDir(spec.tree || 'story');
    if (result) writeFileSync(join(runDir, `usage-${role}.json`), JSON.stringify({ usage: result.usage, modelUsage: result.modelUsage, duration_ms: result.duration_ms, num_turns: result.num_turns }, null, 2) + '\n');

    const wt = p.tree(spec.tree || 'story');
    const status = await git(ctx, wt, ['status', '--porcelain', '--untracked-files=all', '--ignored=matching']);
    // Ignored files count (the run folder is often ignored), except dependencies and build output.
    const changed = changedPaths(status.stdout)
      .filter((f) => !/(^|\/)(node_modules|dist|target)\//.test(f) && !/^usage-/.test(f.split('/').pop()));
    const problems = pathProblems(role, slug, changed);
    if (problems.length) {
      onLog(`! not committing: ${problems.join(' ')}`);
    } else {
      await commitRunFolder(ctx, slug, spec.tree || 'story', `${role}: ${slug}`);
    }
    updateMeta(ctx, slug, (m) => { m.roles = { ...m.roles, [role]: { code: r.code, finished: ctx.now().toISOString(), problems } }; });
    onLog(`> ${role} finished with code ${r.code}${problems.length ? ', changes left uncommitted' : ''}`);
    return { code: r.code, problems };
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
