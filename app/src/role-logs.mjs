// Each role's output, kept on disk so a story's lanes can show it after kiwistack restarts.
//
// The files live in kiwistack's own data folder, never in the story's worktrees: the run folder is committed onto the
// pull request branch (the proof check commits it), so a log there would be published with the pull request and
// would make the merge refuse a dirty tree.
//
// One file per lane: <dir>/<slug>/<lane>.jsonl, rewritten each time the lane starts. Its first line is
// {"start": {...}}, then one {"t": ms, "l": raw} per log line, then {"end": {...}} when the lane ends. Raw lines are
// kept, not summaries, so the feed reads them the same way as live output.
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_SAVED_LINES = 20_000; // past this a lane's file stops growing, and says so
export const MAX_SAVED_BYTES = 32 * 1024 * 1024; // the same, by size
export const MAX_LINE_CHARS = 64 * 1024; // a single line longer than this is cut
export const MAX_READ_LINES = 3000; // what a lane shows from a saved file: the last lines, as for live output

const SLUG = /^[a-z0-9][a-z0-9-]{0,120}$/;

/** The file name for a lane. Lane ids have a colon (developer:fix), which on NTFS would name a data stream. */
export function laneFile(lane) {
  const name = String(lane).replace(/:/g, '.');
  if (!/^[a-z0-9][a-z0-9.-]{0,40}$/.test(name)) throw Object.assign(new Error(`Not a lane name: ${lane}`), { code: 'BAD_ROLE' });
  return `${name}.jsonl`;
}

function slugDir(dir, slug) {
  if (!SLUG.test(String(slug))) throw Object.assign(new Error(`Not a story slug: ${slug}`), { code: 'BAD_SLUG' });
  return join(dir, slug);
}

export function createRoleLogs(dir) {
  /** Starts a lane's file afresh. Returns { line(raw, at), end(summary) }; writing never throws into the role. */
  function open(slug, lane, start) {
    let out = null;
    let count = 0;
    let bytes = 0;
    let cut = false;
    try {
      const d = slugDir(dir, slug);
      mkdirSync(d, { recursive: true });
      out = createWriteStream(join(d, laneFile(lane)), { flags: 'w', encoding: 'utf8' });
      out.on('error', () => { out = null; });
      out.write(`${JSON.stringify({ start })}\n`);
    } catch { out = null; }
    return {
      line(raw, at) {
        if (!out || cut) return;
        const l = String(raw ?? '');
        const text = `${JSON.stringify({ t: at, l: l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)} …(cut)` : l })}\n`;
        bytes += text.length;
        if (++count > MAX_SAVED_LINES || bytes > MAX_SAVED_BYTES) {
          cut = true;
          out.write(`${JSON.stringify({ cut: count - 1 })}\n`);
          return;
        }
        out.write(text);
      },
      end(summary) {
        if (!out) return;
        out.end(`${JSON.stringify({ end: summary })}\n`);
        out = null;
      },
    };
  }

  /** The saved lanes of a story: lane -> { start, end, lines } with counts only, for the board to offer. */
  function list(slug) {
    let d;
    try { d = slugDir(dir, slug); } catch { return {}; }
    if (!existsSync(d)) return {};
    const out = {};
    for (const f of readdirSync(d)) {
      if (!f.endsWith('.jsonl')) continue;
      const lane = f.slice(0, -'.jsonl'.length).replace(/\./g, ':');
      const saved = read(slug, lane, { headOnly: true });
      if (saved) out[lane] = saved;
    }
    return out;
  }

  /** A lane's saved output: { start, end, cut, count, lines: [{ raw, at }] } with the last MAX_READ_LINES lines. */
  function read(slug, lane, { headOnly = false } = {}) {
    let file;
    try { file = join(slugDir(dir, slug), laneFile(lane)); } catch { return null; }
    if (!existsSync(file) || !statSync(file).isFile()) return null;
    let start = null;
    let end = null;
    let cut = 0;
    const lines = [];
    let count = 0;
    for (const t of readFileSync(file, 'utf8').split('\n')) {
      if (!t) continue;
      let o;
      try { o = JSON.parse(t); } catch { continue; }
      if (o && typeof o === 'object') {
        if ('start' in o) start = o.start;
        else if ('end' in o) end = o.end;
        else if ('cut' in o) cut = Number(o.cut) || 0;
        else if (typeof o.l === 'string') {
          count++;
          if (!headOnly) {
            lines.push({ raw: o.l, at: Number(o.t) || null });
            if (lines.length > 2 * MAX_READ_LINES) lines.splice(0, lines.length - MAX_READ_LINES);
          }
        }
      }
    }
    if (!start) return null;
    return { start, end, cut, count, ...(headOnly ? {} : { lines: lines.slice(-MAX_READ_LINES) }) };
  }

  return { open, list, read };
}
