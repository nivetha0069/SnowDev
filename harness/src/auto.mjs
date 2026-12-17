// Steps the harness can take on this computer that a person used to type: installing a worktree on the instance with
// now-sdk, and pushing the pull request branch and opening its pull request with gh. Both run on the host, where the
// person's credentials are: nothing here goes into a sandbox. Also the per-run auto-advance record, so run.json says
// which steps ran by themselves and who turned that on.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HarnessError, git, gitOrThrow, loadSettings } from './base.mjs';
import { changedFiles, foreignNative, npmCli, readRun, recordInstall, recordPr, runPaths, treeCommit, updateMeta } from './runs.mjs';

const listed = (files) => `${files.slice(0, 5).join(', ')}${files.length > 5 ? ', ...' : ''}`;
// A remote URL can carry a token (https://user:token@host/...): it is never stored or shown with it.
const cleanRemote = (url) => String(url || '').trim().replace(/\/\/[^@/]+@/, '//');
const hostOf = (url) => String(url || '').trim().replace(/^https?:\/\//i, '').replace(/[/:].*$/, '').toLowerCase();

/**
 * Reads `now-sdk auth --list`: { [alias]: { host, type, default } }. Blocks start with "[alias]" ("*[alias]" for the
 * default) and hold "key = value" lines. Returns null when the output isn't in that shape.
 */
export function parseAuthList(text) {
  const out = {};
  let current = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^\*?\[([^\]]+)\]$/.exec(line);
    if (head) { current = head[1]; out[current] = {}; continue; }
    const kv = /^([a-z]+)\s*=\s*(.*)$/i.exec(line);
    if (kv && current) out[current][kv[1].toLowerCase()] = kv[2].trim();
  }
  return Object.keys(out).length ? out : null;
}

/**
 * The now-sdk this computer runs for a worktree: not the worktree's own node_modules, which the developer's sandbox
 * installs (for Linux) and reinstalls each round, but a copy of its package.json and package-lock.json under
 * ~/.kiwistack/host-sdk/<slug>/<tree>, given npm ci on this computer. No sandbox sees that folder. It is installed again
 * only when the lock file (or package.json) changes. The worktree stays the project now-sdk works on (its cwd).
 * ctx.sdkIn replaces this in demo mode.
 */
async function hostSdk(ctx, slug, tree, wt, onLog = () => {}) {
  if (ctx.sdkIn) return ctx.sdkIn(wt);
  const pkg = join(wt, 'package.json');
  const lock = join(wt, 'package-lock.json');
  if (!existsSync(pkg) || !existsSync(lock)) {
    throw new HarnessError('NO_SDK', `The ${tree} worktree has no package.json and package-lock.json yet, so there is no now-sdk to install with.${tree === 'dev' ? ' The developer adds them when it builds.' : ''}`);
  }
  const dir = join(ctx.home, 'host-sdk', slug, tree);
  const sdk = join(dir, 'node_modules', '@servicenow', 'sdk', 'bin', 'index.js');
  const stamp = createHash('sha256').update(readFileSync(pkg)).update(readFileSync(lock)).update(`${process.platform}-${process.arch}`).digest('hex');
  const stampFile = join(dir, '.stamp');
  if (existsSync(sdk) && existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp) return sdk;
  mkdirSync(dir, { recursive: true });
  for (const f of ['package.json', 'package-lock.json', '.npmrc']) if (existsSync(join(wt, f))) copyFileSync(join(wt, f), join(dir, f));
  onLog(`> npm ci in ${dir}: now-sdk for this computer, from the ${tree} worktree's lock file`);
  // No scripts: this folder holds the packages only, not the project.
  const args = ['ci', '--ignore-scripts', '--no-audit', '--no-fund'];
  const npm = npmCli();
  const r = await (npm ? ctx.exec(process.execPath, [npm, ...args], { cwd: dir, timeout: 15 * 60_000, onLine: onLog }) : ctx.exec('npm', args, { cwd: dir, timeout: 15 * 60_000, onLine: onLog }));
  if (r.code !== 0 || !existsSync(sdk)) {
    throw new HarnessError('NO_SDK', `Installing now-sdk for this computer failed (npm ci in ${dir}): ${(r.stderr || r.stdout || 'no now-sdk in the lock file').trim().split(/\r?\n/).slice(-3).join(' ')}`);
  }
  // A lock file written on one platform can leave out the others' native parts (npm/cli#4828): then now-sdk can't load
  // here either. Not stamped, so the next try installs again.
  const foreign = foreignNative(dir);
  if (foreign) {
    throw new HarnessError('NO_SDK', `The ${tree} worktree's package-lock.json has no native packages for this computer (${process.platform}), only ${foreign.slice(0, 3).join(', ')}, so now-sdk can't run here. Regenerate the lock file with npm install on a computer that lists every platform, or install by hand.`);
  }
  writeFileSync(stampFile, stamp);
  return sdk;
}

