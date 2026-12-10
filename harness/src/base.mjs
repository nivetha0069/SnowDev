// Shared pieces of the harness: errors, the command runner, settings and paths.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookup } from 'node:dns/promises';

export class HarnessError extends Error {
  /** extra.command: a command the person runs to fix it (a sign-in, an install), for an app to show on its own. */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'HarnessError';
    this.code = code;
    if (extra.command) this.command = extra.command;
  }
}

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Runs a command without a shell. Resolves { code, stdout, stderr }; never rejects.
 * onLine gets each output line as it arrives; onSpawn gets the child process, so a caller can stop it.
 */
export function realExec(cmd, args = [], { cwd, input, timeout = 5 * 60_000, env, onLine, onSpawn } = {}) {
  return new Promise((done) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: env ? { ...process.env, ...env } : process.env, windowsHide: true });
    } catch (e) {
      done({ code: -1, stdout: '', stderr: e.message });
      return;
    }
    onSpawn?.(child);
    let stdout = '';
    let stderr = '';
    let pending = '';
    const emit = (text) => {
      if (!onLine) return;
      pending += text;
      let i;
      while ((i = pending.indexOf('\n')) >= 0) {
        onLine(pending.slice(0, i).replace(/\r$/, ''));
        pending = pending.slice(i + 1);
      }
    };
    const timer = timeout ? setTimeout(() => child.kill(), timeout) : null;
    child.stdout.on('data', (d) => { const s = d.toString(); stdout += s; emit(s); });
    child.stderr.on('data', (d) => { const s = d.toString(); stderr += s; emit(s); });
    child.on('error', (e) => { if (timer) clearTimeout(timer); done({ code: -1, stdout, stderr: stderr + e.message }); });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (onLine && pending) onLine(pending);
      done({ code: code ?? -1, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

/** The dependencies every harness function uses. Tests replace them. */
export function defaultContext(overrides = {}) {
  const env = overrides.env || process.env;
  return {
    env,
    platform: process.platform,
    exec: realExec,
    resolveHost: async (host) => { await lookup(host); },
    now: () => new Date(),
    home: env.KIWISTACK_HOME || join(homedir(), '.kiwistack'),
    ...overrides,
  };
}

const SETTING_KEYS = ['kiwiRoot', 'appRepo', 'worktrees', 'sandboxRoot', 'signer', 'sdkAlias', 'agents'];

/**
 * The agents a role can run on (src/agents.mjs says how each one runs). settings.agents switches a role off its
 * default, for example when Codex is out of tokens, or the verifier between Gemini 4 Neon (agy) and Muse Wonder (muse).
 */
export const AGENTS = ['claude', 'codex', 'agy', 'muse'];

export function loadSettings(ctx) {
  const file = join(ctx.home, 'harness.json');
  let saved = {};
  if (existsSync(file)) {
    try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new HarnessError('BAD_SETTINGS', `${file} is not valid JSON.`); }
  }
  const kiwiRoot = saved.kiwiRoot || REPO_ROOT;
  return {
    kiwiRoot,
    appRepo: saved.appRepo || '',
    worktrees: saved.worktrees || join(dirname(kiwiRoot), '.snowdev-worktrees'),
    sandboxRoot: saved.sandboxRoot || '/work',
    signer: saved.signer || '',
    // The now-sdk auth alias the person installs with (now-sdk install --auth <alias>), for the install prompt.
    sdkAlias: saved.sdkAlias || '',
    // Which agent a role runs on, when not its default: { "tester-1": "claude" }.
    agents: saved.agents && typeof saved.agents === 'object' ? saved.agents : {},
  };
}

export function saveSettings(ctx, partial = {}) {
  const unknown = Object.keys(partial).filter((k) => !SETTING_KEYS.includes(k));
  if (unknown.length) throw new HarnessError('BAD_INPUT', `Unknown setting ${unknown.join(', ')}. Known: ${SETTING_KEYS.join(', ')}.`);
  for (const k of ['kiwiRoot', 'appRepo', 'worktrees']) {
    if (partial[k] && /,/.test(partial[k])) throw new HarnessError('BAD_INPUT', `${k} has a comma in it; sbx would split it. Pick a folder without one.`);
  }
  if (partial.agents !== undefined) {
    if (!partial.agents || typeof partial.agents !== 'object' || Array.isArray(partial.agents)) throw new HarnessError('BAD_INPUT', 'agents must be an object of role → agent.');
    const bad = Object.entries(partial.agents).filter(([, a]) => !AGENTS.includes(a));
    if (bad.length) throw new HarnessError('BAD_INPUT', `No agent called ${bad.map(([, a]) => a).join(', ')}. Agents: ${AGENTS.join(', ')}.`);
  }
  const next = { ...loadSettings(ctx), ...partial };
  mkdirSync(ctx.home, { recursive: true });
  writeFileSync(join(ctx.home, 'harness.json'), JSON.stringify(next, null, 2) + '\n');
  return next;
}

/** Where sbx is: its install folder on Windows, so a stale PATH doesn't hide it; otherwise the PATH. */
export function sbxPath(ctx) {
  if (ctx.platform === 'win32' && ctx.env.LOCALAPPDATA) {
    const p = join(ctx.env.LOCALAPPDATA, 'DockerSandboxes', 'bin', 'sbx.exe');
    if (existsSync(p)) return p;
  }
  return 'sbx';
}

/**
 * The path a host folder has inside a sandbox when sbx mounts it at the same path. On Windows sbx maps
 * C:\Users\me to /c/Users/me (checked with sbx 0.55.0).
 */
export function sandboxPath(ctx, hostPath) {
  const m = /^([A-Za-z]):[\\/](.*)$/.exec(hostPath);
  if (ctx.platform === 'win32' && m) return `/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`.replace(/\/+$/, '');
  return hostPath;
}

export function utcStamp(date) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

export function today(date) {
  return date.toISOString().slice(0, 10);
}

/** git with a fallback identity for the harness's own commits, used only when none is configured. */
export async function git(ctx, cwd, args, opts = {}) {
  const r = await ctx.exec('git', ['-C', cwd, ...args], opts);
  if (r.code !== 0 && /Please tell me who you are|empty ident/i.test(r.stderr)) {
    return ctx.exec('git', ['-C', cwd, '-c', 'user.name=SnowDev harness', '-c', 'user.email=harness@snowdev.invalid', ...args], opts);
  }
  return r;
}

export async function gitOrThrow(ctx, cwd, args, what) {
  const r = await git(ctx, cwd, args);
  if (r.code !== 0) throw new HarnessError('GIT_FAILED', `${what} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout;
}
