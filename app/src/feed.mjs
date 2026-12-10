// Turns the lines startRole's onLog streams into something a person can read: the harness's own "> ..." progress
// lines stay as they are, and the agent's JSON output (Claude Code's stream-json or Codex's --json) collapses into a
// short feed. Every line is parsed defensively: an unknown shape is kept for the raw view and left out of the feed.

const MAX = 220;

function short(text, max = MAX) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function baseName(p) {
  return String(p || '').split(/[\\/]/).filter(Boolean).pop() || String(p || '');
}

function tokens(usage) {
  if (!usage || typeof usage !== 'object') return '';
  const input = (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.cached_input_tokens || 0);
  const output = usage.output_tokens || 0;
  if (!input && !output) return '';
  return `${input.toLocaleString('en-GB')} tokens in, ${output.toLocaleString('en-GB')} out`;
}

function duration(ms) {
  if (!Number.isFinite(ms)) return '';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** A tool name in plain words: Read, Bash, mcp__kiwi-sn-readonly__sn_query, mcp__firecrawl__firecrawl_scrape... */
export function toolWords(name, input = {}) {
  const n = String(name || '');
  const mcp = /^mcp__([^_]+(?:[-_][^_]+)*?)__(.+)$/.exec(n);
  if (mcp) {
    const [, server, tool] = mcp;
    if (/firecrawl/.test(server)) {
      if (/search/.test(tool)) return `Searches the web${input.query ? `: ${short(input.query, 90)}` : ''}`;
      if (/scrape|extract/.test(tool)) return `Reads a web page${input.url ? `: ${short(input.url, 90)}` : ''}`;
      return `Uses the web tool ${tool}`;
    }
    if (/^kiwi-sn|servicenow/.test(server)) return `Asks ServiceNow (${tool}${input.table ? ` on ${input.table}` : ''})`;
    return `Uses ${server} (${tool})`;
  }
  switch (n) {
    case 'Read': return `Reads ${baseName(input.file_path)}`;
    case 'Write': return `Writes ${baseName(input.file_path)}`;
    case 'Edit': case 'MultiEdit': return `Edits ${baseName(input.file_path)}`;
    case 'Bash': return `Runs a command: ${short(input.command, 100)}`;
    case 'Grep': case 'Glob': return `Searches the files${input.pattern ? ` for ${short(input.pattern, 60)}` : ''}`;
    case 'WebFetch': return `Reads a web page${input.url ? `: ${short(input.url, 90)}` : ''}`;
    case 'WebSearch': return `Searches the web${input.query ? `: ${short(input.query, 90)}` : ''}`;
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return 'Updates its to-do list';
    case 'Task': case 'Agent': return 'Hands a step to a helper';
    default: return `Uses ${n || 'a tool'}`;
  }
}

function claude(o) {
  if (o.type === 'system' && o.subtype === 'init') return [{ kind: 'feed', icon: 'start', text: `The agent started${o.model ? ` (${o.model})` : ''}.` }];
  if (o.type === 'assistant') {
    const content = Array.isArray(o.message?.content) ? o.message.content : (typeof o.message === 'string' ? [{ type: 'text', text: o.message }] : []);
    return content.flatMap((c) => {
      if (c.type === 'text' && c.text?.trim()) return [{ kind: 'feed', icon: 'say', text: short(c.text) }];
      if (c.type === 'tool_use') return [{ kind: 'feed', icon: 'tool', text: toolWords(c.name, c.input || {}) }];
      return [];
    });
  }
  if (o.type === 'result') {
    const bits = [o.num_turns ? `${o.num_turns} turns` : '', duration(o.duration_ms), tokens(o.usage)].filter(Boolean);
    const failed = o.is_error || (o.subtype && o.subtype !== 'success');
    return [{ kind: 'feed', icon: failed ? 'warn' : 'done', text: `${failed ? 'The agent stopped with an error' : 'The agent finished'}${bits.length ? `: ${bits.join(', ')}` : ''}.` }];
  }
  return null;
}

function codex(o) {
  if (o.type === 'thread.started') return [{ kind: 'feed', icon: 'start', text: 'The agent started.' }];
  if (o.type === 'turn.completed') {
    const t = tokens(o.usage);
    return [{ kind: 'feed', icon: 'done', text: `The agent finished its turn${t ? `: ${t}` : ''}.` }];
  }
  if (o.type === 'turn.failed' || o.type === 'error') {
    return [{ kind: 'feed', icon: 'warn', text: `The agent hit an error: ${short(o.error?.message || o.message || 'no details')}` }];
  }
  if (o.type === 'item.completed' && o.item) {
    const it = o.item;
    switch (it.type) {
      case 'agent_message': return it.text?.trim() ? [{ kind: 'feed', icon: 'say', text: short(it.text) }] : [];
      case 'command_execution': return [{ kind: 'feed', icon: 'tool', text: `Runs a command: ${short(it.command, 100)}${it.exit_code ? ` (exit ${it.exit_code})` : ''}` }];
      case 'mcp_tool_call': return [{ kind: 'feed', icon: 'tool', text: /^kiwi-sn/.test(it.server || '') ? `Asks ServiceNow (${it.tool})` : `Uses ${it.server || 'a tool'} (${it.tool})` }];
      case 'file_change': {
        const files = (it.changes || []).map((c) => baseName(c.path)).filter(Boolean);
        return [{ kind: 'feed', icon: 'tool', text: `Changes ${files.length ? files.join(', ') : 'files'}` }];
      }
      case 'web_search': return [{ kind: 'feed', icon: 'tool', text: `Searches the web${it.query ? `: ${short(it.query, 90)}` : ''}` }];
      case 'error': return [{ kind: 'feed', icon: 'warn', text: short(it.message || 'An error') }];
      default: return [];
    }
  }
  if (typeof o.type === 'string' && /^(item\.|turn\.started)/.test(o.type)) return [];
  return null;
}

/**
 * Google's Antigravity CLI (agy) with --output-format stream-json. Only its first and last events are known for sure
 * ("init", and "result" with status, num_turns, duration_seconds and usage); the ones in between show nothing rather
 * than a guess.
 */
function agy(o) {
  if (typeof o.event !== 'string') return null;
  if (o.event === 'init') return [{ kind: 'feed', icon: 'start', text: 'The agent started.' }];
  if (o.event === 'result' && o.result) {
    const r = o.result;
    const bits = [r.num_turns ? `${r.num_turns} turns` : '', duration(r.duration_seconds != null ? r.duration_seconds * 1000 : null), tokens(r.usage)].filter(Boolean);
    const failed = r.status && !/^success$/i.test(r.status);
    return [{ kind: 'feed', icon: failed ? 'warn' : 'done', text: `${failed ? `The agent stopped (${r.status})` : 'The agent finished'}${bits.length ? `: ${bits.join(', ')}` : ''}.` }];
  }
  if (o.event === 'error') return [{ kind: 'feed', icon: 'warn', text: `The agent hit an error: ${short(o.error?.message || o.message || 'no details')}` }];
  return [];
}

/**
 * One log line in, the entries to show out. kind: 'progress' (the harness's "> ..." lines), 'warning' ("! ..."),
 * 'feed' (a readable summary of an agent JSON line), 'text' (any other plain line). JSON nobody recognises gives [].
 */
export function describeLine(line) {
  const s = String(line ?? '');
  if (s.startsWith('> ')) return [{ kind: 'progress', text: s.slice(2) }];
  if (s.startsWith('! ')) return [{ kind: 'warning', text: s.slice(2) }];
  const t = s.trim();
  if (!t) return [];
  if (t.startsWith('{')) {
    let o;
    try { o = JSON.parse(t); } catch { return [{ kind: 'text', text: short(t) }]; }
    if (!o || typeof o !== 'object') return [];
    return claude(o) ?? codex(o) ?? agy(o) ?? [];
  }
  return [{ kind: 'text', text: short(t) }];
}
