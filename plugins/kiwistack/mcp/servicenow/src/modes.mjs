// @ts-check
// Server modes, for running kiwistack's roles unattended in separate sandboxes (see roles/README.md).
// One server process runs in one mode, chosen at start with --mode=<mode> or KIWISTACK_MODE:
//   full      every tool, as before. The default.
//   bench     every tool except sn_delete, and no call may carry user_approved, so an agent
//             with nobody watching cannot approve its own out-of-scope, OOTB or data writes.
//   readonly  read tools only. For the crawler-free requirements role and the reviewer.
//   tester    read tools plus sn_atf_run_suite. For the tester.
//
// The server runs on the host, but file arguments (out_path, spec_path, bundle_path, values_from_files) come from
// the sandboxed agent. Outside full mode they must sit under a files root (--files-root or KIWISTACK_FILES_ROOT,
// normally the app repo), or they are refused. A path under the sandbox's own view of that folder (--sandbox-root
// or KIWISTACK_SANDBOX_ROOT) is translated to the host path first.
import { resolve, relative, isAbsolute, dirname, basename, join } from 'node:path';
import { existsSync, realpathSync } from 'node:fs';
import { GuardError } from './guard.mjs';

export const MODES = ['full', 'bench', 'readonly', 'tester'];

/** Tool arguments that name a file on the server's machine. values_from_files is a map of them. */
export const PATH_ARGS = ['out_path', 'spec_path', 'bundle_path'];

/** Tools that never change the instance. sn_update_set is read-only only for READ_UPDATE_SET_ACTIONS. */
export const READ_TOOLS = new Set([
  'sn_instance_info',
  'sn_query',
  'sn_get',
  'sn_schema',
  'sn_plugins',
  'sn_component_catalog',
  'sn_update_set',
  'sn_ux_export_page',
  'sn_app_audit',
]);

export const READ_UPDATE_SET_ACTIONS = new Set(['current', 'contents', 'capture_audit']);

/** Reads the mode from --mode=<mode>, then KIWISTACK_MODE, then defaults to full. */
export function resolveMode({ argv = process.argv.slice(2), env = process.env } = {}) {
  const arg = argv.find((a) => a.startsWith('--mode='));
  const mode = String(arg ? arg.slice('--mode='.length) : env.KIWISTACK_MODE || 'full').trim().toLowerCase();
  if (!MODES.includes(mode)) throw new Error(`Unknown kiwistack mode "${mode}". Use one of: ${MODES.join(', ')}.`);
  return mode;
}

/** Reads the files root and the sandbox's view of it from --files-root / --sandbox-root, then the environment. */
export function resolveFileRoots({ argv = process.argv.slice(2), env = process.env } = {}) {
  const flag = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const root = flag('files-root') || env.KIWISTACK_FILES_ROOT || undefined;
  const sandboxRoot = flag('sandbox-root') || env.KIWISTACK_SANDBOX_ROOT || undefined;
  return { root, sandboxRoot };
}

/** The real path of p, following links in the part of it that exists. */
function realOf(p) {
  let cur = p;
  const rest = [];
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) return p;
    rest.unshift(basename(cur));
    cur = parent;
  }
  return join(realpathSync(cur), ...rest);
}

/**
 * Outside full mode, returns args with every file argument translated to a host path under the files root,
 * or throws MODE_REFUSED. Full mode returns args unchanged.
 */
export function confineFiles(mode, args, { root, sandboxRoot } = {}) {
  if (mode === 'full' || !args) return args;
  const confine = (p, what) => {
    if (typeof p !== 'string') return p;
    if (!root) {
      throw new GuardError('MODE_REFUSED', `${what}: file arguments are off in ${mode} mode because the server has no files root (--files-root or KIWISTACK_FILES_ROOT).`);
    }
    let path = p.replaceAll('\\', '/');
    const view = sandboxRoot?.replaceAll('\\', '/').replace(/\/+$/, '');
    if (view && (path === view || path.startsWith(`${view}/`))) path = root + path.slice(view.length);
    if (!isAbsolute(path)) throw new GuardError('BAD_INPUT', `${what} must be an absolute path, got "${p}".`);
    const host = resolve(path);
    const rel = relative(realOf(resolve(root)), realOf(host));
    if (isAbsolute(rel) || rel.split(/[\\/]/)[0] === '..') {
      throw new GuardError('MODE_REFUSED', `${what} ${p} is outside the folder this ${mode}-mode server may use. Keep files in the app repo, such as the run folder.`);
    }
    return host;
  };
  const out = { ...args };
  for (const k of PATH_ARGS) if (out[k] !== undefined) out[k] = confine(out[k], k);
  if (out.values_from_files && typeof out.values_from_files === 'object') {
    out.values_from_files = Object.fromEntries(Object.entries(out.values_from_files).map(([f, p]) => [f, confine(p, `values_from_files.${f}`)]));
  }
  return out;
}

/** The tools a mode offers. In bench mode, user_approved is taken out of every schema. */
export function toolsFor(mode, tools) {
  if (mode === 'full') return tools;
  if (mode === 'bench') {
    return tools
      .filter((t) => t.name !== 'sn_delete')
      .map((t) => {
        if (!t.inputSchema?.properties?.user_approved) return t;
        const { user_approved, ...properties } = t.inputSchema.properties;
        return { ...t, inputSchema: { ...t.inputSchema, properties } };
      });
  }
  const allowed = new Set(READ_TOOLS);
  if (mode === 'tester') allowed.add('sn_atf_run_suite');
  return tools.filter((t) => allowed.has(t.name));
}

/** Throws GuardError MODE_REFUSED when the mode does not allow this call. */
export function checkCall(mode, name, args, offered) {
  if (mode === 'full') return;
  if (!offered.has(name)) {
    throw new GuardError('MODE_REFUSED', `${name} is not available: this server runs in ${mode} mode. Report what you needed it for instead.`);
  }
  if (args?.user_approved === true) {
    throw new GuardError(
      'MODE_REFUSED',
      `This server runs in ${mode} mode, so nothing can be approved from here. Leave the write undone and report its reasons in your output; a person decides.`,
    );
  }
  if (name === 'sn_update_set' && mode !== 'bench' && !READ_UPDATE_SET_ACTIONS.has(args?.action)) {
    throw new GuardError('MODE_REFUSED', `sn_update_set action "${args?.action}" changes the instance; in ${mode} mode only ${[...READ_UPDATE_SET_ACTIONS].join(', ')} are allowed.`);
  }
}
