// ---- 6. run board --------------------------------------------------------------------------------------------------
import { api } from '../api.js';
import { actionButton, h, msg, title, toast, when } from '../dom.js';
import { go, navItems } from '../nav.js';
import { state } from '../state.js';
import { runInTerminal, termPanel, terminalAt } from '../terminal.js';
import { stepLine } from './run.js';
import { afterBuild, fixResults, fixRoundsOf, lastInstallOf, pastOf } from '../steps.js';
import { CHECKERS, REFUSALS, ROLES, ROLE_INFO, SETUP_PROBLEMS, STATUS, USUAL_AGENT, agentName, agentOption, harnessRole } from '../words.js';

export async function tabBoard(body, ctx) {
  const { run } = ctx;
  body.append(h('p.lead', 'The roles, each working alone in its own sandbox and handing over through files in the run folder. Start them in order; any that can\'t start yet tell you why.'));
  // A terminal of your own in the run folder, for what the roles can't do for you: sbx mcp auth, codex login, now-sdk install.
  body.append(termPanel(run));
  const sessions = await api.roleSessions(run.slug);
  const board = { slug: run.slug, run, lanes: {}, autoSlot: h('div.auto-slot'), installSlot: h('div.install-slot'), stepsSlot: h('div.steps-slot'), agents: null, usage: {}, saved: {}, auto: null };
  // Lanes whose output was saved on disk, from this or an earlier session of the app (src/role-logs.mjs).
  board.saved = await api.savedLogs(run.slug).catch(() => ({}));
  if (state.info?.features?.agents) board.agents = await api.roleAgents().catch(() => null);
  await loadUsage(board);
  if (state.info?.features?.autoAdvance) board.auto = await api.autoStatus(run.slug).catch(() => null);
  body.append(board.autoSlot, board.installSlot, board.stepsSlot);
  drawAuto(board);
  drawInstall(board);
  drawSteps(board);
  const grid = h('div.board');
  for (const role of ROLES) {
    if (role === 'developer:test' && !state.info?.features?.installs) continue;
    if (role === 'verifier' && !state.info?.features?.verifier) continue;
    if (role === 'instance-check' && !state.info?.features?.instanceCheck) continue;
    if (role === 'merge' && !state.info?.features?.steps) continue;
    if ((role === 'install' || role === 'pull-request') && !state.info?.features?.autoAdvance) continue;
    // The fix rounds come after tester 2 has written qa.md on the merged branch.
    if (ROLE_INFO[role].fix && !(state.info?.features?.fixRounds && (run.files?.['qa.md']?.where === 'pr' || fixResults(run, role).length))) continue;
    const lane = { role, session: sessions[role], refusal: null, raw: false, el: h('div.lane', { 'data-role': role }) };
    board.lanes[role] = lane;
    drawLane(board, lane);
    grid.append(lane.el);
  }
  body.append(grid);
  state.board = board;
  tickActivity(board);
}

/**
 * A running lane's "Running for 4 min. Last output 12 s ago.": an agent that prints nothing for minutes (Gemini's
 * stream-json only says something at its start and end) shows it is still going. One timer for the board, stopped
 * when the board is gone.
 */
function tickActivity(board) {
  const timer = setInterval(() => {
    if (state.board !== board || !document.body.contains(board.stepsSlot)) { clearInterval(timer); return; }
    for (const el of document.querySelectorAll('.activity[data-started]')) el.textContent = activityText(Number(el.dataset.started), Number(el.dataset.last) || null, Number(el.dataset.hidden) || 0);
  }, 1000);
}

const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
};

/** The running line: elapsed time, the last output, and how many agent events have no summary in the feed. */
export function activityText(started, last, hidden, now = Date.now()) {
  return `Running for ${ago(now - started)}. ${last ? `Last output ${ago(now - last)} ago.` : 'No output yet.'}${hidden ? ` ${hidden} agent ${hidden === 1 ? 'event has' : 'events have'} no summary here: "Show everything" has ${hidden === 1 ? 'it' : 'them'}.` : ''}`;
}

/** Lines that are agent JSON the feed has no summary for. */
export const hiddenEvents = (lines) => lines.filter((l) => !l.entries.length && String(l.raw).trimStart().startsWith('{')).length;

/** After the run changed: the step line, the install card, and every lane (a refusal may no longer hold). */
export function redrawBoard(board) {
  document.querySelector('ol.steps')?.replaceWith(stepLine(board.run));
  drawAuto(board);
  drawInstall(board);
  drawSteps(board);
  for (const l of Object.values(board.lanes)) { l.refusal = null; drawLane(board, l); }
}

/**
 * Whether the developer's build waits for a person to install it. The developer can't install from its sandbox when
 * the login has MFA; its result then says needsInstall. The latest developer result (first build or test round)
 * decides, and an install recorded after it settles it (the harness checks the commit when the test round starts).
 */
export function installState(run) {
  const results = ['developer', 'developer:test'].map((k) => run.roles?.[k]).filter(Boolean);
  const latest = results.sort((a, b) => String(a.finished).localeCompare(String(b.finished))).at(-1) || null;
  const last = lastInstallOf(run, 'dev');
  const pending = Boolean(latest?.needsInstall && latest.code === 0 && !latest.problems?.length);
  const needed = pending && !(last && last.at >= latest.finished);
  const test = run.roles?.['developer:test'];
  // Installed, and no test round since: that is next.
  const testNext = pending && !needed && !(test && test.finished >= last.at);
  return { needed, testNext, last };
}

/** One of the story's worktrees ('dev', 'acceptance', 'pr'): siblings of the story worktree that holds the run folder
 *  (<root>/story/.kiwi/runs/<slug>). */
export function treeDir(run, tree) {
  const m = String(run.dir || '').match(/^(.*)([\\/])story[\\/]\.kiwi[\\/]runs[\\/][^\\/]+[\\/]?$/);
  return m ? `${m[1]}${m[2]}${tree}` : null;
}
export const devDir = (run) => treeDir(run, 'dev');

export function drawInstall(board) {
  const { run } = board;
  const st = installState(run);
  if (st.testNext) {
    board.installSlot.replaceChildren(msg('good', 'Installed', `${st.last.by} installed commit ${st.last.commit.slice(0, 8)} ${when(st.last.at)}. Start the developer's test round below.`));
    return;
  }
  if (st.needed) {
    board.installSlot.replaceChildren(installCard(board, 'dev', 'Install the build on the instance',
      'The developer changed the app but can\'t install it from its sandbox: an account with MFA has to install from this computer. Run this in a terminal, then tell kiwistack you have done it.'));
    return;
  }
  if (state.info?.features?.steps && afterBuild(run).step === 'install-pr') {
    board.installSlot.replaceChildren(installCard(board, 'pr', 'Install the merged build on the instance',
      'Tester 2 proves the merged build, so the pull request branch has to be on the instance first. Install it from this computer, then tell kiwistack you have done it.'));
    return;
  }
  board.installSlot.replaceChildren();
}

