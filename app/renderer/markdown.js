// Reading a run's Markdown files and its diff.patch on screen.
//
// Text from a run folder was written by an agent, so it is data, never markup: these functions parse it into plain
// objects, and the render functions build elements from a fixed set of tags with h(), whose children become text
// nodes. Nothing here sets innerHTML, takes a tag, class or attribute name from the file, or makes a link: a link is
// shown as its text and its address.
import { h } from './dom.js';

const MAX_BLOCKS = 4000;

/** Inline Markdown: `code`, **strong**, *em* / _em_, [text](url). Returns [{ t, text, url? }]. */
export function parseInline(text) {
  const out = [];
  const s = String(text ?? '');
  const re = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|(?<![\w])_([^_\n]+)_(?![\w])|\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > last) out.push({ t: 'text', text: s.slice(last, m.index) });
    if (m[1] != null) out.push({ t: 'code', text: m[1] });
    else if (m[2] != null || m[3] != null) out.push({ t: 'strong', text: m[2] ?? m[3] });
    else if (m[4] != null || m[5] != null) out.push({ t: 'em', text: m[4] ?? m[5] });
    else out.push({ t: 'link', text: m[6], url: m[7] });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ t: 'text', text: s.slice(last) });
  return out;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/**
 * Block Markdown into [{ type, ... }]: h (level, text), p, ul / ol (items), code (text, lang), table (head, rows),
 * quote, hr. Anything it doesn't know is a paragraph of text.
 */
