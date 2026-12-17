// ---- 4. crawl brief ----------------------------------------------------------------------------------------------
import { api } from '../api.js';
import { actionButton, h, msg, toast } from '../dom.js';
import { go } from '../nav.js';
import { state } from '../state.js';

export async function tabBrief(body, ctx) {
  const { run } = ctx;
  if (!run.crawl) {
    body.append(h('div.card.empty', h('h2', 'No web research for this story'), h('p', 'It was started with "Search the web first" turned off, so there is no brief to check. The skip is recorded in decisions.md.')));
    return;
  }
  if (ctx.brief === null) {
    body.append(h('div.card.empty', h('h2', 'No crawl brief'), h('p', 'This story has no crawl-brief.md.')));
    return;
  }
  const settings = state.settings || await api.loadSettings();
  const checked = /^Checked by:[ \t]*(\S[^\n]*?),?[ \t]+(\d{4}-\d{2}-\d{2})[ \t]*$/m.exec(ctx.brief);
  const status = h('div', checked
    ? msg('good', `Checked by ${checked[1]} on ${checked[2]}`, 'The crawler can start. If you change the brief, check it again.')
    : msg('note', 'Not checked yet', 'The crawler won\'t start until a person has read this brief and confirmed there is nothing private in it.'));
  if (state.briefMessage?.slug === run.slug) { status.append(state.briefMessage.el); state.briefMessage = null; }
  // The instance check writes the release and products into this brief and clears a check, so it goes first.
  const noInstance = state.info?.features?.instanceCheck && !run.files?.['instance.md']
    ? msg('note', 'Run the instance check first', 'It adds the instance\'s release and the ServiceNow products this story needs to this brief. ' +
      (checked ? 'That changes the brief, so your check will be cleared and you check it again.' : 'Check the brief after it has run.'),
      h('div.btn-row', h('button.btn', { type: 'button', onclick: () => go({ name: 'run', slug: run.slug, tab: 'board' }) }, 'Open Roles')))
    : null;
  const fromScope = run.scope && !checked ? msg('note', 'This brief comes from your uploaded document',
    `It was written from ${run.scope.name || 'scope.md'}, so it may still name the client, people, places or record values. Take every name, client detail and record value out before you confirm.`) : null;

  const editor = h('textarea.code', { id: 'brief-text', rows: 24, spellcheck: 'false', value: ctx.brief });
  const dirty = h('span.muted.small');
  editor.addEventListener('input', () => { dirty.textContent = editor.value !== ctx.brief ? 'You have changed the brief. Your changes are saved when you confirm below.' : ''; });
  const name = h('input', { type: 'text', id: 'brief-name', value: settings.signer || '', placeholder: 'Your name' });
  const result = h('div', { id: 'brief-result' });
  const confirm = actionButton('Checked, nothing private', 'Saving…', 'primary', async () => {
    result.replaceChildren();
    if (!name.value.trim()) { result.replaceChildren(msg('bad', null, 'Type your name first: it is recorded as the person who checked the brief.')); name.focus(); return; }
    try {
      const r = await api.checkCrawlBrief(run.slug, { name: name.value.trim(), text: editor.value });
      if (!settings.signer) await api.saveSettings({ signer: name.value.trim() }).then((s) => { state.settings = s; }).catch(() => {});
      state.briefMessage = { slug: run.slug, el: h('div.btn-row', h('button.btn.primary', { type: 'button', onclick: () => go({ name: 'run', slug: run.slug, tab: 'board' }) }, 'Go to Roles and start the crawler')) };
      void r;
      toast('Brief checked. The crawler can start.');
      await go({ name: 'run', slug: run.slug, tab: 'brief' });
    } catch (e) {
      if (e.code === 'PRIVATE_DETAIL') {
        result.replaceChildren(msg('bad', 'This brief still has private details', e.message,
          h('p', 'Nothing was saved. Remove them from the text, then press the button again.')));
      } else {
        result.replaceChildren(msg('bad', 'Not saved', e.message));
      }
      result.scrollIntoView({ block: 'nearest' });
    }
  }, { id: 'brief-confirm' });

  body.append(...[status, noInstance, fromScope].filter(Boolean), h('div.grid-2',
    h('div.card',
      h('h2', 'The brief'),
      h('p.muted.small', 'This file is all the crawler sees. kiwistack has already taken out the instance address, the app scope, email addresses and record IDs it could recognise.'),
      editor, dirty),
    h('div',
      h('div.card',
        h('h2', 'Before you confirm'),
        h('ul.checklist',
          h('li', 'No company or client names'),
          h('li', 'No people\'s names or email addresses'),
          h('li', 'No instance address or app scope'),
          h('li', 'No record numbers or values copied from the instance'),
          h('li', 'Process, Module, Persona and Country filled in with general words'))),
      h('div.card',
        h('label.field', { for: 'brief-name' }, h('span.field-label', 'Checked by'), name),
        confirm, result))));
}