/** The card for a person's install from one worktree (now-sdk install), and the button that records it. */
function installCard(board, tree, heading, text) {
  const { run } = board;
  const dir = treeDir(run, tree);
  const alias = (state.settings?.sdkAlias || '').trim();
  const cmd = `${dir ? `cd "${dir}"\n` : ''}now-sdk install${alias ? ` --auth ${alias}` : ''}`;
  const result = h('div');
  const done = actionButton("I've installed it", 'Recording…', 'primary', async () => {
    result.replaceChildren();
    const name = (state.settings?.signer || '').trim();
    if (!name) { result.replaceChildren(msg('bad', 'Your name is missing', 'Add your name in Settings first: it is recorded with the install.')); return; }
    try {
      const entry = await api.recordInstall(run.slug, tree === 'dev' ? { name } : { name, tree });
      toast(`Install of ${entry.commit.slice(0, 8)} recorded.`);
      board.run = await api.readRun(run.slug);
      redrawBoard(board);
    } catch (e) {
      result.replaceChildren(msg('bad', e.code === 'DIRTY' ? `The ${TREE_WORDS[tree]} has uncommitted changes` : 'The install was not recorded', e.message));
    }
  }, { 'data-action': tree === 'dev' ? 'record-install' : `record-install-${tree}` });
  return h('div.card.install', { 'data-tree': tree },
    h('div.kicker', 'Your turn'),
    h('h2', heading),
    h('p', text),
    h('pre.cmd', cmd),
    alias ? null : h('p.muted.small', 'Add your now-sdk login in Settings to have it in the command.'),
    h('div.btn-row', done,
      h('button.btn', { type: 'button', onclick: () => api.copyText(cmd).then(() => toast('Command copied.'), (e) => toast(e.message, 'bad')) }, 'Copy the command'),
      dir ? h('button.btn', { type: 'button', onclick: () => api.showFolder(dir).catch((e) => toast(e.message, 'bad')) }, `Open the ${TREE_WORDS[tree]}`) : null,
      dir ? h('button.btn', { type: 'button', 'data-action': `terminal-${tree}`, onclick: () => terminalAt(board.run, dir) }, 'Open a terminal there') : null),
    result,
  );
}
const TREE_WORDS = { dev: "developer's folder", pr: 'pull request folder', acceptance: "tester's folder" };

/** ROUNDS_SPENT: a person may give the role one more fix round for this story, recorded with their name. */
function allowRoundBox(board, lane) {
  const role = harnessRole(lane.role);
  const name = (state.settings?.signer || '').trim();
  const out = h('div');
  const allow = actionButton('Allow one more round', 'Allowing…', 'small', async () => {
    out.replaceChildren();
    if (!name) { out.replaceChildren(msg('bad', 'Your name is missing', 'Add your name in Settings first: it is recorded with the extra round.')); return; }
    try {
      await api.allowRound(board.slug, { role, name });
      toast(`${ROLE_INFO[lane.role].name}: one more round allowed.`);
      board.run = await api.readRun(board.slug);
      redrawBoard(board);
    } catch (e) { out.replaceChildren(msg('bad', null, e.message)); }
  }, { 'data-action': 'allow-round' });
  return h('div.allow-round', h('p.small', `An extra round is recorded in the run with your name${name ? ` (${name})` : ''}. Past the limit, a person usually takes the fix over.`),
    h('div.btn-row', allow), out);
}

/** The pull request and the proof check: steps on this computer once the branches are merged. */
// ---- auto-advance ----------------------------------------------------------------------------------------------------

const AUTO_KIND = { running: 'note', waiting: 'note', on: 'good', off: 'note', stopped: 'warn', done: 'good' };

/**
 * The auto-advance card. Off: what it does, and a button that shows what it would act as and on before it is turned
 * on (that confirmation is the consent). On: who turned it on, what it last did or why it stopped, and a way to turn it
 * off. The steps it takes are in renderer/steps.js (nextAuto) and src/auto.mjs.
 */
export function drawAuto(board) {
  const f = state.info?.features || {};
  if (!f.autoAdvance) { board.autoSlot.replaceChildren(); return; }
  const a = board.run.autoAdvance;
  const st = board.auto;
  if (a?.on) {
    const off = actionButton('Turn off', 'Turning off…', '', async () => {
      try { await api.setAutoAdvance(board.slug, { on: false }); } catch (e) { toast(e.message, 'bad'); }
    }, { 'data-action': 'auto-off' });
    board.autoSlot.replaceChildren(h('div.card.auto-card.on', { 'data-auto': st?.kind || 'on' },
      h('div.auto-head', h('h3', 'Auto-advance is on'), h('span.chip.auto', 'Automatic'), off),
      h('p.small', `Turned on by ${a.by} ${when(a.at)}. `,
        a.alias && a.host ? `Installs with ${a.alias} on ${a.host}` : 'The install target wasn\'t known: it stops before its first install to show it to you',
        '; ', a.remote ? `pushes to ${a.remote}` : 'the remote wasn\'t known: it stops before pushing to show it to you',
        a.verifier ? '; runs the verifier after the reviewer.' : '.'),
      st ? msg(AUTO_KIND[st.kind] || 'note', st.kind === 'stopped' ? 'Stopped: it needs you' : st.kind === 'done' ? 'Done' : null, st.text) : h('p.muted.small', 'It takes the next step when a lane finishes.'),
      h('p.muted.small', 'It stops for the crawl brief check, the sign-off, an extra fix round, posting the review, any refusal or error, and a failed proof check. Turning it off lets a running lane finish.')));
    return;
  }
  const open = actionButton('Turn on auto-advance…', 'Checking…', '', async () => {
    try { confirmAuto(board, await api.autoTargets(board.slug)); } catch (e) { toast(e.message, 'bad'); }
  }, { 'data-action': 'auto-on' });
  board.autoSlot.replaceChildren(h('div.card.auto-card', { 'data-auto': 'off' },
    h('div.auto-head', h('h3', 'Auto-advance'), open),
    h('p.small', 'After each lane finishes, kiwistack takes the next step itself: installs each new build and runs the developer\'s test round, merges, installs the merged build, runs tester 2 and the fix rounds, opens the pull request, then runs the reviewer and the proof check. It stops wherever you have to decide or look.'),
    a?.stopped ? msg('warn', 'Stopped: it needs you', `${a.stopped.text} It stopped ${when(a.offAt)} and stays off until you turn it on again.`)
      : st?.kind === 'off' ? h('p.muted.small', st.text) : null));
}

