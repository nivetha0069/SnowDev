// The app's backend in demo mode, end to end, with no Electron: what every screen calls, in the order a person would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBackend } from '../src/backend.mjs';
import { DEMO_HOST, DEMO_ORIGIN, DEMO_SCOPE } from '../src/demo.mjs';
import { describeLine, toolWords } from '../src/feed.mjs';

const until = (fn, ms = 20_000) => new Promise((resolve, reject) => {
  const start = Date.now();
  const tick = () => {
    const v = fn();
    if (v) resolve(v);
    else if (Date.now() - start > ms) reject(new Error('timed out'));
    else setTimeout(tick, 20);
  };
  tick();
});

test('demo mode: setup check, fix, a new story, the brief, the roles, sign-off and stop', async (t) => {
  const events = [];
  const b = await createBackend({ demo: true, send: (e, p) => events.push(p), demoOptions: { delay: 5 } });
  t.after(() => b.close());
  assert.ok(/ /.test(b.demoBase), 'the demo folder has a space in it');

  // Setup: one broken server, one missing, codex a note.
  const checks = (await b.call('checkSetup')).value;
  const byId = Object.fromEntries(checks.map((c) => [c.id, c]));
  assert.equal(byId.sbx.ok, true);
  assert.equal(byId.hypervisor.ok, true);
  assert.equal(byId['kiwistack-config'].ok, true);
  assert.equal(byId['mcp-kiwi-sn-readonly'].ok, true, byId['mcp-kiwi-sn-readonly'].detail);
  assert.equal(byId['mcp-kiwi-sn-bench'].ok, false);
  assert.equal(byId['mcp-kiwi-sn-tester'].fix.id, 'register-mcp-kiwi-sn-tester');
  assert.equal(byId.codex.optional, true);
  assert.equal((await b.call('applyFix', ['register-mcp-kiwi-sn-bench'])).ok, true);
  assert.equal((await b.call('applyFix', ['register-mcp-kiwi-sn-tester'])).ok, true);
  const after = (await b.call('checkSetup')).value;
  assert.deepEqual(after.filter((c) => !c.ok && !c.optional).map((c) => c.id), []);

  // The seeded runs.
  const runs = (await b.call('listRuns')).value;
  assert.deepEqual(runs.map((r) => r.stage), ['new', 'new', 'criteria', 'testing']);
  const seeded = runs[0].slug;
  const brief = (await b.call('readRunFile', [seeded, 'crawl-brief.md'])).value;
  for (const leak of [DEMO_HOST, DEMO_SCOPE, 'jordan.lee@example.com']) assert.ok(!brief.includes(leak), `the brief leaks ${leak}`);

  // A refusal keeps its code across the boundary.
  const refused = await b.call('checkCrawlBrief', [seeded, { name: 'Sam', text: `${brief}\nOn ${DEMO_HOST}` }]);
  assert.equal(refused.code, 'PRIVATE_DETAIL');
  assert.equal((await b.startRole(seeded, 'crawler')).code, 'NO_INSTANCE_CHECK');
  assert.equal((await b.call('deleteEverything')).code, 'BAD_CALL');

  // A new story, end to end.
  const run = (await b.call('createRun', [{ story: 'Track loan laptops in the asset register', title: 'Loan laptops' }])).value;
  assert.equal(run.slug, 'loan-laptops');
  assert.equal((await b.call('checkCrawlBrief', [run.slug, { name: 'Sam' }])).ok, true);

  const roleDone = async (role) => {
    const started = await b.startRole(run.slug, role);
    assert.equal(started.ok, true, started.message);
    return until(() => ['finished', 'problems', 'failed', 'stopped'].includes(b.roleSessions(run.slug)[role]?.status) && b.roleSessions(run.slug)[role]);
  };
  // The instance check goes first: the crawler waits for it, and it fills the brief, which then needs checking again.
  assert.equal(b.features.instanceCheck, true);
  assert.equal((await b.startRole(run.slug, 'crawler')).code, 'NO_INSTANCE_CHECK');
  const instance = await roleDone('instance-check');
  assert.equal(instance.status, 'finished', JSON.stringify(instance.error));
  assert.equal((await b.call('readRun', [run.slug])).value.stage, 'instance-checked');
  const filled = (await b.call('readRunFile', [run.slug, 'crawl-brief.md'])).value;
  assert.match(filled, /^Release family: Australia \(patch 5\)$/m);
  assert.match(filled, /^- Hardware Asset Management 12\.4\.0$/m);
  assert.match(filled, /^Checked by:\s*$/m);
  assert.equal((await b.startRole(run.slug, 'crawler')).code, 'BRIEF_NOT_CHECKED');
  assert.equal((await b.call('checkCrawlBrief', [run.slug, { name: 'Sam' }])).ok, true);
  const crawler = await roleDone('crawler');
  assert.equal(crawler.status, 'finished', JSON.stringify(crawler.error));
  assert.ok(crawler.lines.some((l) => l.entries.some((e) => e.kind === 'feed' && /Reads a web page/.test(e.text))));
  assert.equal((await b.call('readRun', [run.slug])).value.stage, 'crawled');

  // A model chosen for this run's requirements role: a Codex one is refused for Claude, Haiku reaches the command line.
  assert.equal(b.features.models, true);
  assert.equal((await b.call('setRunModel', [run.slug, 'requirements', 'gpt-6-sol'])).ok, true);
  assert.equal((await b.startRole(run.slug, 'requirements')).code, 'MODEL_NOT_FOR_AGENT');
  assert.deepEqual((await b.call('setRunModel', [run.slug, 'requirements', 'claude-haiku-5-5'])).value, { requirements: 'claude-haiku-5-5' });
  const requirements = await roleDone('requirements');
  assert.ok(requirements.lines.some((l) => l.entries.some((e) => /The agent started \(claude-haiku-5-5\)/.test(e.text))));
  assert.equal((await b.call('readRun', [run.slug])).value.roles.requirements.model, 'claude-haiku-5-5');
  assert.equal(requirements.status, 'finished', JSON.stringify(requirements.error));
  const acc = (await b.call('readAcceptance', [run.slug])).value;
  assert.equal(acc.criteria.length, 3);
  assert.equal(acc.openQuestions.length, 2);
  assert.equal((await b.startRole(run.slug, 'developer')).code, 'NOT_SIGNED_OFF');

  assert.equal((await b.call('signOff', [run.slug, { name: 'Sam' }])).value.signedOff.name, 'Sam');
  assert.equal((await b.call('saveAcceptance', [run.slug, acc.text])).code, 'SIGNED_OFF');
  for (const role of ['developer', 'tester-1']) {
    const s = await roleDone(role);
    assert.equal(s.status, 'finished', `${role}: ${JSON.stringify(s.error || s.result)}`);
  }
  assert.equal((await b.call('readRun', [run.slug])).value.stage, 'building');
  // The reviewer reads the pull request: refused before there is one (NO_PR), or by a harness without the merge step.
  assert.ok(['NO_PR', 'NOT_BUILT_YET'].includes((await b.startRole(run.slug, 'reviewer')).code));

  // Stop: start the developer again and stop it while it runs.
  assert.equal((await b.startRole(run.slug, 'developer')).ok, true);
  assert.equal((await b.startRole(run.slug, 'developer')).code, 'ALREADY_RUNNING');
  await until(() => b.roleSessions(run.slug).developer.lines.some((l) => l.raw.startsWith('{')));
  assert.equal((await b.stopRole(run.slug, 'developer')).ok, true);
  const stopped = await until(() => b.roleSessions(run.slug).developer.status === 'stopped' && b.roleSessions(run.slug).developer);
  assert.equal(stopped.error.code, 'STOPPED');
  assert.ok(events.some((e) => e.type === 'state' && e.session.status === 'stopped'));
});

