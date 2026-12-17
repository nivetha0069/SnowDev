// kiwistack desktop app, main process. All logic is the harness's (harness/API.md); this file opens the window, keeps
// the renderer locked down, and passes calls over IPC to src/backend.mjs.
//
//   electron .                   the real harness, on this machine's settings
//   electron . --demo            demo mode: a temporary home and app repo, and a fake sbx (src/demo.mjs)
//   electron . --screenshot DIR  demo mode, capture every screen into DIR as PNG, then quit
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, Notification, screen, session, shell } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createBackend } from './src/backend.mjs';
import { autoNotice, roleNotice } from './src/notices.mjs';
import { SCREENSHOT_STEPS } from './src/screenshot-steps.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const INDEX = join(HERE, 'renderer', 'index.html');
// The window and taskbar icon: kiwistack's mark on its tile (icons/, made from icons/icon.svg).
const ICON = join(HERE, 'icons', process.platform === 'win32' ? 'icon.ico' : 'icon.png');

function parseArgs(argv) {
  const out = { demo: false, screenshot: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--demo') out.demo = true;
    else if (argv[i] === '--screenshot') out.screenshot = argv[++i] || 'screenshots';
    else if (argv[i].startsWith('--screenshot=')) out.screenshot = argv[i].slice('--screenshot='.length);
  }
  if (out.screenshot) {
    // npm runs workspace scripts from app/; a relative folder means relative to where the person typed the command.
    out.screenshot = resolve(process.env.INIT_CWD || process.cwd(), out.screenshot);
    out.demo = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(1));

// ---- preferences: the demo toggle lives here, not in harness.json, whose keys the harness checks ------------------

const prefsFile = () => join(app.getPath('userData'), 'prefs.json');
function readPrefs() {
  try { return JSON.parse(readFileSync(prefsFile(), 'utf8')); } catch { return {}; }
}
function writePrefs(p) {
  mkdirSync(dirname(prefsFile()), { recursive: true });
  writeFileSync(prefsFile(), JSON.stringify({ ...readPrefs(), ...p }, null, 2));
}

// Light, dark or the system's choice. Chromium then reports it as prefers-color-scheme, and the title bar follows.
const THEMES = ['system', 'light', 'dark'];
const pageColour = () => (nativeTheme.shouldUseDarkColors ? '#0a0905' : '#fbfaf0');

// ---- backend -----------------------------------------------------------------------------------------------------

let win = null;
let backend = null;
let ready = null;
const send = (event, payload) => {
  if (event === 'role') watchRole(payload);
  if (event === 'auto') notify(autoNotice(payload), payload.slug);
  if (win && !win.isDestroyed()) win.webContents.send(event, payload);
};

// ---- while kiwistack is in the background ------------------------------------------------------------------------------
// Runs take many minutes, so people switch windows. The taskbar button shows a moving bar while any role or merge
// runs, and turns red when one ends badly while the window isn't in front. A role that ends while the window isn't in
// front also gets a Windows notification (unless turned off in Settings); clicking it opens the story's Roles tab.

const liveLanes = new Set();
let needsLook = false;
let notifyBlocked = false;

/**
 * Windows shows a notification only for an app id that a Start menu shortcut carries. The installer's shortcut can't
 * set one (WScript.Shell), so the installed kiwistack sets it on the shortcut that starts this very exe, once.
 */
function appIdForNotifications() {
  if (process.platform !== 'win32') return;
  if (!app.isPackaged) { app.setAppUserModelId(process.execPath); return; }
  app.setAppUserModelId('kiwistack');
  const link = join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'kiwistack.lnk');
  try {
    if (!existsSync(link)) return;
    const now = shell.readShortcutLink(link);
    if (resolve(now.target).toLowerCase() !== resolve(process.execPath).toLowerCase()) return;
    if (now.appUserModelId !== 'kiwistack') shell.writeShortcutLink(link, 'update', { appUserModelId: 'kiwistack' });
  } catch (e) { console.error(`notifications: could not set the shortcut's app id: ${e.message}`); }
}

function showProgress() {
  if (!win || win.isDestroyed()) return;
  if (needsLook && !win.isFocused()) win.setProgressBar(1, { mode: 'error' });
  else if (liveLanes.size) win.setProgressBar(2, { mode: 'indeterminate' });
  else win.setProgressBar(-1);
}