/** What turning auto-advance on would act as and on, for the person to confirm. */
function confirmAuto(board, t) {
  const line = (label, value, problem) => h('div.auto-target', h('span.muted.small', label), problem ? h('span.small.warn-text', problem) : h('span.mono.small', value));
  const verifier = t.verifier ? h('input', { type: 'checkbox', id: 'auto-verifier', checked: board.run.autoAdvance?.verifier ? true : null }) : null;
  const installOk = t.install && !t.install.error;
  const prOk = t.pr && !t.pr.error;
  const on = actionButton('Turn on', 'Turning on…', 'primary', async () => {
    try {
      await api.setAutoAdvance(board.slug, {
        on: true, verifier: Boolean(verifier?.checked),
        alias: installOk ? t.install.alias : null, host: installOk ? t.install.host : null, remote: prOk ? t.pr.remote : null,
      });
    } catch (e) { toast(e.message, 'bad'); }
  }, { 'data-action': 'auto-confirm', disabled: !t.signer });
  board.autoSlot.replaceChildren(h('div.card.auto-card.confirm', { 'data-auto': 'confirm' },
    h('h3', 'Turn on auto-advance for this story?'),
    line('Acts as', t.signer, t.signer ? null : 'Set your name in Settings first.'),
    line('Installs with', installOk ? `now-sdk alias ${t.install.alias}, on ${t.install.host} (checked: not production)` : '',
      installOk ? null : `Not known yet: ${t.install?.error?.message || 'the developer hasn\'t built anything.'} So it will stop before its first install and show you where it would install; turn it on again there to confirm.`),
    line('Pull request', prOk ? `pushes ${t.pr.branch} to ${t.pr.remote}, into ${t.pr.base}` : '',
      prOk ? null : `Not known yet: ${t.pr?.error?.message || 'no remote.'} So it will stop before pushing and show you where it would push; turn it on again there to confirm.`),
    verifier ? h('label.small.auto-target', verifier, ' Also run the verifier after the reviewer') : null,
    h('p.muted.small', 'Every automatic step is labelled in its lane and in run.json as turned on by you. If the install target or the remote changes from what is shown here, it stops.'),
    h('div.btn-row', on, h('button.btn', { type: 'button', onclick: () => drawAuto(board) }, 'Cancel'))));
}

api.onAuto?.((p) => {
  const board = state.board;
  if (p.kind === 'stopped') toast(`Auto-advance stopped: ${p.text}`, 'warn');
  if (!board || board.slug !== p.slug) return;
  board.auto = p;
  api.readRun(board.slug).then((run) => {
    if (state.board !== board) return;
    board.run = run;
    drawAuto(board);
  }).catch(() => drawAuto(board));
});

export function drawSteps(board) {
  const { run } = board;
  const f = state.info?.features || {};
  if (!f.steps || !run.merges?.length) { board.stepsSlot.replaceChildren(); return; }
  const next = afterBuild(run, { postReview: Boolean(f.postReview) }).step;
  board.stepsSlot.replaceChildren(h('div.step-cards', prCard(board, next), gateCard(board, next)));
}

const openRunFile = (board, file) => go({ name: 'run', slug: board.slug, tab: 'overview', file });

function prCard(board, next) {
  const { run } = board;
  const branch = run.branches?.pr || `story/${run.slug}-pr`;
  const dir = treeDir(run, 'pr');
  const stale = next === 'record-pr-again';
  const out = h('div');
  const url = h('input', { type: 'url', id: 'pr-url', placeholder: 'https://github.com/owner/repo/pull/12', spellcheck: 'false', autocomplete: 'off' });
  const base = h('input', { type: 'text', id: 'pr-base', value: run.pr?.base || 'main', spellcheck: 'false', autocomplete: 'off' });
  const record = actionButton(run.pr ? 'Record it again' : 'Record the pull request', 'Recording…', 'primary', async () => {
    out.replaceChildren();
    try {
      await api.recordPr(run.slug, { url: url.value.trim(), base: base.value.trim() || 'main' });
      toast('Pull request recorded. Its diff is saved for the reviewer (diff.patch).');
      board.run = await api.readRun(run.slug);
      redrawBoard(board);
    } catch (e) { out.replaceChildren(msg('bad', 'The pull request was not recorded', e.message)); }
  }, { 'data-action': 'record-pr' });
  const form = h('div.pr-form',
    h('div.field', h('label', { for: 'pr-url' }, 'Pull request link'), url),
    h('div.field.short', h('label', { for: 'pr-base' }, 'Into branch'), base),
    h('div.btn-row', record), out);
  const push = `git -C "${dir}" push -u origin ${branch}`;
  const parts = [h('div.kicker', 'Your turn'), h('h2', 'The pull request')];
  if (!run.pr || stale) {
    parts.push(
      h('p', stale
        ? 'The branch was merged again after the pull request was recorded. Push it, then record the pull request again, so the reviewer reads the current diff.'
        : 'Push the pull request branch, open a pull request from it, and paste its link here. kiwistack saves the pull request\'s diff (diff.patch) for the reviewer. If tester 2\'s qa.md lists failures, run the fix rounds and merge again first.'),
      h('pre.cmd', push),
      h('div.btn-row',
        h('button.btn.small', { type: 'button', onclick: () => api.copyText(push).then(() => toast('Command copied.'), (e) => toast(e.message, 'bad')) }, 'Copy the command'),
        dir ? h('button.btn.small', { type: 'button', 'data-action': 'terminal-pr', onclick: () => terminalAt(run, dir) }, 'Open a terminal there') : null),
      form);
  } else {
    const again = h('button.link.small', { type: 'button' }, 'Record a different pull request');
    const later = h('div', { hidden: true }, form);
    again.addEventListener('click', () => { later.hidden = !later.hidden; });
    parts.push(
      h('dl.kv',
        h('dt', 'Link'), h('dd.mono', { 'data-pr': run.pr.url }, run.pr.url),
        h('dt', 'Branch'), h('dd', h('span.mono', run.pr.branch), ' into ', h('span.mono', run.pr.base)),
        h('dt', run.pr.automatic ? 'Opened' : 'Recorded'), h('dd', `${when(run.pr.at)}, at commit `, h('span.mono', String(run.pr.commit || '').slice(0, 8)),
          run.pr.automatic ? `, by auto-advance (turned on by ${run.pr.automatic})` : '')),
      h('div.btn-row',
        h('button.btn.small', { type: 'button', onclick: () => api.copyText(run.pr.url).then(() => toast('Link copied.'), (e) => toast(e.message, 'bad')) }, 'Copy the link'),
        run.files?.['diff.patch'] ? h('button.btn.small', { type: 'button', onclick: () => openRunFile(board, 'diff.patch') }, 'Read diff.patch') : null,
        again),
      later);
    if (state.info?.features?.postReview) parts.push(postReviewBox(board));
  }
  return h('div.card.step-card', { id: 'pr-card' }, parts);
}

