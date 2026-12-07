// The app's side of the harness, with no Electron in it: which harness (real or demo), the calls the screens may
// make, and the roles that are running, with a log buffer each so the run board can be reopened mid-run.
// Every result crosses IPC as { ok, value } or { ok: false, code, message }, because Electron drops an error's code.
import { createHarness } from '../../harness/index.mjs';
import { createRun as harnessCreateRun } from '../../harness/src/runs.mjs';
import { describeLine } from './feed.mjs';
import { createDemo } from './demo.mjs';

/** The board's lanes. 'developer:test' is the developer's test round: startRole(slug, 'developer', { round: 'test' }). */
export const ROLES = ['crawler', 'requirements', 'developer', 'developer:test', 'tester-1', 'tester-2', 'reviewer'];
const LANES = { 'developer:test': { role: 'developer', round: 'test' } };

/** The harness functions the screens may call, by name. startRole goes through startRole below. */
const CALLS = [
  'loadSettings', 'saveSettings', 'checkSetup', 'applyFix', 'createRun', 'listRuns', 'readRun', 'readRunFile',
  'checkCrawlBrief', 'readAcceptance', 'saveAcceptance', 'signOff', 'recordInstall',
];

const notInHarness = (what) => ({ ok: false, code: 'NOT_IN_HARNESS', message: `This copy of the harness has no ${what} yet. Update SnowDev to a version that has it.` });

const MAX_LINES = 3000;

export function asResult(promise) {
  return Promise.resolve()
    .then(() => promise())
    .then((value) => ({ ok: true, value }), (e) => ({ ok: false, code: e?.code || 'ERROR', message: e?.message || String(e) }));
}

/**
 * send(event, payload) is how role progress reaches the screens: 'role' events carry
 * { slug, role, type: 'line', line } or { slug, role, type: 'state', session }.
 */
export async function createBackend({ demo = false, send = () => {}, demoOptions = {}, harness: given = null } = {}) {
  const d = demo ? await createDemo(demoOptions) : null;
  const harness = d ? d.harness : given || createHarness(); // tests pass a fake harness
  const sessions = new Map();
  const key = (slug, role) => `${slug}/${role}`;
  // Harnesses before the install step have no recordInstall, and their startRole ignores round: on those the
  // developer's test round would be a whole new developer run, so the app refuses it instead.
  // Scope documents (createRun({ scope: { name, text } })) have no function of their own to look for, so read
  // createRun's parameter list: an older one takes { story, title, crawl } and would ignore a scope.
  const features = {
    installs: typeof harness.recordInstall === 'function',
    scope: /\bscope\b/.test(String(harnessCreateRun).slice(0, String(harnessCreateRun).indexOf(')') + 1)),
  };

  const snapshot = (s) => ({ slug: s.slug, role: s.role, status: s.status, started: s.started, ended: s.ended, result: s.result, error: s.error, lines: s.lines });
  const publish = (s) => send('role', { slug: s.slug, role: s.role, type: 'state', session: { ...snapshot(s), lines: undefined } });

  function call(name, args = []) {
    if (!CALLS.includes(name)) return Promise.resolve({ ok: false, code: 'BAD_CALL', message: `The app can't call ${name}.` });
    if (typeof harness[name] !== 'function') return Promise.resolve(notInHarness(name));
    return asResult(() => harness[name](...args));
  }

  async function startRole(slug, role) {
    if (!ROLES.includes(role)) return { ok: false, code: 'BAD_ROLE', message: `There is no role called ${role}.` };
    const lane = LANES[role] || { role, round: null };
    if (lane.round && !features.installs) return notInHarness("developer's test round");
    const k = key(slug, role);
    if (sessions.get(k)?.status === 'running') return { ok: false, code: 'ALREADY_RUNNING', message: `${role} is already running for this story.` };
    const s = { slug, role, status: 'starting', started: new Date().toISOString(), ended: null, result: null, error: null, lines: [], handle: null };
    const onLog = (raw) => {
      const line = { raw, entries: describeLine(raw), at: Date.now() };
      s.lines.push(line);
      if (s.lines.length > MAX_LINES) s.lines.splice(0, s.lines.length - MAX_LINES);
      send('role', { slug, role, type: 'line', line });
    };
    const r = await asResult(() => harness.startRole(slug, lane.role, lane.round ? { onLog, round: lane.round } : { onLog }));
    if (!r.ok) return r;
    sessions.set(k, s);
    s.handle = r.value;
    s.status = 'running';
    publish(s);
    r.value.done.then(
      (result) => { s.result = result; s.status = s.status === 'stopping' ? 'stopped' : (result.code === 0 && !result.problems.length ? 'finished' : 'problems'); },
      (e) => { s.error = { code: e?.code || 'ERROR', message: e?.message || String(e) }; s.status = e?.code === 'STOPPED' || s.status === 'stopping' ? 'stopped' : 'failed'; },
    ).finally(() => { s.ended = new Date().toISOString(); s.handle = null; publish(s); });
    return { ok: true, value: snapshot(s) };
  }

  async function stopRole(slug, role) {
    const s = sessions.get(key(slug, role));
    if (!s?.handle) return { ok: false, code: 'NOT_RUNNING', message: `${role} isn't running.` };
    s.status = 'stopping';
    publish(s);
    return asResult(async () => { await s.handle.stop(); return true; });
  }

  /** What the run board shows for one story: each role's session, with its log. */
  function roleSessions(slug) {
    return Object.fromEntries(ROLES.map((role) => [role, sessions.has(key(slug, role)) ? snapshot(sessions.get(key(slug, role))) : null]));
  }

  const runningCount = () => [...sessions.values()].filter((s) => s.handle).length;

  async function close() {
    await Promise.all([...sessions.values()].filter((s) => s.handle).map((s) => s.handle.stop().catch(() => {})));
    d?.dispose();
  }

  return { demo, demoBase: d?.base || null, features, harness, call, startRole, stopRole, roleSessions, runningCount, close };
}
