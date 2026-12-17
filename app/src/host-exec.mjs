// The harness runs some commands with "this node" (process.execPath): npm's own script and now-sdk build, when it
// merges a story's branches. Inside kiwistack, process.execPath is kiwistack.exe (or electron.exe), which is not a Node.js:
// kiwistack.exe has run-as-node switched off (tools/package-win.mjs). So kiwistack gives the harness an exec that runs those
// on the computer's own Node.js, found on PATH, and says plainly when there is none. Everything else goes through
// unchanged.
import { existsSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { realExec } from '../../harness/src/base.mjs';

/** The computer's own node, from PATH, or null. */
export function hostNode(env = process.env, platform = process.platform, exists = existsSync) {
  const names = platform === 'win32' ? ['node.exe'] : ['node'];
  const path = env.PATH || env.Path || '';
  for (const dir of path.split(platform === 'win32' ? ';' : delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const p = join(dir.replace(/^"|"$/g, ''), n);
      if (exists(p)) return p;
    }
  }
  return null;
}

/** npm's own script beside a node: no shell, so the .cmd shims on Windows don't matter. */
export function npmBeside(node, exists = existsSync) {
  const dir = dirname(node);
  return [join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')].find((p) => exists(p)) || null;
}

const NO_NODE = "Node.js isn't installed on this computer (there is no node on PATH). Merging builds the story with npm and now-sdk on this computer, so it needs Node.js: install it, restart kiwistack, then merge again.";
const NO_NPM = (node) => `npm wasn't found beside ${node}. Reinstall Node.js with npm, restart kiwistack, then merge again.`;

/**
 * An exec for createHarness. Under Electron, a command for process.execPath runs on the host's node, and a bare
 * "npm" on that node's npm-cli.js. Under plain Node.js (the CLI, the tests) it is the harness's own exec.
 */
export function createHostExec({ base = realExec, self = process.execPath, electron = Boolean(process.versions.electron), findNode = () => hostNode(), findNpm = npmBeside } = {}) {
  if (!electron) return base;
  let node;
  const fail = (message) => Promise.resolve({ code: -1, stdout: '', stderr: message });
  return (cmd, args = [], opts = {}) => {
    if (cmd !== self && cmd !== 'npm') return base(cmd, args, opts);
    if (node === undefined) node = findNode();
    if (!node) return fail(NO_NODE);
    if (cmd === self) return base(node, args, opts);
    const npm = findNpm(node);
    return npm ? base(node, [npm, ...args], opts) : fail(NO_NPM(node));
  };
}