/** Posting the reviewer's verdicts on the pull request: a public comment, so it asks first and names the link. */
function postReviewBox(board) {
  const { run } = board;
  const url = run.pr.url;
  if (run.pr.reviewPosted) return h('p.small.posted', `The reviewer's verdicts were posted on the pull request ${when(run.pr.reviewPosted)}.`);
  if (!run.files?.['review.md']) return h('p.muted.small', 'When the reviewer has written review.md, you can post its verdicts on the pull request from here.');
  const slot = h('div');
  const ask = h('button.btn', { type: 'button', 'data-action': 'post-review' }, 'Post the review on the pull request…');
  ask.addEventListener('click', () => {
    ask.disabled = true;
    const cancel = h('button.btn', { type: 'button', onclick: () => { slot.replaceChildren(); ask.disabled = false; } }, 'Cancel');
    const post = actionButton('Post the comment', 'Posting…', 'primary', async () => {
      try {
        await api.postReview(run.slug, url);
        toast('The review is posted on the pull request.');
        board.run = await api.readRun(run.slug);
        redrawBoard(board);
      } catch (e) { slot.replaceChildren(msg('bad', 'The review was not posted', e.message)); ask.disabled = false; }
    }, { 'data-action': 'post-review-confirm' });
    slot.replaceChildren(h('div.msg.note.confirm', h('h3', 'Post a public comment?'),
      h('p', 'kiwistack posts the reviewer\'s verdicts (review, security and slop) as a comment on ', h('span.mono', url),
        ', with gh and your GitHub account. Anyone who can see the pull request sees it. The comment says it is the pipeline\'s review, not a person\'s approval.'),
      h('div.btn-row', post, cancel)));
    post.focus();
  });
  return h('div.post-review', h('h3', 'The reviewer\'s verdicts'), h('div.btn-row', ask), slot);
}

function gateCard(board, next) {
  const { run } = board;
  if (!run.pr) return null;
  const g = run.gate;
  const canRun = Boolean(run.files?.['review.md']);
  const out = h('div');
  const runIt = actionButton(g ? 'Run it again' : 'Run the proof check', 'Checking…', 'primary', async () => {
    out.replaceChildren();
    try {
      const r = await api.runGate(run.slug);
      toast(r.passed ? 'The proof check passed.' : `The proof check found ${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}.`, r.passed ? undefined : 'bad');
      board.run = await api.readRun(run.slug);
      redrawBoard(board);
    } catch (e) { out.replaceChildren(msg('bad', 'The proof check did not run', e.message)); }
  }, { disabled: !canRun, 'data-action': 'run-gate' });
  const commit = (c) => h('span.mono', String(c || '').slice(0, 8));
  const auto = g?.automatic ? ` Run by auto-advance, which ${g.automatic} turned on.` : '';
  const result = !g ? null : g.passed
    ? h('div.msg.good', { 'data-gate': 'pass' }, h('h3', 'Passed'), h('p', `On commit `, commit(g.commit), ` ${when(g.at)}.${auto}`))
    : h('div.msg.bad', { 'data-gate': 'fail' }, h('h3', `Failed: ${g.problems} problem${g.problems === 1 ? '' : 's'}`),
      h('p', 'On commit ', commit(g.commit), ` ${when(g.at)}.${auto} gate.txt lists what is missing. Run the fix rounds, merge again, and take the story through the steps after it.`));
  return h('div.card.step-card', { id: 'gate-card' },
    h('div.kicker', 'On this computer'),
    h('h2', 'The proof check'),
    h('p', 'Checks that every criterion has a test that passed on the reviewed pull request, and writes gate.txt. The story is done only when it passes.'),
    canRun ? null : h('p.muted.small', 'Runs once the reviewer has written review.md.'),
    result,
    g && next === 'gate' ? msg('note', 'Out of date', 'The reviewer has run again since this check. Run it again.') : null,
    h('div.btn-row', runIt, g && run.files?.['gate.txt'] ? h('button.btn', { type: 'button', onclick: () => openRunFile(board, 'gate.txt') }, 'Read gate.txt') : null),
    out);
}

/** A role's last recorded result (readRun's roles), in words. A role can exit 0 and still have its changes left
 *  uncommitted: the harness lists why in problems. */
export function pastText(r) {
  const on = r.agent ? ` on ${agentName(r.agent)}` : '';
  if (r.limited) return `Ran out of tokens${on} ${when(r.finished)}`;
  if (r.code !== 0 && on) return `Ended with code ${r.code}${on} ${when(r.finished)}${r.problems?.length ? `: ${r.problems.join(' ')}` : ''}`;
  if (on) return r.problems?.length ? `Finished${on} ${when(r.finished)}, changes not saved: ${r.problems.join(' ')}` : `Finished${on} ${when(r.finished)}${r.sourced === 0 ? ', nothing sourced' : ''}`;
  if (r.code !== 0) return `Ended with code ${r.code} ${when(r.finished)}${r.problems?.length ? `: ${r.problems.join(' ')}` : ''}`;
  if (r.problems?.length) return `Finished ${when(r.finished)}, changes not saved: ${r.problems.join(' ')}`;
  return `Finished ${when(r.finished)}${r.sourced === 0 ? ', nothing sourced' : ''}`;
}

/**
 * What each role's last run used, from the usage-<role>.json the harness leaves in the run folder: { agent, usage,
 * cost_usd, duration_ms, num_turns }. cost_usd is null when the agent's log has no price (Codex). Older harnesses
 * write none, and then the lanes show nothing.
 */
export async function loadUsage(board) {
  const names = Object.keys(board.run.files || {}).filter((f) => /^usage-.+\.json$/.test(f));
  const out = {};
  await Promise.all(names.map(async (f) => {
    try { out[f.slice('usage-'.length, -'.json'.length)] = JSON.parse(await api.readRunFile(board.slug, f)); } catch { /* unreadable: leave it out */ }
  }));
  board.usage = out;
  // The verifier's verdict, from verify.md on the merged branch.
  board.verify = null;
  if (board.run.files?.['verify.md']) {
    try { board.verify = readVerify(await api.readRunFile(board.slug, 'verify.md')); } catch { /* unreadable: no verdict */ }
  }
}

export const thousands = (n) => Number(n || 0).toLocaleString('en-GB');

/** A model's name from the harness's list (roleAgents().about[agent].models), else its id. */
export function modelLabel(ra, id) {
  for (const a of Object.values(ra?.about || {})) {
    const m = (a.models || []).find((x) => x.id === id);
    if (m) return m.label;
  }
  return id;
}

/** One line for a lane: who ran it, on which model, how long, the tokens, and the list price or "no price". */
export function usageText(u, label = (id) => id) {
  const t = u.usage || {};
  // Claude counts cache reads and writes apart from input_tokens; Codex's input_tokens already include its cache.
  const tokensIn = (t.input_tokens || 0) + (t.cache_read_input_tokens || 0) + (t.cache_creation_input_tokens || 0);
  const mins = u.duration_ms ? Math.max(1, Math.round(u.duration_ms / 60000)) : null;
  // Gemini (agy) counts its thinking and its cache reads apart: say so rather than fold them in.
  const bits = [
    mins ? `${mins} min` : null,
    u.num_turns ? `${u.num_turns} turns` : null,
    `${thousands(tokensIn)} tokens in, ${thousands(t.output_tokens)} out`,
    t.thinking_tokens ? `${thousands(t.thinking_tokens)} thinking` : null,
    t.cache_read_tokens ? `${thousands(t.cache_read_tokens)} read from cache` : null,
    typeof u.cost_usd === 'number' ? `$${u.cost_usd.toFixed(2)} at list price` : 'no price',
  ].filter(Boolean);
  const model = u.model_requested ? ` (${label(u.model_requested)})` : '';
  return `Last run${u.agent ? ` on ${agentName(u.agent)}${model}` : ''}: ${bits.join(', ')}`;
}

