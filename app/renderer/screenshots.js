// ---- screenshot mode -----------------------------------------------------------------------------------------------
import { $main, api } from './api.js';
import { started } from './app.js';
import { sleep, title, waitFor } from './dom.js';
import { go } from './nav.js';
import { state } from './state.js';

export async function findRun(title) {
  const r = (await api.listRuns()).find((x) => x.title === title);
  if (!r) throw new Error(`no demo story called ${title}`);
  return r.slug;
}

export const click = (sel) => { const el = document.querySelector(sel); if (!el) throw new Error(`nothing matches ${sel}`); el.click(); };
export async function dark() {
  await api.setTheme('dark');
  state.info.theme = 'dark';
  await waitFor(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
}
export const laneEl = (role) => document.querySelector(`.lane[data-role="${role}"]`);

export const SCREENSHOT_ACTIONS = {
  'settings-dark': async () => {
    await dark();
    await go({ name: 'settings' });
    document.querySelector('.choices').scrollIntoView({ block: 'center' });
  },
  'stories-dark': () => go({ name: 'stories' }),
  'run-overview-dark': async () => {
    await go({ name: 'run', slug: await findRun('Laptop refresh approvals'), tab: 'overview', file: 'acceptance.md' });
    await waitFor(() => document.querySelector('.viewer .viewer-body') || [...document.querySelectorAll('.viewer pre')].some((p) => p.textContent !== 'Loading…'));
  },
  'sign-off-dark': async () => go({ name: 'run', slug: await findRun('Leave balance on the employee portal'), tab: 'criteria' }),
  // The verifier's verdict on the furthest story, then its first start in a new sandbox: not signed in yet.
  // Steps 4 to 8 on the furthest story: the pull request card, then the reviewer, the proof check and the post's
  // confirm, then the fix rounds.
  'pull-request': async () => {
    await go({ name: 'run', slug: await findRun('Laptop refresh approvals'), tab: 'board' });
    (document.getElementById('pr-card') || document.querySelector('.board')).scrollIntoView({ block: 'start' });
  },
  'proof-check': async () => {
    await go({ name: 'run', slug: await findRun('Laptop refresh approvals'), tab: 'board' });
    if (!document.getElementById('gate-card')) { document.querySelector('.board').scrollIntoView({ block: 'start' }); return; }
    laneEl('reviewer').querySelector('[data-action="start"]').click();
    await waitFor(() => /Finished/.test(laneEl('reviewer')?.querySelector('.chip')?.textContent || ''), 30_000);
    await waitFor(() => document.querySelector('[data-action="run-gate"]:not([disabled])'));
    click('[data-action="run-gate"]');
    await waitFor(() => document.querySelector('[data-gate]'));
    click('[data-action="post-review"]');
    await waitFor(() => document.querySelector('.msg.confirm'));
    document.querySelector('.steps-slot').scrollIntoView({ block: 'start' });
  },
  'fix-rounds': async () => {
    await go({ name: 'run', slug: await findRun('Laptop refresh approvals'), tab: 'board' });
    (laneEl('developer:fix') || document.querySelector('.board')).scrollIntoView({ block: 'start' });
  },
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
    await waitFor(() => document.querySelector('.viewer .viewer-body') || [...document.querySelectorAll('.viewer pre')].some((p) => p.textContent !== 'Loading…'));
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
  'instance-check': async () => {
    await go({ name: 'run', slug: await findRun('Equipment for new starters'), tab: 'board' });
    laneEl('instance-check').querySelector('[data-action="start"]').click();
    await waitFor(() => /Finished/.test(laneEl('instance-check').querySelector('.chip').textContent), 60_000);
    await go({ name: 'run', slug: await findRun('Equipment for new starters'), tab: 'brief' });
    await waitFor(() => /Release family: Australia/.test(document.getElementById('brief-text')?.value || ''));
  },
  // Auto-advance on the furthest story: what it would act as and on, before it is turned on (nothing is turned on).
  'auto-advance': async () => {
    await go({ name: 'run', slug: await findRun('Laptop refresh approvals'), tab: 'board' });
    const on = document.querySelector('[data-action="auto-on"]');
    if (!on) { document.querySelector('.board').scrollIntoView({ block: 'start' }); return; }
    on.click();
    await waitFor(() => document.querySelector('[data-auto="confirm"]'), 20_000);
    document.querySelector('.auto-slot').scrollIntoView({ block: 'start' });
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
