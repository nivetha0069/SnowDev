// The agents a role can run on, and what each needs in its sandbox: the sbx agent it is created as, the file it reads
// its instructions from, how it is installed and signed in, how it reaches the sandbox's ServiceNow server, the
// command line that runs it headless, and how its log reports usage.
import { HarnessError } from './base.mjs';

const AGY = '/home/agent/.local/bin/agy';
const MUSE = '/home/agent/.local/bin/muse';

/**
 * sbx: the sbx agent the sandbox is created as. Gemini (agy) and Muse are not sbx built-ins, so their sandboxes are
 * plain shells the harness installs the CLI into.
 * file: the instruction file the agent reads from its working folder.
 * model: the model the harness asks for, where the CLI takes one on the command line.
 * proven: false while nobody has run the agent end to end here; the harness says so before it runs.
 * models: the models a run may choose for a role on this agent (setRunModel), passed on the command line. An empty
 * list means the agent runs on its own default only. A model with proven: false hasn't been run here yet.
 */
export const AGENT_SPECS = {
  claude: {
    sbx: 'claude', file: 'CLAUDE.md', label: 'Claude', proven: true,
    models: [
      { id: 'claude-opus-5-5', label: 'Opus 5.5' },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
      { id: 'claude-fable-5-2', label: 'Fable 5.2' },
    ],
  },
  codex: {
    sbx: 'codex', file: 'AGENTS.md', label: 'Codex', proven: true,
    // codex exec -m <model>. The ids are the ones `codex debug models` lists as visible (visibility "list") in the
    // Codex CLI on the host, 2026-12-11; the sandbox's Codex may be another version, so none is marked as run here.
    models: [
      ['gpt-6.2-sol', 'GPT-6.2-Sol'], ['gpt-6.2-astra', 'GPT-6.2-Astra'], ['gpt-6.1-terra', 'GPT-6.1 Terra'],
      ['gpt-6.1-sol', 'GPT-6.1-Sol'], ['gpt-6-astra', 'GPT-6-Astra'], ['gpt-6-sol', 'GPT-6-Sol'], ['gpt-6-luna', 'GPT-6-Luna'],
      ['gpt-5.6-luna', 'GPT-5.6-Luna'],
    ].map(([id, label]) => ({ id, label, proven: false })),
  },
  // Google's Antigravity CLI, signed in with the person's Google account. Gemini 4 Neon by default; `agy models` in
  // the sandbox lists the others.
  agy: {
    sbx: 'shell', file: 'AGENTS.md', label: 'Gemini 4 Neon (Antigravity CLI)', model: 'gemini-4-neon-high', proven: true,
    // The sandboxes' network denies what it doesn't list. The installer and its download server are allowed for the
    // one sandbox that installs it, never for all sandboxes.
    installHosts: ['antigravity.google:443', 'antigravity-cli-auto-updater-974169037036.us-central1.run.app:443'],
    // Always the model above: hasModel checks the account offers it, and other ids aren't confirmed here.
    models: [],
  },
  // Meta's Muse Code CLI, for Muse Wonder. Its install site, sign-in and headless flags come from docs nobody here has
  // confirmed, so the harness never installs it: the person installs it and signs in by hand, once per sandbox.
  muse: { sbx: 'shell', file: 'AGENTS.md', label: 'Muse Wonder (Muse Code CLI)', model: 'muse-wonder-1.0', proven: false, models: [] },
};

/**
 * Whether an agent can run in a sandbox now, without running it: { signedIn, setUp, command }. signedIn is null where
 * the harness can't tell: Claude signs in through sbx's account-wide secret, not per sandbox. command is what the
 * person runs in a terminal to sign in or set up. Checking runs a command in the sandbox, which starts it if stopped.
 */
