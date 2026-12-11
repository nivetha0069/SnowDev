// Story runs: the story branch and its worktree, the run folder, the crawl brief and the acceptance sign-off.
//
// Layout, under settings.worktrees:
//   <slug>/run.json                     what the harness knows about the run
//   <slug>/story/                       worktree of branch story/<slug>; the run folder is .kiwi/runs/<slug>/ in it
//   <slug>/dev/, <slug>/acceptance/     worktrees of story/<slug>-dev and story/<slug>-acceptance, after sign-off
//   <slug>/pr/                          worktree of story/<slug>-pr: the dev branch with the acceptance branch merged in,
//                                       which is what the pull request holds
//   <slug>/roles/<role>/                each role's working folder: its instruction file and settings
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HarnessError, git, gitOrThrow, loadSettings, today, utcStamp } from './base.mjs';
import { checkRun } from '../../plugins/kiwistack/scripts/check-run.mjs';

export const WORKTREES = ['story', 'dev', 'acceptance', 'pr'];

export function slugify(text) {
  const s = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return s || 'story';
}

export function runPaths(ctx, slug) {
  const settings = loadSettings(ctx);
  const root = join(settings.worktrees, slug);
  const tree = (name) => join(root, name);
  return {
    root,
    meta: join(root, 'run.json'),
    tree,
    runDir: (name = 'story') => join(tree(name), '.kiwi', 'runs', slug),
    roleDir: (role) => join(root, 'roles', role),
  };
}

function readMeta(ctx, slug) {
  const p = runPaths(ctx, slug);
  if (!existsSync(p.meta)) throw new HarnessError('NO_RUN', `No run called ${slug}.`);
  return JSON.parse(readFileSync(p.meta, 'utf8'));
}

function writeMeta(ctx, slug, meta) {
  writeFileSync(runPaths(ctx, slug).meta, JSON.stringify(meta, null, 2) + '\n');
}

/** The instance hosts and scope names in ~/.kiwistack/config.json: the words a crawl brief must never carry. */
function privateWords(ctx) {
  const file = join(ctx.home, 'config.json');
  if (!existsSync(file)) return [];
  try {
    const config = JSON.parse(readFileSync(file, 'utf8'));
    return Object.values(config.instances || {}).flatMap((i) => [i.host, i.host?.split('.')[0], i.scope]).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Takes out what a machine can recognise: instance hosts, scope names, email addresses and sys_ids. Company and
 * people's names it can't recognise, which is why a person checks the brief before the crawl.
 */
export function redact(ctx, text) {
  let out = String(text);
  for (const w of [...new Set(privateWords(ctx))].sort((a, b) => b.length - a.length)) {
    out = out.split(w).join('[removed]');
  }
  return out
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email removed]')
    .replace(/\b[0-9a-f]{32}\b/gi, '[sys_id removed]')
    .replace(/https?:\/\/[\w-]+\.service-now\.com\S*/gi, '[instance link removed]');
}

export function crawlBrief(ctx, { title, story, slug }) {
  const urls = [...new Set((story.match(/https?:\/\/[^\s)>\]]+/g) || []).filter((u) => !/\.service-now\.com/i.test(u)))];
  return `# Crawl brief: ${redact(ctx, title)}

Checked by:

Run: ${slug}
Process: <the process, in generic words>
Module: <the ServiceNow module>
Persona: <who uses it>
Country: <the country whose rules apply, or "any">
Release family: <from sn_instance_info, e.g. Zurich>
URLs:
${urls.length ? urls.map((u) => `- ${u}`).join('\n') : '- none given'}

## Story, with private details taken out
${redact(ctx, story).trim()}

<!-- Before the crawl, a person fills in the lines above, removes any company or people's names, client details or
record values the harness missed, and puts their name and the date on "Checked by:". The crawler sees only this file. -->
`;
}

