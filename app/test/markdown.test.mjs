// The Markdown and diff viewers, the verdict pills and the usage rollup. The renderers run against a fake document that
// refuses any HTML string, so text from a run folder can only ever become text.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ---- a fake DOM: elements, text nodes, attributes; innerHTML and friends throw ----------------------------------
const made = [];
class FakeNode { constructor() { this.childNodes = []; this.parentNode = null; } }
class FakeText extends FakeNode { constructor(t) { super(); this.data = String(t); } get textContent() { return this.data; } }
class FakeElement extends FakeNode {
  constructor(tag) {
    super();
    this.tagName = String(tag).toUpperCase();
    this.attrs = {};
    this.className = '';
    this.listeners = {};
    this.style = { setProperty() {} };
    made.push(this);
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  append(...nodes) { for (const n of nodes) { const c = typeof n === 'string' ? new FakeText(n) : n; c.parentNode = this; this.childNodes.push(c); } }
  remove() { if (this.parentNode) this.parentNode.childNodes = this.parentNode.childNodes.filter((c) => c !== this); }
  scrollIntoView() {}
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  set innerHTML(_) { throw new Error('innerHTML was set'); }
  set outerHTML(_) { throw new Error('outerHTML was set'); }
  insertAdjacentHTML() { throw new Error('insertAdjacentHTML was called'); }
}
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: (t) => new FakeElement(t),
  createTextNode: (t) => new FakeText(t),
  createRange() { throw new Error('createRange (createContextualFragment) was called'); },
};

const { parseDiff, parseInline, parseMarkdown, renderDiff, renderMarkdown, MAX_DIFF_LINES } = await import('../renderer/markdown.js');
const { kindOf, qaResults, rollup, rollupText, verdictLine, verdictPills } = await import('../renderer/verdicts.js');