export async function signInStatus(ctx, sbx, name, agent) {
  const run = (args, opts = {}) => ctx.exec(sbx, args, opts);
  if (agent === 'codex') {
    const command = `sbx exec -it ${name} codex login --device-auth`;
    return { setUp: true, signedIn: (await run(['exec', name, 'codex', 'login', 'status'])).code === 0, command };
  }
  if (agent === 'agy') {
    const command = `sbx exec -it ${name} ${AGY}`;
    if ((await run(['exec', name, 'test', '-x', AGY])).code !== 0) return { setUp: false, signedIn: false, command: null };
    // Listing models needs a signed-in account; a sandbox nobody has signed in to exits with an error.
    const models = await run(['exec', name, AGY, 'models'], { timeout: 2 * 60_000 });
    const signedIn = models.code === 0 && /gemini/i.test(models.stdout);
    // An account without the model (a different Google account, or a plan without Neon) is signed in but can't run it.
    const hasModel = signedIn && models.stdout.split(/\r?\n/).some((l) => l.split(/\s/)[0] === AGENT_SPECS.agy.model);
    return { setUp: true, signedIn, hasModel, command };
  }
  if (agent === 'muse') {
    const command = `sbx exec -it ${name} sh`;
    // Muse's sign-in check is undocumented: installed is as far as the harness can tell.
    const installed = (await run(['exec', name, 'test', '-x', MUSE])).code === 0;
    return { setUp: installed, signedIn: installed ? null : false, command };
  }
  return { setUp: true, signedIn: null, command: null };
}

/**
 * Gets an agy or muse sandbox ready: the CLI installed, signed in, and pointed at the sandbox's MCP gateway when the
 * role has a ServiceNow server. Claude and Codex come with their sandboxes; Codex's sign-in is checked here too.
 * step(label, args, opts) runs an sbx command and logs it.
 */
export async function prepareAgent(ctx, sbx, name, agent, { role, staticMcp, step, onLog }) {
  const run = (args, opts = {}) => ctx.exec(sbx, args, opts);
  if (agent === 'codex') {
    const { signedIn, command } = await signInStatus(ctx, sbx, name, agent);
    if (!signedIn) {
      throw new HarnessError('NOT_SIGNED_IN', `Codex isn't signed in in the sandbox ${name}. Sign in once, in a terminal: ` +
        `${command}. Then start ${role} again.`, { command });
    }
    return;
  }
  if (agent === 'agy') {
    if ((await run(['exec', name, 'test', '-x', AGY])).code !== 0) {
      for (const host of AGENT_SPECS.agy.installHosts) {
        const r = await step(`allowing ${host} for ${name} only`, ['policy', 'allow', 'network', '--sandbox', name, host]);
        // Already allowed is fine; anything else shows in the install that follows.
        if (r.code !== 0) onLog(`! allowing ${host}: ${(r.stderr || r.stdout).trim()}`);
      }
      // Google's script checks the build's SHA-512 before it installs it in ~/.local/bin.
      const r = await step('installing the Antigravity CLI in the sandbox', ['exec', name, 'sh', '-c',
        'curl -fsSL https://antigravity.google/cli/install.sh -o /tmp/agy-install.sh && bash /tmp/agy-install.sh'], { timeout: 10 * 60_000 });
      if (r.code !== 0) {
        throw new HarnessError('SETUP_FAILED', 'Installing the Antigravity CLI in the sandbox failed; see the log.',
          { command: `sbx exec -it ${name} sh -c "curl -fsSL https://antigravity.google/cli/install.sh | bash"` });
      }
    }
    // agy reads MCP servers from its own file. The sandbox's gateway serves the role's ServiceNow server over HTTP.
    const config = staticMcp === 'none'
      ? 'printf \'{"mcpServers":{}}\\n\''
      : 'printf \'{"mcpServers":{"sandbox-gateway":{"serverUrl":"%s"}}}\\n\' "$MCP_GATEWAY_URL"';
    const c = await run(['exec', name, 'sh', '-c', `mkdir -p ~/.gemini/config && ${config} > ~/.gemini/config/mcp_config.json`]);
    if (c.code !== 0) {
      throw new HarnessError('SETUP_FAILED', `Pointing the Antigravity CLI at the sandbox's MCP gateway failed: ${(c.stderr || c.stdout).trim()}`,
        { command: `sbx exec -it ${name} sh` });
    }
    const { signedIn, hasModel, command } = await signInStatus(ctx, sbx, name, agent);
    if (!signedIn) {
      throw new HarnessError('NOT_SIGNED_IN', `The Antigravity CLI isn't signed in in the sandbox ${name}. Sign in once, in a terminal: ` +
        `${command}, choose Google OAuth, open the link it prints and paste the code back. Then start ${role} again.`, { command });
    }
    if (!hasModel) {
      throw new HarnessError('NOT_SIGNED_IN', `The Google account signed in to the sandbox ${name} doesn't offer ${AGENT_SPECS.agy.model}. ` +
        `Sign in with the account that has Gemini 4 Neon: run ${command}, type /logout, then sign in again. Then start ${role} again.`, { command });
    }
    return;
  }
  if (agent === 'muse') {
    const { setUp, command } = await signInStatus(ctx, sbx, name, agent);
    if (!setUp) {
      throw new HarnessError('NOT_SET_UP', `The Muse Code CLI isn't installed in the sandbox ${name}, and the harness doesn't install it ` +
        `until its install site is confirmed as Meta's. Install it there by hand (${command}), sign in, and choose ` +
        `${AGENT_SPECS.muse.model} with /model. Then start ${role} again.`, { command });
    }
    onLog('! muse has not been run end to end here yet: its headless flags and usage output come from unconfirmed docs');
    if (staticMcp !== 'none') onLog('! muse is not connected to the ServiceNow server: how it configures MCP is undocumented, so it reads files only');
  }
}

