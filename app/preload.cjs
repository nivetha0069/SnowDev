// The only bridge between the screens and the harness: a small window.snowdev API over IPC. Every call resolves
// { ok, value } or { ok: false, code, message }, never rejects: an Error crossing the context bridge loses its code,
// so the renderer turns a failure into an Error itself (renderer/app.js, `api`).
const { contextBridge, ipcRenderer } = require('electron');

const unwrap = (promise) => promise;

const call = (name, ...args) => unwrap(ipcRenderer.invoke('harness', name, args));

contextBridge.exposeInMainWorld('snowdev', {
  info: () => unwrap(ipcRenderer.invoke('info')),
  setDemo: (on) => unwrap(ipcRenderer.invoke('set-demo', Boolean(on))),
  setTheme: (theme) => unwrap(ipcRenderer.invoke('set-theme', String(theme))),
  setNotifications: (on) => unwrap(ipcRenderer.invoke('set-notifications', Boolean(on))),

  loadSettings: () => call('loadSettings'),
  saveSettings: (partial) => call('saveSettings', partial),
  checkSetup: () => call('checkSetup'),
  applyFix: (id) => call('applyFix', id),
  createRun: (opts) => call('createRun', opts),
  listRuns: () => call('listRuns'),
  readRun: (slug) => call('readRun', slug),
  readRunFile: (slug, name) => call('readRunFile', slug, name),
  checkCrawlBrief: (slug, opts) => call('checkCrawlBrief', slug, opts),
  readAcceptance: (slug) => call('readAcceptance', slug),
  saveAcceptance: (slug, text) => call('saveAcceptance', slug, text),
  signOff: (slug, opts) => call('signOff', slug, opts),
  recordInstall: (slug, opts) => call('recordInstall', slug, opts),
  recordPr: (slug, opts) => call('recordPr', slug, opts),
  runGate: (slug) => call('runGate', slug),
  allowRound: (slug, opts) => call('allowRound', slug, opts),
  // A public comment on the pull request: url is the one the person confirmed.
  postReview: (slug, url) => unwrap(ipcRenderer.invoke('post-review', String(slug), String(url))),
  savedLogs: (slug) => unwrap(ipcRenderer.invoke('saved-logs', String(slug))),
  savedLog: (slug, role) => unwrap(ipcRenderer.invoke('saved-log', String(slug), String(role))),

  startRole: (slug, role, opts) => unwrap(ipcRenderer.invoke('start-role', slug, role, opts || {})),
  roleAgents: () => call('roleAgents'),
  setRoleAgent: (role, agent) => call('setRoleAgent', role, agent),
  setRunModel: (slug, role, model) => call('setRunModel', slug, role, model),
  sandboxesOf: (slug, opts) => call('sandboxesOf', String(slug), { check: Boolean(opts?.check) }),
  stopRole: (slug, role) => unwrap(ipcRenderer.invoke('stop-role', slug, role)),
  roleSessions: (slug) => unwrap(ipcRenderer.invoke('role-sessions', slug)),
  installTarget: (slug, opts) => call('installTarget', String(slug), { tree: opts?.tree === 'pr' ? 'pr' : 'dev' }),
  autoTargets: (slug) => unwrap(ipcRenderer.invoke('auto-targets', String(slug))),
  setAutoAdvance: (slug, opts) => unwrap(ipcRenderer.invoke('set-auto-advance', String(slug), opts || {})),
  autoStatus: (slug) => unwrap(ipcRenderer.invoke('auto-status', String(slug))),
  onAuto: (fn) => {
    const listener = (_e, payload) => fn(payload);
    ipcRenderer.on('auto', listener);
    return () => ipcRenderer.removeListener('auto', listener);
  },
  onRole: (fn) => {
    const listener = (_e, payload) => fn(payload);
    ipcRenderer.on('role', listener);
    return () => ipcRenderer.removeListener('role', listener);
  },

  // A notification was clicked: open that story.
  onOpenRun: (fn) => {
    const listener = (_e, payload) => fn(payload);
    ipcRenderer.on('open-run', listener);
    return () => ipcRenderer.removeListener('open-run', listener);
  },

  pickFolder: (opts) => unwrap(ipcRenderer.invoke('pick-folder', opts || {})),
  openStoryFile: () => unwrap(ipcRenderer.invoke('open-story-file')),
  showFolder: (path) => unwrap(ipcRenderer.invoke('show-folder', path)),
  openTerminal: (path, dashboard = false) => unwrap(ipcRenderer.invoke('open-terminal', path, dashboard === true)),
  termOpen: (dir, cols, rows) => unwrap(ipcRenderer.invoke('term-open', dir, cols, rows)),
  termWrite: (id, data) => ipcRenderer.send('term-write', id, String(data)),
  termResize: (id, cols, rows) => ipcRenderer.send('term-resize', id, cols, rows),
  termClose: (id) => unwrap(ipcRenderer.invoke('term-close', id)),
  onTerm: (fn) => {
    const listener = (_e, payload) => fn(payload);
    ipcRenderer.on('term', listener);
    return () => ipcRenderer.removeListener('term', listener);
  },
  copyText: (text) => unwrap(ipcRenderer.invoke('copy-text', String(text))),

  // Screenshot mode only: the main process tells the screens which state to show next.
  onScreenshotStep: (fn) => ipcRenderer.on('screenshot-step', (_e, step) => fn(step)),
  screenshotReady: (msg) => ipcRenderer.send('screenshot-ready', msg),
});
