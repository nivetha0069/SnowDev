// ---- 1. setup check ----------------------------------------------------------------------------------------------
import { api } from '../api.js';
import { actionButton, h, msg, title, toast } from '../dom.js';
import { go } from '../nav.js';
import { state } from '../state.js';

export async function viewSetup(page) {
  page.append(
    title('Before you start', 'Setup', 'check'),
    h('p.lead', 'Let\'s make sure this computer is ready to turn stories into ServiceNow apps. Each line is one thing kiwistack needs; a "note" is nice to have, not required.'),
  );
  const summary = h('div.card.summary', h('p.muted', 'Checking this computer…'));
  const list = h('div.card.flush');
  page.append(summary, list, h('p.muted.small', 'Folders and your name are in ', h('button.link', { type: 'button', onclick: () => go({ name: 'settings' }) }, 'Settings'), '.'));

  let before = null;
  const run = async () => {
    summary.replaceChildren(h('p.muted', 'Checking this computer…'));
    let checks;
    try {
      checks = await api.checkSetup();
    } catch (e) {
      summary.replaceChildren(msg('bad', 'The check could not run', e.message));
      return;
    }
    const blocking = checks.filter((c) => !c.ok && !c.optional);
    const required = checks.filter((c) => !c.optional);
    const okCount = required.length - blocking.length;
    const ring = h(`div.ring${blocking.length ? '' : '.all'}`, { 'aria-hidden': 'true' }, h('span', `${okCount}/${required.length}`));
    ring.style.setProperty('--p', String(Math.round((okCount / Math.max(1, required.length)) * 100)));
    summary.replaceChildren(
      ring,
      h('div.grow',
        h('h2', blocking.length ? `Almost there: ${blocking.length} ${blocking.length === 1 ? 'thing' : 'things'} to sort out` : 'Ready to go'),
        h('p.muted.small', blocking.length ? 'Fix the red lines, then check again. Some have a button that does it for you.' : 'Everything kiwistack needs is in place. Time to start a story.')),
      h('div.btn-row', blocking.length ? null : h('button.btn.primary', { type: 'button', onclick: () => go({ name: 'new' }) }, 'Start a story'),
        actionButton('Check again', 'Checking…', '', run)),
    );
    if (before && !blocking.length) toast('Everything is ready.');
    before = blocking.length;
    // What needs attention first, then the notes, then what is fine.
    const rank = (c) => (c.ok ? 2 : c.optional ? 1 : 0);
    const sorted = checks.map((c, i) => [c, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([c]) => c);
    list.replaceChildren(h('ul.checks', sorted.map((c) => checkRow(c, run))));
  };
  await run();
}

export function checkRow(c, recheck) {
  const kind = c.ok ? 'good' : c.optional ? 'note' : 'bad';
  const result = c.fix && state.setupResults[c.fix.id];
  return h('li.check', { 'data-check': c.id },
    h(`span.mark.${kind}`, { 'aria-hidden': 'true' }, c.ok ? '✓' : c.optional ? 'i' : '!'),
    h('div', h('div.check-label', c.label), h('div.check-detail', c.detail)),
    h('div.check-side',
      h(`span.chip.${kind}`, c.ok ? 'OK' : c.optional ? 'Note' : 'Needs attention'),
      c.fix ? actionButton(c.fix.label, 'Working…', 'primary.small', async () => {
        try {
          state.setupResults[c.fix.id] = await api.applyFix(c.fix.id);
        } catch (e) {
          state.setupResults[c.fix.id] = { ok: false, detail: e.message };
        }
        await recheck();
      }, { 'data-fix': c.fix.id }) : null),
    result ? h(`div.check-result.${result.ok ? 'muted' : ''}`, result.ok ? `Done: ${result.detail}` : h('span', h('strong', 'The fix did not work: '), result.detail)) : null,
  );
}
