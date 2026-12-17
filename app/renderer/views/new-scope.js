// ---- 3. new scope: a whole scope document (scope.md) instead of one story ------------------------------------------
import { api } from '../api.js';
import { actionButton, h, msg, title, toast } from '../dom.js';
import { go, refreshRunCount } from '../nav.js';
import { state } from '../state.js';
// Reached from the side bar, the Stories page, the New story page, or by dropping a .md or .txt file anywhere on the
// window (route.file then carries it in).

export const SCOPE_FILE = /\.(md|markdown|txt)$/i;

export async function viewScope(page, route) {
  page.append(title('Step one', 'New', 'scope'), h('p.lead', 'Give kiwistack a scope document (a BRD, runbook or statement of work) as scope.md, or a file of user stories ("## S1 …" headings, each "As a …, I want …, so that …"). The requirements role splits a document into stories, or keeps the stories as they are, lists what it can\'t build, and you sign each part off as usual.'));
  if (!state.info?.features?.scope) {
    page.append(msg('note', 'This copy of the SnowDev engine can\'t take a scope document yet',
      'Its harness starts runs from one story only. Update the engine folder (Settings) to a version that takes scope documents, then come back here.',
      h('button.btn', { type: 'button', onclick: () => go({ name: 'settings' }) }, 'Open Settings')));
    return;
  }
  let fileName = route.file?.name || null;
  const titleInput = h('input', { type: 'text', id: 'scope-title', placeholder: 'Taken from the document\'s first heading or file name if you leave it empty' });
  const text = h('textarea', { id: 'scope-text', rows: 12, placeholder: '# Contract management\n\nPaste the BRD, runbook or statement of work, or the user stories:\n\n## S1 Request a contract review\nAs a …, I want …, so that …' });
  // Web research is off by default: a scope document usually names the client, so its brief needs a careful check.
  const crawl = h('input', { type: 'checkbox', checked: false, id: 'scope-crawl' });
  const status = h('div');
  const loaded = h('span.drop-file');
  const load = (f) => {
    text.value = f.text;
    fileName = f.name;
    loaded.textContent = `${f.name} · ${f.text.split('\n').length} lines`;
    drop.classList.add('has-file');
  };
  const drop = h('button.dropzone', { type: 'button', id: 'scope-drop', onclick: async () => {
    try {
      const f = await api.openStoryFile();
      if (f) load(f);
    } catch (e) { status.replaceChildren(msg('bad', 'The file could not be opened', e.message)); }
  } },
  h('span.drop-big', 'Drop scope.md or stories.md here'),
  h('span.drop-small', 'or click to open a .md or .txt file: a scope document or a file of user stories. You can drop it anywhere in kiwistack, from any screen.'),
  loaded);
  if (route.file) load(route.file);
  text.addEventListener('input', () => { if (!text.value.trim()) { fileName = null; loaded.textContent = ''; drop.classList.remove('has-file'); } });

  const start = actionButton('Start the run', 'Starting…', 'primary', async () => {
    status.replaceChildren();
    if (!text.value.trim()) { status.replaceChildren(msg('bad', null, 'Drop, open or paste the scope document first.')); text.focus(); return; }
    try {
      const heading = /^#[ \t]+(.+)$/m.exec(text.value)?.[1]?.trim();
      const fromFile = fileName ? fileName.replace(/\.[^.]+$/, '') : null;
      const run = await api.createRun({ story: '', crawl: crawl.checked, title: titleInput.value.trim() || heading || fromFile || undefined, scope: { name: fileName || 'scope.md', text: text.value } });
      await refreshRunCount();
      // An older engine always keeps a scope run's web research off, whatever it is asked.
      if (crawl.checked && !run.crawl) toast(`"${run.title}" is under way, without web research: this copy of the SnowDev engine can't search the web for a scope run.`, 'warn');
      else toast(`"${run.title}" is under way.`);
      await go({ name: 'run', slug: run.slug, tab: run.crawl ? 'brief' : 'overview', fresh: true });
    } catch (e) {
      const toSettings = e.code === 'NO_APP_REPO' ? h('button.btn', { type: 'button', onclick: () => go({ name: 'settings' }) }, 'Open Settings') : null;
      status.replaceChildren(msg('bad', 'The run could not start', e.message, toSettings));
    }
  }, { id: 'scope-start' });

  page.append(h('div.card',
    drop,
    h('label.field', { for: 'scope-title' }, h('span.field-label', 'Short title'), h('span.field-help', 'Optional. It names the run\'s branch and folder.'), titleInput),
    h('label.field', { for: 'scope-text' }, h('span.field-label', 'The scope document or user stories'), h('span.field-help', 'Or paste it here. It is saved word for word as scope.md in the run.'), text),
    h('label.toggle', { for: 'scope-crawl' }, crawl, h('span',
      h('strong', 'Search the web first'),
      h('span.field-help', 'Off unless you tick it. A crawler searches for ServiceNow documentation that fits these stories and lists requirements with their sources. Its brief is written from your document, so you take out names, client details and record values before the crawler starts.'))),
    h('div', h('br')),
    h('div.btn-row', start),
    status,
  ));
}

// A .md or .txt file dropped anywhere on the window opens New scope with it loaded.
(() => {
  const veil = h('div.drop-veil', { 'aria-hidden': 'true' }, h('span', h('strong', 'Drop to start from this scope document'), h('span', 'A .md or .txt file: it becomes scope.md in a new run.')));
  document.body.append(veil);
  let depth = 0;
  const files = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const hide = () => { depth = 0; veil.classList.remove('on'); };
  addEventListener('dragenter', (e) => { if (!files(e)) return; e.preventDefault(); depth++; veil.classList.add('on'); });
  addEventListener('dragover', (e) => { if (!files(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  addEventListener('dragleave', (e) => { if (!files(e)) return; if (--depth <= 0) hide(); });
  addEventListener('drop', async (e) => {
    if (!files(e)) return;
    e.preventDefault();
    hide();
    const file = e.dataTransfer.files[0];
    if (!file) return;
    if (!SCOPE_FILE.test(file.name)) { toast(`${file.name} isn't a .md or .txt file, so it can't be a scope document.`, 'bad'); return; }
    if (file.size > 2 * 1024 * 1024) { toast(`${file.name} is over 2 MB; a scope document should be much shorter.`, 'bad'); return; }
    try {
      await go({ name: 'scope', file: { name: file.name, text: await file.text() } });
    } catch (err) { toast(`${file.name} could not be read: ${err.message}`, 'bad'); }
  });
})();
