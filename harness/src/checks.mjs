// Setup checks: is this machine ready to run the role sandboxes? Each check says what is wrong in plain words, and
// offers a fix only where the harness can make it safely.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HarnessError, git, loadSettings, sbxPath } from './base.mjs';

export const SERVERS = [
  { name: 'kiwi-sn-bench', mode: 'bench' },
  { name: 'kiwi-sn-readonly', mode: 'readonly' },
  { name: 'kiwi-sn-tester', mode: 'tester' },
];

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const samePath = (ctx, a, b) => {
  const norm = (p) => resolve(p).replace(/[\\/]+$/, '');
  return ctx.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
};

/** Reads the "Command:" line of `sbx mcp inspect`. */
export function parseInspect(text) {
  const line = (/^\s*Command:\s*(.+)$/m.exec(text) || [])[1]?.trim();
  if (!line) return null;
  const rest = line.replace(/^\S+\s+/, '');
  return {
    command: line,
    script: rest.split(/\s--[a-z-]+=/)[0].trim(),
    mode: /--mode=(\S+)/.exec(line)?.[1] || '',
    filesRoot: (/--files-root=(.*?)(?=\s--[a-z-]+=|$)/.exec(line)?.[1] || '').trim(),
    sandboxRoot: /--sandbox-root=(\S+)/.exec(line)?.[1] || '',
  };
}

export function serverArgs(settings, mode, filesRoot) {
  const script = join(settings.kiwiRoot, 'plugins', 'kiwistack', 'mcp', 'servicenow', 'src', 'index.mjs');
  const parts = [script, `--mode=${mode}`, `--files-root=${filesRoot}`, `--sandbox-root=${settings.sandboxRoot}`];
  const comma = parts.find((p) => p.includes(','));
  if (comma) throw new HarnessError('BAD_PATH', `${comma} has a comma in it, and sbx splits --args on commas. Move it to a folder without one.`);
  return `--args=${parts.join(',')}`;
}

/** Registers (or re-registers) one ServiceNow server with sbx, pointing its files at filesRoot. */
export async function registerServer(ctx, name, filesRoot) {
  const server = SERVERS.find((s) => s.name === name);
  if (!server) throw new HarnessError('BAD_INPUT', `No server called ${name}.`);
  const settings = loadSettings(ctx);
  const sbx = sbxPath(ctx);
  const args = serverArgs(settings, server.mode, filesRoot);
  await ctx.exec(sbx, ['mcp', 'rm', name]);
  const r = await ctx.exec(sbx, ['mcp', 'add', name, '--command', 'node', args]);
  if (r.code !== 0) throw new HarnessError('SBX_FAILED', `sbx mcp add ${name} failed: ${(r.stderr || r.stdout).trim()}`);
  return { ok: true, detail: `${name} registered in ${server.mode} mode, files in ${filesRoot}.` };
}

async function which(ctx, name) {
  const r = await ctx.exec(ctx.platform === 'win32' ? 'where.exe' : 'which', [name]);
  return r.code === 0 ? r.stdout.split(/\r?\n/)[0].trim() : '';
}

function readConfig(ctx) {
  const file = join(ctx.home, 'config.json');
  if (!existsSync(file)) return { file, error: `${file} doesn't exist. Run the kiwistack onboarding first.` };
  try {
    const config = JSON.parse(readFileSync(file, 'utf8'));
    const name = config.default;
    const instance = config.instances?.[name];
    if (!instance?.host) return { file, error: `${file} has no default instance with a host.` };
    return { file, config, name, instance };
  } catch (e) {
    return { file, error: `${file} isn't valid JSON: ${e.message}` };
  }
}

