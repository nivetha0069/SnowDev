// ---- start ---------------------------------------------------------------------------------------------------------
import { $main, api } from './api.js';
import { h, msg } from './dom.js';
import { go, navItems, refreshRunCount } from './nav.js';
import { state } from './state.js';
import './screenshots.js'; // screenshot mode: its handler for each step

export const started = (async () => {
  try {
    state.info = await api.info();
    state.settings = await api.loadSettings().catch(() => null);
    await refreshRunCount();
    if (!state.info.screenshot) await go({ name: state.runCount ? 'stories' : 'setup' });
    else navItems();
  } catch (e) {
    $main.replaceChildren(h('div.page', msg('bad', 'kiwistack could not start', e.message)));
  }
})();

// A Windows notification was clicked (main.mjs): open that story's Roles tab.
api.onOpenRun?.(({ slug, tab }) => { started.then(() => go({ name: 'run', slug, tab: tab || 'board' })); });