export async function createRun(ctx, { story, title, crawl, scope = null } = {}) {
  // A scope document (a BRD, runbook, statement of work or a file of user stories) can stand in for the story. Its
  // text is saved as scope.md; the requirements role splits it into stories, or keeps them if it already is stories.
  // The crawl is off for a scope run unless the caller asks for it (crawl: true): a scope document usually names the
  // client, so its brief is written from the document and a person must check it before the crawler sees it.
  if (scope) {
    if (!scope.text || !String(scope.text).trim()) throw new HarnessError('BAD_INPUT', 'The scope document is empty.');
    if (!story || !String(story).trim()) story = `Build what the scope document ${scope.name || 'scope.md'} describes.`;
    crawl = crawl === true;
  } else {
    crawl = crawl !== false;
  }
  if (!story || !String(story).trim()) throw new HarnessError('BAD_INPUT', 'The story is empty.');
  const settings = loadSettings(ctx);
  if (!settings.appRepo || !existsSync(settings.appRepo)) throw new HarnessError('NO_APP_REPO', 'Choose the app repository in the settings first.');
  if ((await git(ctx, settings.appRepo, ['rev-parse', '--verify', 'HEAD'])).code !== 0) {
    throw new HarnessError('NO_APP_REPO', `${settings.appRepo} has no commits yet. Run the "app-repo" fix in the setup check.`);
  }
  const name = (title && title.trim()) || String(story).trim().split(/\r?\n/)[0].slice(0, 80);
  let slug = slugify(name);
  for (let n = 2; existsSync(join(settings.worktrees, slug)); n++) slug = `${slugify(name).slice(0, 36)}-${n}`;
  const p = runPaths(ctx, slug);
  mkdirSync(p.root, { recursive: true });

  const branch = `story/${slug}`;
  await gitOrThrow(ctx, settings.appRepo, ['worktree', 'add', '-b', branch, p.tree('story')], 'Creating the story branch');
  const runDir = p.runDir('story');
  mkdirSync(runDir, { recursive: true });
  const now = ctx.now();
  const write = (f, text) => writeFileSync(join(runDir, f), text);
  write('TASK.md', `${String(story).trim()}\n`);
  write('goal.md', `# Goal: ${name}

## Request, word for word
${String(story).trim()}

## Restatement
Written by the requirements role in recon.md and acceptance.md.

Started (UTC): ${utcStamp(now)}
`);
  if (scope) write('scope.md', `${String(scope.text).trim()}\n`);
  if (crawl) write('crawl-brief.md', crawlBrief(ctx, { title: name, story: scope ? String(scope.text) : String(story), slug }));
  else write('decisions.md', `# Decisions\n\nCrawl: skipped (${scope ? 'the run works from a scope document, which names the client' : 'the person who started the run turned the crawl off'})\n`);

  const meta = { slug, title: name, created: now.toISOString(), crawl: Boolean(crawl), branches: { story: branch }, roles: {}, ...(scope ? { scope: { name: scope.name || 'scope.md' } } : {}) };
  writeMeta(ctx, slug, meta);
  await commitRunFolder(ctx, slug, 'story', `Start run ${slug}`);
  return readRun(ctx, slug);
}

/** Commits the run folder (which app repos often ignore) and anything else changed in one worktree. */
export async function commitRunFolder(ctx, slug, tree, message) {
  const p = runPaths(ctx, slug);
  const wt = p.tree(tree);
  await gitOrThrow(ctx, wt, ['add', '-A'], 'Staging changes');
  await gitOrThrow(ctx, wt, ['add', '-f', join('.kiwi', 'runs', slug)], 'Staging the run folder');
  const r = await git(ctx, wt, ['commit', '-m', message]);
  if (r.code !== 0 && !/nothing to commit|no changes added/i.test(r.stdout + r.stderr)) {
    throw new HarnessError('GIT_FAILED', `Committing failed: ${(r.stderr || r.stdout).trim()}`);
  }
}

function filesIn(dir) {
  if (!existsSync(dir)) return {};
  const out = {};
  for (const f of readdirSync(dir)) {
    const s = statSync(join(dir, f));
    if (s.isFile()) out[f] = { size: s.size, modified: s.mtime.toISOString() };
  }
  return out;
}

export function stageOf(files, acceptanceText) {
  const has = (f) => Boolean(files[f]);
  if (has('gate.txt')) return /^PASS/m.test(files['gate.txt'].text || '') ? 'done' : 'gated';
  if (has('review.md')) return 'reviewing';
  if (has('qa.md')) return 'testing';
  if (has('build.md') || has('tests.md')) return 'building';
  if (acceptanceText && parseAcceptance(acceptanceText).signedOff) return 'signed-off';
  if (has('acceptance.md')) return 'criteria';
  if (has('requirements.md')) return 'crawled';
  if (has('instance.md')) return 'instance-checked';
  return 'new';
}

export function readRun(ctx, slug) {
  const meta = readMeta(ctx, slug);
  const p = runPaths(ctx, slug);
  const files = {};
  // A file can exist on several branches; the one furthest along the flow wins: story, then acceptance, then dev.
  for (const tree of ['story', 'acceptance', 'dev', 'pr']) {
    for (const [f, info] of Object.entries(filesIn(p.runDir(tree)))) files[f] = { ...info, where: tree };
  }
  if (files['gate.txt']) files['gate.txt'].text = readFileSync(join(p.runDir(files['gate.txt'].where), 'gate.txt'), 'utf8');
  const acc = files['acceptance.md'] ? readFileSync(join(p.runDir(files['acceptance.md'].where), 'acceptance.md'), 'utf8') : '';
  const stage = stageOf(files, acc);
  if (files['gate.txt']) delete files['gate.txt'].text;
  return { slug, dir: p.runDir('story'), title: meta.title, created: meta.created, crawl: meta.crawl, stage, branches: meta.branches, roles: meta.roles || {}, installs: meta.installs || [], merges: meta.merges || [], fixRounds: meta.fixRounds || {}, models: meta.models || {}, extraRounds: meta.extraRounds || [], pr: meta.pr || null, gate: meta.gate || null, scope: meta.scope || null, autoAdvance: meta.autoAdvance || null, autoLog: meta.autoLog || [], files };
}

