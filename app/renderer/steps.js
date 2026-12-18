// ---- steps 4 to 8: what comes after the build ----------------------------------------------------------------------
// The run's stage comes from its files, so it can't tell that a merge, an install, the recorded pull request or the
// proof check is older than the work after it. These read the times the harness records instead (readRun: roles,
// merges, installs, pr, gate). No DOM here: the tests import this file.

import { qaFailing } from './verdicts.js';

/** Fix rounds each role gets before a person has to allow more (the harness's MAX_FIX_ROUNDS). */
export const FIX_ROUNDS = 2;

/** A result that counts: the agent finished, its changes were committed, and it didn't run out of tokens. */
export const good = (r) => Boolean(r && r.code === 0 && !r.limited && !r.problems?.length);
const t = (x) => (x ? String(x) : '');
const latest = (list) => list.map(t).sort().at(-1) || '';

/** The numbered results of a fix-round lane: 'developer:fix' -> [{ n, key, result }], oldest first. */
export function fixResults(run, lane) {
  const base = String(lane).replace(/:fix$/, '');
  return Object.entries(run.roles || {})
    .map(([key, result]) => ({ key, result, m: /^(.+):fix(\d+)$/.exec(key) }))
    .filter((x) => x.m && x.m[1] === base)
    .map((x) => ({ n: Number(x.m[2]), key: x.key, result: x.result }))
    .sort((a, b) => a.n - b.n);
}

/** A lane's last result: its own entry in roles, or for a fix-round lane its latest numbered round. */
export function pastOf(run, lane) {
  if (!/:fix$/.test(lane)) return run.roles?.[lane] || null;
  const last = fixResults(run, lane).at(-1);
  return last ? { ...last.result, round: last.n } : null;
}

/** Fix rounds a role has used and may use in this run. */
export function fixRoundsOf(run, role) {
  return { used: run.fixRounds?.[role] || 0, limit: FIX_ROUNDS + (run.extraRounds || []).filter((x) => x.role === role).length };
}

/** The last recorded install of one worktree ('dev' or 'pr'); installs recorded before trees were named are dev. */
export const lastInstallOf = (run, tree) => (run.installs || []).filter((i) => (i.tree || 'dev') === tree).at(-1) || null;

/**
 * The next of steps 4 to 8, for a run whose build has started. { step } is one of:
 * building, merge, merge-again, install-pr, tester-2, record-pr, record-pr-again, reviewer, gate, gated, post-review,
 * done.
 */
export function afterBuild(run, { postReview = true } = {}) {
  const roles = run.roles || {};
  const merge = (run.merges || []).at(-1) || null;
  const fixes = [...fixResults(run, 'developer:fix'), ...fixResults(run, 'tester-1:fix')].map((x) => x.result);
  const builds = [roles.developer, roles['developer:test'], roles['tester-1'], ...fixes].filter(good);
  if (!merge && !(good(roles.developer) && good(roles['tester-1']))) return { step: 'building' };
  if (!merge || t(merge.at) < latest(builds.map((r) => r.finished))) return { step: merge ? 'merge-again' : 'merge', merge };
  const t2 = roles['tester-2'];
  if (!(good(t2) && t(t2.finished) >= t(merge.at))) {
    const installed = lastInstallOf(run, 'pr');
    return { step: installed && t(installed.at) >= t(merge.at) ? 'tester-2' : 'install-pr', merge };
  }
  if (!run.pr || t(run.pr.at) < t(merge.at)) return { step: run.pr ? 'record-pr-again' : 'record-pr', merge };
  const rv = roles.reviewer;
  if (!(good(rv) && t(rv.finished) >= t(run.pr.at))) return { step: 'reviewer', merge };
  if (!run.gate || t(run.gate.at) < t(rv.finished)) return { step: 'gate', merge };
  if (!run.gate.passed) return { step: 'gated', merge };
  return { step: postReview && !run.pr.reviewPosted ? 'post-review' : 'done', merge };
}

// ---- auto-advance ----------------------------------------------------------------------------------------------------

/** Installs of the developer's build that auto-advance makes before it stops and asks a person to look. */
export const MAX_AUTO_DEV_INSTALLS = 4;

const latestOf = (...results) => results.filter(Boolean).sort((a, b) => t(a.finished).localeCompare(t(b.finished))).at(-1) || null;

/**
 * The step auto-advance takes next on a run, from what the harness recorded (readRun) and tester-2's qa.md results
 * (qa: qaResults' { passed, failed, other, verdict }, or null when there's no qa.md on the merged branch). One of:
 *   { do: 'install', tree } | { do: 'start', lane } | { do: 'merge' } | { do: 'open-pr' } | { do: 'gate' }
 *   { wait, text }: nothing to do until a person starts something (before the build)
 *   { stop, text }: a person has to decide or look (stop is a short code); auto-advance does nothing more
 *   { done, text }: the run is through the gate
 * verifier: run the verifier after the reviewer. limits: the fix rounds each role may still have ({ used, limit }).
 */