/**
 * The instance the kiwistack guard checks (the default kiwistack instance), after checking it isn't production:
 * { host }. ctx.installGuard replaces this in tests. Refuses PRODUCTION, or INSTANCE_UNREACHABLE when it can't tell.
 */
async function guardedInstance(ctx, settings) {
  if (ctx.installGuard) return ctx.installGuard();
  const src = join(settings.kiwiRoot, 'plugins', 'kiwistack', 'mcp', 'servicenow', 'src', 'server.mjs');
  const { defaultContextFactory } = await import(pathToFileURL(src).href);
  const { guard } = defaultContextFactory({ env: ctx.env })();
  try {
    await guard.assertInstance();
  } catch (e) {
    if (e?.code === 'PRODUCTION' || /production/i.test(e?.message || '')) {
      throw new HarnessError('PRODUCTION', `${guard.instance?.host || 'The instance'} reports glide.installation.production=true. Nothing is installed on production.`);
    }
    throw new HarnessError('INSTANCE_UNREACHABLE', `The kiwistack guard couldn't check the instance, so nothing is installed: ${e?.message || e}`);
  }
  return { host: guard.instance?.host || '' };
}

/**
 * Where an install of this run would go, without installing: { alias, aliasHost, host }. alias is settings.sdkAlias,
 * aliasHost the host now-sdk has for it, host the instance the kiwistack guard checked (not production). Refused unless
 * all three are known and the two hosts are the same instance: the guard must check the instance the install goes to.
 */
export async function installTarget(ctx, slug, { tree = 'dev', onLog = () => {} } = {}) {
  const settings = loadSettings(ctx);
  readRun(ctx, slug);
  const alias = settings.sdkAlias;
  if (!alias) throw new HarnessError('NO_SDK_ALIAS', 'No now-sdk alias is set (settings sdkAlias), so the harness doesn\'t know which instance to install to. Set it in Settings.');
  const wt = runPaths(ctx, slug).tree(tree);
  if (!existsSync(wt)) throw new HarnessError('NO_BRANCH', `The ${tree} worktree is missing.`);
  const sdk = await hostSdk(ctx, slug, tree, wt, onLog);
  const list = await ctx.exec(process.execPath, [sdk, 'auth', '--list'], { cwd: wt, timeout: 60_000 });
  const aliases = list.code === 0 ? parseAuthList(list.stdout) : null;
  if (!aliases) throw new HarnessError('SDK_AUTH_UNREADABLE', `now-sdk couldn't list its credentials, so the harness can't tell where ${alias} installs: ${(list.stderr || list.stdout).trim().split(/\r?\n/).slice(-2).join(' ')}`);
  if (!aliases[alias]) throw new HarnessError('NO_SDK_ALIAS', `now-sdk has no credential called ${alias}. Add it with now-sdk auth --add, or change the alias in Settings.`);
  const aliasHost = hostOf(aliases[alias].host);
  const { host: guardRaw } = await guardedInstance(ctx, settings);
  const host = hostOf(guardRaw);
  if (!aliasHost || !host || aliasHost !== host) {
    throw new HarnessError('ALIAS_MISMATCH', `The now-sdk alias ${alias} installs to ${aliasHost || 'an unknown host'}, but the kiwistack guard checks ${host || 'an unknown host'}. ` +
      'Nothing is installed: point the alias, or kiwistack\'s default instance, at the same development instance.');
  }
  return { alias, aliasHost, host };
}

