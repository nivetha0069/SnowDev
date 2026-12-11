// Stott screens. Plain DOM, no build step. Everything the harness says (file contents, agent output, error
// messages) goes in with textContent, never as HTML: the crawler reads untrusted pages.
'use strict';

/**
 * window.snowdev, with each { ok, value } / { ok: false, code, message } result turned into a value or a thrown
 * Error that keeps its code (PRIVATE_DETAIL, NOT_SIGNED_OFF, ...). Event hooks pass through as they are.
 */
const api = Object.fromEntries(Object.entries(window.snowdev).map(([name, fn]) => [name,
  /^on|^screenshotReady$|^term(Write|Resize)$/.test(name) ? fn : async (...args) => {
    const r = await fn(...args);
    if (r && r.ok) return r.value;
    const e = new Error(r?.message || 'Something went wrong.');
    e.code = r?.code || 'ERROR';
    if (r?.command) e.command = r.command;
    throw e;
  }]));
const $main = document.getElementById('main');
const $nav = document.getElementById('nav');
const $foot = document.getElementById('side-foot');

// ---- small helpers -------------------------------------------------------------------------------------------------

/** h('div.card', { onclick }, child, 'text', ...): an element, with text children as text nodes only. */
function h(spec, attrs, ...children) {
  if (attrs === null || typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs)) {
    children.unshift(attrs);
    attrs = {};
  }
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className += ` ${v}`;
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled') el[k] = Boolean(v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 30_000) {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > ms) throw new Error('timed out waiting for the screen');
    await sleep(60);
  }
}

function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function size(bytes) {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function msg(kind, title, text, ...extra) {
  return h(`div.msg.${kind}`, { role: kind === 'bad' ? 'alert' : 'status' }, title ? h('h3', title) : null, text ? h('p', text) : null, ...extra);
}

/** A button that shows a busy label while its action runs. */
function actionButton(label, busyLabel, cls, action, attrs = {}) {
  const b = h(`button.btn${cls ? `.${cls}` : ''}`, { type: 'button', ...attrs }, label);
  b.addEventListener('click', async () => {
    if (b.disabled) return;
    b.disabled = true;
    b.textContent = busyLabel;
    try { await action(); } finally {
      if (b.isConnected) { b.disabled = Boolean(attrs.disabled); b.textContent = label; }
    }
  });
  return b;
}

/** A page heading: a small pill above it, and an optional second line in purple. */
const title = (kicker, text, accent) => h('header.title', kicker ? h('span.kicker', kicker) : null,
  h('h1', text, accent ? h('span.accent', accent) : null));

/** A short note in the corner that goes away on its own. Not in screenshots: it would cover the screen. */
function toast(text, kind = 'good') {
  if (state.info?.screenshot) return;
  let box = document.querySelector('.toasts');
  if (!box) { box = h('div.toasts', { role: 'status', 'aria-live': 'polite' }); document.body.append(box); }
  const t = h(`div.toast.${kind}`, text);
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 250); }, 3800);
}


// ---- words ---------------------------------------------------------------------------------------------------------

// Each stage has a colour of its own, and ink is the text colour that reads on it. Both are theme colours from
// styles.css, so they change with light and dark.
const STAGES = [
  { id: 'new', label: 'New', colour: 'var(--st-1)', ink: 'var(--on)' },
  { id: 'crawled', label: 'Researched', colour: 'var(--st-1)', ink: 'var(--on)' },
  { id: 'criteria', label: 'Criteria', colour: 'var(--pop)', ink: 'var(--pop-ink)' },
  { id: 'signed-off', label: 'Signed off', colour: 'var(--st-2)', ink: 'var(--on)' },
  { id: 'building', label: 'Building', colour: 'var(--st-2)', ink: 'var(--on)' },
  { id: 'testing', label: 'Testing', colour: 'var(--st-3)', ink: 'var(--on)' },
  { id: 'reviewing', label: 'Reviewing', colour: 'var(--st-3)', ink: 'var(--on)' },
  { id: 'done', label: 'Done', colour: 'var(--st-4)', ink: 'var(--st-4-ink)' },
];
const stageInfo = (stage) => (stage === 'gated' ? { colour: 'var(--bad)', ink: 'var(--on)' } : STAGES.find((s) => s.id === stage) || STAGES[0]);
const stageIndex = (stage) => (stage === 'gated' ? STAGES.length - 1 : STAGES.findIndex((s) => s.id === stage));
const stageLabel = (stage) => (stage === 'gated' ? 'Proof check failed' : STAGES.find((s) => s.id === stage)?.label || stage);

const ROLE_INFO = {
  crawler: { name: 'Web research', mark: 'WR', agent: 'Claude Code', purpose: 'Reads the pages in the crawl brief and related rules, and writes requirements with their sources.' },
  requirements: { name: 'Requirements', mark: 'RQ', agent: 'Claude Code', purpose: 'Reads the instance, settles each requirement, and writes the acceptance criteria.' },
  developer: { name: 'Developer', mark: 'DV', agent: 'Claude Code', purpose: 'Builds the story on its own branch, to the signed-off criteria.' },
  'developer:test': { name: 'Developer: test round', mark: 'DT', agent: 'Claude Code', purpose: 'After you install the build, runs its ATF tests on the instance, fixes what fails and rebuilds. It can\'t install.' },
  'tester-1': { name: 'Tester: write tests', mark: 'T1', agent: 'Codex', purpose: 'Writes one acceptance test per criterion, without seeing the build.' },
  'tester-2': { name: 'Tester: prove the build', mark: 'T2', agent: 'Codex', purpose: 'Runs the tests against the merged build and writes qa.md.' },
  reviewer: { name: 'Reviewer', mark: 'RV', agent: 'Codex', purpose: 'Checks security and quality, and gives a verdict.' },
  verifier: { name: 'Verifier', mark: 'VF', agent: 'Gemini 4 Neon', purpose: 'On a third model, checks that each passing acceptance test really proves its criterion. Advice only: it isn\'t part of the proof check.' },
};
const ROLES = Object.keys(ROLE_INFO);

/** Agents by the harness's name for them. */
const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini', agy: 'Gemini 4 Neon', muse: 'Muse Wonder' };
const agentName = (a) => AGENT_NAMES[a] || (a ? a[0].toUpperCase() + a.slice(1) : 'its agent');
/** The harness role a lane runs: the developer's test round is the developer. */
const harnessRole = (lane) => (lane === 'developer:test' ? 'developer' : lane);
/** The roles that check the build, and so should run on another agent than the developer. */
const CHECKERS = ['tester-1', 'tester-2', 'reviewer', 'verifier'];
/** Each role's default agent, for a harness that doesn't say (roleAgents gives the real ones). */
const USUAL_AGENT = { crawler: 'claude', requirements: 'claude', developer: 'claude', 'tester-1': 'codex', 'tester-2': 'codex', reviewer: 'codex', verifier: 'agy' };

/**
 * One agent in a picker: the harness's label for it (roleAgents().about), "(default)" for the role's own, and "not run
 * yet" for an agent nobody has run end to end here (proven: false).
 */
function agentOption(ra, a, def) {
  const about = ra?.about?.[a];
  return `${about?.label || agentName(a)}${a === def ? ' (default)' : ''}${about && about.proven === false ? ', not run yet' : ''}`;
}

/**
 * Why an agent couldn't run, when the person has to do something in a terminal first. The harness's message names the
 * sandbox and the exact command.
 */
const SETUP_PROBLEMS = {
  NOT_SIGNED_IN: { title: (a) => `${agentName(a)} isn't signed in in this sandbox`, chip: 'Needs sign-in' },
  NOT_SET_UP: { title: (a) => `${agentName(a)} isn't installed in this sandbox`, chip: 'Not set up' },
  SETUP_FAILED: { title: (a) => `Setting up ${agentName(a)} in the sandbox failed`, chip: 'Setup failed' },
};


const TREE_NAMES = { story: 'story branch', dev: "developer's branch", acceptance: "tester's branch" };

