// The verifier: its verdict from verify.md, agy's log lines in the feed, and the role end to end in demo mode, from
// "not signed in" to a verdict, with Muse refused until it is installed by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createBackend } from '../src/backend.mjs';
import { VERIFY } from '../src/demo.mjs';
import { describeLine } from '../src/feed.mjs';

// renderer/verify.js is a plain script: run it in a sandbox and take readVerify from it.
const box = {};
runInNewContext(readFileSync(new URL('../renderer/verify.js', import.meta.url), 'utf8'), { globalThis: box });
const { readVerify, commandIn, verdictWords } = box;

const until = (fn, ms = 30_000) => new Promise((resolve, reject) => {
  const start = Date.now();
  const tick = () => {
    const v = fn();
    if (v) resolve(v);
    else if (Date.now() - start > ms) reject(new Error('timed out'));
    else setTimeout(tick, 20);
  };
  tick();
});

test('verify.md: the verdict line, findings by level, and what was not proven', () => {
  const v = readVerify(VERIFY('X'));
  assert.equal(v.proved, 2);
  assert.equal(v.of, 3);
  assert.equal(v.verdict, '2 of 3 passing tests prove their criterion');
  assert.equal(JSON.stringify(v.findings), JSON.stringify([{ id: 'V1', level: 'must', title: "AC2's test never approves the request" }]));
  assert.equal(v.must, 1);
  assert.equal(v.should, 0);
  assert.equal(v.notProven, 1);
  const none = readVerify('# Verification\n\nVerdict: 1 of 1 passing test proves its criterion\n\n## Findings\n\n## Not proven\n- None\n');
  assert.equal(none.proved, 1);
  assert.equal(none.findings.length, 0);
  assert.equal(none.notProven, 0);
  assert.equal(readVerify('# Verification\n\nNo verdict here.\n').verdict, null);
  // Near misses a model may write: bold, a closing full stop, nothing to check.
  assert.equal(readVerify('# Verification\n\n**Verdict:** 3 of 4 passing tests prove their criterion.\n').proved, 3);
  assert.equal(readVerify('# Verification\n\n**Verdict: 1 of 2 passing tests prove their criterion**\n').of, 2);
  assert.equal(readVerify('# Verification\n\nVerdict: 0 of 0 passing tests prove their criterion\n').of, 0);
  assert.equal(readVerify('# Verification\n\nVerdict: 2 of 3 passing tests prove their criterion\n').verdict, '2 of 3 passing tests prove their criterion');
});

test('a verdict box never reads as clean when the verdict line can\'t be read', () => {
  const lost = verdictWords(readVerify('# Verification\n\nThe verdict is mostly fine.\n'));
  assert.equal(lost.headline, "Its verdict couldn't be read here");
  assert.doesNotMatch(lost.counts, /no findings|0 finding/i);
  assert.equal(verdictWords(readVerify(VERIFY('X'))).counts, '1 finding (1 must, 0 should), 1 not proven.');
  assert.equal(verdictWords(readVerify('Verdict: 1 of 1 passing test proves its criterion\n')).counts, 'No findings.');
});

test('the command to run, out of the harness\'s sign-in and set-up messages', () => {
  assert.equal(commandIn('Sign in once, in a terminal: sbx exec -it sd-x-verifier /home/agent/.local/bin/agy, choose Google OAuth, open the link.'), 'sbx exec -it sd-x-verifier /home/agent/.local/bin/agy');
  assert.equal(commandIn('Sign in once, in a terminal: sbx exec -it sd-x-tester-1 codex login --device-auth. Then start tester-1 again.'), 'sbx exec -it sd-x-tester-1 codex login --device-auth');
  assert.equal(commandIn('Install it there by hand (sbx exec -it sd-x-verifier-muse sh), sign in'), 'sbx exec -it sd-x-verifier-muse sh');
  assert.equal(commandIn('Installing the Antigravity CLI in the sandbox failed; see the log.'), null);
  // SANDBOX_OF_OTHER_RUN, worded as the harness words it.
  assert.equal(commandIn("Sandbox sd-stories-example-itsm-app-example-cla-requirements already exists with another run's folders attached, so requirements won't run in it. Remove it (sbx rm --force sd-stories-example-itsm-app-example-cla-requirements) and start requirements again."),
    'sbx rm --force sd-stories-example-itsm-app-example-cla-requirements');
});