/**
 * Installs a worktree ("dev" before the developer's test round, "pr" before tester-2) on the instance from this
 * computer: now-sdk install --auth <settings.sdkAlias> in that worktree, which uploads what was built there. Refused
 * while the worktree has uncommitted changes, when the alias and the guarded instance differ, or on production
 * (installTarget). Then records the install as name's (recordInstall). automatic: who turned auto-advance on, when
 * auto-advance did this. expect: { alias, host } confirmed earlier; refused (TARGET_CHANGED) if either changed.
 */
export async function installTree(ctx, slug, { tree = 'dev', name, automatic = null, expect = null, onLog = () => {} } = {}) {
  if (!['dev', 'pr'].includes(tree)) throw new HarnessError('BAD_INPUT', 'An install is of the dev worktree or the pr worktree.');
  if (!name || !name.trim()) throw new HarnessError('BAD_INPUT', 'Say whose install this is.');
  const wt = runPaths(ctx, slug).tree(tree);
  const commit = await treeCommit(ctx, slug, tree);
  const dirty = await changedFiles(ctx, wt);
  if (dirty.length) throw new HarnessError('DIRTY', `The ${tree} worktree has uncommitted changes (${listed(dirty)}), so an install of it matches no commit. Commit or discard them first.`);
  const target = await installTarget(ctx, slug, { tree, onLog });
  if (expect && (expect.alias !== target.alias || hostOf(expect.host) !== target.host)) {
    throw new HarnessError('TARGET_CHANGED', expect.alias && expect.host
      ? `Auto-advance was turned on to install with ${expect.alias} on ${expect.host}; it is now ${target.alias} on ${target.host}. Turn it on again to confirm.`
      : `Auto-advance was turned on before the install target was known. It would install with ${target.alias} on ${target.host}: turn it on again to confirm that.`);
  }
  onLog(`> now-sdk install --auth ${target.alias} (${target.host}) in ${wt}, commit ${commit.slice(0, 10)}${automatic ? ', automatic' : ''}`);
  const r = await ctx.exec(process.execPath, [await hostSdk(ctx, slug, tree, wt, onLog), 'install', '--auth', target.alias], { cwd: wt, timeout: 20 * 60_000, onLine: onLog, input: '' });
  if (r.code !== 0) {
    throw new HarnessError('INSTALL_FAILED', `now-sdk install failed (exit ${r.code}); see the log. Nothing was recorded.`, { command: `now-sdk install --auth ${target.alias}` });
  }
  const after = await treeCommit(ctx, slug, tree);
  if (after !== commit) throw new HarnessError('DIRTY', `The ${tree} worktree moved to another commit during the install; nothing was recorded.`);
  const entry = await recordInstall(ctx, slug, { name, tree, automatic });
  onLog(`> recorded the install of ${tree} at ${commit.slice(0, 10)} as ${name.trim()}`);
  return { ...entry, host: target.host };
}

