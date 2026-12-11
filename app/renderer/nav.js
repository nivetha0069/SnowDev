// ---- state and navigation ------------------------------------------------------------------------------------------
import { $foot, $main, $nav, api } from './api.js';
import { h, msg } from './dom.js';
import { state } from './state.js';
import { viewScope } from './views/new-scope.js';
import { viewNew } from './views/new-story.js';
import { viewRun, viewStories } from './views/run.js';
import { viewSettings } from './views/settings.js';
import { viewSetup } from './views/setup.js';


export function go(route) {
  state.route = route;
  return render();
}

export function navItems() {
  const live = [...state.running.values()].filter((s) => ['starting', 'running', 'stopping'].includes(s)).length;
  const item = (num, label, route, active, badge, badgeClass) => h('li', h('button', { type: 'button', 'aria-current': active ? 'page' : null, onclick: () => go(route) },
    h('span.nav-num', { 'aria-hidden': 'true' }, num), h('span.nav-label', label), badge !== undefined && badge !== null ? h(`span.count${badgeClass ? `.${badgeClass}` : ''}`, badge) : null));
  const r = state.route.name;
  $nav.replaceChildren(
    item('01', 'Setup check', { name: 'setup' }, r === 'setup'),
    item('02', 'New story', { name: 'new' }, r === 'new'),
    item('03', 'New scope', { name: 'scope' }, r === 'scope'),
    item('04', 'Stories', { name: 'stories' }, r === 'stories' || r === 'run', live ? `${live} running` : state.runCount, live ? 'live' : null),
    h('li.nav-sep', { 'aria-hidden': 'true' }),
    item('', 'Settings', { name: 'settings' }, r === 'settings'),
  );
  $foot.replaceChildren(state.info?.demo
    ? h('span.demo-badge', h('strong', 'Demo mode'), 'Made-up stories in a temporary folder. Nothing reaches ServiceNow or Docker.')
    : h('span', 'Using this computer\'s settings.'));
}

export async function render() {
  const id = ++state.renderId;
  state.board = null;
  navItems();
  const page = h('div.page');
  $main.replaceChildren(page);
  $main.scrollTop = 0;
  const views = { setup: viewSetup, settings: viewSettings, new: viewNew, scope: viewScope, stories: viewStories, run: viewRun };
  try {
    await (views[state.route.name] || viewSetup)(page, state.route);
  } catch (e) {
    if (id === state.renderId) page.replaceChildren(msg('bad', 'Something went wrong', e.message));
  }
  if (id === state.renderId) {
    navItems();
    moveFocus(state.route);
  }
}

/**
 * Where focus goes after a screen is drawn: to its heading when you moved to another screen, to the selected tab when
 * you changed tab, and nowhere on a redraw of the same screen (it would pull focus out of a field you're typing in).
 */
function moveFocus(route) {
  const was = state.shownRoute;
  state.shownRoute = { name: route.name, slug: route.slug, tab: route.tab || null };
  if (state.info?.screenshot) return;
  if (!was || was.name !== route.name || was.slug !== route.slug) {
    const h1 = $main.querySelector('h1');
    if (h1) { h1.setAttribute('tabindex', '-1'); h1.focus({ preventScroll: true }); }
  } else if ((was.tab || null) !== (route.tab || null)) {
    $main.querySelector('.tabs [role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
  }
}

export async function refreshRunCount() {
  try { state.runCount = (await api.listRuns()).length; } catch { state.runCount = null; }
}
