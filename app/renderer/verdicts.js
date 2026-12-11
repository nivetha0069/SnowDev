// One line per review file for the Overview: QA, review, security and slop as the files state them, and the proof
// check from the run itself. No DOM here, so the tests read it directly.
//
// A verdict is read the way the harness reads it for the pull request comment (verdictLine in harness/src/runs.mjs):
// a "Verdict" heading and the line under it, else a "Verdict: ..." line, else the first line of text. Only the exact
// verdicts each role is told to write are coloured (VOCAB); anything else is shown as written, neither green nor red.

/** The verdict line of a review file, or null. */
export function verdictLine(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const heading = lines.findIndex((l) => /^#+\s*verdict\s*$/i.test(l));
  const line = (heading >= 0 && lines[heading + 1]) || lines.find((l) => /verdict\s*:/i.test(l)) || lines.find((l) => !l.startsWith('#')) || null;
  return line ? line.replace(/^[#>*\-\s]+/, '').replace(/^\**verdict\**\s*:\s*\**/i, '').replace(/\*+$/, '').trim() || null : null;
}

// The verdicts the roles are told to write (plugins/kiwistack/agents): kiwi-reviewer "ship", "ship with fixes" or
// "don't ship"; kiwi-security "safe", "safe with fixes" or "unsafe"; kiwi-slop-checker "clean" or "slop found (n must,
// m should)". Only those are coloured, matched from the start of the line, so "Not safe to ship" or "does not pass"
// stays neutral. The proof check also takes pass or fail in review.md, so those count there too.
const VOCAB = {
  review: [[/^(don'?t|do not) ship\b/, 'bad'], [/^ship with fixes\b/, 'warn'], [/^ship\b/, 'good'], [/^fail(ed|s)?\b/, 'bad'], [/^pass(ed|es)?\b/, 'good']],
  security: [[/^unsafe\b/, 'bad'], [/^safe with fixes\b/, 'warn'], [/^safe\b/, 'good']],
  slop: [[/^clean\b/, 'good'], [/^slop found\b/, 'slop']],
};

/** good, warn, bad or none for a verdict line of one file (review, security or slop), from its role's own words. */
export function kindOf(id, line) {
  const l = String(line ?? '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[`*_"]/g, '').trim();
  for (const [re, kind] of VOCAB[id] || []) {
    if (!re.test(l)) continue;
    if (kind !== 'slop') return kind;
    const must = Number((l.match(/\((\d+)\s*must/) || [])[1]);
    return must > 0 ? 'bad' : 'warn';
  }
  return 'none';
}

// A criterion's result, by its status word. disabled: the test isn't run, a person decides; not a failure to fix.
const STATUS = /\b(pass(?:ed|es)?|fail(?:ed|s|ure)?|error(?:ed|s)?|not run|unverified|skipped|disabled)\b/gi;
const statusOf = (word) => (/^pass/i.test(word) ? 'passed' : /^disabled$/i.test(word) ? 'other' : 'failed');

/**
 * qa.md's "## ATF" results: { passed, failed, other, verdict }. One line per criterion, as roles/tester asks
 * (`AC1: passed`, `AC2: failed at step 3 (...)`), bulleted or not, or a table row naming it. A line counts by its
 * first status word (`AC6: disabled (...); the developer's test passed` is disabled); a table row by its last cell
 * with one. Prose that only mentions a criterion doesn't count. verdict: 'pass', 'fail' or null, from a
 * `Verdict: PASS|FAIL` line anywhere in the file.
 */
export function qaResults(text) {
  const all = String(text ?? '');
  const body = (all.split(/^## ATF\s*$/m)[1] || '').split(/^## /m)[0];
  const r = { passed: 0, failed: 0, other: 0, verdict: null };
  for (const l of body.split('\n').map((x) => x.trim())) {
    let status = null;
    if (/^\|/.test(l)) {
      const cells = l.split('|').map((c) => c.trim()).filter(Boolean);
      if (!cells.some((c) => /^\W*AC\d+\b/.test(c))) continue;
      for (const c of cells.slice().reverse()) {
        const m = c.match(STATUS);
        if (m && !/^\W*AC\d+\b/.test(c)) { status = statusOf(m[0]); break; }
      }
    } else {
      // The line starts with the criterion, after a bullet or bold marks.
      const m = l.match(/^(?:[-*+]\s+)?[*_]*AC\d+\b[*_]*(.*)$/);
      if (!m) continue;
      const word = m[1].match(STATUS);
      status = word ? statusOf(word[0]) : null;
    }
    r[status || 'other']++;
  }
  const v = all.match(/^[\s>*_#-]*Verdict[\s*_:]*(pass(?:ed)?|fail(?:ed)?)\b/im);
  if (v) r.verdict = /^pass/i.test(v[1]) ? 'pass' : 'fail';
  return r;
}

/** Tester 2's qa.md says something fails: a failing criterion, or its verdict when no criterion line parsed. */
export const qaFailing = (q) => !!q && (q.failed > 0 || q.verdict === 'fail');

/**
 * The pills, in order: { id, label, file, kind, text }. texts holds the files that exist (name -> text); run gives
 * the proof check. A file that isn't there has no pill.
 */
export function verdictPills(run, texts) {
  const pills = [];
  if (texts['qa.md'] != null) {
    const q = qaResults(texts['qa.md']);
    const total = q.passed + q.failed + q.other;
    pills.push({
      id: 'qa', label: 'QA', file: 'qa.md',
      kind: qaFailing(q) ? 'bad' : !total ? 'none' : q.other ? 'warn' : 'good',
      text: !total ? (q.verdict === 'fail' ? 'verdict fail, no per-criterion results' : 'no acceptance test results')
        : `${q.passed} of ${total} acceptance tests passed${q.failed ? `, ${q.failed} failed` : ''}${q.other ? `, ${q.other} disabled or unclear` : ''}`,
    });
  }
  for (const [id, label, file] of [['review', 'Review', 'review.md'], ['security', 'Security', 'security.md'], ['slop', 'Slop', 'slop.md']]) {
    if (texts[file] == null) continue;
    const line = verdictLine(texts[file]);
    pills.push({ id, label, file, kind: kindOf(id, line), text: line ? short(line) : 'no verdict in the file' });
  }
  if (run?.gate) {
    pills.push({
      id: 'gate', label: 'Proof check', file: run.files?.['gate.txt'] ? 'gate.txt' : null,
      kind: run.gate.passed ? 'good' : 'bad',
      text: run.gate.passed ? 'passed' : `failed, ${run.gate.problems} ${run.gate.problems === 1 ? 'problem' : 'problems'}`,
    });
  }
  return pills;
}

const short = (s, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * What the story's roles have used, from the usage-<role>.json files. Each file holds a role's last run only (a rerun
 * overwrites it; each fix round has its own), so this is the last run of each role, not everything ever spent. Only
 * Claude Code gives a list price: the others are counted apart, never folded into a total.
 */
export function rollup(usages) {
  const r = { runs: 0, ms: 0, tokens: 0, priced: 0, cost: 0, unpriced: 0, agents: new Set(), models: new Map() };
  for (const u of Object.values(usages || {})) {
    if (!u || typeof u !== 'object') continue;
    const t = u.usage || {};
    r.runs++;
    r.ms += Number(u.duration_ms) || 0;
    r.tokens += (t.input_tokens || 0) + (t.cache_read_input_tokens || 0) + (t.cache_creation_input_tokens || 0) + (t.output_tokens || 0) + (t.thinking_tokens || 0);
    if (typeof u.cost_usd === 'number') { r.priced++; r.cost += u.cost_usd; } else r.unpriced++;
    if (u.agent) r.agents.add(u.agent);
    // The model asked for, from harnesses that record it (model_requested; null is the agent's own default).
    if ('model_requested' in u) {
      const k = u.model_requested || null;
      const m = r.models.get(k) || { runs: 0, cost: 0, priced: 0 };
      m.runs++;
      if (typeof u.cost_usd === 'number') { m.priced++; m.cost += u.cost_usd; }
      r.models.set(k, m);
    }
  }
  return r;
}

/** The rollup in words, for the Overview. label(id) names a model; the agent's own default has no name to give. */
export function rollupText(r, label = (id) => id) {
  if (!r.runs) return null;
  const mins = Math.round(r.ms / 60000);
  const time = mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${Math.max(1, mins)} min`;
  const tokens = r.tokens >= 1e6 ? `${(r.tokens / 1e6).toFixed(1)} million` : r.tokens.toLocaleString('en-GB');
  const price = r.priced
    ? `$${r.cost.toFixed(2)} at list price for the ${r.priced === 1 ? 'run that gives' : `${r.priced} runs that give`} one${r.unpriced ? `; ${r.unpriced === 1 ? 'one run has' : `${r.unpriced} runs have`} no price, so the story cost more than that` : ''}.`
    : 'None of these runs gives a price.';
  const byModel = r.models?.size
    ? ` By model: ${[...r.models].map(([id, m]) => `${id ? label(id) : 'the agent\'s default'} ${m.runs} ${m.runs === 1 ? 'run' : 'runs'}${m.priced ? ` ($${m.cost.toFixed(2)}${m.priced < m.runs ? ' for the priced ones' : ''})` : ''}`).join(', ')}.`
    : '';
  return `The last run of each role: ${r.runs} ${r.runs === 1 ? 'run' : 'runs'}, ${time} of agent time, ${tokens} tokens. ${price}${byModel}`;
}
