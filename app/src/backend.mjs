// The app's side of the harness, with no Electron in it: which harness (real or demo), the calls the screens may
// make, and the roles that are running, with a log buffer each so the run board can be reopened mid-run.
// Every result crosses IPC as { ok, value } or { ok: false, code, message }, because Electron drops an error's code.
import * as harnessIndex from '../../harness/index.mjs';
import { createRun as harnessCreateRun } from '../../harness/src/runs.mjs';
import { join } from 'node:path';
import { describeLine } from './feed.mjs';
import { createDemo } from './demo.mjs';
import { createHostExec } from './host-exec.mjs';
import { LANE_NAMES } from './notices.mjs';
import { createRoleLogs } from './role-logs.mjs';
import { createAutoAdvance } from './auto.mjs';

const { createHarness } = harnessIndex;

/**
 * The board's lanes. 'developer:test' is the developer's test round: startRole(slug, 'developer', { round: 'test' }).
 * The fix rounds are startRole(slug, 'developer' | 'tester-1', { round: 'fix' }). 'merge' isn't a role: it is the
 * harness's mergeRun on this computer, run as a lane so its log streams like a role's.
 */
export const ROLES = ['instance-check', 'crawler', 'requirements', 'developer', 'install', 'developer:test', 'tester-1', 'merge', 'tester-2', 'pull-request', 'developer:fix', 'tester-1:fix', 'reviewer', 'verifier'];
const LANES = {
  'developer:test': { role: 'developer', round: 'test' },
  'developer:fix': { role: 'developer', round: 'fix' },
  'tester-1:fix': { role: 'tester-1', round: 'fix' },
};

/**
 * What each lane works in: two lanes that share any of these must not run at the same time for one story. A worktree
 * takes one writer at a time (they commit to it), the merge reads the dev and acceptance worktrees and writes pr, and
 * tester-1 and tester-2 share the kiwi-sn-tester registration.
 */
const USES = {
  'instance-check': ['story'], crawler: ['story'], requirements: ['story'],
  developer: ['dev'], 'developer:test': ['dev'], 'developer:fix': ['dev'],
  'tester-1': ['acceptance', 'tester'], 'tester-1:fix': ['acceptance', 'tester'],
  merge: ['dev', 'acceptance', 'pr'],
  // On this computer: now-sdk install of the dev or pr worktree, and pushing the pr branch for its pull request.
  install: ['dev', 'pr'], 'pull-request': ['pr'],
  'tester-2': ['pr', 'tester'], reviewer: ['pr'], verifier: ['pr'],
};

/** The harness functions the screens may call, by name. startRole goes through startRole below. */
const CALLS = [
  'loadSettings', 'saveSettings', 'checkSetup', 'applyFix', 'createRun', 'listRuns', 'readRun', 'readRunFile',
  'checkCrawlBrief', 'readAcceptance', 'saveAcceptance', 'signOff', 'recordInstall', 'roleAgents', 'setRoleAgent',
  'sandboxesOf', 'recordPr', 'runGate', 'allowRound', 'setRunModel', 'installTarget', 'prTargetOf',
];
// postReview isn't here: it posts a public comment, so it has its own entry (postReview below), which checks that the
// pull request the person confirmed is the one the run has.

/**
 * Whether a log line is the agent itself turning us away for want of a login (HTTP 401), rather than, say, a
 * ServiceNow call the agent made answering 401: the agent's own error events, or plain text that isn't the agent's
 * JSON output or the harness's "> " progress.
 */
export function isAgentAuthError(raw) {
  const t = String(raw).trim();
  if (!/\b401\b|unauthori[sz]ed|not (?:signed|logged) in|please (?:log|sign) ?in/i.test(t)) return false;
  if (!t.startsWith('{')) return !t.startsWith('> ');
  try {
    const o = JSON.parse(t);
    return o.type === 'error' || o.type === 'turn.failed' || (o.type === 'item.completed' && o.item?.type === 'error') || (o.type === 'result' && o.is_error === true);
  } catch { return true; }
}