export async function checkSetup(ctx) {
  const settings = loadSettings(ctx);
  const sbx = sbxPath(ctx);
  const checks = [];
  const add = (id, label, ok, detail, fix) => checks.push({ id, label, ok, detail, ...(fix && !ok ? { fix } : {}) });

  const major = Number(process.versions.node.split('.')[0]);
  add('node', 'Node.js 20 or later', major >= 20, `Node ${process.versions.node}.`);

  const g = await ctx.exec('git', ['--version']);
  add('git', 'Git', g.code === 0, g.code === 0 ? g.stdout.trim() : 'Git is not installed or not on the PATH.');

  const v = await ctx.exec(sbx, ['version']);
  const sbxOk = v.code === 0;
  add('sbx', 'Docker Sandboxes (sbx)', sbxOk, sbxOk ? v.stdout.trim() : 'sbx is not installed.',
    ctx.platform === 'win32' ? { id: 'install-sbx', label: 'Install Docker Sandboxes' } : undefined);

  if (sbxOk) {
    const ls = await ctx.exec(sbx, ['ls']);
    add('sbx-login', 'Signed in to Docker Sandboxes', ls.code === 0,
      ls.code === 0 ? 'sbx can list sandboxes.' : `sbx can't list sandboxes: ${(ls.stderr || ls.stdout).trim()} Run "sbx login" in a terminal.`);
  } else {
    add('sbx-login', 'Signed in to Docker Sandboxes', false, 'Install sbx first.');
  }

  if (ctx.platform === 'win32') {
    const h = await ctx.exec('powershell.exe', ['-NoProfile', '-Command',
      "(Get-CimInstance Win32_OptionalFeature -Filter \"Name='HypervisorPlatform'\").InstallState"]);
    const on = h.stdout.trim() === '1';
    add('hypervisor', 'Windows Hypervisor Platform', on, on ? 'Turned on.'
      : 'Turned off. In PowerShell run as administrator: Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All, then restart.');
  }

  const cfg = readConfig(ctx);
  if (cfg.error) add('kiwistack-config', 'ServiceNow instance', false, cfg.error);
  else {
    let reach = '';
    try { await ctx.resolveHost(cfg.instance.host); } catch { reach = `${cfg.instance.host} doesn't resolve: the instance may have been released or renamed. Point "${cfg.name}" in ${cfg.file} at a live instance.`; }
    add('kiwistack-config', 'ServiceNow instance', !reach, reach || `${cfg.name}: ${cfg.instance.host} (${cfg.instance.environment || 'dev'}).`);
  }

  if (!settings.appRepo) add('app-repo', 'App repository', false, 'No app repository chosen. Set appRepo in the settings.');
  else if (!isDir(settings.appRepo)) add('app-repo', 'App repository', false, `${settings.appRepo} doesn't exist.`);
  else {
    const head = await git(ctx, settings.appRepo, ['rev-parse', '--verify', 'HEAD']);
    const isRepo = (await git(ctx, settings.appRepo, ['rev-parse', '--git-dir'])).code === 0;
    if (!isRepo) add('app-repo', 'App repository', false, `${settings.appRepo} is not a Git repository.`, { id: 'init-app-repo', label: 'Make it a Git repository' });
    else if (head.code !== 0) add('app-repo', 'App repository', false, `${settings.appRepo} has no commits yet, so no story branch can start from it.`, { id: 'init-app-repo', label: 'Add a first commit' });
    else add('app-repo', 'App repository', true, settings.appRepo);
  }

  for (const s of SERVERS) {
    const id = `mcp-${s.name}`;
    const fix = { id: `register-${id}`, label: `Register ${s.name}` };
    if (!sbxOk) { add(id, `ServiceNow server ${s.name}`, false, 'Install sbx first.'); continue; }
    const r = await ctx.exec(sbx, ['mcp', 'inspect', s.name]);
    const info = r.code === 0 ? parseInspect(r.stdout) : null;
    let problem = '';
    if (!info) problem = 'Not registered.';
    else if (!existsSync(info.script) || !/index\.mjs$/.test(info.script)) problem = `Registered with a server path that doesn't exist: "${info.script}".`;
    else if (info.mode !== s.mode) problem = `Registered in "${info.mode || 'full'}" mode, not ${s.mode}.`;
    else if (!info.filesRoot) problem = 'Registered with an empty --files-root, so it refuses every file.';
    else if (!isDir(info.filesRoot)) problem = `Its --files-root "${info.filesRoot}" doesn't exist.`;
    else if (info.sandboxRoot !== settings.sandboxRoot) problem = `Its --sandbox-root is "${info.sandboxRoot}", not ${settings.sandboxRoot}.`;
    else if (!samePath(ctx, info.script, join(settings.kiwiRoot, 'plugins', 'kiwistack', 'mcp', 'servicenow', 'src', 'index.mjs'))) problem = `It runs a server from another copy of SnowDev: "${info.script}".`;
    add(id, `ServiceNow server ${s.name}`, !problem, problem || `${s.mode} mode, files in ${info.filesRoot}.`, settings.appRepo ? fix : undefined);
  }

  for (const [id, label, note] of [['claude', 'Claude Code', 'the Claude sandboxes sign in inside the sandbox'], ['codex', 'Codex CLI', 'the tester and reviewer sandboxes run Codex']]) {
    const where = await which(ctx, id);
    add(id, label, Boolean(where), where ? `${where} (${note}).` : `Not found on this machine. Only needed to try it outside a sandbox; ${note}.`);
  }
  // The crawler reads pages through Firecrawl. Without it a crawl sources nothing, but runs with the crawl off still work.
  const fire = (await ctx.exec(sbxPath(ctx), ['mcp', 'inspect', 'firecrawl'])).code === 0;
  add('firecrawl', 'Firecrawl server for the crawler', fire, fire ? 'Registered with sbx as "firecrawl".' : 'Not registered with sbx, so the crawler cannot read pages. Store your key with "sbx secret set mcp:firecrawl:api-key", then add the server with "sbx mcp add firecrawl" (the URL is in the Firecrawl MCP docs). Only needed for runs with the crawl on.');
  for (const c of checks) if (c.id === 'firecrawl' && !c.ok) c.optional = true;
  // claude and codex run inside the sandboxes, so a missing host copy is a note, not a blocker.
  for (const c of checks) if ((c.id === 'claude' || c.id === 'codex') && !c.ok) c.optional = true;
  return checks;
}

