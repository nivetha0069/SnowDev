// ---- terminal ------------------------------------------------------------------------------------------------------
import { api } from './api.js';
import { h, title, toast } from './dom.js';
import { state } from './state.js';

// One shell per story, kept while you move around the app: slug -> { id, term, fit, host, dir, alive, panel }.
// The shell runs in the main process (node-pty); xterm.js draws it here. Without node-pty the panel offers the
// terminal in a window of its own instead.

export const TERM_THEME = {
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
export const cdCommand = (path) => (navigator.userAgent.includes('Windows')
  ? `Set-Location -LiteralPath '${String(path).replace(/'/g, "''")}'`
  : `cd '${String(path).replace(/'/g, "'\\''")}'`);

/** Start a shell for this story in dir, drawn into a host element that outlives the screens it is shown on. */
export async function startTerminal(slug, dir) {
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
export function attachTerminal(s, slot) {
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

export async function endTerminal(slug) {
  const s = state.terms.get(slug);
  if (!s) return;
  state.terms.delete(slug);
  s.resize?.disconnect();
  s.resize = null;
  if (s.alive && s.id) await api.termClose(s.id).catch(() => {});
  s.term.dispose();
}

/** The Roles tab's terminal: a shell of your own in the run folder, in the app or in a window of its own. */
export function termPanel(run) {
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
export function dashButton(run) {
  return h('button.btn.dash', { type: 'button', 'data-action': 'sandbox-dashboard', title: 'Runs sbx tui: the Docker Sandboxes dashboard', onclick: () => sandboxDashboard(run) }, 'Sandbox dashboard');
}

export async function sandboxDashboard(run) {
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
export async function runInTerminal(run, cmd) {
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
export async function terminalAt(run, dir) {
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
