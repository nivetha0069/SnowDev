// ---- 4. stories and one run --------------------------------------------------------------------------------------
import { api } from '../api.js';
import { h, msg, size, title, when } from '../dom.js';
import { go } from '../nav.js';
import { state } from '../state.js';
import { installState, modelLabel, pastText, tabBoard } from './board.js';
import { tabBrief } from './brief.js';
import { afterBuild } from '../steps.js';
import { renderDiff, renderMarkdown } from '../markdown.js';
import { rollup, rollupText, verdictPills } from '../verdicts.js';
import { tabCriteria } from './criteria.js';
import { ROLE_INFO, STAGES, TREE_NAMES, agentName, roleName, stageIndex, stageInfo, stageLabel } from '../words.js';

export function miniSteps(stage) {
  const at = stageIndex(stage);
  return h('div.mini-steps', { 'aria-hidden': 'true' }, STAGES.map((s, i) => h(`span${stage === 'gated' && i === at ? '.bad' : i < at || stage === 'done' ? '.done' : i === at ? '.now' : ''}`)));
}

/** "Good afternoon," and the first name, for the two lines of the heading. */
export function greeting() {
  const hour = new Date().getHours();
  const part = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const name = (state.settings?.signer || '').trim().split(/\s+/)[0];
  return name ? [`${part},`, name] : [part, null];
}

export function stageChip(stage) {
  const kind = stage === 'done' ? 'good' : stage === 'gated' ? 'bad' : stage === 'criteria' ? 'note' : 'plain';
  return h(`span.chip.${kind}`, stageLabel(stage));
}

export async function viewStories(page) {
  const lead = h('p.lead', 'Every story kiwistack has started, newest first.');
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
    const hidden = hiddenStories().has(r.slug);
    const hide = h('button.link.small.hide-run', {
      type: 'button', 'data-hide': r.slug, 'aria-label': `${hidden ? 'Show' : 'Hide'} ${r.title}`,
      onclick: () => { setHidden(r.slug, !hidden); draw(); },
    }, hidden ? 'Show' : 'Hide');
    return h('li', b, hide);
  };

  // Search, a filter, and stories you have hidden: the list stays usable as stories pile up.
  const f = state.storiesFilter ||= { text: '', show: 'all', hidden: false };
  const running = (slug) => [...state.running].some(([k, v]) => k.startsWith(`${slug}/`) && ['starting', 'running', 'stopping'].includes(v));
  const FILTERS = [['all', 'All'], ['you', 'Needs you'], ['running', 'Running'], ['done', 'Done']];
  const test = { all: () => true, you: (r) => r.stage === 'criteria', running: (r) => running(r.slug), done: (r) => r.stage === 'done' };
  const search = h('input', { type: 'search', id: 'story-search', value: f.text, placeholder: 'Search by title', 'aria-label': 'Search the stories by title' });
  const filters = h('div.filters', { role: 'group', 'aria-label': 'Show' });
  const list = h('ul.runs');
  const foot = h('p.muted.small.runs-foot');
  function draw() {
    const words = f.text.trim().toLowerCase();
    const gone = hiddenStories();
    const match = (r) => test[f.show](r) && (!words || `${r.title} ${r.slug}`.toLowerCase().includes(words));
    const shown = runs.filter((r) => match(r) && (f.hidden || !gone.has(r.slug)));
    const hiddenHere = runs.filter((r) => match(r) && gone.has(r.slug)).length;
    filters.replaceChildren(...FILTERS.map(([id, label]) => h('button.filter', {
      type: 'button', 'aria-pressed': f.show === id ? 'true' : 'false', 'data-filter': id,
      onclick: () => { f.show = id; draw(); },
    }, label, h('span.count', String(runs.filter((r) => test[id](r) && !gone.has(r.slug)).length)))));
    list.replaceChildren(...shown.map(row));
    if (!shown.length) list.append(h('li.none', words ? `No story matches "${f.text.trim()}".` : 'No stories here.'));
    foot.replaceChildren(hiddenHere || (f.hidden && gone.size) ? h('button.link.small', { type: 'button', id: 'toggle-hidden', onclick: () => { f.hidden = !f.hidden; draw(); } },
      f.hidden ? 'Leave the hidden stories out' : `Show the ${hiddenHere} hidden ${hiddenHere === 1 ? 'story' : 'stories'}`) : '');
  }
  search.addEventListener('input', () => { f.text = search.value; draw(); });
  page.append(h('div.runs-tools', search, filters), list, foot);
  draw();
}