function watchRole(p) {
  if (p?.type !== 'state' || !p.session) return;
  const k = `${p.slug}/${p.role}`;
  const live = ['starting', 'running', 'stopping'].includes(p.session.status);
  const wasLive = liveLanes.has(k);
  if (live) liveLanes.add(k); else liveLanes.delete(k);
  const notice = !live && wasLive ? roleNotice(p.slug, p.role, p.session) : null;
  notify(notice, p.slug);
}

/** A Windows notification for a story, when kiwistack's window isn't in front; clicking it opens the story's Roles tab. */
function notify(notice, slug) {
  const away = Boolean(win && !win.isDestroyed() && !win.isFocused());
  if (notice?.bad && away) needsLook = true;
  showProgress();
  if (!notice || !away || args.screenshot || readPrefs().notifications === false || !Notification.isSupported()) return;
  const n = new Notification({ title: notice.title, body: notice.body, icon: ICON, silent: !notice.bad });
  n.on('click', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send('open-run', { slug, tab: 'board' });
  });
  n.on('failed', (_e, error) => {
    console.error(`notification failed: ${error}`);
    // Windows' own settings turned notifications off: Settings says so, rather than the switch looking broken.
    if (/Settings prevent/i.test(String(error))) notifyBlocked = true;
  });
  n.show();
}

function startBackend(demo) {
  ready = (async () => {
    if (backend) await backend.close();
    backend = null;
    backend = await createBackend({ demo, send, demoOptions: args.screenshot ? { delay: 350 } : {}, logDir: join(app.getPath('userData'), 'role-logs') });
    return backend;
  })();
  return ready;
}

/**
 * Whether an IPC message came from the kiwistack window's own page, and from its top frame: no other page or frame (there
 * are none today, and remote content is blocked) may call the harness, start roles or use the terminals.
 */
const fromWindow = (e) => {
  if (!win || win.isDestroyed() || e.sender !== win.webContents) return false;
  const f = e.senderFrame, top = win.webContents.mainFrame;
  return !f || (f.processId === top.processId && f.routingId === top.routingId);
};
const NOT_ALLOWED = { ok: false, code: 'NOT_ALLOWED', message: 'Only the kiwistack window can ask for that.' };

/** Every handle() goes through this: the sender check, the backend once it is ready, and errors as { ok: false }. */
const wrap = (fn) => async (e, ...a) => {
  if (!fromWindow(e)) return NOT_ALLOWED;
  try {
    return await fn(await ready, ...a);
  } catch (e) {
    return { ok: false, code: e?.code || 'ERROR', message: e?.message || String(e), ...(e?.command ? { command: String(e.command) } : {}) };
  }
};
const ok = (value) => ({ ok: true, value });

