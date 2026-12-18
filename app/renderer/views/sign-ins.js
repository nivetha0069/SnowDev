// ---- sign-ins (Settings) -------------------------------------------------------------------------------------------
import { api } from '../api.js';
import { h, msg, toast } from '../dom.js';
import { state } from '../state.js';
import { runInTerminal, termPanel } from '../terminal.js';
import { ROLE_INFO, agentName } from '../words.js';

/** The terminal on the Settings page, for sign-ins: a shell of its own in your home folder, kept like a story's. */
export const SIGN_IN_TERM = {
  slug: '~sign-ins', get dir() { return state.info?.home || '.'; },
  intro: 'A shell of your own in your home folder: the sign-ins above run here. Sandbox dashboard opens sbx tui, with every sandbox (Ctrl+C, then Yes, leaves it).',
};

/** What a sandbox's sign-in looks like in a row: a chip's words and tone. */
export function signInState(sb) {
  if (!sb.exists) return ['Not created yet', 'note'];
  if (sb.setUp === false) return [sb.agent === 'muse' ? 'Not installed' : 'Not set up', 'warn'];
  if (sb.signedIn === true) return ['Signed in', 'good'];
  if (sb.signedIn === false) return ['Needs sign-in', 'warn'];
  if (sb.agent === 'muse' && sb.setUp) return ['Installed; sign-in not checkable', 'note'];
  return [sb.status === 'stopped' ? 'Stopped, not checked' : 'Not checked', 'note'];
}

/**
 * Settings' sign-ins: what every sandbox shares (Docker, and Claude through sbx's account-wide secret), then each
 * story's Codex, Gemini and Muse sandboxes, which sign in one by one. Every button types its command into the terminal
 * below; you finish the sign-in there, so kiwistack never sees a password, code or key.
 */
export function signInsCard() {
  const pty = Boolean(state.info?.features?.pty);
  const run = (cmd) => (pty ? runInTerminal(SIGN_IN_TERM, cmd) : api.copyText(cmd).then(() => toast('Command copied: run it in a terminal.'), (e) => toast(e.message, 'bad')));
  const docker = h('div.signin-line', h('span.signin-name', 'Docker Sandboxes'), h('span.chip.note', 'Checking…'));
  const claude = h('div.signin-line', h('span.signin-name', 'Claude'), h('span.chip.good', 'Account-wide'),
    h('span.muted.small', 'One sign-in through sbx covers every Claude sandbox. Nothing to do per sandbox.'));
  const stories = h('div.signin-stories', h('p.muted.small', 'Reading your stories…'));
  const card = h('div.card.signins', h('h2', 'Sign-ins'),
    h('p.muted.small', 'Codex and Gemini sign in once in each sandbox, and Muse is installed by hand in each. A sandbox is made the first time its role starts. "Check" asks each sandbox of a story, which starts any that are stopped. Each Sign in button types the command into the terminal below; you finish the sign-in there, so kiwistack never sees a password, code or key.'),
    h('div.signin-list', docker, claude), stories);

  api.checkSetup().then((checks) => {
    const c = (Array.isArray(checks) ? checks : []).find((x) => x.id === 'sbx-login');
    const signed = Boolean(c?.ok);
    docker.replaceChildren(h('span.signin-name', 'Docker Sandboxes'),
      h(`span.chip.${signed ? 'good' : 'warn'}`, signed ? 'Signed in' : 'Not signed in'),
      signed ? h('span.muted.small', 'sbx can list your sandboxes.') : h('button.btn.small', { type: 'button', 'data-action': 'sign-in-docker', onclick: () => run('sbx login') }, 'Sign in'));
  }, () => docker.replaceChildren(h('span.signin-name', 'Docker Sandboxes'), h('span.chip.note', 'Not checked'),
    h('button.btn.small', { type: 'button', 'data-action': 'sign-in-docker', onclick: () => run('sbx login') }, 'Sign in')));

  const storyBlock = (r) => {
    const body = h('div.signin-rows');
    const status = h('span.muted.small');
    const check = h('button.btn.small', { type: 'button', 'data-action': 'check-sign-ins' }, 'Check');
    const draw = (list, checked) => {
      // Claude's are covered above; a role on Claude with no other sandbox has nothing to show here.
      const others = list.filter((sb) => sb.agent !== 'claude');
      // Only sandboxes that exist can be signed in to; the rest are made when their roles first start.
      const rows = others.filter((sb) => sb.exists);
      check.hidden = !rows.length;
      if (!rows.length) {
        body.replaceChildren(h('p.muted.small', others.length
          ? `No ${[...new Set(others.map((sb) => agentName(sb.agent)))].join(' or ')} sandboxes yet: each is made when its role first starts, and shows here then.`
          : 'Every role here runs on Claude: nothing to sign in per sandbox.'));
        return;
      }
      body.replaceChildren(...rows.map((sb) => {
        const [words, tone] = signInState(sb);
        const needs = sb.command && (sb.signedIn === false || sb.setUp === false);
        return h('div.signin-line', { 'data-sandbox': sb.sandbox },
          h('span.signin-name', `${ROLE_INFO[sb.role]?.name || sb.role} on ${agentName(sb.agent)}`),
          h(`span.chip.${tone}`, words),
          h('span.mono.small.muted', sb.sandbox + (sb.current ? '' : ' (not its agent now)')),
          needs ? h('button.btn.small.primary', { type: 'button', 'data-action': 'sign-in-sandbox', onclick: () => run(sb.command) }, sb.setUp === false ? 'Set it up' : 'Sign in') : null);
      }));
      status.textContent = checked ? `Checked ${new Date().toLocaleTimeString()}.` : '';
    };
    check.addEventListener('click', async () => {
      check.disabled = true; status.textContent = 'Asking each sandbox…';
      try { draw(await api.sandboxesOf(r.slug, { check: true }), true); } catch (e) { status.textContent = ''; body.prepend(msg('bad', null, e.message)); }
      check.disabled = false; check.textContent = 'Check again';
    });
    api.sandboxesOf(r.slug).then((list) => draw(list, false), (e) => body.replaceChildren(msg('bad', null, e.message)));
    return h('div.signin-story', { 'data-slug': r.slug }, h('div.signin-head', h('h3', r.title || r.slug), check, status), body);
  };
  api.listRuns().then((runs) => {
    stories.replaceChildren(...(runs.length ? runs.map(storyBlock) : [h('p.muted.small', 'No stories yet: their sandboxes show here once you start one.')]));
  }, (e) => stories.replaceChildren(msg('bad', null, e.message)));

  const wrap = h('div', card);
  if (pty) wrap.append(termPanel(SIGN_IN_TERM));
  return wrap;
}
