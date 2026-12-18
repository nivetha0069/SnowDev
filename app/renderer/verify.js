// Two readers for what the harness writes. commandIn finds the command in a harness message: a sign-in or install the
// person runs in a terminal. readVerify reads the verifier's verify.md: the verdict line, the findings by level, and
// what it couldn't prove. The verifier is advisory: none of it counts towards the proof check (gate.txt).
//
//   # Verification
//   Verdict: <n> of <m> passing tests prove their criterion
//   | Criterion | Test | Result | Why |
//   ## Findings
//   ### V1 (must) <title>
//   ## Not proven
//   - <a suspicion it couldn't prove>
(function (root) {
  /** The list items under a "## <name>" heading, up to the next heading of level 1 or 2. */
  function itemsUnder(text, name) {
    const m = new RegExp(`^##[ \\t]+${name}[ \\t]*$`, 'im').exec(text);
    if (!m) return [];
    const rest = text.slice(m.index + m[0].length);
    const end = rest.search(/^#{1,2}[ \t]/m);
    return (end < 0 ? rest : rest.slice(0, end)).split(/\r?\n/)
      .map((l) => /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(.*\S)/.exec(l)?.[1])
      .filter((i) => i && !/^(none|n\/a|nothing)\.?$/i.test(i));
  }

  function readVerify(text) {
    const s = String(text ?? '');
    // The template's exact shape, give or take bold markers and a closing full stop.
    const v = /^[ \t]*(?:\*\*|__)?Verdict:?(?:\*\*|__)?:?[ \t]*(\d+)[ \t]+of[ \t]+(\d+)[ \t]+passing tests?[ \t]+proves?[ \t]+(?:its|their)[ \t]+criteri(?:on|a)\.?(?:\*\*|__)?\.?[ \t]*$/im.exec(s);
    const findings = [...s.matchAll(/^###[ \t]+(V\d+)[ \t]*\((must|should)\)[ \t]*(.*)$/gim)]
      .map((m) => ({ id: m[1], level: m[2].toLowerCase(), title: m[3].trim() }));
    return {
      proved: v ? Number(v[1]) : null,
      of: v ? Number(v[2]) : null,
      verdict: v ? `${v[1]} of ${v[2]} passing tests prove their criterion` : null,
      findings,
      must: findings.filter((f) => f.level === 'must').length,
      should: findings.filter((f) => f.level === 'should').length,
      notProven: itemsUnder(s, 'Not proven').length,
    };
  }

  /** The sbx command in a harness message: "sbx exec -it <sandbox> <command...>", up to the comma or full stop after it. */
  function commandIn(message) {
    const m = /(sbx exec -it [^\s,()]*[^\s,().](?: [^\s,()]*[^\s,().])*?)(?=,|\.(?:\s|$)|\)|$)/.exec(String(message || ''));
    if (m) return m[1];
    // SANDBOX_OF_OTHER_RUN: "Remove it (sbx rm --force <sandbox>) and start <role> again."
    const rm = /\b(sbx rm --force [A-Za-z0-9][\w.-]*[A-Za-z0-9])/.exec(String(message || ''));
    return rm ? rm[1] : null;
  }

  /**
   * The verdict in words for a box: its headline and a line of counts. When the verdict line can't be read, it says
   * so and leaves the counts out, so an unreadable report never looks like a clean one.
   */
  function verdictWords(v) {
    if (!v.verdict) return { headline: "Its verdict couldn't be read here", counts: 'Open verify.md to see what the verifier found.' };
    const found = v.findings.length
      ? `${v.findings.length} finding${v.findings.length === 1 ? '' : 's'} (${v.must} must, ${v.should} should)`
      : 'No findings';
    return { headline: v.verdict, counts: `${found}${v.notProven ? `, ${v.notProven} not proven` : ''}.` };
  }

  root.readVerify = readVerify;
  root.verdictWords = verdictWords;
  root.commandIn = commandIn;
})(globalThis);
