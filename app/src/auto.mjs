// Auto-advance: a run moves on by itself after each lane finishes, and stops wherever a person has to decide or look.
// The next step comes from renderer/steps.js (nextAuto), from what the harness recorded. This file only takes it:
// one step at a time per run, after a lane ends or when a person turns it on, never when the app starts.
import { nextAuto } from '../renderer/steps.js';
import { qaResults } from '../renderer/verdicts.js';
import { LANE_NAMES } from './notices.mjs';

const say = (d) => d.do === 'install' ? (d.tree === 'pr' ? 'install the merged build' : 'install the developer\'s build')
  : d.do === 'merge' ? 'merge and build' : d.do === 'open-pr' ? 'push the branch and open the pull request' : d.do === 'gate' ? 'run the proof check'
  : `start ${lower(LANE_NAMES[d.lane] || d.lane)}`;
const lower = (name) => name.charAt(0).toLowerCase() + name.slice(1);

/** What changes when a step happens: a step whose run looks the same afterwards would only repeat itself. */
const fingerprint = (run) => JSON.stringify([
  Object.entries(run.roles || {}).map(([k, r]) => [k, r.finished]).sort(),
  (run.installs || []).length, (run.merges || []).length, run.pr?.at || null, run.gate?.at || null,
]);

/**
 * harness: the backend's harness. startLane(slug, lane, opts): the backend's startRole. busy(slug): whether any lane
 * of the run is running. send(payload): tells the window (and main.mjs, for a notification).
 */
export function createAutoAdvance({ harness, features, startLane, busy, send }) {
  const runs = new Map(); // slug -> { stepping, pending, last, status, on }
  const of = (slug) => { if (!runs.has(slug)) runs.set(slug, { stepping: false, pending: false, last: null, status: null, on: null }); return runs.get(slug); };

  function publish(slug, status) {
    const st = of(slug);
    st.status = { ...status, at: new Date().toISOString() };
    send({ slug, ...st.status });
  }

  /**
   * Stops: auto-advance turns itself off for the run, with why, so nothing more happens until a person has looked and
   * turns it on again. A lane that ends later doesn't start it again.
   */
  async function stop(slug, code, text) {
    const st = of(slug);
    st.last = null;
    st.on = false;
    try {
      const by = (await harness.readRun(slug)).autoAdvance?.by || null;
      await harness.setAutoAdvance(slug, { on: false, name: by, stopped: { code, text } });
    } catch { /* the run may be gone */ }
    publish(slug, { kind: 'stopped', code, text, notify: true });
  }

  /** Takes the next step on a run whose auto-advance is on, if no lane of it is running. */
  async function step(slug) {
    const st = of(slug);
    // A lane that ends while a step is being decided: look again once that step is taken, rather than drop it.
    if (st.stepping) { st.pending = true; return; }
    if (busy(slug)) return;
    st.stepping = true;
    st.pending = false;
    let again = false;
    try {
      const run = await harness.readRun(slug);
      st.on = Boolean(run.autoAdvance?.on);
      if (!st.on) return;
      const a = run.autoAdvance;
      let qa = null;
      if (run.files?.['qa.md']?.where === 'pr') {
        try { qa = qaResults(await harness.readRunFile(slug, 'qa.md')); } catch { qa = null; }
      }
      const d = nextAuto(run, { qa, verifier: Boolean(a.verifier && features.verifier), postReview: features.postReview });
      if (d.wait) { publish(slug, { kind: 'waiting', text: d.text }); return; }
      if (d.stop) { await stop(slug, d.stop, d.text); return; }
      if (d.done) {
        await harness.noteAutoStep(slug, { step: 'done', detail: d.text });
        publish(slug, { kind: 'done', text: d.text, notify: true });
        return;
      }
      const print = JSON.stringify([d, fingerprint(run)]);
      if (print === st.last) { await stop(slug, 'repeat', `Auto-advance would ${say(d)} again with nothing new since it last did. Look at the lanes.`); return; }
      st.last = print;
      await harness.noteAutoStep(slug, { step: say(d), ...(d.tree ? { detail: d.tree } : {}) });
      publish(slug, { kind: 'running', text: `Auto-advance: ${say(d)}.` });
      if (d.do === 'gate') {
        const g = await harness.runGate(slug, { automatic: a.by }).then((value) => ({ ok: true, value }), (e) => ({ ok: false, code: e?.code, message: e?.message }));
        if (!g.ok) { await stop(slug, g.code || 'ERROR', g.message); return; }
        again = true;
        return;
      }
      const lane = d.do === 'install' ? 'install' : d.do === 'merge' ? 'merge' : d.do === 'open-pr' ? 'pull-request' : d.lane;
      const expect = d.do === 'install' ? { alias: a.alias, host: a.host } : d.do === 'open-pr' ? { remote: a.remote } : null;
      const r = await startLane(slug, lane, { automatic: a.by, name: a.by, ...(d.tree ? { tree: d.tree } : {}), ...(expect ? { expect } : {}) });
      if (!r.ok) await stop(slug, r.code, r.message);
    } catch (e) {
      await stop(slug, e?.code || 'ERROR', e?.message || String(e));
    } finally {
      st.stepping = false;
      // After the proof check, which no lane follows, or when a lane ended meanwhile: look at the run again (a
      // return above still gets here).
      if (again || st.pending) { st.pending = false; setTimeout(() => step(slug), 0); }
    }
  }

  /** A lane of the run ended: go on if it finished cleanly; any other ending is a person's to look at. */
  async function ended(session) {
    const st = of(session.slug);
    if (!st.on) {
      try { st.on = Boolean((await harness.readRun(session.slug)).autoAdvance?.on); } catch { return; }
      if (!st.on) return;
    }
    if (session.status !== 'finished') {
      const who = LANE_NAMES[session.role] || session.role;
      const why = session.status === 'stopped' ? 'was stopped' : session.status === 'limited' ? 'ran out of tokens'
        : session.status === 'problems' ? 'finished, but its changes weren\'t committed' : `stopped: ${session.error?.message || 'see its lane'}`;
      await stop(session.slug, session.error?.code || session.status, `${who} ${why}`);
      return;
    }
    await step(session.slug);
  }

  /** Whether auto-advance is on for a run, as last read. */
  const isOn = (slug) => Boolean(runs.get(slug)?.on);

  /**
   * Turns auto-advance on (with what the person confirmed: verifier, alias, host, remote) or off. name: who, from
   * settings.signer. Turning it on takes the next step at once.
   */
  async function set(slug, { on, name, verifier = false, alias = null, host = null, remote = null }) {
    const value = await harness.setAutoAdvance(slug, on ? { on: true, name, verifier, alias, host, remote } : { on: false, name });
    const st = of(slug);
    st.on = Boolean(on);
    st.last = null;
    st.pending = false;
    if (on) { publish(slug, { kind: 'on', text: 'Auto-advance is on.' }); step(slug); }
    else publish(slug, { kind: 'off', text: busy(slug) ? 'Auto-advance is off. The lane that is running finishes first.' : 'Auto-advance is off.' });
    return value;
  }

  return { step, ended, set, isOn, status: (slug) => runs.get(slug)?.status || null };
}