/**
 * The model an agent is asked for on its command line: the one given (Claude, Codex), agy's fixed one, or null when
 * the CLI picks its own default (Muse, or no model given). What usage records as model_requested.
 */
export function modelRequested(agent, model = null) {
  if (agent === 'agy') return AGENT_SPECS.agy.model;
  if (agent === 'muse') return null;
  return model || null;
}

/** The command line that runs the agent headless on one prompt. */
export function agentCommand(agent, text, { model = null } = {}) {
  switch (agent) {
    case 'codex': return ['codex', 'exec', '--json', '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', ...(model ? ['-m', model] : []), text];
    // The sandbox is the boundary, as for Codex: agy approves its own tool calls inside it.
    case 'agy': return [AGY, '-p', text, '--model', AGENT_SPECS.agy.model, '--output-format', 'stream-json', '--dangerously-skip-permissions'];
    // Muse picks its model from its own settings (/model at sign-in); "never" keeps Muse's own sandbox on.
    case 'muse': return [MUSE, 'exec', '--json', '--approval-mode', 'never', text];
    default: return ['claude', '-p', text, ...(model ? ['--model', model] : []), '--output-format', 'stream-json', '--verbose'];
  }
}

/**
 * Reads one line of an agent's log into the usage tally u ({ result, tokens, turns }). Claude ends with a "result"
 * line that has a price; Codex reports each turn; agy ends with a "result" event; Muse's format is unconfirmed, so
 * the last line carrying a usage object wins.
 */
export function readUsageLine(agent, line, u) {
  if (!line.startsWith('{')) return;
  let o;
  try { o = JSON.parse(line); } catch { return; }
  if (agent === 'claude' || !agent) {
    if (o.type === 'result') u.result = o;
  } else if (agent === 'codex') {
    if (o.type === 'turn.completed' && o.usage) {
      u.tokens ||= {};
      for (const [k, v] of Object.entries(o.usage)) if (typeof v === 'number') u.tokens[k] = (u.tokens[k] || 0) + v;
      u.turns = (u.turns || 0) + 1;
    }
  } else if (agent === 'agy') {
    if (o.event === 'result' && o.result) {
      u.tokens = o.result.usage || null;
      u.turns = o.result.num_turns ?? null;
      u.duration_ms = o.result.duration_seconds != null ? Math.round(o.result.duration_seconds * 1000) : null;
      u.status = o.result.status;
    }
  } else if (agent === 'muse') {
    const usage = o.usage || o.result?.usage || o.data?.usage;
    if (usage && typeof usage === 'object') { u.tokens = usage; u.turns = (u.turns || 0) + 1; }
  }
}

/** The usage record a run leaves, whatever the agent: tokens, time and, where the agent gives one, the list price. */
export function usageRecord(agent, u, elapsed) {
  if (u.result) {
    const r = u.result;
    return { agent, usage: r.usage, modelUsage: r.modelUsage, cost_usd: r.total_cost_usd ?? null, duration_ms: r.duration_ms, num_turns: r.num_turns };
  }
  if (!u.tokens) return null;
  return {
    agent,
    ...(AGENT_SPECS[agent]?.model ? { model: AGENT_SPECS[agent].model } : {}),
    usage: u.tokens,
    cost_usd: null,
    duration_ms: u.duration_ms ?? elapsed,
    num_turns: u.turns ?? null,
  };
}