export async function applyFix(ctx, fixId) {
  const settings = loadSettings(ctx);
  if (fixId === 'install-sbx') {
    const r = await ctx.exec('winget', ['install', '-h', 'Docker.sbx'], { timeout: 15 * 60_000 });
    return { ok: r.code === 0, detail: r.code === 0 ? 'Docker Sandboxes installed. Open a new terminal, then run "sbx login".' : (r.stderr || r.stdout).trim() };
  }
  if (fixId === 'init-app-repo') {
    if (!settings.appRepo) throw new HarnessError('NO_APP_REPO', 'Set appRepo in the settings first.');
    if ((await git(ctx, settings.appRepo, ['rev-parse', '--git-dir'])).code !== 0) {
      const r = await ctx.exec('git', ['init', settings.appRepo]);
      if (r.code !== 0) return { ok: false, detail: r.stderr.trim() };
    }
    const r = await git(ctx, settings.appRepo, ['commit', '--allow-empty', '-m', 'Start the app repository']);
    return { ok: r.code === 0, detail: r.code === 0 ? 'First commit added.' : (r.stderr || r.stdout).trim() };
  }
  const m = /^register-mcp-(.+)$/.exec(fixId);
  if (m) {
    if (!settings.appRepo) throw new HarnessError('NO_APP_REPO', 'Set appRepo in the settings first.');
    return registerServer(ctx, m[1], settings.appRepo);
  }
  throw new HarnessError('BAD_INPUT', `No fix called ${fixId}.`);
}