ipcMain.handle('info', wrap(async (b) => ok({
  demo: b.demo,
  demoBase: b.demoBase,
  demoForced: args.demo,
  features: { ...b.features, pty: Boolean(ptyLib) },
  theme: nativeTheme.themeSource,
  notifications: readPrefs().notifications !== false,
  notifyBlocked,
  screenshot: Boolean(args.screenshot),
  version: app.getVersion(),
  platform: process.platform,
  // Where the sign-ins terminal in Settings opens: your home folder, or demo mode's own.
  home: b.demo ? b.demoBase : app.getPath('home'),
})));
ipcMain.handle('harness', wrap((b, name, callArgs) => b.call(String(name), Array.isArray(callArgs) ? callArgs : [])));
ipcMain.handle('start-role', wrap((b, slug, role, opts) => b.startRole(String(slug), String(role), { agent: typeof opts?.agent === 'string' ? opts.agent : null, tree: opts?.tree === 'pr' ? 'pr' : opts?.tree === 'dev' ? 'dev' : null })));
// Auto-advance: what it would act on, turning it on (with what the person confirmed) or off, and its last status.
ipcMain.handle('auto-targets', wrap((b, slug) => b.autoTargets(String(slug))));
ipcMain.handle('set-auto-advance', wrap((b, slug, opts) => b.setAutoAdvance(String(slug), {
  on: Boolean(opts?.on), verifier: Boolean(opts?.verifier), alias: opts?.alias, host: opts?.host, remote: opts?.remote,
})));
ipcMain.handle('auto-status', wrap(async (b, slug) => b.autoStatus(String(slug))));
ipcMain.handle('stop-role', wrap((b, slug, role) => b.stopRole(String(slug), String(role))));
ipcMain.handle('role-sessions', wrap(async (b, slug) => ok(b.roleSessions(String(slug)))));
ipcMain.handle('set-demo', wrap(async (b, on) => {
  if (args.demo) return { ok: false, code: 'DEMO_FORCED', message: 'The app was started with --demo, so demo mode stays on until you restart it without that.' };
  if (b.runningCount() && Boolean(on) !== b.demo) return { ok: false, code: 'ROLES_RUNNING', message: 'Stop the roles that are running first.' };
  writePrefs({ demo: Boolean(on) });
  await startBackend(Boolean(on));
  setTimeout(() => win?.webContents.reload(), 50);
  return ok(Boolean(on));
}));
ipcMain.handle('set-notifications', wrap(async (_b, on) => {
  if (!args.screenshot) writePrefs({ notifications: Boolean(on) });
  return ok(Boolean(on));
}));
// Posts the reviewer's verdicts on the pull request: a public comment. The page sends the pull request the person
// confirmed; the backend refuses if the run's pull request is another one now.
ipcMain.handle('saved-logs', wrap(async (b, slug) => b.savedLogs(String(slug))));
ipcMain.handle('saved-log', wrap(async (b, slug, role) => b.savedLog(String(slug), String(role))));
ipcMain.handle('post-review', wrap(async (b, slug, url) => b.postReview(String(slug), String(url))));
ipcMain.handle('set-theme', wrap(async (_b, theme) => {
  if (!THEMES.includes(theme)) return { ok: false, code: 'BAD_THEME', message: `The theme is one of ${THEMES.join(', ')}.` };
  nativeTheme.themeSource = theme;
  if (!args.screenshot) writePrefs({ theme });
  win?.setBackgroundColor(pageColour());
  return ok(theme);
}));
ipcMain.handle('pick-folder', wrap(async (_b, opts = {}) => {
  const start = typeof opts.defaultPath === 'string' && existsSync(opts.defaultPath) ? opts.defaultPath : undefined;
  const r = await dialog.showOpenDialog(win, { title: String(opts.title || 'Choose a folder'), defaultPath: start, properties: ['openDirectory', 'createDirectory'] });
  return ok(r.canceled ? null : r.filePaths[0]);
}));
ipcMain.handle('open-story-file', wrap(async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Open a story', properties: ['openFile'],
    filters: [{ name: 'Stories', extensions: ['md', 'txt'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (r.canceled) return ok(null);
  const file = r.filePaths[0];
  if (statSync(file).size > 2 * 1024 * 1024) return { ok: false, code: 'TOO_BIG', message: 'That file is over 2 MB; a story should be much shorter.' };
  return ok({ name: file.split(/[\\/]/).pop(), text: readFileSync(file, 'utf8') });
}));
ipcMain.handle('copy-text', wrap(async (_b, text) => { clipboard.writeText(String(text).slice(0, 10_000)); return ok(true); }));
ipcMain.handle('show-folder', wrap(async (_b, path) => {
  if (typeof path !== 'string' || !existsSync(path) || !statSync(path).isDirectory()) return { ok: false, code: 'NO_FOLDER', message: "That folder doesn't exist." };
  const err = await shell.openPath(path);
  return err ? { ok: false, code: 'OPEN_FAILED', message: err } : ok(true);
}));

/** Starts a program apart from the app; a failure to start is logged, never thrown into the main process. */
function launch(cmd, argv, opts) {
  const child = spawn(cmd, argv, opts);
  child.on('error', (e) => console.error(`Couldn't start ${cmd}: ${e.message}`));
  child.unref();
}

/**
 * A terminal of the person's own, in a folder: Windows Terminal when it is there, else a PowerShell window. It is a
 * real console, so interactive commands work (sbx exec -it, codex login --device-auth, now-sdk install), and it runs
 * with the person's own rights, apart from the app.
 */
function openTerminal(dir, { dashboard = false } = {}) {
  const opts = { cwd: dir, detached: true, stdio: 'ignore' };
  // dashboard: the window opens on the Docker Sandboxes dashboard (sbx tui), and leaves its shell open after it.
  const ps = ['powershell.exe', '-NoExit', '-NoLogo', ...(dashboard ? ['-Command', 'sbx tui'] : [])];
  if (process.platform === 'win32') {
    // wt.exe is an app execution alias, which existsSync can't see: look for it in its folder's listing instead.
    const apps = join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps');
    let hasWt = false;
    try { hasWt = readdirSync(apps).some((n) => n.toLowerCase() === 'wt.exe'); } catch { /* no WindowsApps folder */ }
    if (hasWt) {
      launch(join(apps, 'wt.exe'), ['-w', 'new', '-d', dir, ...(dashboard ? ps : [])], opts);
    } else {
      // start gives PowerShell a console window of its own; spawned directly it would find no input and exit. The
      // folder goes in through an environment variable inside quotes, never into the command text: cmd expands it,
      // and inside quotes &, ^, %, | and < > in a folder name stay plain characters. A Windows path can't hold ".
      if (dir.includes('"')) throw new Error('The folder name has a quote mark in it.');
      launch(process.env.ComSpec || 'cmd.exe', ['/d', '/c', `start "kiwistack" /D "%KIWISTACK_TERMINAL_DIR%" ${ps.join(' ')}`],
        { ...opts, env: { ...process.env, KIWISTACK_TERMINAL_DIR: dir }, windowsVerbatimArguments: true });
    }
  } else if (process.platform === 'darwin') {
    launch('open', ['-a', 'Terminal', dir], opts);
  } else {
    launch('x-terminal-emulator', [], opts);
  }
}
// ---- the terminal in the app ---------------------------------------------------------------------------------------
// A real pseudo-terminal (node-pty, on Windows ConPTY) running the person's shell in a folder they chose, so
// interactive commands work in the app: sbx exec -it, codex login --device-auth, now-sdk install. It runs with the
// person's own rights, like any terminal. Without node-pty the app offers only the terminal in its own window.

let ptyLib = null;
try { ptyLib = createRequire(import.meta.url)('node-pty'); } catch { /* no in-app terminal */ }
// When a ConPTY closes, node-pty lists the console's processes from a helper it starts with child_process.fork, which
// runs process.execPath as Node.js. kiwistack.exe has run-as-node switched off (tools/package-win.mjs), so that helper
// would start a second kiwistack. kiwistack ends the shell's process tree itself (endShellTree) before it closes a terminal,
// and node-pty's list is just the shell.
if (ptyLib && process.platform === 'win32') {
  try {
    const { WindowsPtyAgent } = createRequire(import.meta.url)('node-pty/lib/windowsPtyAgent');
    WindowsPtyAgent.prototype._getConsoleProcessList = function shellOnly() { return Promise.resolve([this._innerPid]); };
  } catch { /* another node-pty layout: its own helper runs */ }
}
/** Ends a terminal's shell and everything it started (taskkill /T), then closes the pty. */
function endShellTree(p) {
  if (process.platform === 'win32' && Number.isInteger(p.pid) && p.pid > 0) {
    spawnSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true, timeout: 5000, stdio: 'ignore' });
  }
  try { p.kill(); } catch { /* already gone */ }
}
const terms = new Map();
let nextTerm = 1;
const size = (n, max) => Math.max(2, Math.min(max, Math.floor(Number(n)) || 0));