export function laneStatus(board, lane) {
  const s = lane.session;
  const setup = setupProblem(lane);
  if (setup && !(s && ['starting', 'running', 'stopping'].includes(s.status))) return [SETUP_PROBLEMS[setup.code].chip, 'warn'];
  if (s) return s.status === 'finished' && s.result?.sourced === 0 ? STATUS.unsourced : STATUS[s.status] || [s.status, 'plain'];
  if (lane.role === 'merge') {
    const m = board.run.merges?.at(-1);
    return m ? [m.built ? 'Merged and built' : 'Merged', 'good'] : ['Not started', 'plain'];
  }
  if (lane.role === 'install') {
    const i = (board.run.installs || []).at(-1);
    return i ? [(i.tree || 'dev') === 'pr' ? 'Merged build installed' : 'Build installed', 'good'] : ['Not started', 'plain'];
  }
  if (lane.role === 'pull-request') return board.run.pr ? ['Open', 'good'] : ['Not started', 'plain'];
  const past = pastOf(board.run, lane.role);
  if (past) return past.limited ? STATUS.limited : past.code !== 0 ? [`Ended with code ${past.code}`, 'bad'] : past.problems?.length ? STATUS.problems : past.sourced === 0 ? STATUS.unsourced : ['Finished', 'good'];
  return ['Not started', 'plain'];
}

/** The agent a lane's role runs on next: what the harness says now, else the role's usual one. */
export function laneAgent(board, lane) {
  const r = board.agents?.roles?.[harnessRole(lane.role)];
  if (r) return { current: r.current, default: r.default };
  const usual = USUAL_AGENT[harnessRole(lane.role)] || 'claude';
  return { current: usual, default: usual };
}

/** A sign-in or install the person has to do first: from a refusal, or from the run that stopped on it. */
export function setupProblem(lane) {
  const s = lane.session;
  return [lane.refusal, s?.status === 'failed' ? s.error : null].find((e) => e && SETUP_PROBLEMS[e.code]) || null;
}

/** What the verifier waits for: a recorded pull request, and tester-2's qa.md on the merged branch. */
export function verifierWaits(run) {
  const w = [];
  if (!run.pr) w.push('a recorded pull request');
  if (run.files?.['qa.md']?.where !== 'pr') w.push('tester-2\'s qa.md on the merged branch');
  return w;
}

export async function startLane(board, lane, opts) {
  lane.refusal = null;
  try {
    lane.session = await api.startRole(board.slug, lane.role, opts);
    state.running.set(`${board.slug}/${lane.role}`, lane.session.status);
    navItems();
  } catch (e) {
    lane.refusal = e;
  }
  drawLane(board, lane);
}