export function listRuns(ctx) {
  const { worktrees } = loadSettings(ctx);
  if (!existsSync(worktrees)) return [];
  return readdirSync(worktrees)
    .filter((d) => existsSync(join(worktrees, d, 'run.json')))
    .map((d) => { const r = readRun(ctx, d); return { slug: r.slug, title: r.title, created: r.created, stage: r.stage }; })
    .sort((a, b) => b.created.localeCompare(a.created));
}

export function readRunFile(ctx, slug, name) {
  const run = readRun(ctx, slug);
  const f = run.files[name];
  if (!f || /[\\/]/.test(name)) throw new HarnessError('NO_FILE', `${slug} has no ${name}.`);
  return readFileSync(join(runPaths(ctx, slug).runDir(f.where), name), 'utf8');
}

/** Paths changed in a worktree, leaving out dependencies and build output. */
export async function changedFiles(ctx, wt, { ignored = false } = {}) {
  const args = ['status', '--porcelain', '--untracked-files=all', ...(ignored ? ['--ignored=matching'] : [])];
  const r = await git(ctx, wt, args);
  return r.stdout.split(/\r?\n/).filter(Boolean)
    .map((l) => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop())
    .filter((f) => !/(^|\/)(node_modules|dist|target|\.now)\//.test(f) && !/^usage-/.test(f.split('/').pop()));
}

/** The dev worktree's current commit. */
export async function devCommit(ctx, slug) {
  return treeCommit(ctx, slug, 'dev');
}

/** A worktree's current commit: dev (the developer's branch) or pr (the merged branch). */
export async function treeCommit(ctx, slug, tree) {
  const wt = runPaths(ctx, slug).tree(tree);
  if (!existsSync(wt)) {
    throw new HarnessError('NO_BRANCH', tree === 'pr' ? `The pr worktree is missing: merge first (node harness/cli.mjs merge ${slug}).` : `The ${tree} worktree is missing; sign-off creates it.`);
  }
  return (await gitOrThrow(ctx, wt, ['rev-parse', 'HEAD'], `Reading the ${tree} commit`)).trim();
}

/**
 * Whether the app at a worktree's commit `head` is what installing `installed` put on the instance: the same commit,
 * or later commits that change only the run folder (.kiwi/), which isn't part of the app. A role's own notes, such as
 * a tester-2 that ran out of tokens after committing a partial qa.md, then don't ask for the same build again.
 */
export async function sameAppAs(ctx, wt, installed, head) {
  if (installed === head) return true;
  const r = await git(ctx, wt, ['diff', '--name-only', installed, head]);
  if (r.code !== 0) return false;
  const files = r.stdout.split(/\r?\n/).filter(Boolean);
  return files.every((f) => f.startsWith('.kiwi/'));
}

/** The last recorded install of one worktree. Installs recorded before worktrees were named are dev installs. */
export function lastInstall(installs, tree) {
  return (installs || []).filter((i) => (i.tree || 'dev') === tree).at(-1) || null;
}

const listed = (files) => `${files.slice(0, 5).join(', ')}${files.length > 5 ? ', ...' : ''}`;

/**
 * Records that a person installed a worktree on the instance (now-sdk install there, with their own login): the
 * developer's (tree "dev", before its test round) or the merged one (tree "pr", before tester-2). Refused while the
 * worktree has uncommitted changes: what is on the instance must match a commit.
 */
export async function recordInstall(ctx, slug, { name, tree = 'dev', automatic = null } = {}) {
  if (!name || !name.trim()) throw new HarnessError('BAD_INPUT', 'Say who installed it.');
  if (!['dev', 'pr'].includes(tree)) throw new HarnessError('BAD_INPUT', 'An install is of the dev worktree or the pr worktree.');
  const commit = await treeCommit(ctx, slug, tree);
  const dirty = await changedFiles(ctx, runPaths(ctx, slug).tree(tree));
  if (dirty.length) {
    throw new HarnessError('DIRTY', `The ${tree} worktree has uncommitted changes (${listed(dirty)}), so an install of it matches no commit. Commit or discard them, install again, then record it.`);
  }
  // automatic: who turned auto-advance on, when auto-advance installed it (installTree).
  const entry = { commit, tree, by: name.trim(), at: ctx.now().toISOString(), ...(automatic ? { automatic } : {}) };
  updateMeta(ctx, slug, (m) => { m.installs = [...(m.installs || []), entry]; });
  return entry;
}

/** Fix rounds a role may have in this run: MAX_FIX_ROUNDS, plus one for each extra round a person allowed. */
export function fixRoundLimit(run, role, max) {
  return max + (run.extraRounds || []).filter((x) => x.role === role).length;
}

/**
 * Records that a person gives a role one more fix round than the limit, for this run only. Each call allows one round,
 * and the run keeps who allowed it and when.
 */
export async function allowRound(ctx, slug, { role, name } = {}) {
  if (!name || !name.trim()) throw new HarnessError('BAD_INPUT', 'Say who allows the extra round.');
  if (!['developer', 'tester-1'].includes(role)) throw new HarnessError('BAD_INPUT', 'Only the developer and tester-1 have fix rounds.');
  readMeta(ctx, slug);
  const entry = { role, by: name.trim(), at: ctx.now().toISOString() };
  updateMeta(ctx, slug, (m) => { m.extraRounds = [...(m.extraRounds || []), entry]; });
  return entry;
}

// ---- merge ---------------------------------------------------------------------------------------------------------

/** Files the build writes, which a merge may take from the incoming branch and the build after it rewrites. */
const regenerated = (f) => f.startsWith('src/fluent/generated/') || f === 'package-lock.json';

const KEYS = 'src/fluent/generated/keys.ts';

/**
 * Splits keys.ts into its two sections' entries, each as its lines and an identity: an explicit entry by its key, a
 * composite one by its table and key fields. Returns null when the file isn't in the shape now-sdk writes.
 */
function keyEntries(text) {
  const lines = text.split(/\r?\n/);
  const sections = {};
  let section = null, start = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^ {16}explicit: \{$/.test(l)) { section = { name: 'explicit', open: i, entries: [] }; continue; }
    if (/^ {16}composite: \[$/.test(l)) { section = { name: 'composite', open: i, entries: [] }; continue; }
    if (!section) continue;
    if (/^ {16}[}\]],?$/.test(l)) { section.close = i; sections[section.name] = section; section = null; continue; }
    if (start < 0 && /^ {20}(\S+: )?\{$/.test(l)) { start = i; continue; }
    if (start >= 0 && /^ {20}\},?$/.test(l)) {
      const body = lines.slice(start, i + 1);
      const id = section.name === 'explicit'
        ? body[0].trim().replace(/: \{$/, '').replace(/^'|'$/g, '')
        : body.filter((x) => !/^\s*id: /.test(x)).map((x) => x.trim()).join(' ');
      section.entries.push({ id, lines: body.map((x, k) => (k === body.length - 1 ? x.replace(/\}$/, '},') : x)) });
      start = -1;
    }
  }
  return sections.explicit && sections.composite ? { lines, sections } : null;
}