ipcMain.handle('term-open', wrap(async (_b, dir, cols, rows) => {
  if (!ptyLib) return { ok: false, code: 'NO_PTY', message: 'This copy of kiwistack has no terminal of its own; open one in a new window instead.' };
  if (typeof dir !== 'string' || !existsSync(dir) || !statSync(dir).isDirectory()) return { ok: false, code: 'NO_FOLDER', message: "That folder doesn't exist." };
  const shell = process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/bash';
  const p = ptyLib.spawn(shell, process.platform === 'win32' ? ['-NoLogo'] : [], {
    name: 'xterm-256color', cols: size(cols, 500), rows: size(rows, 200), cwd: dir, env: process.env,
  });
  const id = nextTerm++;
  terms.set(id, p);
  p.onData((data) => { if (!win?.isDestroyed()) win?.webContents.send('term', { id, type: 'data', data }); });
  p.onExit(({ exitCode }) => {
    terms.delete(id);
    if (!win?.isDestroyed()) win?.webContents.send('term', { id, type: 'exit', code: exitCode });
  });
  return ok({ id, shell, dir });
}));
ipcMain.on('term-write', (e, id, data) => { if (fromWindow(e)) terms.get(id)?.write(String(data)); });
ipcMain.on('term-resize', (e, id, cols, rows) => {
  if (!fromWindow(e)) return;
  try { terms.get(id)?.resize(size(cols, 500), size(rows, 200)); } catch { /* it has just exited */ }
});
ipcMain.handle('term-close', wrap(async (_b, id) => {
  const p = terms.get(id);
  if (p) { terms.delete(id); endShellTree(p); }
  return ok(true);
}));
const closeTerminals = () => { for (const p of terms.values()) endShellTree(p); terms.clear(); };