test('the feed reads agy\'s first and last events and skips the rest', () => {
  assert.equal(describeLine('{"event":"init","conversation_id":"c1"}')[0].text, 'The agent started.');
  const done = describeLine(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', duration_seconds: 90, num_turns: 4, usage: { input_tokens: 1200, output_tokens: 340 } } }));
  assert.match(done[0].text, /^The agent finished: 4 turns, 1 min 30 s, 1,200 tokens in, 340 out\.$/);
  assert.equal(describeLine(JSON.stringify({ event: 'result', result: { status: 'ERROR' } }))[0].icon, 'warn');
  assert.deepEqual(describeLine('{"event":"tool_call","name":"x"}'), []);
});

test('demo mode: the verifier waits for sign-in, then writes its verdict; Muse needs setting up by hand', async (t) => {
  const b = await createBackend({ demo: true, demoOptions: { delay: 5 } });
  t.after(() => b.close());
  if (!b.features.verifier) { t.skip('this harness has no verifier'); return; }

  const agents = (await b.call('roleAgents')).value;
  assert.equal(agents.roles.verifier.default, 'agy');
  assert.equal(agents.about.agy.label, 'Gemini 4 Neon (Antigravity CLI)');
  assert.equal(agents.about.muse.proven, false);

  const runs = (await b.call('listRuns')).value;
  const laptops = runs.find((r) => r.title === 'Laptop refresh approvals').slug;
  const label = runs.find((r) => r.title === 'Clearer label on the equipment form').slug;
  const seeded = (await b.call('readRun', [laptops])).value;
  assert.ok(seeded.pr, 'the demo records a pull request');
  assert.equal(seeded.files['qa.md'].where, 'pr');
  assert.equal(seeded.files['verify.md'].where, 'pr');
  // Advisory: the verdict doesn't move the stage.
  assert.notEqual(seeded.stage, 'done');

  // Before a pull request: refused.
  assert.equal((await b.startRole(label, 'verifier')).code, 'NO_PR');

  const finish = async (slug, opts) => {
    const r = await b.startRole(slug, 'verifier', opts);
    assert.equal(r.ok, true, r.message);
    return until(() => ['finished', 'problems', 'failed', 'stopped'].includes(b.roleSessions(slug).verifier?.status) && b.roleSessions(slug).verifier);
  };
  // A new agy sandbox isn't signed in: the error names the command to run.
  const first = await finish(laptops);
  assert.equal(first.status, 'failed');
  assert.equal(first.error.code, 'NOT_SIGNED_IN');
  assert.match(first.error.message, /sbx exec -it sd-laptop-refresh-approvals-verifier \/home\/agent\/\.local\/bin\/agy,/);
  // A harness that names the command passes it on as it is.
  if (b.features.sandboxes) assert.equal(first.error.command, 'sbx exec -it sd-laptop-refresh-approvals-verifier /home/agent/.local/bin/agy');
  // Signed in: it runs and leaves its verdict and its usage, with no price.
  const second = await finish(laptops);
  assert.equal(second.status, 'finished', JSON.stringify(second.error || second.result));
  assert.ok(second.lines.some((l) => l.entries.some((e) => /The agent finished: 9 turns/.test(e.text))));
  const usage = JSON.parse((await b.call('readRunFile', [laptops, 'usage-verifier.json'])).value);
  assert.equal(usage.agent, 'agy');
  assert.equal(usage.cost_usd, null);
  assert.equal(usage.usage.thinking_tokens, 2870);
  assert.equal(readVerify((await b.call('readRunFile', [laptops, 'verify.md'])).value).proved, 2);

  // Muse this time: not installed, so it is refused with the sandbox to set up.
  const muse = await finish(laptops, { agent: 'muse' });
  assert.equal(muse.error.code, 'NOT_SET_UP');
  assert.match(muse.error.message, /sbx exec -it sd-laptop-refresh-approvals-verifier-muse sh/);
});

test('demo mode: sign-ins, each story\'s sandboxes before and after asking them', async (t) => {
  const b = await createBackend({ demo: true, demoOptions: { delay: 5 } });
  t.after(() => b.close());
  if (!b.features.sandboxes) { t.skip('this harness has no sandboxesOf'); return; }
  const laptops = (await b.call('listRuns')).value.find((r) => r.title === 'Laptop refresh approvals').slug;
  const of = async (check) => Object.fromEntries((await b.call('sandboxesOf', [laptops, { check }])).value.map((sb) => [`${sb.role}/${sb.agent}`, sb]));

  // Without asking: what sbx ls says, nothing started, nothing known about sign-ins.
  const before = await of(false);
  assert.equal(before['tester-1/codex'].status, 'running');
  assert.equal(before['tester-2/codex'].status, 'stopped');
  assert.equal(before['reviewer/codex'].exists, false);
  assert.equal(before['verifier/agy'].signedIn, null);
  assert.equal(before['developer/claude'].signedIn, null);

  // Asking: Codex is signed in, Gemini isn't yet and names its command; the stopped sandbox started to be asked.
  const after = await of(true);
  assert.equal(after['tester-1/codex'].signedIn, true);
  assert.equal(after['verifier/agy'].signedIn, false);
  assert.equal(after['verifier/agy'].command, 'sbx exec -it sd-laptop-refresh-approvals-verifier /home/agent/.local/bin/agy');
  assert.equal(after['developer/claude'].signedIn, null);
  assert.equal((await of(false))['tester-2/codex'].status, 'running');
});