const STATUS = {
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
const REFUSALS = {
  BRIEF_NOT_CHECKED: { title: 'The crawl brief needs checking first', tab: 'brief', button: 'Open the crawl brief' },
  NOT_SIGNED_OFF: { title: 'Waiting for the sign-off', tab: 'criteria', button: 'Open the criteria' },
  NOT_BUILT_YET: { title: 'Not available yet', text: 'This role runs after the harness merges the two branches and opens the pull request. That step is not built yet.' },
  NO_FILE: { title: 'An earlier step has not run yet' },
  NO_CRAWL: { title: 'Web research is off for this story', text: 'The story was started without searching the web. Start the requirements role instead.' },
  NO_BRANCH: { title: 'A branch is missing', tab: 'criteria', button: 'Open the criteria' },
  ALREADY_RUNNING: { title: 'Already running' },
  NOT_INSTALLED: { title: 'Install the build first', text: null },
  NOT_IN_HARNESS: { title: 'Not in this version of Stott' },
  NO_PR: { title: 'Waiting for the pull request', text: null },
};

// ---- state and navigation ------------------------------------------------------------------------------------------

const state = {
  info: null,
  settings: null,
  route: { name: 'setup' },
  runCount: null,
  running: new Map(), // `${slug}/${role}` -> status, for the side bar
  board: null, // { slug, lanes: { role: { session, refusal, raw, el } } } while the board is open
  setupResults: {}, // fix id -> { ok, detail }
  briefMessage: null,
  renderId: 0,
};

function go(route) {
  state.route = route;
  return render();
}

function navItems() {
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

async function render() {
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
  if (id === state.renderId) navItems();
}

async function refreshRunCount() {
  try { state.runCount = (await api.listRuns()).length; } catch { state.runCount = null; }
}

// ---- 1. setup check ----------------------------------------------------------------------------------------------

async function viewSetup(page) {
  page.append(
    title('Before you start', 'Setup', 'check'),
    h('p.lead', 'Let\'s make sure this computer is ready to turn stories into ServiceNow apps. Each line is one thing Stott needs; a "note" is nice to have, not required.'),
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
        h('p.muted.small', blocking.length ? 'Fix the red lines, then check again. Some have a button that does it for you.' : 'Everything Stott needs is in place. Time to start a story.')),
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

function checkRow(c, recheck) {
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

// ---- settings ----------------------------------------------------------------------------------------------------

async function viewSettings(page) {
  page.append(title('Your setup', 'Settings'), h('p.lead', 'Where Stott finds the app and keeps each story\'s work, and the name it records when you check or sign off something.'));
  let s;
  try { s = await api.loadSettings(); } catch (e) { page.append(msg('bad', 'The settings could not be read', e.message)); return; }
  state.settings = s;

  const fields = {};
  const text = (key, label, help, placeholder) => {
    fields[key] = h('input', { type: 'text', value: s[key] || '', placeholder, id: `set-${key}` });
    return h('label.field', { for: `set-${key}` }, h('span.field-label', label), h('span.field-help', help), fields[key]);
  };
  const folder = (key, label, help) => {
    fields[key] = h('input', { type: 'text', value: s[key] || '', id: `set-${key}`, spellcheck: 'false' });
    const pick = h('button.btn', { type: 'button', onclick: async () => {
      const p = await api.pickFolder({ title: label, defaultPath: fields[key].value });
      if (p) fields[key].value = p;
    } }, 'Choose…');
    return h('label.field', { for: `set-${key}` }, h('span.field-label', label), h('span.field-help', help), h('div.with-button', fields[key], pick));
  };
  const status = h('div');
  const save = actionButton('Save settings', 'Saving…', 'primary', async () => {
    status.replaceChildren();
    const partial = Object.fromEntries(Object.entries(fields).map(([k, el]) => [k, el.value.trim()]));
    try {
      state.settings = await api.saveSettings(partial);
      status.replaceChildren(msg('good', null, 'Saved. Run the setup check again to see whether everything is in place.'));
      toast('Settings saved.');
    } catch (e) {
      status.replaceChildren(msg('bad', 'Not saved', e.message));
    }
  });

  page.append(h('div.card',
    h('h2', 'You'),
    text('signer', 'Your name', 'Recorded when you check a crawl brief or sign off acceptance criteria, and when you record an install.', 'For example: Alex Morgan'),
    'sdkAlias' in s ? text('sdkAlias', 'Your now-sdk login', 'The auth alias you install with: now-sdk install --auth <alias>. It goes into the install command Stott shows you.', 'For example: dev-admin') : null,
    h('h2', 'Folders'),
    folder('appRepo', 'App repository', 'The Git repository of the ServiceNow app that the stories change.'),
    folder('worktrees', 'Story work folder', 'Where Stott keeps each story\'s branches while it runs. Keep it outside the app repository, and free of commas.'),
    folder('kiwiRoot', 'Engine folder', 'The SnowDev engine Stott runs on (its harness and roles). Change it only if you moved it.'),
    h('div.btn-row', save, h('span.muted.small', 'Saved to harness.json in your .kiwistack folder.')),
    status,
  ));

  if (state.info?.features?.agents) {
    const card = h('div.card', h('h2', 'Agents'),
      h('p.muted.small', 'Which agent each role runs on. Switch one when an agent runs out of tokens. The testers, the reviewer and the verifier check the developer\'s work, so keep them on another agent than the developer. "Not run yet" marks an agent nobody has run end to end here.'));
    const list = h('div.agent-list');
    card.append(list);
    const draw = (ra) => {
      list.replaceChildren(...Object.entries(ra.roles).map(([role, r]) => {
        const select = h('select.agent-pick', { id: `agent-${role}` }, ra.agents.map((a) => h('option', { value: a, selected: a === r.current ? true : null }, agentOption(ra, a, r.default))));
        const set = async (agent) => {
          try { draw(await api.setRoleAgent(role, agent === r.default ? null : agent)); toast(`${ROLE_INFO[role]?.name || role} runs on ${agentName(agent)} from now on.`); } catch (e) { toast(e.message, 'bad'); }
        };
        select.addEventListener('change', () => set(select.value));
        const same = CHECKERS.includes(role) && r.current === ra.roles.developer?.current;
        const untried = ra.about?.[r.current]?.proven === false;
        return h('div.agent-line', h('label', { for: `agent-${role}` }, ROLE_INFO[role]?.name || role), select,
          same ? h('span.chip.note', 'Same as the developer') : null,
          untried ? h('span.chip.warn', 'Not run yet') : null,
          r.current !== r.default ? h('button.link.small', { type: 'button', 'data-action': `agent-default-${role}`, onclick: () => set(r.default) }, `Back to ${agentName(r.default)}`) : null);
      }));
    };
    api.roleAgents().then(draw, (e) => list.replaceChildren(msg('bad', null, e.message)));
    page.append(card);
  }

  if (state.info?.features?.sandboxes) page.append(signInsCard());

  const info = state.info;
  const themes = [['system', 'Same as Windows'], ['light', 'Light'], ['dark', 'Dark']];
  const themeStatus = h('div');
  page.append(h('div.card',
    h('h2', 'Appearance'),
    h('div.choices', { role: 'radiogroup', 'aria-label': 'Theme' }, themes.map(([id, label]) => {
      const input = h('input', { type: 'radio', name: 'theme', value: id, id: `theme-${id}`, checked: info.theme === id });
      input.addEventListener('change', async () => {
        themeStatus.replaceChildren();
        try { state.info.theme = await api.setTheme(id); } catch (e) { themeStatus.replaceChildren(msg('bad', null, e.message)); }
      });
      return h('label.choice', { for: `theme-${id}`, 'data-theme': id }, input, h('span.swatch', { 'aria-hidden': 'true' }), h('span', label));
    })),
    h('p.muted.small', 'Dark is black with deep purple; light is white with deep purple. "Same as Windows" follows the colour mode in Windows settings.'),
    themeStatus));

  const toggle = h('input', { type: 'checkbox', checked: info.demo, disabled: info.demoForced, id: 'demo-toggle' });
  const demoStatus = h('div');
  toggle.addEventListener('change', async () => {
    toggle.disabled = true;
    demoStatus.replaceChildren(h('p.muted.small', toggle.checked ? 'Setting up the demo…' : 'Switching back to this computer\'s settings…'));
    try { await api.setDemo(toggle.checked); } catch (e) {
      toggle.checked = !toggle.checked;
      toggle.disabled = false;
      demoStatus.replaceChildren(msg('bad', null, e.message));
    }
  });
  page.append(h('div.card',
    h('h2', 'Demo mode'),
    h('label.toggle', { for: 'demo-toggle' }, toggle, h('span',
      h('strong', 'Show the app with made-up stories'),
      h('span.field-help', 'Uses a temporary folder and pretends to be Docker Sandboxes and the agents, so you can try every screen without a ServiceNow instance. Nothing you do in demo mode reaches ServiceNow, Docker or your real settings.'))),
    info.demoForced ? h('p.muted.small', 'The app was started in demo mode, so it stays on until you restart it normally.') : null,
    info.demo && info.demoBase ? h('p.small.muted', 'Demo folder: ', h('span.path', info.demoBase)) : null,
    demoStatus,
  ));
}

// ---- 2. new story ------------------------------------------------------------------------------------------------

async function viewNew(page) {
  page.append(title('Step one', 'New', 'story'), h('p.lead', 'Paste the user story as you received it. Stott keeps it word for word, gives it its own branch in the app repository, and walks you through the rest.'),
    h('p.muted', 'Starting from a whole scope document instead (a BRD, runbook or statement of work)? ',
      h('button.link', { type: 'button', onclick: () => go({ name: 'scope' }) }, 'Give Stott a scope.md'), '.'));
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

// ---- 3. new scope: a whole scope document (scope.md) instead of one story ------------------------------------------
// Reached from the side bar, the Stories page, the New story page, or by dropping a .md or .txt file anywhere on the
// window (route.file then carries it in).

const SCOPE_FILE = /\.(md|markdown|txt)$/i;

async function viewScope(page, route) {
  page.append(title('Step one', 'New', 'scope'), h('p.lead', 'Give Stott a scope document (a BRD, runbook or statement of work) as scope.md, or a file of user stories ("## S1 …" headings, each "As a …, I want …, so that …"). The requirements role splits a document into stories, or keeps the stories as they are, lists what it can\'t build, and you sign each part off as usual.'));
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
  h('span.drop-small', 'or click to open a .md or .txt file: a scope document or a file of user stories. You can drop it anywhere in Stott, from any screen.'),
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

// ---- 4. stories and one run --------------------------------------------------------------------------------------

function miniSteps(stage) {
  const at = stageIndex(stage);
  return h('div.mini-steps', { 'aria-hidden': 'true' }, STAGES.map((s, i) => h(`span${stage === 'gated' && i === at ? '.bad' : i < at || stage === 'done' ? '.done' : i === at ? '.now' : ''}`)));
}

/** "Good afternoon," and the first name, for the two lines of the heading. */
function greeting() {
  const hour = new Date().getHours();
  const part = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const name = (state.settings?.signer || '').trim().split(/\s+/)[0];
  return name ? [`${part},`, name] : [part, null];
}

function stageChip(stage) {
  const kind = stage === 'done' ? 'good' : stage === 'gated' ? 'bad' : stage === 'criteria' ? 'note' : 'plain';
  return h(`span.chip.${kind}`, stageLabel(stage));
}

async function viewStories(page) {
  const lead = h('p.lead', 'Every story Stott has started, newest first.');
  page.append(h('div.head-row', h('div', title('Stories', ...greeting()), lead),
    h('div.btn-row', h('button.btn', { type: 'button', onclick: () => go({ name: 'scope' }) }, 'Start from a scope'),
      h('button.btn.primary', { type: 'button', onclick: () => go({ name: 'new' }) }, 'New story'))));
  let runs;
  try { runs = await api.listRuns(); } catch (e) {
    page.append(msg('bad', 'The stories could not be listed', e.message, h('button.btn', { type: 'button', onclick: () => go({ name: 'settings' }) }, 'Open Settings')));
    return;
  }
  state.runCount = runs.length;
  if (!runs.length) {
    page.append(h('div.card.empty', h('h2', 'No stories yet'), h('p', 'Start one from a user story. It takes a minute.'),
      h('div.btn-row', h('button.btn.primary', { type: 'button', onclick: () => go({ name: 'new' }) }, 'Start a story'),
        h('button.btn', { type: 'button', onclick: () => go({ name: 'scope' }) }, 'Start from a scope'))));
    return;
  }
  const waiting = runs.filter((r) => r.stage === 'criteria').length;
  const done = runs.filter((r) => r.stage === 'done').length;
  lead.textContent = `${runs.length} ${runs.length === 1 ? 'story' : 'stories'} on the go${waiting ? `, ${waiting} waiting for your sign-off` : ''}${done ? `, ${done} done` : ''}. Newest first.`;
  const row = (r) => {
    const si = stageInfo(r.stage);
    const b = h('button.run-row', { type: 'button', 'data-slug': r.slug, onclick: () => go({ name: 'run', slug: r.slug, tab: r.stage === 'criteria' ? 'criteria' : 'overview' }) },
      h('span.run-num', { 'aria-hidden': 'true' }, String(stageIndex(r.stage) + 1).padStart(2, '0')),
      h('div', h('div.run-title', r.title, r.stage === 'criteria' ? h('span.needs-you', 'needs you') : null), h('div.run-meta.mono', r.slug)),
      h('div', h('div.run-meta', `Step ${stageIndex(r.stage) + 1} of ${STAGES.length}: ${stageLabel(r.stage)}`), miniSteps(r.stage)),
      h('div.run-meta', when(r.created)));
    b.style.setProperty('--stage-color', si.colour);
    b.style.setProperty('--stage-ink', si.ink);
    return h('li', b);
  };
  page.append(h('ul.runs', runs.map(row)));
}

const briefIsChecked = (text) => /^Checked by:[ \t]*\S[^\n]*\d{4}-\d{2}-\d{2}/m.test(text || '');

async function viewRun(page, route) {
  let run;
  try { run = await api.readRun(route.slug); } catch (e) {
    page.append(h('button.back', { type: 'button', onclick: () => go({ name: 'stories' }) }, 'All stories'), msg('bad', 'This story could not be opened', e.message));
    return;
  }
  let brief = null;
  if (run.files['crawl-brief.md']) { try { brief = await api.readRunFile(run.slug, 'crawl-brief.md'); } catch { /* shown on its tab */ } }
  let acceptance = null;
  if (run.files['acceptance.md']) { try { acceptance = await api.readAcceptance(run.slug); } catch { /* shown on its tab */ } }
  const ctx = { run, brief, acceptance };

  page.append(
    h('button.back', { type: 'button', onclick: () => go({ name: 'stories' }) }, 'All stories'),
    h('div.head-row',
      h('div', title(`Step ${stageIndex(run.stage) + 1} of ${STAGES.length} · ${stageLabel(run.stage)}`, run.title), h('p.muted.small', h('span.mono', run.slug), ` · started ${when(run.created)}`)),
      h('button.btn', { type: 'button', onclick: () => api.showFolder(run.dir).catch((e) => alertIn(page, e)) }, 'Open the run folder')),
    stepLine(run),
  );

  const needsBrief = run.crawl && brief !== null && !briefIsChecked(brief);
  const needsSign = acceptance && !acceptance.signedOff && acceptance.criteria.length > 0;
  const tabs = [
    ['overview', 'Overview'],
    ['brief', 'Crawl brief', needsBrief],
    ['criteria', 'Criteria and sign-off', needsSign],
    ['board', 'Roles'],
  ];
  const tab = route.tab || 'overview';
  page.append(h('div.tabs', { role: 'tablist' }, tabs.map(([id, label, dot]) => h('button', {
    type: 'button', role: 'tab', 'aria-selected': id === tab ? 'true' : 'false', 'data-tab': id,
    onclick: () => go({ name: 'run', slug: run.slug, tab: id }),
  }, label, dot ? h('span.dot', { title: 'Needs you' }) : null))));
  const body = h('div');
  page.append(body);
  await ({ overview: tabOverview, brief: tabBrief, criteria: tabCriteria, board: tabBoard }[tab] || tabOverview)(body, ctx, route);
}

function stepLine(run) {
  const at = stageIndex(run.stage);
  return h('ol.steps', { 'aria-label': `Step ${at + 1} of ${STAGES.length}: ${stageLabel(run.stage)}` }, STAGES.map((s, i) => {
    const cls = run.stage === 'gated' && i === at ? 'failed' : i < at ? 'done' : i === at ? 'current' : '';
    const label = run.stage === 'gated' && i === at ? 'Proof check failed' : s.id === 'crawled' && !run.crawl ? 'Research skipped' : s.label;
    return h(`li${cls ? `.${cls}` : ''}`, { 'aria-current': i === at ? 'step' : null }, h('span.bubble', { 'aria-hidden': 'true' }, run.stage === 'gated' && i === at ? '!' : String(i + 1)), h('span.step-label', label));
  }));
}

function alertIn(page, e) {
  page.prepend(msg('bad', null, e.message));
}

function nextStep(ctx) {
  const { run, brief } = ctx;
  const to = (tab, label) => h('button.btn.primary', { type: 'button', onclick: () => go({ name: 'run', slug: run.slug, tab }) }, label);
  switch (run.stage) {
    case 'new':
      if (run.crawl && !briefIsChecked(brief)) return ['Check the crawl brief', 'The crawler sees only this short brief, so make sure nothing private is in it, then tick it off.', to('brief', 'Open the crawl brief')];
      if (run.crawl) return ['Start the web research', 'The brief is checked. Start the crawler on the Roles tab.', to('board', 'Open Roles')];
      return ['Start the requirements role', 'Web research is off for this story, so the requirements role goes first. It reads the instance and writes the acceptance criteria.', to('board', 'Open Roles')];
    case 'crawled': return ['Start the requirements role', 'The web research is done. The requirements role reads it with the instance and writes the acceptance criteria.', to('board', 'Open Roles')];
    case 'criteria': return ['Read the criteria and sign off', 'Answer the open questions, change what is wrong, then sign off. Nothing is built before that.', to('criteria', 'Open the criteria')];
    case 'signed-off': return ['Start the developer and the tester', 'They work at the same time on separate branches. The tester writes tests from the criteria without seeing the build.', to('board', 'Open Roles')];
    case 'building': if (installState(run).needed) return ['Install the build, then run the test round', 'The developer built the story but can\'t install it from its sandbox. Install it from this computer, tell Stott, then start the developer\'s test round.', to('board', 'Open Roles')];
      return ['Building and writing tests', 'When both have finished, the harness merges the branches and opens the pull request. That step is not in the app yet.', to('board', 'Open Roles')];
    case 'testing': return ['Testing', 'The tester is proving the build. The reviewer goes next.', to('board', 'Open Roles')];
    case 'reviewing': return ['Reviewing', 'The reviewer is checking the build. Then the proof check runs.', to('board', 'Open Roles')];
    case 'gated': return ['The proof check found problems', 'Open gate.txt below to see what is missing. A developer fix round goes next.', null];
    case 'done': return ['Ready for review', 'Everything passed. A person can now review the pull request and merge it.', null];
    default: return [stageLabel(run.stage), '', null];
  }
}

async function tabOverview(body, ctx, route) {
  const { run } = ctx;
  const [heading, text, button] = nextStep(ctx);
  const next = h('div.card.next', h('span.next-num', { 'aria-hidden': 'true' }, String(stageIndex(run.stage) + 1).padStart(2, '0')),
    h('div.grow', h('div.kicker', 'Next up'), h('h2', heading), text ? h('p', text) : null), button);
  next.style.setProperty('--stage-color', stageInfo(run.stage).colour);
  next.style.setProperty('--stage-ink', stageInfo(run.stage).ink);
  body.append(next);
  // The verifier's verdict, apart from the proof check: it's advice, and the gate doesn't count it.
  if (run.files['verify.md']) {
    const card = h('div.card.advice', { id: 'verify-card' }, h('div.kicker', 'Verifier, advice only'), h('p.muted.small', 'Reading verify.md…'));
    body.append(card);
    api.readRunFile(run.slug, 'verify.md').then((text) => {
      const words = verdictWords(readVerify(text));
      const who = run.roles?.verifier?.agent ? ` on ${agentName(run.roles.verifier.agent)}` : '';
      card.replaceChildren(h('div.kicker', `Verifier${who}, advice only`),
        h('h2', words.headline),
        h('p', `${words.counts} This doesn't change the proof check: gate.txt decides whether the story passes.`),
        h('button.btn.small', { type: 'button', onclick: () => openFile('verify.md') }, 'Read verify.md'));
    }).catch((e) => card.replaceChildren(msg('bad', null, e.message)));
  }

  const viewer = h('div.card.flush.viewer', h('div.empty', h('p', 'Pick a file on the left to read it here.')));
  const names = Object.keys(run.files).sort((a, b) => order(a) - order(b) || a.localeCompare(b));
  const rows = names.map((name) => {
    const f = run.files[name];
    const tr = h('tr.file', { 'data-file': name, tabindex: '0' },
      h('td.mono', name), h('td.muted.small', TREE_NAMES[f.where] || f.where), h('td.muted.small', size(f.size)), h('td.muted.small', when(f.modified)));
    const open = async () => {
      for (const r of tr.parentElement.children) r.classList.remove('open');
      tr.classList.add('open');
      viewer.replaceChildren(h('div.viewer-head', h('strong.mono', name), h('span.muted.small', `on the ${TREE_NAMES[f.where] || f.where}`)), h('pre', 'Loading…'));
      try {
        const text = await api.readRunFile(run.slug, name);
        viewer.lastChild.textContent = text;
      } catch (e) { viewer.lastChild.replaceWith(msg('bad', null, e.message)); }
    };
    tr.addEventListener('click', open);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    tr.open = open;
    return tr;
  });
  const openFile = (name) => rows.find((r) => r.dataset.file === name)?.open();
  const scopeCard = run.scope ? h('div.card.scope', { id: 'scope-card' },
    h('div.kicker', 'Scope document'),
    h('h2', run.scope.name || 'scope.md'),
    h('p.muted.small', run.files['stories.md']
      ? 'The requirements role split it into the stories below. What it can\'t build is listed under "Not in this story" in the criteria.'
      : 'The requirements role splits it into stories (stories.md) when it runs.'),
    h('ul.stories', { id: 'scope-stories' }),
    h('div.btn-row',
      run.files['scope.md'] ? h('button.btn.small', { type: 'button', onclick: () => openFile('scope.md') }, 'Read the scope') : null,
      run.files['stories.md'] ? h('button.btn.small', { type: 'button', onclick: () => openFile('stories.md') }, 'Read the stories') : null)) : null;
  body.append(h('div.split',
    h('div',
      scopeCard,
      h('div.card.flush', h('table.files', h('thead', h('tr', h('th', 'File'), h('th', 'Where'), h('th', 'Size'), h('th', 'Changed'))), h('tbody', rows))),
      h('div.card', h('h2', 'Branches'), h('dl.kv',
        Object.entries(run.branches).map(([k, v]) => [h('dt', k === 'story' ? 'Story' : k === 'dev' ? 'Developer' : k === 'acceptance' ? 'Tester' : k), h('dd.mono', v)]),
        h('dt', 'Run folder'), h('dd.path', run.dir))),
      Object.keys(run.roles).length ? h('div.card', h('h2', 'Roles that have run'), h('dl.kv', Object.entries(run.roles).map(([role, r]) => [
        h('dt', ROLE_INFO[role]?.name || role),
        h('dd', pastText(r)),
      ]))) : null),
    viewer,
  ));
  if (route.file) openFile(route.file);
  else if (run.scope) openFile(run.files['stories.md'] ? 'stories.md' : 'scope.md');
  if (scopeCard && run.files['stories.md']) {
    api.readRunFile(run.slug, 'stories.md').then((text) => {
      const list = scopeCard.querySelector('#scope-stories');
      for (const st of storiesIn(text)) list.append(h('li', h('span.story-id', st.id), h('span', st.title)));
    }).catch(() => {});
  }
}

/** The "## S1 Title" stories in stories.md. */
function storiesIn(text) {
  return [...String(text).matchAll(/^##[ \t]+(S\d+)\b[ \t.:)\-–—]*(.*)$/gm)].map((m) => ({ id: m[1], title: m[2].trim() || m[1] }));
}

/** The items under "## Not in this story" in acceptance.md: what the requirements role says won't be built. */
function notInStory(text) {
  const m = /^##[ \t]+Not in this story[ \t]*$/im.exec(String(text));
  if (!m) return null;
  const rest = String(text).slice(m.index + m[0].length);
  const end = rest.search(/^#{1,3}[ \t]/m);
  const section = end < 0 ? rest : rest.slice(0, end);
  const items = [];
  for (const line of section.split(/\r?\n/)) {
    const b = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(.*\S)/.exec(line);
    if (b) items.push(b[1]);
    else if (line.trim() && items.length && /^[ \t]{2,}/.test(line)) items[items.length - 1] += ` ${line.trim()}`;
    else if (line.trim() && !items.length) items.push(line.trim());
  }
  return items.filter((i) => !/^(none|n\/a|-|nothing)\.?$/i.test(i));
}

function order(name) {
  const flow = ['scope.md', 'stories.md', 'TASK.md', 'goal.md', 'crawl-brief.md', 'requirements.md', 'recon.md', 'domain.md', 'decisions.md', 'acceptance.md', 'build.md', 'tests.md', 'qa.md', 'review.md', 'security.md', 'slop.md', 'verify.md', 'fixes.md', 'gate.txt'];
  const i = flow.indexOf(name);
  return i < 0 ? flow.length : i;
}

// ---- 4. crawl brief ----------------------------------------------------------------------------------------------

async function tabBrief(body, ctx) {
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

  body.append(status, fromScope, h('div.grid-2',
    h('div.card',
      h('h2', 'The brief'),
      h('p.muted.small', 'This file is all the crawler sees. Stott has already taken out the instance address, the app scope, email addresses and record IDs it could recognise.'),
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

// ---- 5. criteria and sign-off ------------------------------------------------------------------------------------

async function tabCriteria(body, ctx) {
  const { run } = ctx;
  let acc;
  try { acc = await api.readAcceptance(run.slug); } catch (e) {
    if (e.code === 'NO_FILE') {
      body.append(h('div.card.empty', { id: 'criteria-empty' }, h('h2', 'No criteria yet'),
        h('p', 'The requirements role writes them into acceptance.md. Start it on the Roles tab; this page fills in when it finishes.'),
        h('button.btn.primary', { type: 'button', onclick: () => go({ name: 'run', slug: run.slug, tab: 'board' }) }, 'Open Roles')));
    } else body.append(msg('bad', 'The criteria could not be read', e.message));
    return;
  }
  const settings = state.settings || await api.loadSettings();
  const signed = acc.signedOff;
  body.append(signed
    ? msg('good', `Signed off by ${signed.name} on ${signed.date}`, 'The criteria are fixed. The developer and the tester work from exactly this text.')
    : msg('info', 'Not signed off yet', 'Read every criterion. Nothing gets built until someone signs off, and after that the criteria can\'t change.'));

  if (acc.openQuestions.length) {
    body.append(h('div.msg.note', { id: 'open-questions' }, h('h3', `${acc.openQuestions.length} open ${acc.openQuestions.length === 1 ? 'question' : 'questions'}`),
      h('p', signed ? 'These were still open at sign-off.' : 'Answer these before you sign off: write the answer into the criteria and remove the question.'),
      h('ul.questions', acc.openQuestions.map((q) => h('li', q)))));
  }

  const left = notInStory(acc.text);
  if (left?.length) {
    body.append(h('div.msg.bad.not-in-story', { id: 'not-in-story' },
      h('h3', `Not in this story: ${left.length} ${left.length === 1 ? 'thing' : 'things'} won't be built`),
      h('p', signed ? 'These were left out at sign-off.' : 'The requirements role can\'t build these from the scope. Read them before you sign off: signing off agrees they are left out.'),
      h('ul.left-out', left.map((t) => h('li', t)))));
  } else if (left) {
    body.append(msg('good', 'Nothing left out', 'The "Not in this story" list in acceptance.md is empty: everything in scope is in the criteria.'));
  }

  if (!acc.criteria.length) {
    body.append(h('div.card.empty', h('h2', 'No criteria in the file'), h('p', 'acceptance.md has no "### AC1 …" sections yet, so there is nothing to sign off. Add them in the text below.')));
  }
  const show = (v) => v && !/^(none|n\/a|-)$/i.test(v.trim());
  for (const [i, c] of acc.criteria.entries()) {
    const extra = [['Definition', c.definition], ['Fact', c.fact], ['Requirement', c.requirement], ['Reach', c.reach]].filter(([, v]) => show(v));
    body.append(h(`div.criterion.c${(i % 3) + 1}`, { 'data-ac': c.id },
      h('div.criterion-head', h('span.ac-id', c.id), h('span.criterion-title', c.title)),
      h('dl.gwt', h('dt.given', 'Given'), h('dd', c.given || '—'), h('dt.when', 'When'), h('dd', c.when || '—'), h('dt.then', 'Then'), h('dd', c.then || '—')),
      extra.length ? h('dl.extra', extra.map(([k, v]) => [h('dt', k), h('dd', v)])) : null));
  }

  // The raw text, editable until sign-off.
  const editor = h('textarea.code', { rows: 22, spellcheck: 'false', value: acc.text, readonly: signed ? true : null, id: 'acceptance-text' });
  let dirty = false;
  const editStatus = h('div');
  const saveBtn = actionButton('Save changes', 'Saving…', 'primary', async () => {
    editStatus.replaceChildren();
    try {
      await api.saveAcceptance(run.slug, editor.value);
      await go({ name: 'run', slug: run.slug, tab: 'criteria' });
    } catch (e) { editStatus.replaceChildren(msg('bad', 'Not saved', e.message)); }
  }, { disabled: true });
  editor.addEventListener('input', () => { dirty = editor.value !== acc.text; saveBtn.disabled = !dirty; updateSign(); });
  body.append(h('div.card', h('details.edit', h('summary', signed ? 'Read the text of acceptance.md' : 'Edit the text of acceptance.md'),
    h('p.muted.small', signed ? 'Signed off, so it can no longer change. To change the criteria, start a new story.' : 'Each criterion is a "### AC1 Title" heading with "- Given:", "- When:" and "- Then:" lines. Leave the "Signed off:" line as it is: the button below fills it in.'),
    editor, signed ? null : h('div.btn-row', saveBtn), editStatus)));

  // The sign-off bar.
  const name = h('input', { type: 'text', value: settings.signer || '', placeholder: 'Your name', id: 'sign-name', 'aria-label': 'Your name' });
  const why = h('span.muted.small');
  const result = h('div');
  const confirmRow = h('div.row.confirm', { hidden: true });
  const signBtn = h('button.btn.gold', { type: 'button', id: 'sign-off' }, 'Sign off');
  function updateSign() {
    const reason = signed ? `Already signed off by ${signed.name}.`
      : !acc.criteria.length ? 'There are no criteria to sign off.'
        : dirty ? 'Save your changes to the text first.'
          : !name.value.trim() ? 'Type your name to sign off.' : '';
    signBtn.disabled = Boolean(reason);
    why.textContent = reason || `${acc.criteria.length} ${acc.criteria.length === 1 ? 'criterion' : 'criteria'}${acc.openQuestions.length ? `, ${acc.openQuestions.length} open ${acc.openQuestions.length === 1 ? 'question' : 'questions'}` : ''}${left?.length ? `, ${left.length} not in this story` : ''}.`;
    if (reason) confirmRow.hidden = true;
  }
  name.addEventListener('input', updateSign);
  signBtn.addEventListener('click', () => {
    confirmRow.replaceChildren(
      h('span', `Sign off as ${name.value.trim()}? The criteria are then fixed${left?.length ? `, the ${left.length} ${left.length === 1 ? 'item' : 'items'} under "Not in this story" stay out` : ''}, and the developer's and the tester's branches are created.`),
      actionButton('Yes, sign off', 'Signing off…', 'primary', async () => {
        try {
          await api.signOff(run.slug, { name: name.value.trim() });
          toast('Signed off. The developer and the tester can start.');
          if (!settings.signer) await api.saveSettings({ signer: name.value.trim() }).then((s) => { state.settings = s; }).catch(() => {});
          await go({ name: 'run', slug: run.slug, tab: 'criteria' });
        } catch (e) { confirmRow.hidden = true; result.replaceChildren(msg('bad', 'Not signed off', e.message)); }
      }),
      h('button.btn', { type: 'button', onclick: () => { confirmRow.hidden = true; } }, 'Cancel'));
    confirmRow.hidden = false;
  });
  updateSign();
  if (!signed) body.append(h('div.signbar', h('div.row', name, signBtn, why), h('div', confirmRow), result));
  else body.append(h('div.btn-row', h('button.btn.primary', { type: 'button', onclick: () => go({ name: 'run', slug: run.slug, tab: 'board' }) }, 'Go to Roles')));
}

// ---- terminal ------------------------------------------------------------------------------------------------------

// One shell per story, kept while you move around the app: slug -> { id, term, fit, host, dir, alive, panel }.
// The shell runs in the main process (node-pty); xterm.js draws it here. Without node-pty the panel offers the
// terminal in a window of its own instead.
state.terms = new Map();

const TERM_THEME = {
  background: '#0b0614', foreground: '#f4f0ff', cursor: '#c6f432', cursorAccent: '#0b0614',
  selectionBackground: 'rgba(198, 244, 50, 0.32)',
  black: '#1b0b3f', red: '#ff3d5a', green: '#c6f432', yellow: '#ffa64d', blue: '#8c7bff', magenta: '#ff5fd2', cyan: '#4fe3ff', white: '#e8e2f8',
  brightBlack: '#6f6590', brightRed: '#ff6b81', brightGreen: '#dcff6e', brightYellow: '#ffc23d', brightBlue: '#b3a8ff', brightMagenta: '#ff8de0', brightCyan: '#8ff0ff', brightWhite: '#ffffff',
};

api.onTerm?.(({ id, type, data, code }) => {
  const s = [...state.terms.values()].find((t) => t.id === id);
  if (!s) return;
  if (type === 'data') s.term.write(data);
  if (type === 'exit') {
    s.alive = false; s.ended = true;
    s.term.write(`\r\n\x1b[90m[The shell ended${code ? ` with exit code ${code}` : ''}.]\x1b[0m\r\n`);
    s.panel?.redraw();
  }
});

/** The shell's command to change folder: PowerShell on Windows, sh elsewhere. */
const cdCommand = (path) => (navigator.userAgent.includes('Windows')
  ? `Set-Location -LiteralPath '${String(path).replace(/'/g, "''")}'`
  : `cd '${String(path).replace(/'/g, "'\\''")}'`);

/** Start a shell for this story in dir, drawn into a host element that outlives the screens it is shown on. */
async function startTerminal(slug, dir) {
  // xterm sizes itself to its parent's content box, so it gets a plain box inside the padded, bordered one.
  const inner = h('div.term-inner');
  const host = h('div.term-host', inner);
  const term = new Terminal({
    fontFamily: '"JetBrains Mono", "Cascadia Mono", Consolas, monospace', fontSize: 13, lineHeight: 1.2,
    cursorBlink: true, scrollback: 5000, theme: TERM_THEME, allowProposedApi: false,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  // Ctrl+C copies when text is selected (and interrupts when not); Ctrl+V pastes.
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !e.ctrlKey || e.altKey || e.metaKey) return true;
    const k = e.key.toLowerCase();
    if (k === 'c' && term.hasSelection()) { api.copyText(term.getSelection()).catch(() => {}); term.clearSelection(); return false; }
    if (k === 'v') return false; // the browser's paste event reaches xterm
    return true;
  });
  const s = { slug, id: null, term, fit, host, inner, dir, alive: false, ended: false, panel: null, opened: false, first: null };
  state.terms.set(slug, s);
  return s;
}

/** Put the shell's host into the page, open xterm on it the first time, then size both to the space it has. */
function attachTerminal(s, slot) {
  slot.replaceChildren(s.host);
  // The panel is drawn before its screen is in the page: wait for that (a timer, as a hidden window draws no frames).
  let tries = 0;
  const ready = () => {
    if (s.host.isConnected) show();
    else if (++tries < 100) setTimeout(ready, 30);
  };
  const show = async () => {
    if (!s.opened) {
      s.opened = true;
      s.term.open(s.inner);
      try { s.fit.fit(); } catch { /* not laid out yet */ }
      try {
        const r = await api.termOpen(s.dir, s.term.cols, s.term.rows);
        // Ended (or replaced) while it was starting: don't leave its shell running.
        if (state.terms.get(s.slug) !== s) { api.termClose(r.id).catch(() => {}); return; }
        s.id = r.id; s.alive = true;
        if (s.first) { api.termWrite(s.id, `${s.first}\r`); s.first = null; }
        s.term.onData((d) => { if (s.alive) api.termWrite(s.id, d); });
        s.term.onResize(({ cols, rows }) => { if (s.alive) api.termResize(s.id, cols, rows); });
        // Kept on the terminal so endTerminal can disconnect it: an observer left behind keeps the old host alive.
        s.resize = new ResizeObserver(() => { if (s.host.isConnected && s.host.offsetWidth) { try { s.fit.fit(); } catch { /* hidden */ } } });
        s.resize.observe(s.host);
      } catch (e) {
        s.ended = true;
        s.term.write(`\x1b[31m${e.message}\x1b[0m\r\n`);
      }
      s.panel?.redraw();
    } else {
      try { s.fit.fit(); } catch { /* hidden */ }
    }
    s.term.focus();
  };
  setTimeout(ready, 0);
}

async function endTerminal(slug) {
  const s = state.terms.get(slug);
  if (!s) return;
  state.terms.delete(slug);
  s.resize?.disconnect();
  s.resize = null;
  if (s.alive && s.id) await api.termClose(s.id).catch(() => {});
  s.term.dispose();
}

/** The Roles tab's terminal: a shell of your own in the run folder, in the app or in a window of its own. */
function termPanel(run) {
  const pty = Boolean(state.info?.features?.pty);
  const slot = h('div.term-slot');
  const head = h('div.term-head');
  const panel = h('section.card.term', { 'aria-label': 'Terminal' }, head, slot);
  const own = () => api.openTerminal(run.dir).catch((e) => toast(e.message, 'bad'));
  const redraw = () => {
    const s = state.terms.get(run.slug);
    if (!pty || !s) {
      head.replaceChildren(
        h('div', h('h2', 'Terminal'), h('p.muted.small', run.intro || 'A shell of your own in the run folder, for sbx mcp auth, codex login --device-auth or now-sdk install. Sandbox dashboard opens sbx tui, the Docker Sandboxes dashboard with every role\'s sandbox (Ctrl+C, then Yes, leaves it).')),
        h('div.btn-row',
          pty ? h('button.btn.primary', { type: 'button', 'data-action': 'term-start', onclick: () => terminalAt(run, run.dir) }, 'Open a terminal here') : null,
          dashButton(run),
          h('button.btn', { type: 'button', 'data-action': 'open-terminal', onclick: own }, pty ? 'In a new window' : 'Open a terminal in the run folder')));
      slot.replaceChildren();
      return;
    }
    head.replaceChildren(
      h('div', h('h2', 'Terminal'), h('p.muted.small.mono', s.ended ? `${s.dir}, ended` : s.dir)),
      h('div.btn-row',
        s.ended ? h('button.btn', { type: 'button', onclick: async () => { const dir = s.dir; await endTerminal(run.slug); await terminalAt(run, dir); } }, 'Start again') : null,
        dashButton(run),
        h('button.btn', { type: 'button', onclick: own }, 'In a new window'),
        h('button.btn', { type: 'button', 'data-action': 'term-end', onclick: async () => { await endTerminal(run.slug); redraw(); } }, s.ended ? 'Close' : 'End the session')));
    if (!slot.contains(s.host)) attachTerminal(s, slot);
  };
  panel.redrawTerm = redraw;
  const s = state.terms.get(run.slug);
  if (s) s.panel = { redraw };
  redraw();
  return panel;
}

/** The Docker Sandboxes dashboard (sbx tui), where each role's sandbox shows: in the story's terminal, or a window. */
function dashButton(run) {
  return h('button.btn.dash', { type: 'button', 'data-action': 'sandbox-dashboard', title: 'Runs sbx tui: the Docker Sandboxes dashboard', onclick: () => sandboxDashboard(run) }, 'Sandbox dashboard');
}

async function sandboxDashboard(run) {
  if (!state.info?.features?.pty) return api.openTerminal(run.dir, true).catch((e) => toast(e.message, 'bad'));
  const s = state.terms.get(run.slug);
  // A full-screen program is showing (the dashboard itself, most likely): just put the focus back on it.
  if (s?.alive && s.term.buffer.active.type === 'alternate') {
    document.querySelector('section.card.term')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    s.term.focus();
    return;
  }
  return runInTerminal(run, 'sbx tui');
}

/**
 * Types cmd at the prompt of the story's terminal and runs it: Ctrl+C first clears whatever is half typed. With no
 * terminal open it starts one in the run folder and runs cmd once the shell is up. A full-screen program in the way
 * (the dashboard, say) is left alone, with a note to leave it first.
 */
async function runInTerminal(run, cmd) {
  const s = state.terms.get(run.slug);
  if (s && s.alive) {
    if (s.term.buffer.active.type === 'alternate') toast('The terminal is showing a full-screen program. Leave it first (Ctrl+C), then try again.', 'note');
    else {
      api.termWrite(s.id, '\x03');
      setTimeout(() => api.termWrite(s.id, `${cmd}\r`), 120);
    }
    document.querySelector('section.card.term')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    s.term.focus();
    return;
  }
  await terminalAt(run, run.dir);
  const t = state.terms.get(run.slug);
  if (t && !t.alive) t.first = cmd;
}

/** Open the story's terminal in dir: start one there, or move the one that is running there. */
async function terminalAt(run, dir) {
  if (!state.info?.features?.pty) return api.openTerminal(dir).catch((e) => toast(e.message, 'bad'));
  let s = state.terms.get(run.slug);
  if (s && !s.ended) {
    // Running: move it. Still starting (not yet opened): it opens there.
    if (s.dir !== dir && (s.alive || !s.opened)) {
      if (s.alive) api.termWrite(s.id, `${cdCommand(dir)}\r`);
      s.dir = dir;
    }
  } else {
    if (s) await endTerminal(run.slug);
    s = await startTerminal(run.slug, dir);
  }
  const panel = document.querySelector('section.card.term');
  if (panel) {
    s.panel = { redraw: panel.redrawTerm };
    panel.redrawTerm();
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    s.term.focus();
  }
}

// ---- sign-ins (Settings) -------------------------------------------------------------------------------------------

/** The terminal on the Settings page, for sign-ins: a shell of its own in your home folder, kept like a story's. */
const SIGN_IN_TERM = {
  slug: '~sign-ins', get dir() { return state.info?.home || '.'; },
  intro: 'A shell of your own in your home folder: the sign-ins above run here. Sandbox dashboard opens sbx tui, with every sandbox (Ctrl+C, then Yes, leaves it).',
};

/** What a sandbox's sign-in looks like in a row: a chip's words and tone. */
function signInState(sb) {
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
 * below; you finish the sign-in there, so Stott never sees a password, code or key.
 */
function signInsCard() {
  const pty = Boolean(state.info?.features?.pty);
  const run = (cmd) => (pty ? runInTerminal(SIGN_IN_TERM, cmd) : api.copyText(cmd).then(() => toast('Command copied: run it in a terminal.'), (e) => toast(e.message, 'bad')));
  const docker = h('div.signin-line', h('span.signin-name', 'Docker Sandboxes'), h('span.chip.note', 'Checking…'));
  const claude = h('div.signin-line', h('span.signin-name', 'Claude'), h('span.chip.good', 'Account-wide'),
    h('span.muted.small', 'One sign-in through sbx covers every Claude sandbox. Nothing to do per sandbox.'));
  const stories = h('div.signin-stories', h('p.muted.small', 'Reading your stories…'));
  const card = h('div.card.signins', h('h2', 'Sign-ins'),
    h('p.muted.small', 'Codex and Gemini sign in once in each sandbox, and Muse is installed by hand in each. A sandbox is made the first time its role starts. "Check" asks each sandbox of a story, which starts any that are stopped. Each Sign in button types the command into the terminal below; you finish the sign-in there, so Stott never sees a password, code or key.'),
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

// ---- 6. run board --------------------------------------------------------------------------------------------------

async function tabBoard(body, ctx) {
  const { run } = ctx;
  body.append(h('p.lead', 'The roles, each working alone in its own sandbox and handing over through files in the run folder. Start them in order; any that can\'t start yet tell you why.'));
  // A terminal of your own in the run folder, for what the roles can't do for you: sbx mcp auth, codex login, now-sdk install.
  body.append(termPanel(run));
  const sessions = await api.roleSessions(run.slug);
  const board = { slug: run.slug, run, lanes: {}, installSlot: h('div.install-slot'), agents: null, usage: {} };
  if (state.info?.features?.agents) board.agents = await api.roleAgents().catch(() => null);
  await loadUsage(board);
  body.append(board.installSlot);
  drawInstall(board);
  const grid = h('div.board');
  for (const role of ROLES) {
    if (role === 'developer:test' && !state.info?.features?.installs) continue;
    if (role === 'verifier' && !state.info?.features?.verifier) continue;
    const lane = { role, session: sessions[role], refusal: null, raw: false, el: h('div.lane', { 'data-role': role }) };
    board.lanes[role] = lane;
    drawLane(board, lane);
    grid.append(lane.el);
  }
  body.append(grid);
  state.board = board;
}

/** After the run changed: the step line, the install card, and every lane (a refusal may no longer hold). */
function redrawBoard(board) {
  document.querySelector('ol.steps')?.replaceWith(stepLine(board.run));
  drawInstall(board);
  for (const l of Object.values(board.lanes)) { l.refusal = null; drawLane(board, l); }
}

/**
 * Whether the developer's build waits for a person to install it. The developer can't install from its sandbox when
 * the login has MFA; its result then says needsInstall. The latest developer result (first build or test round)
 * decides, and an install recorded after it settles it (the harness checks the commit when the test round starts).
 */
function installState(run) {
  const results = ['developer', 'developer:test'].map((k) => run.roles?.[k]).filter(Boolean);
  const latest = results.sort((a, b) => String(a.finished).localeCompare(String(b.finished))).at(-1) || null;
  const last = (run.installs || []).at(-1) || null;
  const pending = Boolean(latest?.needsInstall && latest.code === 0 && !latest.problems?.length);
  const needed = pending && !(last && last.at >= latest.finished);
  const test = run.roles?.['developer:test'];
  // Installed, and no test round since: that is next.
  const testNext = pending && !needed && !(test && test.finished >= last.at);
  return { needed, testNext, last };
}

/** The developer's worktree: a sibling of the story worktree that holds the run folder (<root>/story/.kiwi/runs/<slug>). */
function devDir(run) {
  const m = String(run.dir || '').match(/^(.*)([\\/])story[\\/]\.kiwi[\\/]runs[\\/][^\\/]+[\\/]?$/);
  return m ? `${m[1]}${m[2]}dev` : null;
}

function drawInstall(board) {
  const { run } = board;
  const st = installState(run);
  if (st.testNext) {
    board.installSlot.replaceChildren(msg('good', 'Installed', `${st.last.by} installed commit ${st.last.commit.slice(0, 8)} ${when(st.last.at)}. Start the developer's test round below.`));
    return;
  }
  if (!st.needed) { board.installSlot.replaceChildren(); return; }
  const dir = devDir(run);
  const alias = (state.settings?.sdkAlias || '').trim();
  const cmd = `${dir ? `cd "${dir}"\n` : ''}now-sdk install${alias ? ` --auth ${alias}` : ''}`;
  const result = h('div');
  const done = actionButton("I've installed it", 'Recording…', 'primary', async () => {
    result.replaceChildren();
    const name = (state.settings?.signer || '').trim();
    if (!name) { result.replaceChildren(msg('bad', 'Your name is missing', 'Add your name in Settings first: it is recorded with the install.')); return; }
    try {
      const entry = await api.recordInstall(run.slug, { name });
      toast(`Install of ${entry.commit.slice(0, 8)} recorded.`);
      board.run = await api.readRun(run.slug);
      redrawBoard(board);
    } catch (e) {
      result.replaceChildren(msg('bad', e.code === 'DIRTY' ? 'The developer\'s branch has uncommitted changes' : 'The install was not recorded', e.message));
    }
  }, { 'data-action': 'record-install' });
  board.installSlot.replaceChildren(h('div.card.install',
    h('div.kicker', 'Your turn'),
    h('h2', 'Install the build on the instance'),
    h('p', 'The developer changed the app but can\'t install it from its sandbox: an account with MFA has to install from this computer. Run this in a terminal, then tell Stott you have done it.'),
    h('pre.cmd', cmd),
    alias ? null : h('p.muted.small', 'Add your now-sdk login in Settings to have it in the command.'),
    h('div.btn-row', done,
      h('button.btn', { type: 'button', onclick: () => api.copyText(cmd).then(() => toast('Command copied.'), (e) => toast(e.message, 'bad')) }, 'Copy the command'),
      dir ? h('button.btn', { type: 'button', onclick: () => api.showFolder(dir).catch((e) => toast(e.message, 'bad')) }, 'Open the developer\'s folder') : null,
      dir ? h('button.btn', { type: 'button', 'data-action': 'terminal-dev', onclick: () => terminalAt(board.run, dir) }, 'Open a terminal there') : null),
    result,
  ));
}

/** A role's last recorded result (readRun's roles), in words. A role can exit 0 and still have its changes left
 *  uncommitted: the harness lists why in problems. */
function pastText(r) {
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
async function loadUsage(board) {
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

const thousands = (n) => Number(n || 0).toLocaleString('en-GB');

/** One line for a lane: who ran it, how long, the tokens, and the list price or "no price". */
function usageText(u) {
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
  return `Last run${u.agent ? ` on ${agentName(u.agent)}` : ''}: ${bits.join(', ')}`;
}

function laneStatus(board, lane) {
  const s = lane.session;
  const setup = setupProblem(lane);
  if (setup && !(s && ['starting', 'running', 'stopping'].includes(s.status))) return [SETUP_PROBLEMS[setup.code].chip, 'warn'];
  if (s) return s.status === 'finished' && s.result?.sourced === 0 ? STATUS.unsourced : STATUS[s.status] || [s.status, 'plain'];
  const past = board.run.roles[lane.role];
  if (past) return past.limited ? STATUS.limited : past.code !== 0 ? [`Ended with code ${past.code}`, 'bad'] : past.problems?.length ? STATUS.problems : past.sourced === 0 ? STATUS.unsourced : ['Finished', 'good'];
  return ['Not started', 'plain'];
}

/** The agent a lane's role runs on next: what the harness says now, else the role's usual one. */
function laneAgent(board, lane) {
  const r = board.agents?.roles?.[harnessRole(lane.role)];
  if (r) return { current: r.current, default: r.default };
  const usual = USUAL_AGENT[harnessRole(lane.role)] || 'claude';
  return { current: usual, default: usual };
}

/** A sign-in or install the person has to do first: from a refusal, or from the run that stopped on it. */
function setupProblem(lane) {
  const s = lane.session;
  return [lane.refusal, s?.status === 'failed' ? s.error : null].find((e) => e && SETUP_PROBLEMS[e.code]) || null;
}

/** What the verifier waits for: a recorded pull request, and tester-2's qa.md on the merged branch. */
function verifierWaits(run) {
  const w = [];
  if (!run.pr) w.push('a recorded pull request');
  if (run.files?.['qa.md']?.where !== 'pr') w.push('tester-2\'s qa.md on the merged branch');
  return w;
}

async function startLane(board, lane, opts) {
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

function drawLane(board, lane) {
  const info = ROLE_INFO[lane.role];
  const s = lane.session;
  const live = s && ['starting', 'running', 'stopping'].includes(s.status);
  const [statusText, statusKind] = laneStatus(board, lane);
  const past = board.run.roles[lane.role];
  const finished = s ? s.status === 'finished' : past && past.code === 0 && !past.problems?.length && !past.limited;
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
  // The test round writes the developer's usage file too, so only the developer's own lane shows it.
  const used = lane.role === 'developer:test' ? null : board.usage?.[lane.role];
  // The verifier starts once there is a pull request and tester-2's qa.md to check.
  const waits = lane.role === 'verifier' ? verifierWaits(board.run) : [];
  const start = actionButton(s || past ? 'Start again' : 'Start', 'Starting…', 'primary', () => startLane(board, lane), { disabled: live || waits.length > 0, 'data-action': 'start' });
  const startOn = (a, label) => actionButton(label || `Start again on ${agentName(a)}`, 'Starting…', 'primary', () => startLane(board, lane, { agent: a }), { 'data-action': `start-on-${a}` });

  // The picker: which agent this role runs on from now on (setRoleAgent). The test round follows the developer.
  let picker = null;
  if (canSwitch && lane.role !== 'developer:test') {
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
  const stop = live ? actionButton('Stop', 'Stopping…', 'danger', async () => {
    try { await api.stopRole(board.slug, lane.role); } catch (e) { lane.refusal = e; drawLane(board, lane); }
  }, { disabled: s.status === 'stopping', 'data-action': 'stop' }) : null;

  const parts = [];
  const setup = live ? null : setupProblem(lane);
  if (setup) parts.push(setupCard(board, lane, setup, s?.agent || agents.current));
  if (lane.refusal && !setup) {
    const r = REFUSALS[lane.refusal.code] || { title: 'Couldn\'t start' };
    parts.push(h('div.msg.note', { 'data-refusal': lane.refusal.code }, h('h3', r.title), h('p', r.text || lane.refusal.message),
      r.tab ? h('button.btn.small', { type: 'button', onclick: () => go({ name: 'run', slug: board.slug, tab: r.tab }) }, r.button) : null));
  }
  if (s?.error && s.status === 'failed' && !setup) parts.push(msg('bad', 'The role stopped with an error', s.error.message));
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

  const lines = s?.lines || [];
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
    parts.push(h('p.quiet.idle', waits.length ? `Starts once there is ${waits.join(' and ')}.`
      : past ? `Last run${past.agent ? ` on ${agentName(past.agent)}` : ''} ended ${when(past.finished)}. Its output was in an earlier session of the app.` : 'Nothing yet. Press Start when the step before it is done.'));
  }

  lane.el.replaceChildren(
    h('div.lane-head',
      h('div.lane-title', h('span.avatar', { 'aria-hidden': 'true' }, info.mark), h('div', h('h3', info.name), h('span.lane-id', lane.role)), h(`span.chip.${statusKind}`, statusText)),
      h('p.lane-purpose', info.purpose),
      h('div.agent-row',
        h('span.agent', { 'data-agent': live ? ranOn : agents.current }, h('span.agent-logo', { 'aria-hidden': 'true' }),
          live ? `Running on ${agentName(ranOn)}` : `Runs ${agentName(agents.current)}`),
        picker),
      used && !live ? h('p.usage', { 'data-usage': lane.role }, usageText(used)) : null,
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
function setupCard(board, lane, err, agent) {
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
function verdictBox(board) {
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
const MAX_LINES = 3000;
const MAX_FEED_ITEMS = 800;
const EARLIER_NOTE = 'Earlier entries are hidden here. "Show everything" has the last 3,000 lines of output.';

/** Drops the oldest feed entries past the cap, and says so once at the top. */
function trimFeed(log) {
  const note = log.querySelector(':scope > li.earlier');
  let over = log.children.length - (note ? 1 : 0) - MAX_FEED_ITEMS;
  if (over <= 0) return;
  let first = note ? note.nextElementSibling : log.firstElementChild;
  while (over-- > 0 && first) { const next = first.nextElementSibling; first.remove(); first = next; }
  if (!note) log.prepend(h('li.text.earlier', EARLIER_NOTE));
}

function logItem(e) {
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
  if (!lane || !lane.session) return;
  if (p.type === 'line') {
    lane.session.lines.push(p.line);
    if (lane.session.lines.length > MAX_LINES) lane.session.lines.splice(0, lane.session.lines.length - MAX_LINES);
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

// ---- screenshot mode -----------------------------------------------------------------------------------------------

async function findRun(title) {
  const r = (await api.listRuns()).find((x) => x.title === title);
  if (!r) throw new Error(`no demo story called ${title}`);
  return r.slug;
}

const click = (sel) => { const el = document.querySelector(sel); if (!el) throw new Error(`nothing matches ${sel}`); el.click(); };
async function dark() {
  await api.setTheme('dark');
  state.info.theme = 'dark';
  await waitFor(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
}
const laneEl = (role) => document.querySelector(`.lane[data-role="${role}"]`);

const SCREENSHOT_ACTIONS = {
  'settings-dark': async () => {
    await dark();
    await go({ name: 'settings' });
    document.querySelector('.choices').scrollIntoView({ block: 'center' });
  },
  'stories-dark': () => go({ name: 'stories' }),
  'run-overview-dark': async () => {
    await go({ name: 'run', slug: await findRun('Laptop refresh approvals'), tab: 'overview', file: 'acceptance.md' });
    await waitFor(() => { const pre = document.querySelector('.viewer pre'); return pre && pre.textContent !== 'Loading…'; });
  },
  'sign-off-dark': async () => go({ name: 'run', slug: await findRun('Leave balance on the employee portal'), tab: 'criteria' }),
  // The verifier's verdict on the furthest story, then its first start in a new sandbox: not signed in yet.
  'board-verifier': async () => {
    await go({ name: 'run', slug: await findRun('Laptop refresh approvals'), tab: 'board' });
    (laneEl('verifier') || document.querySelector('.board')).scrollIntoView({ block: 'start' });
  },
  'verifier-sign-in': async () => {
    await go({ name: 'run', slug: await findRun('Laptop refresh approvals'), tab: 'board' });
    const lane = laneEl('verifier');
    if (!lane) { document.querySelector('.board').scrollIntoView({ block: 'start' }); return; }
    lane.querySelector('[data-action="start"]').click();
    await waitFor(() => laneEl('verifier').querySelector('[data-setup]'), 20_000);
    laneEl('verifier').querySelector('[data-setup]').scrollIntoView({ block: 'center' });
  },
  // Settings' sign-ins: the furthest story's sandboxes, asked. A harness without sandboxesOf has no card: Agents then.
  'sign-ins': async () => {
    await go({ name: 'settings' });
    if (!state.info?.features?.sandboxes) { (document.querySelector('.agent-list') || $main).scrollIntoView({ block: 'center' }); return; }
    const card = await waitFor(() => document.querySelector('.signins'), 20_000);
    const story = await waitFor(() => [...card.querySelectorAll('.signin-story')].find((s) => /Laptop/.test(s.textContent) && s.querySelector('[data-action="check-sign-ins"]:not([hidden])')), 20_000).catch(() => null);
    if (story) {
      story.querySelector('[data-action="check-sign-ins"]').click();
      await waitFor(() => /Checked/.test(story.textContent), 20_000);
      story.scrollIntoView({ block: 'center' });
    } else card.scrollIntoView({ block: 'start' });
  },
  'board-dark': async () => {
    await go({ name: 'run', slug: await findRun('Clearer label on the equipment form'), tab: 'board' });
    laneEl('tester-2').querySelector('[data-action="start"]').click();
    await waitFor(() => laneEl('tester-2').querySelector('[data-refusal]'));
    document.querySelector('.board').scrollIntoView({ block: 'start' });
  },
  setup: async () => { await go({ name: 'setup' }); await waitFor(() => document.querySelector('.check')); },
  settings: () => go({ name: 'settings' }),
  'new-story': async () => {
    await go({ name: 'new' });
    document.getElementById('story-title').value = 'Desk booking for hybrid teams';
    document.getElementById('story-text').value = 'As a team lead I want my team to book desks for the days they come in, so that we sit together.\n\nOffice rules: https://example.org/workplace/desk-policy';
  },
  stories: () => go({ name: 'stories' }),
  'run-overview': async () => {
    await go({ name: 'run', slug: await findRun('Laptop refresh approvals'), tab: 'overview', file: 'acceptance.md' });
    await waitFor(() => { const pre = document.querySelector('.viewer pre'); return pre && pre.textContent !== 'Loading…'; });
  },
  'crawl-brief': async () => go({ name: 'run', slug: await findRun('Equipment for new starters'), tab: 'brief' }),
  'crawl-brief-refused': async (step) => {
    const editor = document.getElementById('brief-text');
    editor.value = editor.value.replace('Module: <the ServiceNow module>', `Module: Service Catalog. ${step.text}`);
    editor.dispatchEvent(new Event('input'));
    click('#brief-confirm');
    await waitFor(() => document.querySelector('#brief-result .msg.bad'));
    document.getElementById('brief-result').scrollIntoView({ block: 'center' });
  },
  'sign-off': async () => go({ name: 'run', slug: await findRun('Leave balance on the employee portal'), tab: 'criteria' }),
  'sign-off-empty': async () => go({ name: 'run', slug: await findRun('Equipment for new starters'), tab: 'criteria' }),
  'board-running': async () => {
    await go({ name: 'run', slug: await findRun('Clearer label on the equipment form'), tab: 'board' });
    laneEl('requirements').querySelector('[data-action="start"]').click();
    await waitFor(() => laneEl('requirements').classList.contains('running'));
    laneEl('developer').querySelector('[data-action="start"]').click();
    laneEl('tester-2').querySelector('[data-action="start"]').click();
    await waitFor(() => laneEl('developer').querySelector('[data-refusal]') && laneEl('tester-2').querySelector('[data-refusal]'));
    await waitFor(() => laneEl('requirements').querySelectorAll('.log li').length >= 7);
    document.querySelector('.board').scrollIntoView({ block: 'start' });
  },
  'board-refusal': async () => {
    await waitFor(() => /Finished/.test(laneEl('requirements').querySelector('.chip').textContent), 60_000);
    await sleep(300);
    laneEl('tester-2').querySelector('[data-action="start"]').click();
    laneEl('reviewer').querySelector('[data-action="start"]').click();
    await waitFor(() => laneEl('tester-2').querySelector('[data-refusal]') && laneEl('reviewer').querySelector('[data-refusal]'));
    $main.scrollTop = $main.scrollHeight;
  },
  'board-finished': async () => {
    await go({ name: 'run', slug: await findRun('Clearer label on the equipment form'), tab: 'board' });
    document.querySelector('.board').scrollIntoView({ block: 'start' });
  },
  'setup-fixed': async () => {
    await go({ name: 'setup' });
    for (const id of ['register-mcp-kiwi-sn-bench', 'register-mcp-kiwi-sn-tester']) {
      await waitFor(() => document.querySelector(`[data-fix="${id}"]`));
      click(`[data-fix="${id}"]`);
      await waitFor(() => !document.querySelector(`[data-fix="${id}"]`) && document.querySelector('.check'));
    }
  },
};

api.onScreenshotStep(async (step) => {
  try {
    await started;
    await SCREENSHOT_ACTIONS[step.action](step);
    await sleep(150);
    // Let the compositor draw the new state before the main process captures it.
    await Promise.race([new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))), sleep(500)]);
    api.screenshotReady({ name: step.name });
  } catch (e) {
    api.screenshotReady({ name: step.name, error: e.message });
  }
});

// ---- start ---------------------------------------------------------------------------------------------------------

const started = (async () => {
  try {
    state.info = await api.info();
    state.settings = await api.loadSettings().catch(() => null);
    await refreshRunCount();
    if (!state.info.screenshot) await go({ name: state.runCount ? 'stories' : 'setup' });
    else navItems();
  } catch (e) {
    $main.replaceChildren(h('div.page', msg('bad', 'Stott could not start', e.message)));
  }
})();