const TAGS = new Set(['DIV', 'P', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'PRE', 'CODE', 'STRONG', 'EM', 'SPAN', 'BLOCKQUOTE', 'HR',
  'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'DETAILS', 'SUMMARY', 'BUTTON']);
const ATTRS = /^(data-(depth|index)|type|open)$/;

function walk(node, fn) { fn(node); for (const c of node.childNodes || []) walk(c, fn); }
/** Every element is one of the allowed tags with only allowed attributes; no class came from the file. */
function assertInert(root) {
  walk(root, (n) => {
    if (!(n instanceof FakeElement)) return;
    assert.ok(TAGS.has(n.tagName), `unexpected <${n.tagName}>`);
    for (const k of Object.keys(n.attrs)) {
      assert.match(k, ATTRS, `unexpected attribute ${k}`);
      assert.doesNotMatch(n.attrs[k], /javascript:|<|on\w+=/i, `attribute ${k} carries file text`);
    }
    assert.match(n.className, /^[a-z0-9 -]*$/, `class "${n.className}"`);
  });
}

const PAYLOADS = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '[click me](javascript:alert(1))',
  '[x](data:text/html,<script>alert(1)</script>)',
  '<a href="javascript:alert(1)">x</a>',
  '```html" onmouseover="alert(1)\n<svg onload=alert(1)>\n```',
  '``` script.a.b\nx\n```',
  '| <b>h</b> | x |\n| --- | --- |\n| <iframe src=javascript:alert(1)> | `<style>` |',
  '# <h1 onclick=alert(1)>title</h1>',
  '- **<u onmouseover=x>bold</u>**\n  - _<i>em</i>_',
  '> <marquee>quote</marquee>',
  '‮<script>\u0000</script>',
];

test('Markdown from a run folder is only ever text, whatever it says', () => {
  for (const p of PAYLOADS) {
    const root = renderMarkdown(`Intro\n\n${p}\n\nEnd`);
    assertInert(root);
    // The payload's angle brackets are still there, as text.
    if (p.includes('<')) assert.ok(root.textContent.includes('<'), `the text of ${JSON.stringify(p)} was lost`);
  }
});

test('a link is shown as its text and address, never made clickable', () => {
  const root = renderMarkdown('[the policy](javascript:alert(1)) and [docs](https://example.org/a)');
  assertInert(root);
  assert.equal(made.filter((e) => e.tagName === 'A').length, 0);
  assert.match(root.textContent, /the policy \(javascript:alert\(1\)\)/);
  assert.deepEqual(parseInline('[docs](https://example.org/a)'), [{ t: 'link', text: 'docs', url: 'https://example.org/a' }]);
});

test('Markdown blocks: headings, lists, tables, code, quotes', () => {
  const b = parseMarkdown('# Title\n\nSome *text* here\nand more.\n\n- one\n- two\n  continued\n\n1. first\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```js\nlet x = 1;\n```\n\n> quoted\n\n---');
  assert.deepEqual(b.map((x) => x.type), ['h', 'p', 'ul', 'ol', 'table', 'code', 'quote', 'hr']);
  assert.equal(b[1].text, 'Some *text* here and more.');
  assert.equal(b[2].items[1].text, 'two continued');
  assert.deepEqual(b[4].rows, [['1', '2']]);
  assert.equal(b[5].text, 'let x = 1;');
  assert.equal(b[5].lang, 'js');
});

const PATCH = `diff --git a/src/app.ts b/src/app.ts
index 1..2 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,4 @@
 const a = 1;
-const b = 2;
+const b = 3;
+const c = '<script>alert(1)</script>';
 export {};
\\ No newline at end of file
diff --git a/new.md b/new.md
new file mode 100644
--- /dev/null
+++ b/new.md
@@ -0,0 +1 @@
+# <img src=x onerror=alert(1)>
diff --git a/logo.png b/logo.png
Binary files a/logo.png and b/logo.png differ
`;

test('a diff is read file by file, with line numbers and counts', () => {
  const files = parseDiff(PATCH);
  assert.deepEqual(files.map((f) => [f.path, f.adds, f.dels, f.status, f.binary]), [
    ['src/app.ts', 2, 1, '', false], ['new.md', 1, 0, 'added', false], ['logo.png', 0, 0, '', true]]);
  const lines = files[0].hunks[0].lines;
  assert.deepEqual(lines.map((l) => [l.kind, l.a, l.b]), [['ctx', 1, 1], ['del', 2, null], ['add', null, 2], ['add', null, 3], ['ctx', 3, 4], ['note', null, null]]);
});

test('the diff viewer is only ever text too, and long files wait for a click', () => {
  const root = renderDiff(PATCH);
  assertInert(root);
  assert.ok(root.textContent.includes("const c = '<script>alert(1)</script>';"));
  const long = `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1,${MAX_DIFF_LINES + 10} @@\n${Array.from({ length: MAX_DIFF_LINES + 10 }, (_, i) => `+line ${i};`).join('\n')}\n`;
  const r = renderDiff(long);
  assertInert(r);
  assert.match(r.textContent, /Show the other 11 lines/);
  assert.ok(!r.textContent.includes(`line ${MAX_DIFF_LINES + 5};`));
  const more = made.filter((e) => e.tagName === 'BUTTON' && /Show the other/.test(e.textContent)).at(-1);
  more.listeners.click[0]();
  assert.ok(r.textContent.includes(`line ${MAX_DIFF_LINES + 5};`));
  assertInert(renderDiff('not a diff <script>'));
});

test('a patch of many files draws the later ones when they are opened', () => {
  let p = '';
  for (let i = 0; i < 200; i++) p += `diff --git a/f${i}.js b/f${i}.js\n--- a/f${i}.js\n+++ b/f${i}.js\n@@ -1,40 +1,40 @@\n${Array.from({ length: 40 }, (_, j) => `+row ${i}.${j}`).join('\n')}\n`;
  const root = renderDiff(p);
  assertInert(root);
  const files = [];
  walk(root, (n) => { if (n.tagName === 'DETAILS') files.push(n); });
  assert.equal(files.length, 200);
  const body = (d) => d.childNodes.find((c) => c.className.includes('diff-body'));
  assert.ok('open' in files[0].attrs);
  assert.ok(body(files[0]).childNodes.length > 0);
  const last = files.at(-1);
  assert.ok(!('open' in last.attrs), 'the last file starts closed');
  assert.equal(body(last).childNodes.length, 0, 'and its lines are not drawn yet');
  last.open = true;
  last.listeners.toggle[0]();
  assert.ok(body(last).textContent.includes('row 199.39'));
});

test('verdicts are read the way the harness reads them, and only plain words are coloured', () => {
  assert.equal(verdictLine('# Security\n\n## Verdict\nNo findings\n'), 'No findings');
  assert.equal(verdictLine('# Review\n\nVerdict: approve, with one suggestion\n'), 'approve, with one suggestion');
  assert.equal(verdictLine('# Review\n\n**Verdict:** ship with fixes'), 'ship with fixes');
  // Each role's own words, and nothing else.
  assert.equal(kindOf('review', 'Ship'), 'good');
  assert.equal(kindOf('review', 'ship with fixes'), 'warn');
  assert.equal(kindOf('review', "Don't ship: the approval can be skipped"), 'bad');
  assert.equal(kindOf('review', '**Do not ship**'), 'bad');
  assert.equal(kindOf('review', 'Don\u2019t ship'), 'bad');
  assert.equal(kindOf('security', 'Safe'), 'good');
  assert.equal(kindOf('security', 'safe with fixes'), 'warn');
  assert.equal(kindOf('security', 'Unsafe: the ACL is open'), 'bad');
  assert.equal(kindOf('slop', 'clean'), 'good');
  assert.equal(kindOf('slop', 'slop found (0 must, 2 should)'), 'warn');
  assert.equal(kindOf('slop', 'Slop found (1 must, 0 should)'), 'bad');
  // Negated, or outside the vocabulary: neutral, never green.
  for (const [id, line] of [['review', 'Not safe to ship'], ['review', 'Does not pass'], ['review', 'Not approved'], ['security', 'Not safe'],
    ['security', '0 critical findings'], ['security', 'No findings'], ['slop', 'not clean'], ['review', 'See the notes below'], ['review', null]]) {
    assert.equal(kindOf(id, line), 'none', `${id}: ${line}`);
  }
  assert.deepEqual(qaResults('# QA\n\n## ATF\n- AC1 passed\n- AC2 failed: no approval\n- AC3 not run\n\n## Findings\n- AC9 passed'), { passed: 1, failed: 2, other: 0, verdict: null });
  const pills = verdictPills({ gate: { passed: false, problems: 3 }, files: { 'gate.txt': {} } }, {
    'qa.md': '## ATF\n- AC1 passed\n', 'review.md': 'Verdict: ship', 'security.md': '', 'slop.md': '## Verdict\nclean',
  });
  assert.deepEqual(pills.map((p) => [p.id, p.kind]), [['qa', 'good'], ['review', 'good'], ['security', 'none'], ['slop', 'good'], ['gate', 'bad']]);
  assert.equal(pills[2].text, 'no verdict in the file');
});

test('the usage rollup names the models asked for, when the harness records them', () => {
  const r = rollup({ a: { agent: 'claude', model_requested: 'claude-opus-5-5', cost_usd: 2.5, duration_ms: 60000, usage: {} },
    b: { agent: 'claude', model_requested: 'claude-opus-5-5', cost_usd: 1.0, duration_ms: 60000, usage: {} },
    c: { agent: 'codex', model_requested: null, cost_usd: null, duration_ms: 60000, usage: {} } });
  const text = rollupText(r, (id) => ({ 'claude-opus-5-5': 'Opus 5.5' })[id] || id);
  assert.match(text, /By model: Opus 5\.5 2 runs \(\$3\.50\), the agent's default 1 run\./);
  // Older usage files have no model_requested: no breakdown.
  assert.doesNotMatch(rollupText(rollup({ a: { agent: 'claude', cost_usd: 1, duration_ms: 1, usage: {} } })), /By model/);
});

test('the usage rollup never presents a partial price as the whole', () => {
  const r = rollup({
    developer: { agent: 'claude', usage: { input_tokens: 1000, output_tokens: 500 }, cost_usd: 1.5, duration_ms: 600_000 },
    'tester-1': { agent: 'codex', usage: { input_tokens: 2000, output_tokens: 100 }, cost_usd: null, duration_ms: 300_000 },
  });
  assert.equal(r.runs, 2);
  assert.equal(r.tokens, 3600);
  const text = rollupText(r);
  assert.match(text, /^The last run of each role: 2 runs, 15 min/);
  assert.match(text, /\$1\.50 at list price for the run that gives one; one run has no price, so the story cost more than that\./);
  assert.equal(rollupText(rollup({})), null);
});


// tester 2's qa.md from a real run, with the instance and names left out: plain AC lines, as roles/tester asks.
const REAL_QA = `# QA

**Verdict: FAIL.** Sandbox example.service-now.com. The harness identified the installed merge.

## ATF

There is no CI yet and no \`ci.log\`.

- Developer suite \`stories - all\` passed 5 of 5 in 40 seconds.
- Acceptance suite finished with status \`error\`: 7 passed, 5 failed assertions or steps, and 3 test execution errors.

AC1: failed at step 4 (Line 3: Unable to find element with label "/short description/i").
AC2: passed
AC3: passed
AC4: passed
AC5: disabled (controlled SLA breach and delivery unverified).
AC6: disabled (scheduled close and caller reopen unverified); developer test passed aged close and reopened exclusion.
AC7: disabled (business-day chase and caller reply unverified); developer test passed the no-notice-within-gap case.
AC8: passed
AC9: failed at step 3 (Line 4: Unable to find element with text "Upcoming").
AC10: failed at step 7 (FAILURE: The 'Incident' list could not be found on the currently open page).
AC11: failed at step 4 (Mandatory true not set on field subcategory: cross-scope access denied.).
AC12: passed
AC13: failed at step 3 (Step execution failed with error: Cannot read properties of undefined (reading 'id')).
AC14: failed at step 3 (Step execution failed with error: Cannot read properties of undefined (reading 'id')).
AC15: failed at step 4 (Step execution failed with error: Cannot read properties of undefined (reading 'id')).
AC16: passed
AC17: disabled (knowledge workflow and stale flag unverified).
AC18: passed
AC19: disabled (digest content and empty run unverified).
AC20: failed at step 2 (Line 5: Unable to find element with text "IT").
AC21: disabled (dashboard comparison unverified).
AC22: disabled (banner toggle unverified).

The AC lines record ATF's reported outcomes. AC4 still has an open part.

## Reach
- AC1 passed in the browser too.
`;

test('qaResults reads the tester\'s own shape: plain AC lines, disabled tests, the verdict; prose and other sections don\'t count', () => {
  assert.deepEqual(qaResults(REAL_QA), { passed: 7, failed: 8, other: 7, verdict: 'fail' });
  const pill = verdictPills(null, { 'qa.md': REAL_QA })[0];
  assert.deepEqual([pill.kind, pill.text], ['bad', '7 of 22 acceptance tests passed, 8 failed, 7 disabled or unclear']);
  // Bold ids, a dash, and tables: by the first status word on a line, by the last cell with one in a row.
  assert.deepEqual(qaResults('## ATF\n**AC1** \u2014 passed\n* AC2 - errored\n| AC3 | Approval fails without a manager | passed |\n| AC4 | Escalation | failed |\n| --- | --- | --- |'),
    { passed: 2, failed: 2, other: 0, verdict: null });
  assert.deepEqual(qaResults('## ATF\nAC1: see below\nAC12 checks the approval.\n'), { passed: 0, failed: 0, other: 2, verdict: null }, 'no status word: not a pass');
  // Only the verdict: failing, never green.
  const v = qaResults('Verdict: FAIL\n\n## ATF\nThe suite didn\'t run.\n');
  assert.deepEqual(v, { passed: 0, failed: 0, other: 0, verdict: 'fail' });
  assert.deepEqual((({ kind, text }) => [kind, text])(verdictPills(null, { 'qa.md': 'Verdict: FAIL\n\n## ATF\nThe suite didn\'t run.\n' })[0]), ['bad', 'verdict fail, no per-criterion results']);
  assert.equal(qaResults('## Verdict\n\n**Verdict:** PASS\n\n## ATF\nAC1: passed\n').verdict, 'pass');
});