export function parseMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  const flush = () => { if (para.length) { blocks.push({ type: 'p', text: para.join(' ') }); para = []; } };
  for (let i = 0; i < lines.length && blocks.length < MAX_BLOCKS; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(```+|~~~+)\s*([\w+-]*)/);
    if (fence) {
      flush();
      const body = [];
      for (i++; i < lines.length && !lines[i].trimStart().startsWith(fence[1]); i++) body.push(lines[i]);
      blocks.push({ type: 'code', text: body.join('\n'), lang: fence[2] || '' });
      continue;
    }
    const head = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (head) { flush(); blocks.push({ type: 'h', level: head[1].length, text: head[2] }); continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); blocks.push({ type: 'hr' }); continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      flush();
      const table = { type: 'table', head: cells(line), rows: [] };
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) table.rows.push(cells(lines[i]));
      i--;
      blocks.push(table);
      continue;
    }
    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (item) {
      flush();
      const type = /\d/.test(item[2]) ? 'ol' : 'ul';
      const prev = blocks.at(-1);
      const entry = { text: item[3], depth: Math.min(3, Math.floor(item[1].replace(/\t/g, '  ').length / 2)) };
      if (prev && prev.type === type && !prev.closed) prev.items.push(entry);
      else blocks.push({ type, items: [entry] });
      continue;
    }
    if (/^\s*>/.test(line)) { flush(); blocks.push({ type: 'quote', text: line.replace(/^\s*>\s?/, '') }); continue; }
    if (!line.trim()) { flush(); const prev = blocks.at(-1); if (prev && (prev.type === 'ul' || prev.type === 'ol')) prev.closed = true; continue; }
    // A line under a list item that is indented continues it.
    const prev = blocks.at(-1);
    if (!para.length && prev && (prev.type === 'ul' || prev.type === 'ol') && !prev.closed && /^\s{2,}\S/.test(line)) {
      prev.items.at(-1).text += ` ${line.trim()}`;
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return blocks;
}

function inline(text) {
  return parseInline(text).map((p) => {
    if (p.t === 'code') return h('code', p.text);
    if (p.t === 'strong') return h('strong', p.text);
    if (p.t === 'em') return h('em', p.text);
    if (p.t === 'link') return h('span.md-link', p.text, h('span.md-url', ` (${p.url})`));
    return p.text;
  });
}

const HEADINGS = ['h3', 'h3', 'h4', 'h5', 'h6', 'h6'];

/** A Markdown file as elements: div.md. */
export function renderMarkdown(text) {
  const out = h('div.md');
  for (const b of parseMarkdown(text)) {
    if (b.type === 'h') out.append(h(HEADINGS[b.level - 1] || 'h6', inline(b.text)));
    else if (b.type === 'p') out.append(h('p', inline(b.text)));
    else if (b.type === 'quote') out.append(h('blockquote', inline(b.text)));
    else if (b.type === 'hr') out.append(h('hr'));
    else if (b.type === 'code') out.append(h('pre.md-code', h('code', b.text)));
    else if (b.type === 'ul' || b.type === 'ol') {
      out.append(h(b.type === 'ol' ? 'ol' : 'ul', b.items.map((it) => h('li', { 'data-depth': String(it.depth) }, inline(it.text)))));
    } else if (b.type === 'table') {
      out.append(h('div.md-table', h('table', h('thead', h('tr', b.head.map((c) => h('th', inline(c))))),
        h('tbody', b.rows.map((r) => h('tr', b.head.map((_, i) => h('td', inline(r[i] ?? '')))))))));
    }
  }
  return out;
}

/**
 * A unified diff (git diff) into [{ path, from, binary, adds, dels, hunks: [{ head, lines: [{ kind, text, a, b }] }] }].
 * kind is add, del or ctx; a and b are the old and new line numbers.
 */
export function parseDiff(text) {
  const files = [];
  let file = null;
  let hunk = null;
  let a = 0;
  let b = 0;
  for (const line of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const start = line.match(/^diff --git a\/(.*) b\/(.*)$/);
    if (start) {
      file = { path: start[2], from: start[1], binary: false, adds: 0, dels: 0, hunks: [], status: '' };
      files.push(file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (!hunk) {
      if (/^new file mode/.test(line)) file.status = 'added';
      else if (/^deleted file mode/.test(line)) file.status = 'deleted';
      else if (/^rename to /.test(line)) file.status = 'renamed';
      else if (/^Binary files /.test(line)) file.binary = true;
      else if (line.startsWith('+++ ') && line !== '+++ /dev/null') file.path = line.slice(4).replace(/^b\//, '');
    }
    const at = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (at) {
      hunk = { head: line, lines: [] };
      file.hunks.push(hunk);
      a = Number(at[1]);
      b = Number(at[2]);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('+')) { hunk.lines.push({ kind: 'add', text: line.slice(1), a: null, b: b++ }); file.adds++; }
    else if (line.startsWith('-')) { hunk.lines.push({ kind: 'del', text: line.slice(1), a: a++, b: null }); file.dels++; }
    else if (line.startsWith(' ')) hunk.lines.push({ kind: 'ctx', text: line.slice(1), a: a++, b: b++ });
    else if (line.startsWith('\\')) hunk.lines.push({ kind: 'note', text: line.slice(2), a: null, b: null });
  }
  return files;
}

export const MAX_DIFF_LINES = 500; // per file, before "Show the rest"
export const OPEN_DIFF_LINES = 500; // drawn up front; files after that open closed and draw when opened

function diffRows(lines) {
  return lines.map((l) => h(`div.dl.${l.kind === 'add' ? 'add' : l.kind === 'del' ? 'del' : l.kind === 'note' ? 'note' : 'ctx'}`,
    h('span.ln', l.a ?? ''), h('span.ln', l.b ?? ''), h('span.mark', l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '), h('span.code', l.text)));
}

/** diff.patch as elements: a list of the files to jump to, then each file, collapsible, its lines coloured. */
export function renderDiff(text) {
  const files = parseDiff(text);
  const out = h('div.diff');
  if (!files.length) { out.append(h('p.muted.small', 'This patch has no file changes in it.'), h('pre', String(text ?? ''))); return out; }
  const adds = files.reduce((n, f) => n + f.adds, 0);
  const dels = files.reduce((n, f) => n + f.dels, 0);
  // Files open with their lines drawn until OPEN_DIFF_LINES are on screen; after that a file starts closed and its
  // lines are drawn the first time you open it, so a patch of hundreds of files doesn't stall the window.
  let budget = OPEN_DIFF_LINES;
  const sections = files.map((f, i) => {
    const flat = f.hunks.flatMap((hk) => [{ kind: 'hunk', text: hk.head }, ...hk.lines]);
    const body = h('div.diff-body');
    const lines = Math.min(flat.length, MAX_DIFF_LINES);
    const open = budget > 0;
    budget -= lines;
    const fill = () => {
      const show = (rows) => body.append(...rows.map((l) => (l.kind === 'hunk' ? h('div.dl.hunk', h('span.code', l.text)) : diffRows([l])[0])));
      show(flat.slice(0, MAX_DIFF_LINES));
      if (flat.length > MAX_DIFF_LINES) {
        const more = h('button.link.small', { type: 'button' }, `Show the other ${(flat.length - MAX_DIFF_LINES).toLocaleString('en-GB')} lines`);
        more.addEventListener('click', () => { more.remove(); show(flat.slice(MAX_DIFF_LINES)); });
        body.append(more);
      }
      if (f.binary) body.append(h('p.muted.small', 'A binary file: its contents are not shown.'));
    };
    const section = h('details.diff-file', { open: open ? true : null, 'data-index': String(i) },
      h('summary', h('span.mono', f.path), f.status ? h('span.diff-status', f.status) : null,
        h('span.diff-count', h('span.plus', `+${f.adds}`), ' ', h('span.minus', `−${f.dels}`))),
      body);
    if (open) fill();
    else section.addEventListener('toggle', () => { if (section.open && !body.childNodes.length) fill(); });
    return section;
  });
  const jump = h('ol.diff-files', files.map((f, i) => h('li', h('button.link.small', {
    type: 'button',
    onclick: () => { sections[i].open = true; sections[i].scrollIntoView({ block: 'start' }); },
  }, f.path), h('span.diff-count', h('span.plus', ` +${f.adds}`), ' ', h('span.minus', `−${f.dels}`)))));
  out.append(h('p.small.diff-total', `${files.length} ${files.length === 1 ? 'file' : 'files'} changed, ${adds.toLocaleString('en-GB')} lines added, ${dels.toLocaleString('en-GB')} taken out.`), jump, ...sections);
  return out;
}