ipcMain.handle('open-terminal', wrap(async (_b, path, dashboard) => {
  if (typeof path !== 'string' || !existsSync(path) || !statSync(path).isDirectory()) return { ok: false, code: 'NO_FOLDER', message: "That folder doesn't exist." };
  if (args.screenshot) return ok(true);
  try { openTerminal(path, { dashboard: dashboard === true }); } catch (e) { return { ok: false, code: 'OPEN_FAILED', message: `The terminal didn't open: ${e.message}` }; }
  return ok(true);
}));

// ---- window and lockdown -----------------------------------------------------------------------------------------

function lockDown() {
  // No remote content: only the app's own files load.
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    cb({ cancel: !/^(file|devtools):/i.test(details.url) });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (e, url) => { if (url !== pathToFileURL(INDEX).href) e.preventDefault(); });
    contents.on('will-attach-webview', (e) => e.preventDefault());
  });
}

function createWindow() {
  // 1280 by 860, or the screen's work area if that is smaller; screenshots keep the full size.
  const area = args.screenshot ? { width: 1280, height: 860 } : screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1280, area.width),
    height: Math.min(860, area.height),
    minWidth: 980,
    minHeight: 640,
    title: 'kiwistack',
    icon: ICON,
    backgroundColor: pageColour(),
    show: false,
    webPreferences: {
      preload: join(HERE, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
      // Screenshots: keep drawing even when the window is behind others, so each capture shows the new state.
      backgroundThrottling: !args.screenshot,
    },
  });
  // Started by a hidden process (the installer), Windows may open the window minimized: bring it up.
  win.once('ready-to-show', () => { win.show(); if (win.isMinimized()) win.restore(); });
  // Back in front: the red taskbar bar has been seen.
  win.on('focus', () => { needsLook = false; showProgress(); });
  // A reloaded page has lost its terminals' screens: end their shells rather than leave them running unseen.
  win.webContents.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) closeTerminals(); });
  win.loadFile(INDEX);
  return win;
}

function menu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [{ role: 'quit', label: 'Quit kiwistack' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
  ]));
}

// ---- screenshot mode ---------------------------------------------------------------------------------------------

