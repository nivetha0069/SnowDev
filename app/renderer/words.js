// ---- words ---------------------------------------------------------------------------------------------------------
import { title } from './dom.js';

// Each stage has a colour of its own, and ink is the text colour that reads on it. Both are theme colours from
// styles.css, so they change with light and dark.
export const STAGES = [
  { id: 'new', label: 'New', colour: 'var(--st-1)', ink: 'var(--on)' },
  { id: 'instance-checked', label: 'Instance read', colour: 'var(--st-1)', ink: 'var(--on)' },
  { id: 'crawled', label: 'Researched', colour: 'var(--st-1)', ink: 'var(--on)' },
  { id: 'criteria', label: 'Criteria', colour: 'var(--pop)', ink: 'var(--pop-ink)' },
  { id: 'signed-off', label: 'Signed off', colour: 'var(--st-2)', ink: 'var(--on)' },
  { id: 'building', label: 'Building', colour: 'var(--st-2)', ink: 'var(--on)' },
  { id: 'testing', label: 'Testing', colour: 'var(--st-3)', ink: 'var(--on)' },
  { id: 'reviewing', label: 'Reviewing', colour: 'var(--st-3)', ink: 'var(--on)' },
  { id: 'done', label: 'Done', colour: 'var(--st-4)', ink: 'var(--st-4-ink)' },
];
export const stageInfo = (stage) => (stage === 'gated' ? { colour: 'var(--bad)', ink: 'var(--on)' } : STAGES.find((s) => s.id === stage) || STAGES[0]);
export const stageIndex = (stage) => (stage === 'gated' ? STAGES.length - 1 : STAGES.findIndex((s) => s.id === stage));
export const stageLabel = (stage) => (stage === 'gated' ? 'Proof check failed' : STAGES.find((s) => s.id === stage)?.label || stage);

export const ROLE_INFO = {
  'instance-check': { name: 'Instance check', mark: 'IC', agent: 'Claude Code', purpose: 'Reads the instance\'s release and installed ServiceNow products (reads only), picks the ones this story needs, and puts them in the crawl brief.' },
  crawler: { name: 'Web research', mark: 'WR', agent: 'Claude Code', purpose: 'Reads the pages in the crawl brief and related rules, and writes requirements with their sources.' },
  requirements: { name: 'Requirements', mark: 'RQ', agent: 'Claude Code', purpose: 'Reads the instance, settles each requirement, and writes the acceptance criteria.' },
  developer: { name: 'Developer', mark: 'DV', agent: 'Claude Code', purpose: 'Builds the story on its own branch, to the signed-off criteria.' },
  install: { name: 'Install on the instance', mark: 'IN', host: true, purpose: 'On this computer: installs the developer\'s build before its test round, and the merged build before tester 2, with now-sdk install and your alias, then records the install as yours.' },
  'developer:test': { name: 'Developer: test round', mark: 'DT', agent: 'Claude Code', purpose: 'After you install the build, runs its ATF tests on the instance, fixes what fails and rebuilds. It can\'t install.' },
  'tester-1': { name: 'Tester: write tests', mark: 'T1', agent: 'Codex', purpose: 'Writes one acceptance test per criterion, without seeing the build.' },
  merge: { name: 'Merge and build', mark: 'MB', host: true, purpose: 'On this computer: merges the developer\'s branch and the tester\'s branch into the pull request branch, then runs now-sdk build.' },
  'tester-2': { name: 'Tester: prove the build', mark: 'T2', agent: 'Codex', purpose: 'Runs the tests against the merged build and writes qa.md.' },
  'pull-request': { name: 'Pull request', mark: 'PR', host: true, purpose: 'On this computer: pushes the pull request branch to the app repository\'s origin and opens its pull request with gh (or reuses the open one), then records it for the reviewer.' },
  'developer:fix': { name: 'Developer: fix round', mark: 'DF', agent: 'Claude Code', fix: true, purpose: 'Fixes the build from what tester 2 found in qa.md. Merge again after it.' },
  'tester-1:fix': { name: 'Tester: fix round', mark: 'TF', agent: 'Codex', fix: true, purpose: 'Fixes the acceptance tests from what tester 2 found in qa.md, without seeing the build. Merge again after it.' },
  reviewer: { name: 'Reviewer', mark: 'RV', agent: 'Codex', purpose: 'Checks security and quality, and gives a verdict.' },
  verifier: { name: 'Verifier', mark: 'VF', agent: 'Gemini 4 Neon', purpose: 'On a third model, checks that each passing acceptance test really proves its criterion. Advice only: it isn\'t part of the proof check.' },
};
export const ROLES = Object.keys(ROLE_INFO);
/** A key in readRun's roles, in words: 'developer:fix2' is the developer's second fix round. */
export function roleName(key) {
  const m = /^(.+):fix(\d+)$/.exec(key);
  if (m && ROLE_INFO[`${m[1]}:fix`]) return `${ROLE_INFO[`${m[1]}:fix`].name} ${m[2]}`;
  return ROLE_INFO[key]?.name || key;
}

