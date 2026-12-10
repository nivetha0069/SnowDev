#!/usr/bin/env node
// Proof gate for a kiwi-team run folder. A run is not done until this passes.
// Usage: node check-run.mjs <runDir>   (exit 0 = pass, 1 = fail; prints each problem)
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED = {
  'goal.md': [],
  'recon.md': ['## Facts', '## Counts'],
  'domain.md': ['## Definitions'],
  'decisions.md': [],
  'build.md': ['## Built'],
  'qa.md': ['## Counts', '## States', '## Findings'],
  'security.md': ['## Verdict'],
  'review.md': [],
  'slop.md': ['## Verdict'],
};
// Text that should never reach a user-facing artifact.
const SLOP = [/\bTODO\b/, /\bTBD\b/, /lorem ipsum/i, /\bplaceholder\b/i, /\bFIXME\b/, /<insert[^>]*>/i, /\bXXX\b/];
// A table name or sys_id in a user-facing label is a design failure.
const RAW_IN_LABEL = /\b([a-z][a-z0-9]*_[a-z0-9_]+|[0-9a-f]{32})\b/;
// The run start, which the capture audit needs: "Started (UTC): 2026-11-17 11:59:39".
const STARTED = /Started \(UTC\):\s*\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/;
// Files whose findings must each carry a proof (skills/kiwi-team/references/findings.md).
const FINDINGS = { 'qa.md': '## Findings', 'review.md': '## Findings', 'security.md': '## Fixes', 'slop.md': '## Findings' };

