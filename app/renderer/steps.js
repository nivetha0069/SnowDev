// ---- steps 4 to 8: what comes after the build ----------------------------------------------------------------------
// The run's stage comes from its files, so it can't tell that a merge, an install, the recorded pull request or the
// proof check is older than the work after it. These read the times the harness records instead (readRun: roles,
// merges, installs, pr, gate). No DOM here: the tests import this file.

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
