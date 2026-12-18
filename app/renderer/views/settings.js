// ---- settings ----------------------------------------------------------------------------------------------------
import { api } from '../api.js';
import { actionButton, h, msg, title, toast } from '../dom.js';
import { state } from '../state.js';
import { setSounds, soundsOn } from '../kiwi.js';
import { signInsCard } from './sign-ins.js';
import { CHECKERS, ROLE_INFO, agentName, agentOption } from '../words.js';

export async function viewSettings(page) {
  page.append(title('Your setup', 'Settings'), h('p.lead', 'Where kiwistack finds the app and keeps each story\'s work, and the name it records when you check or sign off something.'));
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
    'sdkAlias' in s ? text('sdkAlias', 'Your now-sdk login', 'The auth alias you install with: now-sdk install --auth <alias>. It goes into the install command kiwistack shows you.', 'For example: dev-admin') : null,
    h('h2', 'Folders'),
    folder('appRepo', 'App repository', 'The Git repository of the ServiceNow app that the stories change.'),
    folder('worktrees', 'Story work folder', 'Where kiwistack keeps each story\'s branches while it runs. Keep it outside the app repository, and free of commas.'),
    folder('kiwiRoot', 'Engine folder', 'The SnowDev engine kiwistack runs on (its harness and roles). Change it only if you moved it.'),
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
  const sounds = h('input', { type: 'checkbox', checked: soundsOn(), id: 'sound-toggle' });
  sounds.addEventListener('change', () => setSounds(sounds.checked));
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
    h('p.muted.small', 'Dark is seed black with kiwi greens; light is kiwi-core cream with kiwi greens. "Same as Windows" follows the colour mode in Windows settings.'),
    themeStatus,
    h('label.toggle', { for: 'sound-toggle' }, sounds, h('span',
      h('strong', 'Kiwi sounds'),
      h('span.field-help', 'A squish when you press a button, a slosh when you change screens or a role starts, a juicy pop when a role finishes and a squelch when one ends badly. Saved on this computer.')))));

  // Windows notifications for a role that ends while kiwistack is in the background (main.mjs).
  const notify = h('input', { type: 'checkbox', checked: info.notifications !== false, id: 'notify-toggle' });
  const notifyStatus = h('div');
  notify.addEventListener('change', async () => {
    notifyStatus.replaceChildren();
    try { state.info.notifications = await api.setNotifications(notify.checked); } catch (e) {
      notify.checked = !notify.checked;
      notifyStatus.replaceChildren(msg('bad', null, e.message));
    }
  });
  page.append(h('div.card',
    h('h2', 'While kiwistack is in the background'),
    h('label.toggle', { for: 'notify-toggle' }, notify, h('span',
      h('strong', 'Tell me when a role finishes or needs me'),
      h('span.field-help', 'A Windows notification when a role or the merge ends while kiwistack isn\'t the window in front. Clicking it opens the story\'s Roles tab. The taskbar button shows a moving bar while anything runs, and turns red when something ends badly, either way.'))),
    notifyStatus));
  if (info.notifyBlocked) notifyStatus.replaceChildren(msg('note', 'Windows has notifications turned off', 'A notification kiwistack sent was held back by Windows\' own settings. Turn notifications on in Windows Settings, System, Notifications, if you want them. The taskbar button still shows progress.'));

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