const notInHarness = (what) => ({ ok: false, code: 'NOT_IN_HARNESS', message: `This copy of the harness has no ${what} yet. Update kiwistack to a version that has it.` });

const MAX_LINES = 3000;

function asResultSync(fn) {
  try { return { ok: true, value: fn() }; } catch (e) { return { ok: false, code: e?.code || 'ERROR', message: e?.message || String(e) }; }
}

export function asResult(promise) {
  return Promise.resolve()
    .then(() => promise())
    .then((value) => ({ ok: true, value }), (e) => ({ ok: false, code: e?.code || 'ERROR', message: e?.message || String(e), ...(e?.command ? { command: String(e.command) } : {}) }));
}

/**
 * send(event, payload) is how role progress reaches the screens: 'role' events carry
 * { slug, role, type: 'line', line } or { slug, role, type: 'state', session }.
 */
export async function createBackend({ demo = false, send = () => {}, demoOptions = {}, harness: given = null, logDir = null } = {}) {
  const d = demo ? await createDemo(demoOptions) : null;
  // tests pass a fake harness; the real one runs its node commands on the computer's own node (host-exec.mjs)
  const harness = d ? d.harness : given || createHarness({ exec: createHostExec() });
  // Each lane's output on disk (role-logs.mjs): in demo mode under the demo's temporary folder.
  const logs = d ? createRoleLogs(join(d.base, 'role-logs')) : logDir ? createRoleLogs(logDir) : null;
  const sessions = new Map();
  const starting = new Set(); // keys of lanes waiting on harness.startRole: busy, though not in sessions yet
  const key = (slug, role) => `${slug}/${role}`;
  const busyNow = (slug, role) => starting.has(key(slug, role)) || Boolean(sessions.get(key(slug, role))?.handle);
  // Harnesses before the install step have no recordInstall, and their startRole ignores round: on those the
  // developer's test round would be a whole new developer run, so the app refuses it instead.
  // Scope documents (createRun({ scope: { name, text } })) have no function of their own to look for, so read
  // createRun's parameter list: an older one takes { story, title, crawl } and would ignore a scope.
  // A harness that says what it can do (an exported CAPABILITIES object) is taken at its word; an older one is read
  // from its createRun's parameter list.
  const declared = harnessIndex.CAPABILITIES && typeof harnessIndex.CAPABILITIES === 'object' ? harnessIndex.CAPABILITIES : null;
  const features = {
    installs: typeof harness.recordInstall === 'function',
    agents: typeof harness.roleAgents === 'function',
    scope: declared && 'scope' in declared ? Boolean(declared.scope)
      : /\bscope\b/.test(String(harnessCreateRun).slice(0, String(harnessCreateRun).indexOf(')') + 1)),
    // The verifier (a third model checking that each passing test proves its criterion): harnesses whose roleAgents
    // lists it. An older one would refuse it as an unknown role.
    verifier: false,
    // Each story's sandboxes, with whether each is signed in (sandboxesOf): the sign-ins card in Settings.
    sandboxes: typeof harness.sandboxesOf === 'function',
    // Steps 4 to 8 on this computer: merging the branches, recording the pull request, the proof check, posting the
    // review; and the fix rounds after tester-2.
    steps: ['mergeRun', 'recordPr', 'runGate'].every((f) => typeof harness[f] === 'function'),
    postReview: typeof harness.postReview === 'function',
    fixRounds: typeof harness.allowRound === 'function',
    // The instance check (the instance's release and products, before the crawler): harnesses whose roleAgents
    // lists it. An older one would refuse it as an unknown role, and its crawler doesn't wait for it.
    instanceCheck: false,
    // A model chosen per run for each role (setRunModel), from the models the harness offers per agent.
    models: typeof harness.setRunModel === 'function',
    // Installing from this computer, opening the pull request with gh, and auto-advance, which takes those steps and
    // the others after the build by itself.
    autoAdvance: ['installTree', 'openPr', 'setAutoAdvance', 'noteAutoStep', 'mergeRun', 'runGate'].every((f) => typeof harness[f] === 'function'),
  };
  if (features.agents) {
    try {
      const roles = (await harness.roleAgents())?.roles || {};
      features.verifier = Boolean(roles.verifier);
      features.instanceCheck = Boolean(roles['instance-check']);
    } catch { /* no settings yet: leave them off */ }
  }

  const snapshot = (s) => ({ slug: s.slug, role: s.role, agent: s.agent, status: s.status, started: s.started, ended: s.ended, result: s.result, error: s.error, authError: s.authError, automatic: s.automatic, autoOn: s.autoOn, tree: s.tree, lines: s.lines });
  const publish = (s) => send('role', { slug: s.slug, role: s.role, type: 'state', session: { ...snapshot(s), lines: undefined } });

  function call(name, args = []) {
    if (!CALLS.includes(name)) return Promise.resolve({ ok: false, code: 'BAD_CALL', message: `The app can't call ${name}.` });
    if (typeof harness[name] !== 'function') return Promise.resolve(notInHarness(name));
    return asResult(() => harness[name](...args));
  }

  /**
   * opts.agent runs the role on another agent this time only (harnesses with roleAgents). opts.tree: which worktree
   * the install lane installs ('dev' or 'pr'). opts.automatic, opts.name, opts.expect: from auto-advance only.
   */
  async function startRole(slug, role, opts = {}) {
    if (!ROLES.includes(role)) return { ok: false, code: 'BAD_ROLE', message: `There is no role called ${role}.` };
    const lane = LANES[role] || { role, round: null };
    if (lane.round === 'test' && !features.installs) return notInHarness("developer's test round");
    if (lane.round === 'fix' && !features.fixRounds) return notInHarness('fix round');
    if (role === 'merge' && !features.steps) return notInHarness('merge step');
    if (role === 'verifier' && !features.verifier) return notInHarness('verifier');
    if (role === 'instance-check' && !features.instanceCheck) return notInHarness('instance check');
    if ((role === 'install' || role === 'pull-request') && !features.autoAdvance) return notInHarness(role === 'install' ? 'install from this computer' : 'pull request step');
    const tree = role === 'install' ? (opts?.tree === 'pr' ? 'pr' : 'dev') : null;
    const automatic = opts?.automatic ? String(opts.automatic) : null;
    // An install is recorded as the signer's (Settings), or as whoever turned auto-advance on.
    let name = opts?.name ? String(opts.name) : null;
    if (role === 'install' && !name) {
      try { name = (await harness.loadSettings()).signer || null; } catch { name = null; }
      if (!name) return { ok: false, code: 'NO_SIGNER', message: 'Set your name in Settings first: the install is recorded as yours.' };
    }
    const agent = opts?.agent ? String(opts.agent) : null;
    // An older startRole ignores { agent } and would quietly run the default instead.
    if (agent && !features.agents) return notInHarness('agent switch');
    const k = key(slug, role);
    if (busyNow(slug, role)) return { ok: false, code: 'ALREADY_RUNNING', message: `${role} is already running for this story.` };
    const busy = ROLES.find((other) => other !== role && busyNow(slug, other) && USES[other].some((u) => USES[role].includes(u)));
    const named = (r) => LANE_NAMES[r] || r;
    if (busy) return { ok: false, code: 'BUSY', message: `${named(busy)} is running in the same worktree for this story. Wait for it to finish, then start ${named(role).replace(/^The /, 'the ')}.` };
    const s = { slug, role, agent, status: 'starting', started: new Date().toISOString(), ended: null, result: null, error: null, authError: false, automatic, autoOn: false, tree, lines: [], handle: null };
    let saved = null;
    const onLog = (raw) => {
      const line = { raw, entries: describeLine(raw), at: Date.now() };
      saved?.line(raw, line.at);
      s.lines.push(line);
      if (!s.authError && isAgentAuthError(raw)) s.authError = true;
      if (s.lines.length > MAX_LINES) s.lines.splice(0, s.lines.length - MAX_LINES);
      send('role', { slug, role, type: 'line', line });
    };
    starting.add(k);
    const auto = automatic ? { automatic } : {};
    // Steps on this computer can't be stopped half-way (git, npm and now-sdk are mid-write): their handle can't stop.
    const hostStep = (fn, wrapUp) => ({ ok: true, value: { done: Promise.resolve().then(fn).then(wrapUp), stop: null } });
    const r = role === 'merge'
      ? hostStep(() => harness.mergeRun(slug, { onLog, ...auto }), (merge) => ({ code: 0, problems: [], merge }))
      : role === 'install'
        ? hostStep(() => harness.installTree(slug, { tree, name, onLog, ...auto, ...(opts?.expect ? { expect: opts.expect } : {}) }), (install) => ({ code: 0, problems: [], install }))
        : role === 'pull-request'
          ? hostStep(() => harness.openPr(slug, { onLog, ...auto, ...(opts?.expect ? { expect: opts.expect } : {}) }), (pr) => ({ code: 0, problems: [], pr }))
          : await asResult(() => harness.startRole(slug, lane.role, { onLog, ...(lane.round ? { round: lane.round } : {}), ...(agent ? { agent } : {}), ...(features.autoAdvance ? auto : {}) })).finally(() => starting.delete(k));
    starting.delete(k);
    if (!r.ok) return r;
    sessions.set(k, s);
    s.handle = r.value;
    s.status = 'running';
    if (logs) {
      saved = logs.open(slug, role, { started: s.started, agent });
      for (const l of s.lines) saved.line(l.raw, l.at); // what was logged while the role was starting
    }
    publish(s);
    r.value.done.then(
      (result) => {
        s.result = result;
        if (result.agent) s.agent = result.agent;
        s.status = s.status === 'stopping' ? 'stopped' : result.limited ? 'limited' : result.code === 0 && !result.problems?.length ? 'finished' : result.code === 0 ? 'problems' : 'failed';
      },
      (e) => { s.error = { code: e?.code || 'ERROR', message: e?.message || String(e), ...(e?.command ? { command: String(e.command) } : {}) }; s.status = e?.code === 'STOPPED' || s.status === 'stopping' ? 'stopped' : 'failed'; },
    ).finally(async () => {
      s.ended = new Date().toISOString();
      s.handle = null;
      saved?.end({ ended: s.ended, status: s.status, agent: s.agent, ...(s.error ? { error: s.error } : {}) });
      // With auto-advance on, the notice for this lane comes from auto-advance (it stops or goes on), not the lane.
      if (features.autoAdvance) {
        try { s.autoOn = Boolean((await harness.readRun(slug)).autoAdvance?.on); } catch { s.autoOn = false; }
      }
      publish(s);
      if (features.autoAdvance) autoAdvance.ended(s).catch(() => {});
    });
    return { ok: true, value: snapshot(s) };
  }

  async function stopRole(slug, role) {
    const s = sessions.get(key(slug, role));
    if (!s?.handle) return { ok: false, code: 'NOT_RUNNING', message: `${role} isn't running.` };
    if (!s.handle.stop) return { ok: false, code: 'CANT_STOP', message: 'A merge can\'t be stopped half-way: git and npm would leave the worktrees in between. Let it finish.' };
    s.status = 'stopping';
    publish(s);
    return asResult(async () => { await s.handle.stop(); return true; });
  }

  /** What the run board shows for one story: each role's session, with its log. */
  function roleSessions(slug) {
    return Object.fromEntries(ROLES.map((role) => [role, sessions.has(key(slug, role)) ? snapshot(sessions.get(key(slug, role))) : null]));
  }

  /** The lanes of a story with output saved on disk, from this or an earlier session of the app. */
  function savedLogs(slug) {
    if (!logs) return { ok: true, value: {} };
    return asResultSync(() => logs.list(slug));
  }

  /** One lane's saved output, read back the way live output arrives: { start, end, cut, count, lines }. */
  function savedLog(slug, role) {
    if (!ROLES.includes(role)) return { ok: false, code: 'BAD_ROLE', message: `There is no role called ${role}.` };
    if (!logs) return { ok: false, code: 'NO_FILE', message: 'No output was saved for this lane.' };
    const r = asResultSync(() => logs.read(slug, role));
    if (r.ok && !r.value) return { ok: false, code: 'NO_FILE', message: 'No output was saved for this lane.' };
    if (r.ok) r.value.lines = r.value.lines.map((l) => ({ ...l, entries: describeLine(l.raw) }));
    return r;
  }

  const runningCount = () => [...sessions.values()].filter((s) => s.handle).length;

  async function close() {
    await Promise.all([...sessions.values()].filter((s) => s.handle?.stop).map((s) => s.handle.stop().catch(() => {})));
    d?.dispose();
  }

  /**
   * Posts the reviewer's verdicts on the run's pull request (a public comment, with gh). url is the pull request the
   * person saw when they confirmed: a run whose pull request changed since then is refused, not posted.
   */
  async function postReview(slug, url) {
    if (!features.postReview) return notInHarness('posting of reviews');
    const run = await asResult(() => harness.readRun(slug));
    if (!run.ok) return run;
    if (!run.value.pr?.url) return { ok: false, code: 'NO_PR', message: 'No pull request is recorded for this story.' };
    if (String(url || '') !== run.value.pr.url) return { ok: false, code: 'PR_CHANGED', message: `The story's pull request is now ${run.value.pr.url}, not the one you confirmed. Check it and post again.` };
    return asResult(() => harness.postReview(slug));
  }

  const autoAdvance = createAutoAdvance({
    harness, features,
    startLane: (slug, lane, opts) => startRole(slug, lane, opts),
    busy: (slug) => ROLES.some((r) => busyNow(slug, r)),
    send: (payload) => send('auto', payload),
  });

  /**
   * What turning auto-advance on would do, for the person to confirm: who it acts as (settings.signer), where installs
   * go ({ alias, aliasHost, host } or { error }), and where the pull request goes ({ remote, base, branch } or { error }).
   */
  async function autoTargets(slug) {
    if (!features.autoAdvance) return notInHarness('auto-advance');
    const settings = await asResult(() => harness.loadSettings());
    if (!settings.ok) return settings;
    const tryIt = async (fn) => { const r = await asResult(fn); return r.ok ? r.value : { error: { code: r.code, message: r.message } }; };
    const run = await asResult(() => harness.readRun(slug));
    if (!run.ok) return run;
    const tree = run.value.merges?.length ? 'pr' : 'dev';
    return {
      ok: true,
      value: {
        signer: settings.value.signer || '',
        verifier: features.verifier,
        install: await tryIt(() => harness.installTarget(slug, { tree })),
        pr: await tryIt(() => harness.prTargetOf(slug)),
        autoAdvance: run.value.autoAdvance,
      },
    };
  }

  /** Turns auto-advance on (with what the person confirmed) or off for a run, as the signer in Settings. */
  async function setAutoAdvance(slug, opts = {}) {
    if (!features.autoAdvance) return notInHarness('auto-advance');
    const settings = await asResult(() => harness.loadSettings());
    if (!settings.ok) return settings;
    const name = settings.value.signer || null;
    const on = Boolean(opts.on);
    // Turning it off is never refused; turning it on records who did.
    if (on && !name) return { ok: false, code: 'NO_SIGNER', message: 'Set your name in Settings first: auto-advance records its steps as turned on by you.' };
    const str = (x) => (x ? String(x) : null);
    return asResult(() => autoAdvance.set(slug, { on, name, verifier: Boolean(opts.verifier), alias: str(opts.alias), host: str(opts.host), remote: str(opts.remote) }));
  }

  const autoStatus = (slug) => ({ ok: true, value: autoAdvance.status(slug) });

  return { demo, demoBase: d?.base || null, features, harness, call, startRole, stopRole, roleSessions, savedLogs, savedLog, runningCount, postReview, autoTargets, setAutoAdvance, autoStatus, close };
}