/** Agents by the harness's name for them. */
export const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', agy: 'Gemini 4 Neon', muse: 'Muse Wonder' };
export const agentName = (a) => AGENT_NAMES[a] || (a ? a[0].toUpperCase() + a.slice(1) : 'its agent');
/** The harness role a lane runs: the developer's test and fix rounds are the developer, tester 1's fix round tester 1. */
export const harnessRole = (lane) => String(lane).split(':')[0];
/** The roles that check the build, and so should run on another agent than the developer. */
export const CHECKERS = ['tester-1', 'tester-2', 'reviewer', 'verifier'];
/** Each role's default agent, for a harness that doesn't say (roleAgents gives the real ones). */
export const USUAL_AGENT = { 'instance-check': 'claude', crawler: 'claude', requirements: 'claude', developer: 'claude', 'tester-1': 'codex', 'tester-2': 'codex', reviewer: 'codex', verifier: 'agy' };

/**
 * One agent in a picker: the harness's label for it (roleAgents().about), "(default)" for the role's own, and "not run
 * yet" for an agent nobody has run end to end here (proven: false).
 */
export function agentOption(ra, a, def) {
  const about = ra?.about?.[a];
  return `${about?.label || agentName(a)}${a === def ? ' (default)' : ''}${about && about.proven === false ? ', not run yet' : ''}`;
}

/**
 * Why an agent couldn't run, when the person has to do something in a terminal first. The harness's message names the
 * sandbox and the exact command.
 */
export const SETUP_PROBLEMS = {
  NOT_SIGNED_IN: { title: (a) => `${agentName(a)} isn't signed in in this sandbox`, chip: 'Needs sign-in' },
  NOT_SET_UP: { title: (a) => `${agentName(a)} isn't installed in this sandbox`, chip: 'Not set up' },
  SETUP_FAILED: { title: (a) => `Setting up ${agentName(a)} in the sandbox failed`, chip: 'Setup failed' },
  // The install lane: the worktree has no now-sdk of its own yet (the developer's build, or npm ci in the pr worktree, installs it).
  NO_SDK: { title: () => 'now-sdk isn\'t in this worktree yet', chip: 'No now-sdk yet' },
  // A sandbox with this role's name already has another story's folders attached (two stories whose names start the
  // same, on an older harness's naming). Removing it lets the role make a fresh one.
  SANDBOX_OF_OTHER_RUN: { title: () => 'A sandbox from another story has this name', chip: 'Sandbox in the way' },
};


export const TREE_NAMES = { story: 'story branch', dev: "developer's branch", acceptance: "tester's branch", pr: 'pull request branch' };

export const STATUS = {
  starting: ['Starting…', 'run'],
  running: ['Running', 'run'],
  stopping: ['Stopping…', 'run'],
  finished: ['Finished', 'good'],
  problems: ['Finished, changes not saved', 'bad'],
  stopped: ['Stopped', 'note'],
  failed: ['Failed', 'bad'],
  limited: ['Out of tokens', 'warn'],
  // The crawler finished but cited no page: its result's sourced is 0.
  unsourced: ['Finished, nothing sourced', 'warn'],
};

/** What a refusal means and where to go about it. */
export const REFUSALS = {
  MODEL_NOT_FOR_AGENT: { title: 'The chosen model doesn\'t suit this agent' },
  NO_SIGNER: { title: 'Set your name in Settings first' },
  NO_SDK_ALIAS: { title: 'No now-sdk alias to install with' },
  SDK_AUTH_UNREADABLE: { title: 'now-sdk couldn\'t list its credentials' },
  ALIAS_MISMATCH: { title: 'The alias and the checked instance differ' },
  INSTALL_FAILED: { title: 'The install failed' },
  TARGET_CHANGED: { title: 'Not what was confirmed' },
  NO_REMOTE: { title: 'No origin to push to' },
  NO_BASE: { title: 'The remote\'s default branch is unknown' },
  PUSH_FAILED: { title: 'The push failed' },
  GH_FAILED: { title: 'gh couldn\'t open the pull request' },
  NO_INSTANCE_CHECK: { title: 'Run the instance check first', text: 'The crawler waits for the instance check: it puts the instance\'s release and installed products in the crawl brief, so the crawler reads the docs for the right release.' },
  PRODUCTION: { title: 'This is a production instance', text: 'The instance says glide.installation.production=true, so the instance check reads nothing from it. kiwistack only works against a development instance: point the settings at one, or set the property to false on a development instance, then start the instance check again.' },
  INSTANCE_UNREACHABLE: { title: 'The instance could not be reached' },
  BRIEF_NOT_CHECKED: { title: 'The crawl brief needs checking first', tab: 'brief', button: 'Open the crawl brief' },
  NOT_SIGNED_OFF: { title: 'Waiting for the sign-off', tab: 'criteria', button: 'Open the criteria' },
  NO_FILE: { title: 'An earlier step has not run yet' },
  NO_CRAWL: { title: 'Web research is off for this story', text: 'The story was started without searching the web. Start the requirements role instead.' },
  NO_BRANCH: { title: 'A branch is missing', tab: 'criteria', button: 'Open the criteria' },
  ALREADY_RUNNING: { title: 'Already running' },
  NOT_INSTALLED: { title: 'Install the build first', text: null },
  NOT_IN_HARNESS: { title: 'Not in this version of kiwistack' },
  NO_PR: { title: 'Waiting for the pull request', text: null },
  BUSY: { title: 'Another step is using the same worktree' },
  ROUNDS_SPENT: { title: 'The fix rounds are used up', text: 'This role has had all its fix rounds for this story. From here a person usually takes the fix over, or you can allow it one more round.' },
  DIRTY: { title: 'A worktree has uncommitted changes' },
  CANT_STOP: { title: 'The merge can\'t be stopped' },
};