/** Prose with code, quoted strings and the domain's own vocabulary removed, so data isn't mistaken for filler. */
function proseOf(text) {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ').replace(/"[^"\n]*"/g, ' ');
}
const sectionOf = (text, heading) => (text.split(heading)[1] || '').split(/\n## /)[0];

/** Problems with the findings in one file: each `### ` block needs a non-empty Proof line. */
export function findingsProblems(file, text, heading) {
  if (!text.includes(heading)) return [];
  const body = sectionOf(text, heading);
  const blocks = body.split(/\n(?=### )/).filter((b) => b.startsWith('### '));
  if (!blocks.length) {
    const rest = body.split('\n').map((l) => l.replace(/^[-*\s]+/, '').trim()).filter(Boolean);
    const empty = rest.every((l) => /^(none|no findings|nothing found|n\/a)\b/i.test(l));
    return empty ? [] : [`${file} "${heading}" lists findings without the proof shape (### F1 (must) ... with a Proof: line).`];
  }
  return blocks
    .filter((b) => !/^\s*-\s*Proof:\s*\S/m.test(b))
    .map((b) => `${file}: finding "${b.split('\n')[0].slice(4).trim()}" has no Proof: line. Prove it or move it under "## Not proven".`);
}

/**
 * Problems with requirements.md (kiwi-crawler). Every requirement cites a page that was opened, says how to
 * confirm it, was looked up by recon, and was adopted or dropped. With no crawl, decisions.md says why.
 */
export function requirementsProblems(text, { decisions = '', recon = '' } = {}) {
  if (text === null) {
    return /^\W*Crawl:\s*skipped\s*\(\S/mi.test(decisions) ? [] : ['No requirements.md, and decisions.md has no "Crawl: skipped (<reason>)" line.'];
  }
  const problems = ['## Problem', '## Requirements', '## Not found', '## Pages read']
    .filter((s) => !text.includes(s)).map((s) => `requirements.md has no "${s}" section.`);
  const bare = (url) => url?.replace(/[.,;:`]+$/, '');
  const pages = new Set((sectionOf(text, '## Pages read').match(/https?:\/\/[^\s)>\]]+/g) || []).map(bare));
  const looked = sectionOf(recon, '## Requirements');
  const blocks = sectionOf(text, '## Requirements').split(/\n(?=### )/).filter((b) => b.startsWith('### '));
  for (const b of blocks) {
    const title = b.split('\n')[0].slice(4).trim();
    const id = title.match(/^R\d+\b/)?.[0];
    if (!id) { problems.push(`requirements.md: "${title}" has no R number.`); continue; }
    const source = bare(b.match(/^\s*-\s*Source:\s*<?(https?:\/\/[^\s)>\]]+)/m)?.[1]);
    if (!source) problems.push(`requirements.md: ${id} has no Source: URL. Cite a page that was opened, or cut it.`);
    else if (!pages.has(source)) problems.push(`requirements.md: ${id} cites ${source}, which is not under "## Pages read".`);
    if (!/^\s*-\s*Confirm:\s*\S/m.test(b)) problems.push(`requirements.md: ${id} has no Confirm: line.`);
    if (!new RegExp(`^\\W*${id}\\W*:\\W*(adopt|drop)`, 'mi').test(decisions)) problems.push(`decisions.md neither adopts nor drops ${id}.`);
    if (!new RegExp(`\\b${id}\\b`).test(looked)) problems.push(`recon.md "## Requirements" does not cover ${id}.`);
  }
  return problems;
}

/**
 * Problems with a split run's acceptance criteria (roles/README.md): signed off by a person, tested by the tester
 * (tests.md), and each one with a passing acceptance test in qa.md "## ATF", or fixed or accepted in fixes.md.
 */
export function acceptanceProblems(text, { qa = '', tests = null, fixes = '' } = {}) {
  const problems = [];
  if (!/^Signed off:[^\n]*\S[^\n]*\d{4}-\d{2}-\d{2}/m.test(text)) problems.push('acceptance.md is not signed off: its "Signed off:" line needs a name and a date.');
  const ids = [...new Set([...text.matchAll(/^### (AC\d+)\b/gm)].map((m) => m[1]))];
  if (!ids.length) problems.push('acceptance.md has no criteria ("### AC1 ...").');
  if (tests === null) problems.push('Missing tests.md: no record of the tester\'s acceptance tests.');
  const atf = sectionOf(qa, '## ATF').split('\n');
  for (const id of ids) {
    const line = atf.find((l) => new RegExp(`\\b${id}\\b`).test(l));
    const passed = line && /\bpass(ed|es)?\b/i.test(line) && !/\b(fail(ed|s)?|not run|unverified|skipped)\b/i.test(line);
    if (!line) problems.push(`qa.md "## ATF" has no result for ${id}.`);
    else if (!passed && !new RegExp(`\\b${id}\\b[^\\n]*\\b(accept|fixed)`, 'i').test(fixes)) {
      problems.push(`${id} has no passing acceptance test, and fixes.md neither fixes nor accepts it.`);
    }
  }
  return problems;
}

export function checkRun(dir) {
  const problems = [];
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
  if (!existsSync(dir)) return [`Run folder ${dir} does not exist.`];

  for (const [file, sections] of Object.entries(REQUIRED)) {
    const text = read(file);
    if (text === null) { problems.push(`Missing ${file}.`); continue; }
    if (!text.trim()) problems.push(`${file} is empty.`);
    for (const s of sections) if (!text.includes(s)) problems.push(`${file} has no "${s}" section.`);
  }
  // A run from the role split (roles/README.md) carries acceptance.md, and builds a page only when it has a design.
  const split = read('acceptance.md') !== null;
  const page = Boolean(read('spec.json') || read('design.md'));
  if (!page && !split) problems.push('Missing spec.json or design.md: nothing records what was designed.');

  problems.push(...requirementsProblems(read('requirements.md'), { decisions: read('decisions.md') || '', recon: read('recon.md') || '' }));

  const files = readdirSync(dir);
  if ((page || !split) && !files.some((f) => /\.(png|jpe?g)$/i.test(f))) problems.push('No screenshot in the run folder: the page was never shown to have rendered.');

  const qa = read('qa.md') || '';
  const countsBlock = (qa.split('## Counts')[1] || '').split('\n## ')[0];
  const rows = countsBlock.split('\n').filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l));
  if ((page || !split) && rows.length < 2) problems.push('qa.md "## Counts" has no table rows: no number was checked against the instance.');
  if (split) problems.push(...acceptanceProblems(read('acceptance.md'), { qa, tests: read('tests.md'), fixes: read('fixes.md') || '' }));
  const mismatched = rows.filter((l) => /\b(mismatch|no|fail|wrong)\b/i.test(l.split('|').slice(-2).join('|')));
  if (mismatched.length && !/accept|fixed/i.test(read('fixes.md') || '')) {
    problems.push(`qa.md reports ${mismatched.length} count mismatch(es) that fixes.md neither fixes nor accepts.`);
  }

  const review = read('review.md') || '';
  if (review && !/\b(pass|ship|don't ship|do not ship|fail)\b/i.test(review)) problems.push('review.md has no verdict (pass, ship with fixes, don\'t ship, fail).');

  // Every finding carries a proof.
  for (const [file, heading] of Object.entries(FINDINGS)) {
    const text = read(file);
    if (text) problems.push(...findingsProblems(file, text, heading));
  }

  // Capture audit: every record the run changed is in its kiwi/ update set.
  const goal = read('goal.md') || '';
  if (goal && !STARTED.test(goal)) problems.push('goal.md has no "Started (UTC): YYYY-MM-DD HH:MM:SS" line, so the capture audit has no start time.');
  const updateSet = sectionOf(qa, '## Update set');
  // A split run installs Fluent through the SDK, so it may report a source audit instead: every changed record is in
  // build.md or in the kiwi/ update set it names.
  const audit = updateSet.match(/Capture audit:\s*(ALL_CAPTURED|UNCAPTURED)/) || (split && updateSet.match(/Source audit:\s*(ALL_IN_SOURCE|NOT_IN_SOURCE)/));
  if (!audit) problems.push(`qa.md "## Update set" has no "Capture audit:"${split ? ' or "Source audit:"' : ''} line: nobody checked that every change landed in the update set.`);
  else if (/^(UNCAPTURED|NOT_IN_SOURCE)$/.test(audit[1]) && !/(uncaptured|not in source)[\s\S]*\b(accept|fixed|re-?captured|other run)/i.test(read('fixes.md') || '')) {
    problems.push('The capture audit found records outside the update set, and fixes.md neither fixes nor accounts for them.');
  }

  // Filler text, ignoring code, quoted strings and words the domain itself defines.
  const vocab = `${read('domain.md') || ''}\n${read('recon.md') || ''}`.toLowerCase();
  const scan = (f, text) => {
    for (const re of SLOP) {
      const m = text.match(re);
      if (m && !vocab.includes(m[0].toLowerCase())) problems.push(`${f} contains "${m[0]}": unfinished or filler text.`);
    }
  };
  for (const f of ['report.md', 'design.md']) {
    const text = read(f);
    if (text) scan(f, proseOf(text));
  }
  const spec = read('spec.json');
  if (spec) {
    try {
      const s = JSON.parse(spec);
      // Only what the user reads: queries and filters are data, not copy.
      const labels = [s.title, s.subtitle, s.noun, s.summary_label, s.list_heading, s.breakdown_heading, s.empty_state, ...(s.reasons || []).flatMap((r) => [r.label, r.hint, r.row_label])].filter((l) => typeof l === 'string' && l);
      for (const l of labels) if (RAW_IN_LABEL.test(l)) problems.push(`spec.json label "${l}" shows a table name or sys_id to the user.`);
      scan('spec.json', labels.join('\n'));
    } catch (e) {
      problems.push(`spec.json is not valid JSON: ${e.message}`);
    }
  }
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2];
  if (!dir) { console.error('Usage: node check-run.mjs <runDir>'); process.exit(2); }
  const problems = checkRun(dir);
  if (problems.length) {
    console.log(`NOT DONE: ${problems.length} problem(s)\n- ${problems.join('\n- ')}`);
    process.exit(1);
  }
  console.log('Proof gate passed.');
}