export function drawLane(board, lane) {
  const info = ROLE_INFO[lane.role];
  const s = lane.session;
  const live = s && ['starting', 'running', 'stopping'].includes(s.status);
  const [statusText, statusKind] = laneStatus(board, lane);
  const host = Boolean(info.host); // a step on this computer (the merge): no agent, no sandbox, can't be stopped
  const round = /:(test|fix)$/.test(lane.role); // a round follows its role's agent
  const past = host ? null : pastOf(board.run, lane.role);
  const lastMerge = board.run.merges?.at(-1) || null;
  const lastInstall = (board.run.installs || []).at(-1) || null;
  const hostDone = lane.role === 'merge' ? Boolean(lastMerge) : lane.role === 'install' ? Boolean(lastInstall) : lane.role === 'pull-request' ? Boolean(board.run.pr) : false;
  const finished = s ? s.status === 'finished' : host ? hostDone : past && past.code === 0 && !past.problems?.length && !past.limited;
  const cls = `lane${live ? ' running' : ''}${finished ? ' done' : ''}`;
  // A lane that changes state gives a small bounce (styles.css, data-flash); not on first draw.
  if (lane.drawn && lane.el.className !== cls && !state.info?.screenshot) {
    lane.el.setAttribute('data-flash', '');
    clearTimeout(lane.flashTimer);
    lane.flashTimer = setTimeout(() => lane.el.removeAttribute('data-flash'), 600);
  }
  lane.el.className = cls;
  lane.drawn = true;

  const agents = laneAgent(board, lane);
  const ranOn = s?.agent || s?.result?.agent || (s ? null : past?.agent) || agents.current;
  const all = board.agents?.agents || ['claude', 'codex'];
  const others = all.filter((a) => a !== ranOn);
  const canSwitch = Boolean(board.agents);
  // The test round writes the developer's usage file too, so only the developer's own lane shows it. A fix round has
  // its own: usage-<role>-fix<n>.json.
  const used = host || lane.role === 'developer:test' ? null
    : info.fix ? (past?.round ? board.usage?.[`${harnessRole(lane.role)}-fix${past.round}`] : null) : board.usage?.[lane.role];
  // The verifier starts once there is a pull request and tester-2's qa.md to check.
  const waits = lane.role === 'verifier' ? verifierWaits(board.run) : [];
  const startLabel = lane.role === 'merge' ? (lastMerge || s ? 'Merge again' : 'Merge and build')
    : lane.role === 'pull-request' ? (board.run.pr ? 'Push again' : 'Push and open the pull request')
      : s || past ? 'Start again' : 'Start';
  const busyLabel = lane.role === 'merge' ? 'Merging…' : lane.role === 'pull-request' ? 'Pushing…' : 'Starting…';
  // The install lane has a button for each worktree it installs: the merged build once there is a merge.
  const start = lane.role === 'install'
    ? [actionButton('Install the developer\'s build', 'Installing…', lastMerge ? '' : 'primary', () => startLane(board, lane, { tree: 'dev' }), { disabled: live, 'data-action': 'install-dev' }),
      lastMerge ? actionButton('Install the merged build', 'Installing…', 'primary', () => startLane(board, lane, { tree: 'pr' }), { disabled: live, 'data-action': 'install-pr' }) : null].filter(Boolean)
    : actionButton(startLabel, busyLabel, 'primary', () => startLane(board, lane), { disabled: live || waits.length > 0, 'data-action': 'start' });
  const startOn = (a, label) => actionButton(label || `Start again on ${agentName(a)}`, 'Starting…', 'primary', () => startLane(board, lane, { agent: a }), { 'data-action': `start-on-${a}` });

  // The picker: which agent this role runs on from now on (setRoleAgent). The test round follows the developer.
  let picker = null;
  if (canSwitch && !host && !round) {
    const select = h('select.agent-pick', { 'aria-label': `Agent for ${info.name}`, disabled: live ? true : null },
      all.map((a) => h('option', { value: a, selected: a === agents.current ? true : null }, agentOption(board.agents, a, agents.default))));
    const set = async (agent) => {
      try {
        board.agents = await api.setRoleAgent(harnessRole(lane.role), agent === agents.default ? null : agent);
        toast(`${info.name} runs on ${agentName(agent)} from now on.`);
      } catch (e) { toast(e.message, 'bad'); }
      // A sign-in problem belonged to the agent it was about.
      if (setupProblem(lane) && lane.refusal) lane.refusal = null;
      for (const l of Object.values(board.lanes)) drawLane(board, l);
    };
    select.addEventListener('change', () => set(select.value));
    picker = h('span.agent-picker', h('label.muted.small', { for: `lane-agent-${lane.role}` }, 'Agent'), select,
      board.agents?.about?.[agents.current]?.proven === false ? h('span.chip.warn', { title: 'Nobody has run this agent end to end here yet' }, 'Not run yet') : null,
      agents.current !== agents.default && !live
        ? h('button.link.small', { type: 'button', 'data-action': 'agent-default', onclick: () => set(agents.default) }, `Back to ${agentName(agents.default)}`) : null);
    select.id = `lane-agent-${lane.role}`;
  }
  // The model for this role in this story (setRunModel): the agent's models from the harness, or the role's default.
  // The developer's test and fix rounds use the developer's choice, so only the developer's lane has the picker.
  let modelPicker = null;
  if (state.info?.features?.models && canSwitch && !host && !round) {
    const role = harnessRole(lane.role);
    const offered = board.agents.about?.[agents.current]?.models || [];
    const chosen = board.run.models?.[role] || null;
    const roleModel = agents.current === agents.default ? board.agents.roles?.[role]?.model : null;
    const options = [h('option', { value: '', selected: chosen ? null : true }, `Role default (${roleModel ? modelLabel(board.agents, roleModel) : `${agentName(agents.current)}'s own`})`),
      ...offered.map((m) => h('option', { value: m.id, selected: m.id === chosen ? true : null }, `${m.label}${m.proven === false ? ', not run yet' : ''}`))];
    // A choice the current agent doesn't offer stays visible, so the refusal it causes has an explanation.
    if (chosen && !offered.some((m) => m.id === chosen)) options.push(h('option', { value: chosen, selected: true }, `${modelLabel(board.agents, chosen)} (not on ${agentName(agents.current)})`));
    const sel = h('select.model-pick', { id: `lane-model-${lane.role}`, 'aria-label': `Model for ${info.name} in this story`, disabled: live || (!offered.length && !chosen) ? true : null }, options);
    sel.addEventListener('change', async () => {
      try {
        board.run.models = await api.setRunModel(board.slug, role, sel.value || null);
        toast(sel.value ? `${info.name} runs on ${modelLabel(board.agents, sel.value)} in this story.` : `${info.name} is back on its default model.`);
      } catch (e) { toast(e.message, 'bad'); }
      if (lane.refusal?.code === 'MODEL_NOT_FOR_AGENT') lane.refusal = null;
      for (const l of Object.values(board.lanes)) drawLane(board, l);
    });
    modelPicker = h('span.agent-picker.model-picker', h('label.muted.small', { for: `lane-model-${lane.role}` }, 'Model'), sel,
      !offered.length ? h('span.muted.small', `${agentName(agents.current)} runs on its own model here`) : null);
  }
  const stop = live && !host ? actionButton('Stop', 'Stopping…', 'danger', async () => {
    try { await api.stopRole(board.slug, lane.role); } catch (e) { lane.refusal = e; drawLane(board, lane); }
  }, { disabled: s.status === 'stopping', 'data-action': 'stop' }) : null;

  const parts = [];
  const setup = live ? null : setupProblem(lane);
  if (setup) parts.push(setupCard(board, lane, setup, s?.agent || agents.current));
  if (lane.refusal && !setup) {
    const r = REFUSALS[lane.refusal.code] || { title: 'Couldn\'t start' };
    parts.push(h('div.msg.note', { 'data-refusal': lane.refusal.code }, h('h3', r.title), h('p', r.text || lane.refusal.message),
      r.tab ? h('button.btn.small', { type: 'button', onclick: () => go({ name: 'run', slug: board.slug, tab: r.tab }) }, r.button) : null,
      lane.refusal.code === 'ROUNDS_SPENT' && state.info?.features?.fixRounds ? allowRoundBox(board, lane) : null));
  }
  if (s?.error && s.status === 'failed' && !setup) {
    // An error the harness names (the instance check's PRODUCTION or INSTANCE_UNREACHABLE) gets its own title and advice.
    const known = REFUSALS[s.error.code];
    // A step on this computer says exactly what it refused and why: its own words, not the instance check's advice.
    parts.push(msg('bad', known?.title || 'The role stopped with an error', (!info.host && known?.text) || s.error.message));
  }
  // The agent wasn't signed in (it answered 401): say so plainly.
  if (s?.authError && !live) {
    parts.push(msg('bad', `${agentName(ranOn)} isn't signed in in this sandbox`,
      `${agentName(ranOn)} answered 401 Unauthorized, so the role couldn't do its work. Sign ${agentName(ranOn)} in for this role's sandbox, then start it again${canSwitch && others.length ? `, or run it on ${agentName(others[0])} this time` : ''}.`,
      canSwitch && others.length ? h('div.btn-row', startOn(others[0])) : null));
  }
  // Out of tokens: the partial work stays in the worktree for the other agent.
  const limited = s ? s.result?.limited : past?.limited;
  if (limited && !live) {
    parts.push(msg('warn', `${agentName(ranOn)} ran out of tokens`,
      `Its partial work stays in the worktree. ${canSwitch && others.length ? `Start the role again on ${agentName(others[0])} to carry on.` : 'Start it again when the tokens are back.'}`,
      canSwitch && others.length ? h('div.btn-row', others.map((a) => startOn(a))) : null));
  }
  // A checker on the developer's agent can't be independent of the build.
  if (CHECKERS.includes(lane.role) && canSwitch) {
    const dev = board.agents.roles?.developer?.current;
    if (dev && agents.current === dev) {
      parts.push(msg('warn', 'Not independent of the build', `${info.name} runs on ${agentName(dev)}, the same agent as the developer, so its findings are no longer independent of the build. Switch it back to ${agentName(agents.default)} for an independent check.`));
    }
  }
  // The crawler finished without citing a single page (sourced: 0): its requirements.md holds questions, not facts.
  const sourced = s ? s.result?.sourced : past?.sourced;
  if (sourced === 0 && !live) {
    parts.push(msg('warn', 'Finished, nothing sourced',
      'The crawler cited no page, so requirements.md has no requirements, only open questions. Requirements will work from the story and the instance alone. ' +
      'If the setup check says no "firecrawl" server is registered, register it and start the crawler again.',
      h('div.btn-row', h('button.btn.small', { type: 'button', onclick: () => go({ name: 'setup' }) }, 'Open the setup check'))));
  }
  const problems = s ? s.result?.problems : past?.problems;
  if (problems?.length) parts.push(msg('bad', 'Changes were not saved', `${problems.join(' ')} Nothing from this run was committed.`));
  if (lane.role === 'verifier' && board.verify && !live) parts.push(verdictBox(board));
  if (lane.role === 'install' && lastInstall && !live) {
    parts.push(h('p.small', { 'data-install': lastInstall.commit },
      `Last install ${when(lastInstall.at)}: the ${(lastInstall.tree || 'dev') === 'pr' ? 'merged' : 'developer\'s'} build, commit `, h('span.mono', lastInstall.commit.slice(0, 8)),
      `, recorded as ${lastInstall.by}${lastInstall.automatic ? ' by auto-advance' : ''}.`));
  }
  if (lane.role === 'pull-request' && board.run.pr && !live) {
    parts.push(h('p.small', { 'data-pr': board.run.pr.url }, `${board.run.pr.automatic ? 'Opened by auto-advance' : 'Recorded'} ${when(board.run.pr.at)}: `,
      h('span.mono', board.run.pr.url), ` (${board.run.pr.branch} into ${String(board.run.pr.base).replace(/^origin\//, '')}).`));
  }
  if (lane.role === 'merge' && lastMerge && !live) {
    parts.push(h('p.small', { 'data-merge': lastMerge.commit }, `Last merge ${when(lastMerge.at)}: commit `, h('span.mono', lastMerge.commit.slice(0, 8)),
      lastMerge.built ? ', built with now-sdk' : ', nothing to build', lastMerge.automatic ? `; started by auto-advance, which ${lastMerge.automatic} turned on.` : '.'));
  }
  if (info.fix) {
    const r = fixRoundsOf(board.run, harnessRole(lane.role));
    parts.push(h('p.muted.small', { 'data-rounds': `${r.used}/${r.limit}` }, `Fix rounds used: ${r.used} of ${r.limit}.`));
  }

  // Without a session in this app, the lane can show the output saved from its last run.
  const earlier = !s ? lane.earlier : null;
  const lines = s?.lines || earlier?.lines || [];
  if (live) {
    const last = lines.at(-1)?.at || null;
    const startedAt = Date.parse(s.started) || Date.now();
    const hidden = hiddenEvents(lines);
    parts.push(h('p.small.activity', { 'data-started': String(startedAt), 'data-last': last ? String(last) : '', 'data-hidden': String(hidden) }, activityText(startedAt, last, hidden)));
  }
  if (earlier) {
    parts.push(h('p.muted.small.earlier-run', `Saved output from the run that started ${when(earlier.start?.started)}${earlier.end?.ended ? ` and ended ${when(earlier.end.ended)}` : ', which kiwistack was closed during'}.${earlier.count > lines.length ? ` The last ${lines.length.toLocaleString('en-GB')} of ${earlier.count.toLocaleString('en-GB')} lines are shown.` : ''}${earlier.cut ? ' The file stopped growing at its size limit.' : ''}`));
  }
  if (lines.length) {
    if (lane.raw) {
      const pre = h('pre.raw', lines.map((l) => `${l.raw}\n`).join(''));
      parts.push(pre);
      requestAnimationFrame(() => { pre.scrollTop = pre.scrollHeight; });
    } else {
      const log = h('ul.log', { 'aria-live': 'polite' });
      for (const l of lines) for (const e of l.entries) log.append(logItem(e));
      trimFeed(log);
      if (!log.children.length) log.append(h('li.text', 'Waiting for the first output…'));
      parts.push(log);
      requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
    }
  } else if (!lane.refusal && !setup) {
    parts.push(h('p.quiet.idle', live ? 'Waiting for the first output…' : waits.length ? `Starts once there is ${waits.join(' and ')}.`
      : lane.role === 'install' ? (lastInstall ? 'Install again after a new build or a merge.' : 'Installs once the developer has built something new. It runs now-sdk install on this computer, with the alias in Settings.')
      : lane.role === 'pull-request' ? (board.run.pr ? 'Push again after a new merge.' : 'Opens the pull request once tester 2 has passed the merged build.')
      : host ? (lastMerge ? 'Merge again after a fix round or a new build.' : 'Merges once the developer and tester 1 have finished. It runs on this computer, not in a sandbox.')
      : past && !board.saved?.[lane.role] ? `Last run${past.agent ? ` on ${agentName(past.agent)}` : ''} ended ${when(past.finished)}. Its output was in an earlier session of the app.`
      : board.saved?.[lane.role] ? `Its last run started ${when(board.saved[lane.role].start?.started)}.` : 'Nothing yet. Press Start when the step before it is done.'));
    if (!live && board.saved?.[lane.role]) {
      parts.push(h('div.btn-row', actionButton('Show its output', 'Loading…', 'small', async () => {
        try {
          lane.earlier = await api.savedLog(board.slug, lane.role);
          drawLane(board, lane);
        } catch (e) { lane.el.querySelector('.lane-body')?.append(msg('bad', null, e.message)); }
      }, { 'data-action': 'saved-log' })));
    }
  }

  lane.el.replaceChildren(
    h('div.lane-head',
      h('div.lane-title', h('span.avatar', { 'aria-hidden': 'true' }, info.mark), h('div', h('h3', info.name), h('span.lane-id', lane.role)), h(`span.chip.${statusKind}`, statusText),
        (s ? s.automatic : past?.automatic) ? h('span.chip.auto', { title: `Started by auto-advance, which ${s ? s.automatic : past.automatic} turned on` }, 'Automatic') : null),
      h('p.lane-purpose', info.purpose),
      host ? h('div.agent-row', h('span.agent.host', 'Runs on this computer')) : h('div.agent-row',
        h('span.agent', { 'data-agent': live ? ranOn : agents.current }, h('span.agent-logo', { 'aria-hidden': 'true' }),
          live ? `Running on ${agentName(ranOn)}` : `Runs ${agentName(agents.current)}`),
        picker, modelPicker),
      used && !live ? h('p.usage', { 'data-usage': lane.role }, usageText(used, (id) => modelLabel(board.agents, id))) : null,
      h('div.btn-row', start, stop)),
    h('div.lane-body', parts, lines.length ? h('div.lane-foot',
      h('span.quiet', `${lines.length} lines of output`),
      h('button.link.small', { type: 'button', onclick: () => { lane.raw = !lane.raw; drawLane(board, lane); } }, lane.raw ? 'Show the summary' : 'Show everything')) : null),
  );
}

/**
 * A sign-in or install to do in a terminal before the role can run: the harness's words, its exact command with a way
 * to run it in the story's terminal, and for an agent that isn't set up, the way back to the role's default agent.
 */
export function setupCard(board, lane, err, agent) {
  const p = SETUP_PROBLEMS[err.code];
  // The harness names the command (error.command); older ones only say it in the message.
  const cmd = err.command || commandIn(err.message);
  const agents = laneAgent(board, lane);
  const back = err.code === 'NOT_SET_UP' && agents.current !== agents.default && board.agents
    ? h('button.btn', { type: 'button', 'data-action': 'agent-default', onclick: async () => {
      try { board.agents = await api.setRoleAgent(harnessRole(lane.role), null); toast(`${ROLE_INFO[lane.role].name} runs on ${agentName(agents.default)} again.`); } catch (e) { toast(e.message, 'bad'); }
      lane.refusal = null; if (lane.session?.status === 'failed') lane.session.error = null;
      drawLane(board, lane);
    } }, `Back to ${agentName(agents.default)}`) : null;
  return h('div.msg.warn.setup', { 'data-setup': err.code },
    h('h3', p.title(agent)),
    h('p', err.message),
    cmd ? h('pre.cmd', cmd) : null,
    h('div.btn-row',
      cmd && state.info?.features?.pty ? h('button.btn.primary', { type: 'button', 'data-action': 'setup-run', onclick: () => runInTerminal(board.run, cmd) }, 'Run it in the terminal') : null,
      cmd ? h('button.btn', { type: 'button', onclick: () => api.copyText(cmd).then(() => toast('Command copied.'), (e) => toast(e.message, 'bad')) }, 'Copy the command') : null,
      back),
    h('p.muted.small', err.code === 'SETUP_FAILED' ? 'Show everything below has the install\'s output. Press Start again to try once more.' : 'When it is done, press Start again.'));
}

/** The verifier's verdict from verify.md, set apart from the proof check: it's advice, and the gate doesn't count it. */
export function verdictBox(board) {
  const v = board.verify;
  const words = verdictWords(v);
  const all = v.of != null && v.proved === v.of;
  return h(`div.verdict${all ? '.all' : ''}`, { 'data-verdict': v.proved != null ? `${v.proved}/${v.of}` : 'none' },
    h('div.kicker', 'Advice, not part of the proof check'),
    h('p.verdict-line', words.headline),
    h('p.small', words.counts),
    h('button.btn.small', { type: 'button', onclick: () => go({ name: 'run', slug: board.slug, tab: 'overview', file: 'verify.md' }) }, 'Read verify.md'));
}

// A long build writes thousands of lines. The app keeps the last MAX_LINES of them (as the main process does), and the
// summary feed shows the last MAX_FEED_ITEMS entries; "Show everything" has all the lines that are kept.
export const MAX_LINES = 3000;
export const MAX_FEED_ITEMS = 800;
export const EARLIER_NOTE = 'Earlier entries are hidden here. "Show everything" has the last 3,000 lines of output.';

/** Drops the oldest feed entries past the cap, and says so once at the top. */
export function trimFeed(log) {
  const note = log.querySelector(':scope > li.earlier');
  let over = log.children.length - (note ? 1 : 0) - MAX_FEED_ITEMS;
  if (over <= 0) return;
  let first = note ? note.nextElementSibling : log.firstElementChild;
  while (over-- > 0 && first) { const next = first.nextElementSibling; first.remove(); first = next; }
  if (!note) log.prepend(h('li.text.earlier', EARLIER_NOTE));
}

export function logItem(e) {
  const cls = e.kind === 'feed' ? (e.icon || 'tool') : e.kind;
  return h(`li.${cls}`, e.text);
}

api.onRole((p) => {
  const k = `${p.slug}/${p.role}`;
  if (p.type === 'state') {
    const was = state.running.get(k);
    state.running.set(k, p.session.status);
    navItems();
    const who = ROLE_INFO[p.role] || { name: p.role };
    if (was && was !== p.session.status) {
      if (p.session.status === 'finished') toast(`${who.name} finished.`);
      else if (p.session.status === 'failed' && SETUP_PROBLEMS[p.session.error?.code]) toast(`${who.name}: ${SETUP_PROBLEMS[p.session.error.code].chip.toLowerCase()}. Its lane has the command to run.`, 'warn');
      else if (p.session.status === 'failed' || p.session.status === 'problems') toast(`${who.name} ran into a problem. Open its lane to see why.`, 'bad');
      else if (p.session.status === 'stopped') toast(`${who.name} stopped.`, 'note');
      else if (p.session.status === 'limited') toast(`${who.name} ran out of tokens. Open its lane to start it on the other agent.`, 'warn');
    }
  }
  const board = state.board;
  if (!board || board.slug !== p.slug) return;
  const lane = board.lanes[p.role];
  if (!lane) return;
  // A lane started by auto-advance, not from this board: follow it from its first event.
  if (!lane.session) lane.session = { slug: p.slug, role: p.role, status: 'running', started: new Date().toISOString(), lines: [], ...(p.type === 'state' ? p.session : {}) };
  if (p.type === 'line') {
    lane.session.lines.push(p.line);
    if (lane.session.lines.length > MAX_LINES) lane.session.lines.splice(0, lane.session.lines.length - MAX_LINES);
    const act = lane.el.querySelector('.activity');
    if (act) {
      act.dataset.last = String(p.line.at);
      if (!p.line.entries.length && String(p.line.raw).trimStart().startsWith('{')) act.dataset.hidden = String((Number(act.dataset.hidden) || 0) + 1);
    }
    const log = lane.el.querySelector('ul.log');
    const raw = lane.el.querySelector('pre.raw');
    if (log && !lane.raw) {
      const waiting = log.querySelector('li.text:only-child');
      if (waiting && p.line.entries.length) waiting.remove();
      const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
      for (const e of p.line.entries) log.append(logItem(e));
      trimFeed(log);
      if (atBottom) log.scrollTop = log.scrollHeight;
      const count = lane.el.querySelector('.lane-foot .quiet');
      if (count) count.textContent = `${lane.session.lines.length} lines of output`;
    } else if (raw && lane.raw) {
      raw.append(`${p.line.raw}\n`);
      // Every so often, cut the full text back to the lines that are kept.
      if (raw.childNodes.length > MAX_LINES + 500) raw.textContent = lane.session.lines.map((l) => `${l.raw}\n`).join('');
      raw.scrollTop = raw.scrollHeight;
    } else {
      drawLane(board, lane);
    }
  } else if (p.type === 'state') {
    Object.assign(lane.session, { ...p.session, lines: lane.session.lines });
    if (['finished', 'problems', 'failed', 'stopped', 'limited'].includes(p.session.status)) {
      // The run's stage and files have changed: reload the run, then redraw the lanes.
      api.readRun(board.slug).then((run) => {
        if (state.board !== board) return;
        board.run = run;
        return loadUsage(board).then(() => { if (state.board === board) redrawBoard(board); });
      }).catch(() => drawLane(board, lane));
    } else {
      drawLane(board, lane);
    }
  }
});