/** Stories hidden from the list, kept on this computer (localStorage). Hiding changes nothing in the story. */
// Named when the app was called Stott; kept, so stories hidden then stay hidden.
const HIDDEN_KEY = 'stott.hiddenStories';
function hiddenStories() {
  try { return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]').filter((x) => typeof x === 'string')); } catch { return new Set(); }
}
function setHidden(slug, on) {
  const s = hiddenStories();
  if (on) s.add(slug); else s.delete(slug);
  try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...s])); } catch { /* storage full or off: the list just won't remember */ }
}

export const briefIsChecked = (text) => /^Checked by:[ \t]*\S[^\n]*\d{4}-\d{2}-\d{2}/m.test(text || '');

export async function viewRun(page, route) {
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
  // A tab list as WAI-ARIA describes it: one tab stop, the arrow keys, Home and End move between the tabs.
  const ids = tabs.map(([id]) => id);
  const tablist = h('div.tabs', { role: 'tablist', 'aria-label': 'This story' }, tabs.map(([id, label, dot]) => h('button', {
    type: 'button', role: 'tab', id: `tab-${id}`, 'aria-selected': id === tab ? 'true' : 'false', 'aria-controls': 'tab-panel',
    tabindex: id === tab ? '0' : '-1', 'data-tab': id,
    onclick: () => go({ name: 'run', slug: run.slug, tab: id }),
  }, label, dot ? h('span.dot', { title: 'Needs you' }) : null)));
  tablist.addEventListener('keydown', (e) => {
    const i = ids.indexOf(tab);
    const next = { ArrowRight: ids[(i + 1) % ids.length], ArrowLeft: ids[(i - 1 + ids.length) % ids.length], Home: ids[0], End: ids.at(-1) }[e.key];
    if (!next) return;
    e.preventDefault();
    go({ name: 'run', slug: run.slug, tab: next });
  });
  page.append(tablist);
  const body = h('div', { role: 'tabpanel', id: 'tab-panel', 'aria-labelledby': `tab-${tab}` });
  page.append(body);
  await ({ overview: tabOverview, brief: tabBrief, criteria: tabCriteria, board: tabBoard }[tab] || tabOverview)(body, ctx, route);
}

export function stepLine(run) {
  const at = stageIndex(run.stage);
  return h('ol.steps', { 'aria-label': `Step ${at + 1} of ${STAGES.length}: ${stageLabel(run.stage)}` }, STAGES.map((s, i) => {
    const cls = run.stage === 'gated' && i === at ? 'failed' : i < at ? 'done' : i === at ? 'current' : '';
    const label = run.stage === 'gated' && i === at ? 'Proof check failed' : s.id === 'crawled' && !run.crawl ? 'Research skipped' : s.label;
    return h(`li${cls ? `.${cls}` : ''}`, { 'aria-current': i === at ? 'step' : null }, h('span.bubble', { 'aria-hidden': 'true' }, run.stage === 'gated' && i === at ? '!' : String(i + 1)), h('span.step-label', label));
  }));
}

export function alertIn(page, e) {
  page.prepend(msg('bad', null, e.message));
}

