// Story runs: the story branch and its worktree, the run folder, the crawl brief and the acceptance sign-off.
//
// Layout, under settings.worktrees:
//   <slug>/run.json                     what the harness knows about the run
//   <slug>/story/                       worktree of branch story/<slug>; the run folder is .kiwi/runs/<slug>/ in it
//   <slug>/dev/, <slug>/acceptance/     worktrees of story/<slug>-dev and story/<slug>-acceptance, after sign-off
//   <slug>/roles/<role>/                each role's working folder: its instruction file and settings
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HarnessError, git, gitOrThrow, loadSettings, today, utcStamp } from './base.mjs';

export const WORKTREES = ['story', 'dev', 'acceptance'];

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

export async function createRun(ctx, { story, title, crawl = true } = {}) {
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
  if (crawl) write('crawl-brief.md', crawlBrief(ctx, { title: name, story: String(story), slug }));
  else write('decisions.md', `# Decisions\n\nCrawl: skipped (the person who started the run turned the crawl off)\n`);

  const meta = { slug, title: name, created: now.toISOString(), crawl: Boolean(crawl), branches: { story: branch }, roles: {} };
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
  return 'new';
}

export function readRun(ctx, slug) {
  const meta = readMeta(ctx, slug);
  const p = runPaths(ctx, slug);
  const files = {};
  // A file can exist on several branches; the one furthest along the flow wins: story, then acceptance, then dev.
  for (const tree of ['story', 'acceptance', 'dev']) {
    for (const [f, info] of Object.entries(filesIn(p.runDir(tree)))) files[f] = { ...info, where: tree };
  }
  if (files['gate.txt']) files['gate.txt'].text = readFileSync(join(p.runDir(files['gate.txt'].where), 'gate.txt'), 'utf8');
  const acc = files['acceptance.md'] ? readFileSync(join(p.runDir(files['acceptance.md'].where), 'acceptance.md'), 'utf8') : '';
  const stage = stageOf(files, acc);
  if (files['gate.txt']) delete files['gate.txt'].text;
  return { slug, dir: p.runDir('story'), title: meta.title, created: meta.created, crawl: meta.crawl, stage, branches: meta.branches, roles: meta.roles || {}, files };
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
      definition: field('Definition'), fact: field('Fact'), requirement: field('Requirement'),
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
