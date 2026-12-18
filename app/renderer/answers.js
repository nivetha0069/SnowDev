// Answers to acceptance.md's open questions, written back into the file. No DOM here, so the tests read it directly.
//
// An answered question leaves "## Open questions" and goes, with its answer, under "## Answered questions" right after
// it, which the developer and the testers read with the rest of the file. Each criterion in the harness's parser ends at
// the next "## " heading, so the new section can't end up inside one. An answer is kept on one line: a line break in it
// could otherwise start a heading of its own.

const OPEN = '## Open questions';
const ANSWERED = '## Answered questions';
const clean = (l) => l.replace(/^\s*[-*\d.]+\s*/, '').trim(); // as the harness reads a question (parseAcceptance)
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** The span of a "## Heading" section in text: { start, bodyStart, end } (end before the next "## "), or null. */
function sectionAt(text, heading) {
  const m = new RegExp(`(^|\\n)${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]*(?=\\n|$)`).exec(text);
  if (!m) return null;
  const start = m.index + m[1].length;
  const bodyStart = start + m[0].length - m[1].length;
  const next = text.slice(bodyStart).search(/\n## /);
  return { start, bodyStart, end: next < 0 ? text.length : bodyStart + next };
}

/**
 * text with the given answers written in. answers maps a question (as readAcceptance lists it) to its answer; empty
 * answers are skipped. Returns the text unchanged when nothing is answered.
 */
export function answerQuestions(text, answers) {
  const given = [...(answers instanceof Map ? answers : new Map(Object.entries(answers || {})))]
    .map(([q, a]) => [String(q), oneLine(a)]).filter(([, a]) => a);
  if (!given.length) return text;
  const open = sectionAt(text, OPEN);
  if (!open) return text;
  const done = new Map(given);
  const body = text.slice(open.bodyStart, open.end).split('\n');
  const kept = [];
  const moved = [];
  for (const line of body) {
    const q = clean(line);
    if (q && done.has(q)) { moved.push(`- Q: ${q}\n  A: ${done.get(q)}`); done.delete(q); } else kept.push(line);
  }
  if (!moved.length) return text;
  const keptBody = kept.join('\n').replace(/\n+$/, '');
  let out = `${text.slice(0, open.bodyStart)}${keptBody}\n${text.slice(open.end)}`;
  // Add to an existing "## Answered questions", or start one right after the open questions.
  const answered = sectionAt(out, ANSWERED);
  if (answered) {
    const before = out.slice(0, answered.end).replace(/\n+$/, '');
    out = `${before}\n${moved.join('\n')}\n${out.slice(answered.end).replace(/^\n+/, '\n')}`;
  } else {
    const o = sectionAt(out, OPEN);
    const head = out.slice(0, o.end).replace(/\n+$/, '');
    const tail = out.slice(o.end).replace(/^\n+/, '');
    out = `${head}\n\n${ANSWERED}\n${moved.join('\n')}\n${tail ? `\n${tail}` : ''}`;
  }
  return out;
}

/** The answered questions in text: [{ question, answer }], as answerQuestions writes them. */
export function answeredQuestions(text) {
  const at = sectionAt(String(text ?? ''), ANSWERED);
  if (!at) return [];
  const out = [];
  for (const line of text.slice(at.bodyStart, at.end).split('\n')) {
    const q = line.match(/^\s*-\s*Q:\s*(.+)$/);
    const a = line.match(/^\s+A:\s*(.+)$/);
    if (q) out.push({ question: q[1].trim(), answer: '' });
    else if (a && out.length) out.at(-1).answer = a[1].trim();
  }
  return out;
}