export function nextAuto(run, { qa = null, verifier = false, postReview = true } = {}) {
  const roles = run.roles || {};
  const bad = (lane, r) => ({ stop: 'result', text: `${lane} didn't finish cleanly (${r.limited ? 'it ran out of tokens' : r.problems?.length ? 'its changes weren\'t committed' : `exit code ${r.code}`}). Look at its lane.` });
  if (['new', 'instance-checked', 'crawled', 'criteria'].includes(run.stage)) return { wait: true, text: 'Sign off the acceptance criteria, then start the developer and tester 1. Auto-advance takes over when they finish.' };
  if (!roles.developer) return { wait: true, text: 'Start the developer and tester 1. Auto-advance takes over when they finish.' };

  // The developer's build and test rounds: install each build that changed the app, then test it, until a round
  // changes nothing more. The fix rounds after tester-2 are followed by a merge instead.
  const build = latestOf(roles.developer, roles['developer:test']);
  if (!good(build)) return bad('The developer', build);
  if (build.needsInstall) {
    const installs = (run.installs || []).filter((i) => (i.tree || 'dev') === 'dev');
    const last = installs.at(-1);
    if (!last || t(last.at) < t(build.finished)) {
      if (installs.length >= MAX_AUTO_DEV_INSTALLS) return { stop: 'loop', text: `The developer has changed the app after ${installs.length} installs and test rounds. Look at its lane before going on.` };
      return { do: 'install', tree: 'dev' };
    }
    return { do: 'start', lane: 'developer:test' };
  }
  if (!roles['tester-1']) return { wait: true, text: 'Start tester 1. Auto-advance takes over when it finishes.' };
  if (!good(roles['tester-1'])) return bad('Tester 1', roles['tester-1']);

  // Tester 2 found failures in the latest merge: each role's fix round, once per tester-2 run and within its limit,
  // and only then the merge again (afterBuild would merge after the first fix round alone).
  const t2 = roles['tester-2'];
  const lastMerge = (run.merges || []).at(-1);
  if (lastMerge && good(t2) && t(t2.finished) >= t(lastMerge.at) && qaFailing(qa)) {
    for (const role of ['developer', 'tester-1']) {
      const since = fixResults(run, `${role}:fix`).filter((x) => t(x.result.finished) >= t(t2.finished));
      if (since.length) {
        if (!good(since.at(-1).result)) return bad(`${role === 'developer' ? 'The developer' : 'Tester 1'}'s fix round`, since.at(-1).result);
        continue;
      }
      const { used, limit } = fixRoundsOf(run, role);
      if (used >= limit) return { stop: 'rounds', text: `Tester 2 found ${qa.failed ? `${qa.failed} failing ${qa.failed === 1 ? 'test' : 'tests'}` : 'that the build fails'} and ${role === 'developer' ? 'the developer' : 'tester 1'} has had all ${limit} fix rounds. Allow another round or take over.` };
      return { do: 'start', lane: `${role}:fix` };
    }
    return { do: 'merge' };
  }

  const next = afterBuild(run, { postReview });
  switch (next.step) {
    case 'building': return { wait: true, text: 'Waiting for the developer and tester 1.' };
    case 'merge': case 'merge-again': return { do: 'merge' };
    case 'install-pr': return { do: 'install', tree: 'pr' };
    case 'tester-2': {
      // A tester-2 run of this merge that ended badly is a person's to look at, not to run again.
      if (t2 && t(t2.finished) >= t(next.merge?.at)) return bad('Tester 2', t2);
      return { do: 'start', lane: 'tester-2' };
    }
    case 'record-pr': case 'record-pr-again': {
      if (!qa) return { stop: 'qa', text: 'Tester 2 finished without a qa.md on the merged branch. Look at its lane.' };
      if (!qaFailing(qa) && qa.other > 0 && qa.passed > 0) {
        return { stop: 'qa', text: `Tester 2 disabled ${qa.other} acceptance ${qa.other === 1 ? 'test' : 'tests'} or gave no clear result, and the rest passed. Accept those in fixes.md, or look at qa.md, then open the pull request yourself.` };
      }
      if (qaFailing(qa) || qa.other > 0 || qa.passed === 0) return { stop: 'qa', text: 'Tester 2\'s qa.md doesn\'t say clearly that every test passed. Read it before the pull request is opened.' };
      return { do: 'open-pr' };
    }
    case 'reviewer': {
      const rv = roles.reviewer;
      if (rv && t(rv.finished) >= t(run.pr?.at)) return bad('The reviewer', rv);
      return { do: 'start', lane: 'reviewer' };
    }
    case 'gate': {
      const v = roles.verifier;
      if (verifier && !(v && t(v.finished) >= t(run.pr?.at))) return { do: 'start', lane: 'verifier' };
      if (verifier && !good(v)) return bad('The verifier', v);
      return { do: 'gate' };
    }
    case 'gated': return { stop: 'gate', text: 'The proof check failed. gate.txt lists what is missing.' };
    case 'post-review': return { stop: 'post-review', text: 'The proof check passed. Posting the review on the pull request is yours to decide.' };
    default: return { done: true, text: 'The story is through the proof check.' };
  }
}