export function nextStep(ctx) {
  const { run, brief } = ctx;
  const to = (tab, label) => h('button.btn.primary', { type: 'button', onclick: () => go({ name: 'run', slug: run.slug, tab }) }, label);
  switch (run.stage) {
    case 'new':
      // The instance check comes first: it writes the release and products into the brief, which then needs checking.
      if (run.crawl && state.info?.features?.instanceCheck) return ['Run the instance check', 'It reads the instance\'s release and installed ServiceNow products, reading only, and puts the ones this story needs in the crawl brief. Then you check the brief and start the crawler.', to('board', 'Open Roles')];
      if (run.crawl && !briefIsChecked(brief)) return ['Check the crawl brief', 'The crawler sees only this short brief, so make sure nothing private is in it, then tick it off.', to('brief', 'Open the crawl brief')];
      if (run.crawl) return ['Start the web research', 'The brief is checked. Start the crawler on the Roles tab.', to('board', 'Open Roles')];
      return ['Start the requirements role', 'Web research is off for this story, so the requirements role goes first. It reads the instance and writes the acceptance criteria.', to('board', 'Open Roles')];
    case 'instance-checked':
      if (run.crawl && !briefIsChecked(brief)) return ['Check the crawl brief', 'The instance check added the release and the products this story needs. The crawler sees only this brief, so make sure nothing private is in it, then tick it off.', to('brief', 'Open the crawl brief')];
      if (run.crawl) return ['Start the web research', 'The brief is checked. Start the crawler on the Roles tab.', to('board', 'Open Roles')];
      return ['Start the requirements role', 'Web research is off for this story, so the requirements role goes next. It reads the instance and writes the acceptance criteria.', to('board', 'Open Roles')];
    case 'crawled': return ['Start the requirements role', 'The web research is done. The requirements role reads it with the instance and writes the acceptance criteria.', to('board', 'Open Roles')];
    case 'criteria': return ['Read the criteria and sign off', 'Answer the open questions, change what is wrong, then sign off. Nothing is built before that.', to('criteria', 'Open the criteria')];
    case 'signed-off': return ['Start the developer and the tester', 'They work at the same time on separate branches. The tester writes tests from the criteria without seeing the build.', to('board', 'Open Roles')];
    case 'building': case 'testing': case 'reviewing': case 'gated': case 'done': {
      if (installState(run).needed) return ['Install the build, then run the test round', 'The developer built the story but can\'t install it from its sandbox. Install it from this computer, tell kiwistack, then start the developer\'s test round.', to('board', 'Open Roles')];
      const f = state.info?.features || {};
      // A harness without steps 4 to 8: they run from its command line.
      if (!f.steps) return OLD_STEPS[run.stage](run, to);
      const file = (name, label) => h('button.btn.primary', { type: 'button', onclick: () => go({ name: 'run', slug: run.slug, tab: 'overview', file: name }) }, label);
      const roles = to('board', 'Open Roles');
      switch (afterBuild(run, { postReview: Boolean(f.postReview) }).step) {
        case 'building': return ['Building and writing tests', 'The developer and tester 1 work at the same time on separate branches. When both have finished, merge their branches on the Roles tab.', roles];
        case 'merge': return ['Merge the two branches', 'The developer and tester 1 have finished. Merge their branches into the pull request branch and build it, on the Roles tab. It runs on this computer.', roles];
        case 'merge-again': return ['Merge again', 'There is work since the last merge: a fix round or a new build. Merge again, so the pull request branch has it.', roles];
        case 'install-pr': return ['Install the merged build', 'Install the pull request branch on the instance from this computer, tell kiwistack on the Roles tab, then start tester 2.', roles];
        case 'tester-2': return ['Start tester 2', 'Tester 2 runs the acceptance tests against the merged build and writes qa.md.', roles];
        case 'record-pr': return ['Open the pull request', 'Push the pull request branch, open a pull request from it, and record its link on the Roles tab. If tester 2\'s qa.md lists failures, run the fix rounds and merge again first.', roles];
        case 'record-pr-again': return ['Record the pull request again', 'The branch was merged again after the pull request was recorded. Push it, then record the pull request again, so the reviewer reads the current diff.', roles];
        case 'reviewer': return ['Start the reviewer', 'The reviewer reads the pull request and checks security and quality, on a different model from the developer.', roles];
        case 'gate': return ['Run the proof check', 'The reviewer has written review.md. Run the proof check on the Roles tab: it writes gate.txt.', roles];
        case 'gated': return ['The proof check found problems', 'gate.txt lists what is missing. Run the fix rounds on the Roles tab, merge again, and take the story through the steps after it.', run.files?.['gate.txt'] ? file('gate.txt', 'Read gate.txt') : roles];
        case 'post-review': return ['Post the review on the pull request', 'Everything passed. Post the reviewer\'s verdicts as a comment on the pull request, from the Roles tab. Then a person reviews the pull request and merges it.', roles];
        default: return ['Ready for review', 'Everything passed. A person can now review the pull request and merge it.', null];
      }
    }
    default: return [stageLabel(run.stage), '', null];
  }
}

/** Steps 4 to 8 with a harness that can't run them from the app: they run from its command line. */
const OLD_STEPS = {
  building: (run, to) => ['Building and writing tests', `When both have finished, merge their branches from the command line: node harness/cli.mjs merge ${run.slug}.`, to('board', 'Open Roles')],
  testing: (run, to) => ['Testing', 'The tester is proving the build. The reviewer goes next.', to('board', 'Open Roles')],
  reviewing: (run, to) => ['Reviewing', 'The reviewer is checking the build. Then the proof check runs.', to('board', 'Open Roles')],
  gated: () => ['The proof check found problems', 'Open gate.txt below to see what is missing. A developer fix round goes next.', null],
  done: () => ['Ready for review', 'Everything passed. A person can now review the pull request and merge it.', null],
};