test('the feed keeps progress lines and collapses agent JSON into plain words', () => {
  assert.deepEqual(describeLine('> creating sandbox sd-x-crawler'), [{ kind: 'progress', text: 'creating sandbox sd-x-crawler' }]);
  assert.equal(describeLine('! not committing: x')[0].kind, 'warning');
  const tool = describeLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__kiwi-sn-readonly__sn_query', input: { table: 'incident' } }] } }));
  assert.equal(tool[0].text, 'Asks ServiceNow (sn_query on incident)');
  const result = describeLine(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 4, duration_ms: 65_000, usage: { input_tokens: 1000, output_tokens: 200 } }));
  assert.match(result[0].text, /finished: 4 turns, 1 min 5 s, 1,000 tokens in, 200 out/);
  assert.equal(describeLine(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Done.' } }))[0].text, 'Done.');
  assert.deepEqual(describeLine(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result' }] } })), []);
  assert.deepEqual(describeLine('{not json'), [{ kind: 'text', text: '{not json' }]);
  assert.equal(toolWords('Read', { file_path: 'C:\\a b\\TASK.md' }), 'Reads TASK.md');
  assert.equal(toolWords('mcp__firecrawl__firecrawl_search', { query: 'leave rules' }), 'Searches the web: leave rules');
});

test('auto-advance in demo mode: installs, test round, merge, tester 2, pull request, reviewer and gate, then stops for a person', async (t) => {
  const events = [];
  const b = await createBackend({ demo: true, send: (e, p) => events.push({ e, ...p }), demoOptions: { delay: 5, seed: false } });
  t.after(() => b.close());
  assert.equal(b.features.autoAdvance, true);
  const run = (await b.call('createRun', [{ story: 'As a requester I want to see my own equipment requests only.', crawl: false }])).value;
  const done = async (role, opts) => {
    const started = await b.startRole(run.slug, role, opts);
    assert.equal(started.ok, true, started.message);
    return until(() => ['finished', 'problems', 'failed', 'stopped'].includes(b.roleSessions(run.slug)[role]?.status) && b.roleSessions(run.slug)[role]);
  };
  assert.equal((await done('requirements')).status, 'finished');
  await b.call('signOff', [run.slug, { name: 'Sam' }]);

  // What turning it on would act on, before it is on.
  const targets = (await b.autoTargets(run.slug)).value;
  assert.equal(targets.signer, 'Alex Morgan');
  assert.equal(targets.pr.branch, `story/${run.slug}-pr`);
  assert.equal(targets.pr.remote, DEMO_ORIGIN);
  assert.equal(targets.pr.repo, 'example/kiwistack-demo-app');

  // Turned on before the build: nothing to do until the developer and tester 1 have run.
  const on = await b.setAutoAdvance(run.slug, { on: true, alias: 'demo', host: DEMO_HOST, remote: targets.pr.remote });
  assert.equal(on.ok, true, on.message);
  await until(() => events.some((x) => x.e === 'auto' && x.kind === 'waiting'));
  for (const role of ['developer', 'tester-1']) assert.equal((await done(role)).status, 'finished');

  // From here it goes on by itself, and stops at the first thing a person decides: the proof check or posting.
  const end = await until(() => events.find((x) => x.e === 'auto' && ['stopped', 'done'].includes(x.kind)), 60_000);
  const r = (await b.call('readRun', [run.slug])).value;
  const steps = r.autoLog.map((x) => x.step);
  assert.deepEqual(steps.slice(0, 2), ['turned on', 'install the developer\'s build'], steps.join(' | '));
  for (const s of ['start the developer\'s test round', 'merge and build', 'install the merged build', 'start tester 2',
    'push the branch and open the pull request', 'start the reviewer', 'run the proof check']) assert.ok(steps.includes(s), `${s}: ${steps.join(' | ')}`);
  assert.ok(['gate', 'post-review'].includes(end.code), JSON.stringify(end));
  assert.ok(r.autoLog.every((x) => x.by === 'Alex Morgan'));
  assert.equal(r.installs.length, 2);
  assert.ok(r.installs.every((i) => i.automatic === 'Alex Morgan' && i.by === 'Alex Morgan'));
  assert.equal(r.pr.automatic, 'Alex Morgan');
  assert.equal(r.roles['tester-2'].automatic, 'Alex Morgan');
  assert.equal(r.merges.at(-1).automatic, 'Alex Morgan');
  assert.equal(r.roles.developer.automatic, undefined, 'the developer was started by a person');
  // The lanes it started say so.
  assert.equal(b.roleSessions(run.slug).install.automatic, 'Alex Morgan');

  // Off: nothing more happens, and run.json says who turned it off.
  assert.equal((await b.setAutoAdvance(run.slug, { on: false })).ok, true);
  assert.equal((await b.call('readRun', [run.slug])).value.autoAdvance.on, false);
});