/**
 * Merges two copies of keys.ts. Every record keeps the id the merged branch (ours) already has, because that one is
 * installed; records only the incoming branch knows are added with its ids. Taking either side whole would drop the
 * other's ids, and the build would then give those records new ones: a second copy of each on the next install.
 */
export function mergeKeys(ours, theirs) {
  const a = keyEntries(ours), b = keyEntries(theirs);
  if (!a || !b) return null;
  const out = [...a.lines];
  // The later section first, so the earlier one's line numbers still hold.
  for (const name of ['composite', 'explicit']) {
    const have = new Set(a.sections[name].entries.map((e) => e.id));
    const extra = b.sections[name].entries.filter((e) => !have.has(e.id)).flatMap((e) => e.lines);
    out.splice(a.sections[name].close, 0, ...extra);
  }
  return out.join('\n');
}

/**
 * Merges one branch into a worktree. A conflict in keys.ts is merged entry by entry; one only in other regenerated
 * files takes the incoming side, which the build rewrites; any other conflict aborts.
 */
async function mergeBranch(ctx, wt, branch, onLog) {
  onLog(`> merging ${branch}`);
  const r = await git(ctx, wt, ['merge', '--no-ff', '--no-edit', '-m', `Merge ${branch}`, branch]);
  if (r.code === 0) return;
  const conflicted = (await git(ctx, wt, ['diff', '--name-only', '--diff-filter=U'])).stdout.split(/\r?\n/).filter(Boolean);
  if (conflicted.length && conflicted.every(regenerated)) {
    for (const f of conflicted) {
      if (f === KEYS) {
        const ours = await gitOrThrow(ctx, wt, ['show', `:2:${f}`], `Reading ${f} on this side`);
        const theirs = await gitOrThrow(ctx, wt, ['show', `:3:${f}`], `Reading ${f} from ${branch}`);
        const merged = mergeKeys(ours, theirs);
        if (merged === null) {
          await git(ctx, wt, ['merge', '--abort']);
          throw new HarnessError('MERGE_CONFLICT', `Merging ${branch} conflicts in ${f}, which isn't in the shape now-sdk writes. The merge was undone: a person resolves it in ${wt}.`);
        }
        writeFileSync(join(wt, f), merged);
        onLog(`> merged ${f} entry by entry: installed ids kept, ${branch}'s new ones added`);
      } else {
        await gitOrThrow(ctx, wt, ['checkout', '--theirs', '--', f], `Taking ${f} from ${branch}`);
        onLog(`> took ${f} from ${branch}; the build rewrites it`);
      }
      await gitOrThrow(ctx, wt, ['add', '--', f], `Staging ${f}`);
    }
    await gitOrThrow(ctx, wt, ['commit', '--no-edit'], `Finishing the merge of ${branch}`);
    return;
  }
  await git(ctx, wt, ['merge', '--abort']);
  throw new HarnessError('MERGE_CONFLICT', conflicted.length
    ? `Merging ${branch} conflicts in ${listed(conflicted)}. The merge was undone: a person resolves it in ${wt}.`
    : `Merging ${branch} failed: ${(r.stderr || r.stdout).trim()}`);
}