export async function tabOverview(body, ctx, route) {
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

  // What the review files say, one pill each, and what the roles have used.
  const review = ['qa.md', 'review.md', 'security.md', 'slop.md'].filter((f) => run.files[f]);
  if (review.length || run.gate) {
    const card = h('div.card.verdicts', { id: 'verdicts' }, h('div.kicker', 'What the checks say'), h('p.muted.small', 'Reading the files…'));
    body.append(card);
    Promise.all(review.map((f) => api.readRunFile(run.slug, f).then((t) => [f, t], () => [f, null]))).then((pairs) => {
      const pills = verdictPills(run, Object.fromEntries(pairs.filter(([, t]) => t != null)));
      card.replaceChildren(h('div.kicker', 'What the checks say'), h('ul.pills', pills.map((p) => h('li',
        h(`button.pill.${p.kind}`, { type: 'button', 'data-pill': p.id, 'data-kind': p.kind, disabled: !p.file, onclick: () => p.file && openFile(p.file) },
          h('span.pill-label', p.label), h('span.pill-text', p.text))))),
        h('p.muted.small', 'As each file states it. Only the proof check (gate.txt) decides whether the story passes.'));
    }).catch((e) => card.replaceChildren(msg('bad', null, e.message)));
  }
  const usageFiles = Object.keys(run.files).filter((f) => /^usage-.+\.json$/.test(f));
  if (usageFiles.length) {
    const line = h('p.small.rollup', { id: 'rollup' });
    body.append(line);
    const agents = state.info?.features?.agents ? api.roleAgents().catch(() => null) : Promise.resolve(null);
    Promise.all([agents, ...usageFiles.map((f) => api.readRunFile(run.slug, f).then((t) => [f, JSON.parse(t)], () => [f, null]))]).then(([ra, ...pairs]) => {
      line.textContent = rollupText(rollup(Object.fromEntries(pairs.filter(([, u]) => u))), (id) => modelLabel(ra, id)) || '';
    });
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
      // Markdown and the diff are shown formatted (markdown.js: text nodes only); the raw text is a click away.
      const kind = /\.md$/i.test(name) ? 'md' : /\.(patch|diff)$/i.test(name) ? 'diff' : null;
      const toggle = kind ? h('button.link.small.on-hero', { type: 'button', 'data-action': 'raw-toggle' }, 'Show the raw text') : null;
      viewer.replaceChildren(h('div.viewer-head', h('strong.mono', name), h('span.viewer-tools', h('span.muted.small', `on the ${TREE_NAMES[f.where] || f.where}`), toggle)), h('pre', 'Loading…'));
      try {
        const text = await api.readRunFile(run.slug, name);
        const formatted = () => (kind === 'md' ? renderMarkdown(text) : renderDiff(text));
        let raw = !kind;
        const show = () => {
          viewer.lastChild.replaceWith(raw ? h('pre', text) : h('div.viewer-body', formatted()));
          if (toggle) toggle.textContent = raw ? 'Show it formatted' : 'Show the raw text';
        };
        toggle?.addEventListener('click', () => { raw = !raw; show(); });
        show();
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
        h('dt', roleName(role)),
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
export function storiesIn(text) {
  return [...String(text).matchAll(/^##[ \t]+(S\d+)\b[ \t.:)\-–—]*(.*)$/gm)].map((m) => ({ id: m[1], title: m[2].trim() || m[1] }));
}

/** The items under "## Not in this story" in acceptance.md: what the requirements role says won't be built. */
export function notInStory(text) {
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

export function order(name) {
  const flow = ['scope.md', 'stories.md', 'TASK.md', 'goal.md', 'instance.md', 'instance.json', 'crawl-brief.md', 'requirements.md', 'recon.md', 'domain.md', 'decisions.md', 'acceptance.md', 'build.md', 'tests.md', 'qa.md', 'review.md', 'security.md', 'slop.md', 'verify.md', 'fixes.md', 'gate.txt'];
  const i = flow.indexOf(name);
  return i < 0 ? flow.length : i;
}