/** The GitHub repository a remote URL names, as gh's --repo takes it ([HOST/]OWNER/REPO), or null (a path, say). */
export function ghRepoOf(remote) {
  const m = String(remote || '').trim().match(/^(?:https?:\/\/(?:[^@/\s]+@)?|ssh:\/\/(?:[^@/\s]+@)?|[^@/:\s]+@)([^/:\s]+)(?::\d+)?[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/);
  if (!m) return null;
  const [, host, owner, repo] = m;
  return host.toLowerCase() === 'github.com' ? `${owner}/${repo}` : `${host}/${owner}/${repo}`;
}

/**
 * The pr worktree's remote and the branch a pull request goes into: { remote, repo, base, branch }. remote is where
 * a push to origin goes (its push URL); repo is the GitHub repository it names, which every gh call is pinned to
 * (--repo), so another remote (an upstream, a fork's parent) can't take the pull request.
 */
async function prTarget(ctx, wt) {
  const remote = cleanRemote((await git(ctx, wt, ['remote', 'get-url', '--push', 'origin'])).stdout);
  if (!remote) throw new HarnessError('NO_REMOTE', 'The app repository has no origin remote to push the pull request branch to.');
  const fetchUrl = cleanRemote((await git(ctx, wt, ['remote', 'get-url', 'origin'])).stdout);
  const repo = ghRepoOf(remote);
  // The same repository over https and ssh is fine; two different ones isn't.
  if (fetchUrl !== remote && ghRepoOf(fetchUrl)?.toLowerCase() !== repo?.toLowerCase()) throw new HarnessError('NO_REMOTE', `origin pushes to ${remote} but fetches from ${fetchUrl}, so it's not clear which repository the pull request belongs to. Make them the same.`);
  if (!repo) throw new HarnessError('NO_REMOTE', `origin (${remote}) isn't a GitHub repository, so gh can't open its pull request.`);
  const branch = (await gitOrThrow(ctx, wt, ['rev-parse', '--abbrev-ref', 'HEAD'], 'Reading the pull request branch')).trim();
  // The remote's default branch: origin/HEAD, else what gh says.
  let base = (await git(ctx, wt, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).stdout.trim().replace(/^origin\//, '');
  if (!base) {
    const r = await ctx.exec('gh', ['repo', 'view', repo, '--json', 'defaultBranchRef', '-q', '.defaultBranchRef.name'], { cwd: wt });
    base = r.code === 0 ? r.stdout.trim() : '';
  }
  if (!base) throw new HarnessError('NO_BASE', 'Couldn\'t tell the remote\'s default branch (origin/HEAD or gh repo view). Run git remote set-head origin --auto in the app repository.', { command: 'git remote set-head origin --auto' });
  return { remote, repo, base, branch };
}

/**
 * Where openPr would push and open the pull request, without doing it: { remote, base, branch }. Before the merge
 * there is no pr worktree: the story's worktree has the same remote, and the branch is the one the merge will cut.
 */
export async function prTargetOf(ctx, slug) {
  const p = runPaths(ctx, slug);
  if (existsSync(p.tree('pr'))) return prTarget(ctx, p.tree('pr'));
  if (!existsSync(p.tree('story'))) throw new HarnessError('NO_BRANCH', 'The story worktree is missing.');
  return { ...(await prTarget(ctx, p.tree('story'))), branch: `story/${slug}-pr` };
}

/**
 * Pushes the pr worktree's branch to origin (never with force) and opens its pull request with gh against the
 * remote's default branch, or reuses the open one for that branch. Then records it (recordPr), which saves diff.patch
 * for the reviewer. gh runs as whoever is signed in on this computer. expect: { remote } confirmed earlier.
 */
export async function openPr(ctx, slug, { automatic = null, expect = null, onLog = () => {} } = {}) {
  const run = readRun(ctx, slug);
  const wt = runPaths(ctx, slug).tree('pr');
  if (!existsSync(wt)) throw new HarnessError('NO_BRANCH', 'The pr worktree is missing: merge first.');
  const dirty = (await changedFiles(ctx, wt)).filter((f) => f !== `.kiwi/runs/${slug}/diff.patch`);
  if (dirty.length) throw new HarnessError('DIRTY', `The pr worktree has uncommitted changes (${listed(dirty)}). Commit or discard them first.`);
  const { remote, repo, base, branch } = await prTarget(ctx, wt);
  // An automatic push goes only to the remote confirmed when auto-advance was turned on: none confirmed, no push.
  if (expect && expect.remote !== remote) {
    throw new HarnessError('TARGET_CHANGED', expect.remote
      ? `Auto-advance was turned on to push to ${expect.remote}; origin is now ${remote}. Turn it on again to confirm.`
      : `Auto-advance was turned on before the remote was known. It would push to ${remote}: turn it on again to confirm that.`);
  }
  onLog(`> git push -u origin ${branch}`);
  const push = await git(ctx, wt, ['push', '-u', 'origin', branch], { onLine: onLog, timeout: 5 * 60_000 });
  if (push.code !== 0) throw new HarnessError('PUSH_FAILED', `Pushing ${branch} failed: ${(push.stderr || push.stdout).trim().split(/\r?\n/).slice(-3).join(' ')}`);
  const open = await ctx.exec('gh', ['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--json', 'url', '-q', '.[0].url'], { cwd: wt });
  let url = open.code === 0 ? open.stdout.trim() : '';
  if (url) onLog(`> reusing the open pull request ${url}`);
  else {
    const body = [
      `Story: ${run.title}`,
      '',
      `The developer's branch with the acceptance tests merged in. The run folder is \`.kiwi/runs/${slug}/\` on this branch.`,
      automatic ? `Opened by kiwistack's auto-advance (turned on by ${automatic}), not by a person. Review it as you would any pull request.` : 'Opened from kiwistack.',
    ].join('\n');
    onLog(`> gh pr create --repo ${repo} --base ${base} --head ${branch}`);
    const r = await ctx.exec('gh', ['pr', 'create', '--repo', repo, '--base', base, '--head', branch, '--title', run.title || slug, '--body', body], { cwd: wt, onLine: onLog });
    url = r.code === 0 ? (r.stdout.match(/https:\/\/\S+\/pull\/\d+/) || [''])[0] : '';
    if (!url) throw new HarnessError('GH_FAILED', `Opening the pull request failed: ${(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-3).join(' ')}`);
  }
  // recordPr diffs against the base: the local branch when there is one, else the remote's.
  const local = (await git(ctx, wt, ['rev-parse', '--verify', '--quiet', `refs/heads/${base}`])).code === 0;
  const entry = await recordPr(ctx, slug, { url, base: local ? base : `origin/${base}` });
  if (automatic) updateMeta(ctx, slug, (m) => { m.pr = { ...m.pr, automatic }; });
  return { ...entry, remote, automatic };
}

/**
 * Turns auto-advance on or off for a run, saved in run.json as autoAdvance: { on, by, at, verifier, alias, host,
 * remote }. What was confirmed when it was turned on (the install target and the remote) is what the automatic steps
 * hold to. stopped: { code, text } when auto-advance turns itself off because a person has to decide or look; it stays
 * off until someone turns it on again. Every change is added to autoLog.
 */
export function setAutoAdvance(ctx, slug, { on, name, verifier = false, alias = null, host = null, remote = null, stopped = null } = {}) {
  readRun(ctx, slug);
  if (on && (!name || !name.trim())) throw new HarnessError('BAD_INPUT', 'Say who turns auto-advance on.');
  const at = ctx.now().toISOString();
  const by = name ? name.trim() : null;
  updateMeta(ctx, slug, (m) => {
    const why = stopped ? { code: String(stopped.code || 'stopped'), text: String(stopped.text || '') } : null;
    m.autoAdvance = on ? { on: true, by, at, verifier: Boolean(verifier), alias, host, remote }
      : { ...(m.autoAdvance || {}), on: false, offBy: by, offAt: at, stopped: why };
    m.autoLog = [...(m.autoLog || []), { step: on ? 'turned on' : why ? 'stopped' : 'turned off', ...(why ? { detail: why.text } : {}), by, at }];
  });
  return readRun(ctx, slug).autoAdvance;
}

/** Adds one automatic step to the run's autoLog: { step, detail, by (who turned auto-advance on), at }. */
export function noteAutoStep(ctx, slug, { step, detail = null } = {}) {
  const run = readRun(ctx, slug);
  const entry = { step: String(step || ''), ...(detail ? { detail: String(detail) } : {}), by: run.autoAdvance?.by || null, at: ctx.now().toISOString() };
  updateMeta(ctx, slug, (m) => { m.autoLog = [...(m.autoLog || []), entry].slice(-200); });
  return entry;
}