async function runScreenshots(dir) {
  const errors = [];
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error') errors.push(`${e.message} (${e.sourceId}:${e.lineNumber})`);
  });
  win.webContents.on('render-process-gone', (_e, d) => errors.push(`renderer gone: ${d.reason}`));
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once('did-finish-load', r) : r()));
  mkdirSync(dir, { recursive: true });
  const waitFor = (name) => new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`screen ${name} never said it was ready`)), 60_000);
    const listener = (e, msg) => {
      if (!fromWindow(e) || msg?.name !== name) return;
      clearTimeout(timer);
      ipcMain.removeListener('screenshot-ready', listener);
      if (msg.error) rej(new Error(`${name}: ${msg.error}`));
      else res();
    };
    ipcMain.on('screenshot-ready', listener);
  });
  for (const step of SCREENSHOT_STEPS) {
    const done = waitFor(step.name);
    win.webContents.send('screenshot-step', step);
    try {
      await done;
    } catch (e) {
      // Keep what the screen showed, to see why it never got ready.
      writeFileSync(join(dir, `failed-${step.name}.png`), (await win.webContents.capturePage()).toPNG());
      throw e;
    }
    await new Promise((r) => setTimeout(r, 400));
    // The screenshots are published with the app: the home folder (and so the account name) in a demo path becomes
    // C:\Users\you on the page, and a screen that still shows it fails rather than be saved.
    const left = await win.webContents.executeJavaScript(`(${hideHome})(${JSON.stringify(homedir())})`);
    if (left) throw new Error(`${step.name}: the screen still shows the home folder (${left})`);
    win.webContents.invalidate();
    await new Promise((r) => setTimeout(r, 120));
    const img = await win.webContents.capturePage();
    if (img.isEmpty()) throw new Error(`${step.name}: the capture is empty`);
    writeFileSync(join(dir, `${step.name}.png`), img.toPNG());
    console.log(`saved ${step.name}.png`);
    // KIWISTACK_SCREEN_TEXT=<folder>: also each screen's text and its element outline, to compare two versions of the app
    // screen by screen (the pictures differ on every run, by their dates).
    if (process.env.KIWISTACK_SCREEN_TEXT) {
      const t = await win.webContents.executeJavaScript(`(() => {
        const walk = (el, d) => [' '.repeat(d) + el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + [...el.classList].map((c) => '.' + c).join(''), ...[...el.children].flatMap((c) => walk(c, d + 1))];
        return document.querySelector('.shell').innerText + '\\n\\n----\\n' + walk(document.querySelector('.shell'), 0).join('\\n');
      })()`);
      mkdirSync(process.env.KIWISTACK_SCREEN_TEXT, { recursive: true });
      writeFileSync(join(process.env.KIWISTACK_SCREEN_TEXT, `${step.name}.txt`), t);
    }
  }
  if (errors.length) throw new Error(`console errors:\n${errors.join('\n')}`);
}

/**
 * Runs in the page (as source text, in screenshot mode): replaces the home folder in every text node, input and text
 * area with C:\Users\you, then returns what still names it (an empty string when nothing does).
 */
function hideHome(home) {
  const parts = home.split(/[\\/]/).filter(Boolean).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const re = new RegExp(parts.join('[\\\\/]'), 'gi');
  const user = home.split(/[\\/]/).filter(Boolean).at(-1);
  const swap = (t) => t.replace(re, (m) => (m.includes('/') ? 'C:/Users/you' : 'C:\\Users\\you'));
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (re.test(n.nodeValue)) { re.lastIndex = 0; n.nodeValue = swap(n.nodeValue); }
  for (const el of document.querySelectorAll('input, textarea')) if (re.test(el.value)) { re.lastIndex = 0; el.value = swap(el.value); }
  re.lastIndex = 0;
  const all = document.body.innerText + [...document.querySelectorAll('input, textarea')].map((el) => el.value).join(' ');
  const i = user ? all.toLowerCase().indexOf(user.toLowerCase()) : -1;
  return i < 0 ? '' : all.slice(Math.max(0, i - 30), i + user.length + 10);
}

// ---- lifecycle ---------------------------------------------------------------------------------------------------

if (!args.screenshot && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

app.whenReady().then(async () => {
  appIdForNotifications();
  lockDown();
  menu();
  // Screenshots start light whatever this computer uses; the dark ones switch on their own.
  const theme = args.screenshot ? 'light' : readPrefs().theme;
  nativeTheme.themeSource = THEMES.includes(theme) ? theme : 'dark';
  const demo = args.demo || Boolean(readPrefs().demo);
  startBackend(demo).catch((e) => {
    dialog.showErrorBox('kiwistack could not start', e?.stack || String(e));
    app.exit(1);
  });
  createWindow();
  if (args.screenshot) {
    try {
      await ready;
      await runScreenshots(args.screenshot);
      await backend?.close();
      app.exit(0);
    } catch (e) {
      console.error(e?.stack || String(e));
      await backend?.close().catch(() => {});
      app.exit(1);
    }
  }
});

let quitting = false;
app.on('before-quit', async (e) => {
  if (quitting || !backend) return;
  e.preventDefault();
  if (backend.runningCount() && !backend.demo && win) {
    const { response } = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['Stop them and quit', 'Keep working'], defaultId: 1, cancelId: 1,
      message: `${backend.runningCount()} role(s) are still running.`,
      detail: 'Quitting stops their sandboxes. Nothing they have not finished is committed.',
    });
    if (response === 1) return;
  }
  quitting = true;
  closeTerminals();
  await backend.close().catch(() => {});
  app.quit();
});
app.on('window-all-closed', () => app.quit());
