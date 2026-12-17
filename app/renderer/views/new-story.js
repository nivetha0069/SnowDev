// ---- 2. new story ------------------------------------------------------------------------------------------------
import { api } from '../api.js';
import { actionButton, h, msg, title, toast } from '../dom.js';
import { go, refreshRunCount } from '../nav.js';

export async function viewNew(page) {
  page.append(title('Step one', 'New', 'story'), h('p.lead', 'Paste the user story as you received it. kiwistack keeps it word for word, gives it its own branch in the app repository, and walks you through the rest.'),
    h('p.muted', 'Starting from a whole scope document instead (a BRD, runbook or statement of work)? ',
      h('button.link', { type: 'button', onclick: () => go({ name: 'scope' }) }, 'Give kiwistack a scope.md'), '.'));
  const titleInput = h('input', { type: 'text', id: 'story-title', placeholder: 'Taken from the first line if you leave it empty' });
  const story = h('textarea', { id: 'story-text', rows: 9, placeholder: 'As a … I want … so that …\n\nAdd any links the story mentions: the crawler reads them.' });
  const crawl = h('input', { type: 'checkbox', checked: true, id: 'story-crawl' });
  const fileNote = h('span.muted.small');
  const status = h('div');
  const open = h('button.btn', { type: 'button', onclick: async () => {
    try {
      const f = await api.openStoryFile();
      if (f) { story.value = f.text; fileNote.textContent = `Loaded ${f.name}.`; }
    } catch (e) { status.replaceChildren(msg('bad', 'The file could not be opened', e.message)); }
  } }, 'Open a file…');

  const start = actionButton('Start the story', 'Starting…', 'primary', async () => {
    status.replaceChildren();
    if (!story.value.trim()) { status.replaceChildren(msg('bad', null, 'Paste the story first.')); story.focus(); return; }
    try {
      const run = await api.createRun({ story: story.value, title: titleInput.value.trim() || undefined, crawl: crawl.checked });
      await refreshRunCount();
      toast(`"${run.title}" is under way.`);
      await go({ name: 'run', slug: run.slug, tab: run.crawl ? 'brief' : 'overview', fresh: true });
    } catch (e) {
      const toSettings = e.code === 'NO_APP_REPO' ? h('button.btn', { type: 'button', onclick: () => go({ name: 'settings' }) }, 'Open Settings') : null;
      status.replaceChildren(msg('bad', 'The story could not start', e.message, toSettings));
    }
  }, { id: 'story-start' });

  story.addEventListener('input', () => { if (!story.value.trim()) fileNote.textContent = ''; });
  page.append(h('div.card',
    h('label.field', { for: 'story-title' }, h('span.field-label', 'Short title'), h('span.field-help', 'Optional. It names the run\'s branch and folder.'), titleInput),
    h('label.field', { for: 'story-text' }, h('span.field-label', 'The story'), h('span.field-help', 'Or open a TASK.md or text file.'), story),
    h('div.btn-row', open, fileNote),
    h('div', h('br')),
    h('label.toggle', { for: 'story-crawl' }, crawl, h('span',
      h('strong', 'Search the web first'),
      h('span.field-help', 'A crawler reads the pages the story links to and the rules behind them, and lists requirements with their sources. You check a short brief before it starts. Turn this off for small fixes.'))),
    h('div', h('br')),
    h('div.btn-row', start),
    status,
  ));
}
