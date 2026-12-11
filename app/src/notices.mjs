// What Stott tells a person about a role (or the merge) that ended while its window wasn't in front: a Windows
// notification from main.mjs. No Electron here, so the tests can read it.

export const LANE_NAMES = {
  'instance-check': 'The instance check', crawler: 'The crawler', requirements: 'The requirements role', developer: 'The developer', 'developer:test': "The developer's test round",
  'developer:fix': "The developer's fix round", 'tester-1': 'Tester 1', 'tester-1:fix': "Tester 1's fix round", merge: 'The merge',
  'tester-2': 'Tester 2', reviewer: 'The reviewer', verifier: 'The verifier',
};
const SIGN_IN_CODES = ['NOT_SIGNED_IN', 'NOT_SET_UP', 'SETUP_FAILED'];
/** What to tell the person about a lane that just ended, or null for nothing. */
export function roleNotice(slug, role, session) {
  const who = LANE_NAMES[role] || role;
  const r = session.result || {};
  switch (session.status) {
    case 'finished':
      if (r.needsInstall) return { title: `${who} needs you`, body: `${slug}: install the build on the instance, then start the developer's test round.`, bad: false };
      if (role === 'merge') return { title: 'The merge is done', body: `${slug}: install the merged build on the instance, then start tester 2.`, bad: false };
      return { title: `${who} finished`, body: slug, bad: false };
    case 'problems': return { title: `${who} finished, but its changes weren't saved`, body: `${slug}: open its lane to see why.`, bad: true };
    case 'limited': return { title: `${who} ran out of tokens`, body: `${slug}: start it again on the other agent.`, bad: true };
    case 'failed':
      if (SIGN_IN_CODES.includes(session.error?.code) || session.authError) return { title: `${who} needs a sign-in`, body: `${slug}: open its lane for the command to run.`, bad: true };
      return { title: `${who} stopped with a problem`, body: `${slug}: open its lane to see why.`, bad: true };
    default: return null; // stopped: the person stopped it
  }
}