/** npm's own script, run with this node: no shell, so the .cmd shims on Windows don't matter. */
export function npmCli() {
  const dir = dirname(process.execPath);
  return [join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')].find(existsSync) || null;
}

const PLATFORM_PART = /-(linux|darwin|win32|freebsd|openbsd|android|sunos)-/;

/**
 * The packages in dir/node_modules built for another computer: when it has packages with a native part for some
 * platform (@napi-rs/keyring-linux-x64-gnu, @swc/core-win32-x64-msvc...) but none for this one, the names of
 * those; else null. A sandbox installs Linux ones, which can't run on Windows ("Cannot find native binding").
 */
export function foreignNative(dir) {
  const nm = join(dir, 'node_modules');
  if (!existsSync(nm)) return null;
  const native = [];
  for (const scope of readdirSync(nm).filter((n) => n.startsWith('@'))) {
    let names = [];
    try { names = readdirSync(join(nm, scope)); } catch { continue; }
    for (const n of names) if (PLATFORM_PART.test(`${n}-`)) native.push(`${scope}/${n}`);
  }
  if (!native.length) return null;
  return native.some((n) => n.includes(`-${process.platform}-`)) ? null : native;
}

/**
 * Builds the merged branch on the host: npm ci when the dependencies are missing, the lock file changed, or they
 * were installed for another platform (a sandbox's), then now-sdk build, which writes the ids of the merged records
 * into src/fluent/generated/.
 */
async function buildTree(ctx, wt, { lockChanged, onLog }) {
  if (!existsSync(join(wt, 'package.json'))) {
    onLog('> no package.json in the merged branch: nothing to build');
    return false;
  }
  const npm = npmCli();
  const run = (args) => (npm ? ctx.exec(process.execPath, [npm, ...args], { cwd: wt, timeout: 15 * 60_000, onLine: onLog }) : ctx.exec('npm', args, { cwd: wt, timeout: 15 * 60_000, onLine: onLog }));
  const foreign = foreignNative(wt);
  if (lockChanged || !existsSync(join(wt, 'node_modules')) || foreign) {
    onLog(foreign ? `> npm ci (the packages were installed for another platform: ${foreign.slice(0, 3).join(', ')})` : '> npm ci');
    const r = await run(['ci']);
    if (r.code !== 0) throw new HarnessError('BUILD_FAILED', `npm ci failed in ${wt}: ${(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-5).join(' ')}`);
  }
  onLog('> now-sdk build');
  const sdk = join(wt, 'node_modules', '@servicenow', 'sdk', 'bin', 'index.js');
  const r = await ctx.exec(process.execPath, [sdk, 'build'], { cwd: wt, timeout: 15 * 60_000, onLine: onLog });
  if (r.code !== 0) throw new HarnessError('BUILD_FAILED', `now-sdk build failed on the merged branch in ${wt}. Nothing was committed after the merge; see the log.`);
  return true;
}

/**
 * Step 4 of the flow (roles/README.md): merges the developer's branch and the tester's acceptance branch into
 * story/<slug>-pr, in its own worktree, builds it, and commits the build's ids. The first merge cuts the pr branch
 * from dev; later ones (after fix rounds) merge both branches in again. Refused while dev or acceptance has
 * uncommitted changes: only commits are merged.
 */
export async function mergeRun(ctx, slug, { onLog = () => {}, automatic = null } = {}) {
  readMeta(ctx, slug);
  const p = runPaths(ctx, slug);
  const branches = { dev: `story/${slug}-dev`, acceptance: `story/${slug}-acceptance`, pr: `story/${slug}-pr` };
  const heads = {};
  for (const tree of ['dev', 'acceptance']) {
    if (!existsSync(p.tree(tree))) throw new HarnessError('NO_BRANCH', `The ${tree} worktree is missing; sign-off creates it.`);
    const dirty = await changedFiles(ctx, p.tree(tree));
    if (dirty.length) throw new HarnessError('DIRTY', `The ${tree} worktree has uncommitted changes (${listed(dirty)}). Only commits are merged: commit or discard them first.`);
    heads[tree] = await treeCommit(ctx, slug, tree);
  }
  const wt = p.tree('pr');
  const lock = async () => (await git(ctx, wt, ['rev-parse', 'HEAD:package-lock.json'])).stdout.trim();
  let lockBefore = null;
  if (!existsSync(wt)) {
    const exists = (await git(ctx, p.tree('dev'), ['rev-parse', '--verify', '--quiet', `refs/heads/${branches.pr}`])).code === 0;
    onLog(exists ? `> checking out ${branches.pr}` : `> cutting ${branches.pr} from ${branches.dev}`);
    await gitOrThrow(ctx, p.tree('dev'), exists ? ['worktree', 'add', wt, branches.pr] : ['worktree', 'add', '-b', branches.pr, wt, branches.dev], `Creating the ${branches.pr} worktree`);
    if (exists) { lockBefore = await lock(); await mergeBranch(ctx, wt, branches.dev, onLog); }
  } else {
    const dirty = await changedFiles(ctx, wt);
    if (dirty.length) throw new HarnessError('DIRTY', `The pr worktree has uncommitted changes (${listed(dirty)}). Commit or discard them first.`);
    lockBefore = await lock();
    await mergeBranch(ctx, wt, branches.dev, onLog);
  }
  await mergeBranch(ctx, wt, branches.acceptance, onLog);
  const built = await buildTree(ctx, wt, { lockChanged: lockBefore !== null && lockBefore !== (await lock()), onLog });
  if (built) await commitRunFolder(ctx, slug, 'pr', `Build ids for the merge of ${slug}`);
  const commit = await treeCommit(ctx, slug, 'pr');
  const entry = { commit, dev: heads.dev, acceptance: heads.acceptance, built, at: ctx.now().toISOString(), ...(automatic ? { automatic } : {}) };
  updateMeta(ctx, slug, (m) => { m.branches = { ...m.branches, pr: branches.pr }; m.merges = [...(m.merges || []), entry]; });
  return { ...entry, tree: wt };
}

/**
 * Records the pull request a person opened for the merged branch (the "pr" worktree: the developer's commit with the
 * tester's acceptance branch merged in). Saves the pull request's diff against the base branch as diff.patch in that
 * worktree's run folder, which is what the reviewer reads. Refused while the worktree has uncommitted changes: a
 * review must be of a commit.
 */
export async function recordPr(ctx, slug, { url, base = 'main' } = {}) {
  const link = String(url || '').trim();
  if (!/^https:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/\d+$/.test(link)) {
    throw new HarnessError('BAD_INPUT', 'Give the pull request URL, for example https://github.com/owner/repo/pull/1.');
  }
  const p = runPaths(ctx, slug);
  const wt = p.tree('pr');
  if (!existsSync(wt)) {
    throw new HarnessError('NO_BRANCH', `The pr worktree is missing. Merge first (node harness/cli.mjs merge ${slug}), then open the pull request from it.`);
  }
  const dirty = (await changedFiles(ctx, wt)).filter((f) => f !== `.kiwi/runs/${slug}/diff.patch`);
  if (dirty.length) {
    throw new HarnessError('DIRTY', `The pr worktree has uncommitted changes (${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ', ...' : ''}), so the pull request does not hold them. Commit and push them, then record it.`);
  }
  const commit = (await gitOrThrow(ctx, wt, ['rev-parse', 'HEAD'], 'Reading the pull request commit')).trim();
  const branch = (await gitOrThrow(ctx, wt, ['rev-parse', '--abbrev-ref', 'HEAD'], 'Reading the pull request branch')).trim();
  // The lock file and the generated id map are thousands of lines that nobody reviews line by line.
  const diff = await gitOrThrow(ctx, wt, ['diff', `${base}...HEAD`, '--', '.', ':(exclude)package-lock.json', ':(exclude)src/fluent/generated'], 'Reading the pull request diff');
  mkdirSync(p.runDir('pr'), { recursive: true });
  writeFileSync(join(p.runDir('pr'), 'diff.patch'), diff);
  const entry = { url: link, branch, base, commit, at: ctx.now().toISOString() };
  updateMeta(ctx, slug, (m) => { m.pr = entry; });
  return entry;
}

/**
 * Runs the proof gate (plugins/kiwistack/scripts/check-run.mjs) on the pr worktree's run folder and writes gate.txt:
 * "PASS" and the commit, or "FAIL" and each problem. The stage reads gate.txt, so a run is done only when the gate
 * passed on the reviewed pull request. Refused (NO_PR) before a pull request is recorded and (NO_FILE) before the
 * reviewer wrote review.md: the gate is the last step, not a shortcut. Commits gate.txt on the pr branch.
 */
export async function runGate(ctx, slug, { automatic = null } = {}) {
  const meta = readMeta(ctx, slug);
  if (!meta.pr) throw new HarnessError('NO_PR', 'The gate runs on the reviewed pull request: record it first (record-pr), then start the reviewer.');
  const p = runPaths(ctx, slug);
  const dir = p.runDir('pr');
  if (!existsSync(join(dir, 'review.md'))) throw new HarnessError('NO_FILE', 'There is no review.md in the pr worktree yet: start the reviewer first.');
  const wt = p.tree('pr');
  const commit = (await gitOrThrow(ctx, wt, ['rev-parse', 'HEAD'], 'Reading the pr commit')).trim();
  const problems = checkRun(dir);
  const passed = problems.length === 0;
  const at = ctx.now().toISOString();
  const text = passed
    ? `PASS\nProof gate passed on ${commit} at ${at}.\n`
    : `FAIL\nProof gate failed on ${commit} at ${at}: ${problems.length} problem(s).\n${problems.map((x) => `- ${x}`).join('\n')}\n`;
  writeFileSync(join(dir, 'gate.txt'), text);
  await commitRunFolder(ctx, slug, 'pr', `Proof gate: ${passed ? 'PASS' : 'FAIL'}`);
  updateMeta(ctx, slug, (m) => { m.gate = { passed, commit, at, problems: problems.length, ...(automatic ? { automatic } : {}) }; });
  return { passed, commit, problems };
}

/** The first line of a review file that states a verdict, or its first line of text. */
function verdictLine(file) {
  if (!existsSync(file)) return null;
  const lines = readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // Either a "Verdict" heading with the verdict on the next line, a "Verdict: ..." line, or the file's first line of text.
  const heading = lines.findIndex((l) => /^#+\s*verdict\s*$/i.test(l));
  const line = (heading >= 0 && lines[heading + 1]) || lines.find((l) => /verdict\s*:/i.test(l)) || lines.find((l) => !l.startsWith('#')) || lines[0];
  return line ? line.replace(/^[#>*\-\s]+/, '') : null;
}

/**
 * Posts the reviewer's verdicts on the pull request, with gh on the host: no sandbox holds GitHub credentials. The
 * comment says what it is, so nobody takes it for a person's review.
 */
export async function postReview(ctx, slug) {
  const meta = readMeta(ctx, slug);
  if (!meta.pr) throw new HarnessError('NO_PR', 'No pull request is recorded for this run (record-pr).');
  const dir = runPaths(ctx, slug).runDir('pr');
  const review = verdictLine(join(dir, 'review.md'));
  if (!review) throw new HarnessError('NO_FILE', 'There is no review.md in the pr worktree yet: start the reviewer first.');
  const agent = meta.roles?.reviewer?.agent || 'the reviewer';
  const body = [
    `**Pipeline review by ${agent}, on a different model from the developer.** This is input for the person who reviews the pull request, not an approval.`,
    '',
    `- Review: ${review}`,
    `- Security: ${verdictLine(join(dir, 'security.md')) || 'no security.md'}`,
    `- Slop: ${verdictLine(join(dir, 'slop.md')) || 'no slop.md'}`,
    '',
    `The full files are in \`.kiwi/runs/${slug}/\` on this branch: \`review.md\`, \`security.md\` and \`slop.md\`.`,
  ].join('\n');
  const r = await ctx.exec('gh', ['pr', 'comment', meta.pr.url, '--body', body]);
  if (r.code !== 0) throw new HarnessError('GH_FAILED', `Posting the review failed: ${(r.stderr || r.stdout).trim()}`);
  updateMeta(ctx, slug, (m) => { m.pr = { ...m.pr, reviewPosted: ctx.now().toISOString() }; });
  return { url: meta.pr.url, body };
}

export function updateMeta(ctx, slug, fn) {
  const meta = readMeta(ctx, slug);
  fn(meta);
  writeMeta(ctx, slug, meta);
  return meta;
}

// ---- crawl brief -------------------------------------------------------------------------------------------------

export function briefChecked(text) {
  const m = /^Checked by:[ \t]*(\S[^\n]*?),?[ \t]+(\d{4}-\d{2}-\d{2})[ \t]*$/m.exec(text || '');
  return m ? { name: m[1].replace(/,$/, ''), date: m[2] } : null;
}

export async function checkCrawlBrief(ctx, slug, { name, text } = {}) {
  if (!name || !name.trim()) throw new HarnessError('BAD_INPUT', 'Say who checked the brief.');
  const p = runPaths(ctx, slug);
  const file = join(p.runDir('story'), 'crawl-brief.md');
  if (!existsSync(file)) throw new HarnessError('NO_FILE', `${slug} has no crawl brief: the crawl is off for this run.`);
  let brief = text ?? readFileSync(file, 'utf8');
  const leaks = privateWords(ctx).filter((w) => brief.includes(w));
  if (leaks.length) throw new HarnessError('PRIVATE_DETAIL', `The brief still names ${leaks.join(', ')}. Take it out before the crawl.`);
  const line = `Checked by: ${name.trim()}, ${today(ctx.now())}`;
  brief = /^Checked by:.*$/m.test(brief) ? brief.replace(/^Checked by:.*$/m, line) : `${line}\n\n${brief}`;
  writeFileSync(file, brief);
  await commitRunFolder(ctx, slug, 'story', `Crawl brief checked by ${name.trim()}`);
  return { text: brief, checked: briefChecked(brief) };
}

// ---- acceptance --------------------------------------------------------------------------------------------------

function section(text, heading) {
  const i = text.indexOf(`\n${heading}`);
  if (i < 0) return '';
  const rest = text.slice(i + heading.length + 1);
  const end = rest.search(/\n## /);
  return end < 0 ? rest : rest.slice(0, end);
}

export function parseAcceptance(text) {
  const signed = /^Signed off:[ \t]*(\S[^\n]*?),?[ \t]+(\d{4}-\d{2}-\d{2})[ \t]*$/m.exec(text);
  const criteria = [];
  const parts = text.split(/^### (AC\d+)\b[ \t]*/m);
  for (let i = 1; i < parts.length; i += 2) {
    const body = parts[i + 1].split(/\n## /)[0];
    const field = (name) => (new RegExp(`^- ${name}:[ \\t]*(.*)$`, 'mi').exec(body) || [])[1]?.trim() || '';
    criteria.push({
      id: parts[i],
      title: body.split('\n')[0].trim(),
      given: field('Given'), when: field('When'), then: field('Then'),
      definition: field('Definition'), fact: field('Fact'), requirement: field('Requirement'), reach: field('Reach'),
    });
  }
  const openQuestions = section(text, '## Open questions').split('\n').map((l) => l.replace(/^\s*[-*\d.]+\s*/, '').trim()).filter(Boolean);
  return { text, signedOff: signed ? { name: signed[1].replace(/,$/, ''), date: signed[2] } : null, criteria, openQuestions };
}

function acceptanceFile(ctx, slug) {
  readMeta(ctx, slug);
  return join(runPaths(ctx, slug).runDir('story'), 'acceptance.md');
}

export function readAcceptance(ctx, slug) {
  const file = acceptanceFile(ctx, slug);
  if (!existsSync(file)) throw new HarnessError('NO_FILE', `${slug} has no acceptance.md yet: the requirements role writes it.`);
  return parseAcceptance(readFileSync(file, 'utf8'));
}

export async function saveAcceptance(ctx, slug, text) {
  const file = acceptanceFile(ctx, slug);
  if (existsSync(file) && parseAcceptance(readFileSync(file, 'utf8')).signedOff) {
    throw new HarnessError('SIGNED_OFF', 'acceptance.md is signed off, so it can no longer change. Start a new run to change the criteria.');
  }
  if (parseAcceptance(text).signedOff) throw new HarnessError('BAD_INPUT', 'Sign off with the Sign off button, not by editing the text.');
  writeFileSync(file, text);
  await commitRunFolder(ctx, slug, 'story', 'Edit acceptance criteria');
  return parseAcceptance(text);
}

/**
 * Signs off acceptance.md, commits the run folder on story/<slug>, and cuts the developer's and the tester's branches
 * from that commit, each in its own worktree (roles/README.md, "Branches and worktrees").
 */
export async function signOff(ctx, slug, { name } = {}) {
  if (!name || !name.trim()) throw new HarnessError('BAD_INPUT', 'Say who is signing off.');
  const current = readAcceptance(ctx, slug);
  if (current.signedOff) throw new HarnessError('SIGNED_OFF', `Already signed off by ${current.signedOff.name} on ${current.signedOff.date}.`);
  if (!current.criteria.length) throw new HarnessError('NO_CRITERIA', 'acceptance.md has no criteria ("### AC1 ..."), so there is nothing to sign off.');
  const line = `Signed off: ${name.trim()}, ${today(ctx.now())}`;
  const text = /^Signed off:.*$/m.test(current.text) ? current.text.replace(/^Signed off:.*$/m, line) : current.text.replace(/^(# .*\n)/, `$1\n${line}\n`);
  writeFileSync(acceptanceFile(ctx, slug), text);
  await commitRunFolder(ctx, slug, 'story', `Acceptance signed off by ${name.trim()}`);

  const p = runPaths(ctx, slug);
  const story = p.tree('story');
  const branches = { dev: `story/${slug}-dev`, acceptance: `story/${slug}-acceptance` };
  for (const [tree, branch] of Object.entries(branches)) {
    if (!existsSync(p.tree(tree))) await gitOrThrow(ctx, story, ['worktree', 'add', '-b', branch, p.tree(tree), 'HEAD'], `Creating ${branch}`);
  }
  updateMeta(ctx, slug, (m) => { m.branches = { ...m.branches, ...branches }; m.signedOff = { name: name.trim(), date: today(ctx.now()) }; });
  return parseAcceptance(text);
}
