#!/usr/bin/env node
// The SnowDev harness from a terminal. Same functions as the desktop app; see harness/API.md.
import { readFileSync } from 'node:fs';
import { createHarness, HarnessError } from './index.mjs';

const USAGE = `Usage: node harness/cli.mjs <command>

  check                                  Is this machine ready? Lists every setup check.
  fix <fix-id>                           Apply a fix that "check" offers.
  settings [--appRepo <dir>] [--worktrees <dir>] [--signer <name>] [--kiwiRoot <dir>]
                                         Show or change the settings (~/.kiwistack/harness.json).
  new (--story "<text>" | --story-file <file>) [--title "<title>"] [--no-crawl]
                                         Start a run: story branch, run folder, crawl brief.
  runs                                   List runs, newest first.
  show <slug>                            One run: its stage, branches and files.
  cat <slug> <file>                      Print one file from the run folder.
  check-brief <slug> --name "<name>"     Record that a person checked the crawl brief.
  acceptance <slug>                      The acceptance criteria and whether they are signed off.
  sign-off <slug> --name "<name>"        Sign off acceptance.md and cut the -dev and -acceptance branches.
  start <slug> <role> [--agent claude|codex|agy|muse] [--round test|fix]
                                         Run a role in its sandbox: crawler, requirements, developer, tester-1,
                                         tester-2, reviewer or verifier. --agent runs it on another agent this
                                         once: agy is Gemini 4 Neon, muse is Muse Wonder.
                                         Rounds: developer test (after a dev install) or fix, tester-1 fix; a fix
                                         round works from tester-2's qa.md.
  agents [<role> <claude|codex|agy|muse|default>]
                                         Show which agent each role runs on, or switch one from now on (for
                                         example when Codex is out of tokens, or the verifier to muse).
  merge <slug>                           Merge the -dev and -acceptance branches into -pr, build it on the host,
                                         and commit the build's ids. Install the pr worktree after it.
  record-install <slug> --name "<name>" [--tree dev|pr]
                                         Record that you installed a worktree's current commit: dev (before the
                                         developer's test round, the default) or pr (before tester-2).
  allow-round <slug> <developer|tester-1> --name "<name>"
                                         Give a role one fix round past the limit of 2, for this run only.
  record-pr <slug> --url <url> [--base <branch>]
                                         Record the pull request opened from the pr worktree, and save its diff
                                         for the reviewer.
  post-review <slug>                     Post the reviewer's verdicts on the recorded pull request.
  gate <slug>                            Run the proof gate on the reviewed pull request and write gate.txt.
`;

function flags(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--no-crawl') out.crawl = false;
    else if (a.startsWith('--')) out[a.slice(2)] = argv[++i];
    else out._.push(a);
  }
  return out;
}

async function main(argv) {
  const h = createHarness();
  const f = flags(argv);
  const [cmd, a, b] = f._;
  const print = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
  switch (cmd) {
    case 'check': {
      const checks = await h.checkSetup();
      for (const c of checks) {
        const mark = c.ok ? 'ok  ' : c.optional ? 'note' : 'FAIL';
        console.log(`${mark}  ${c.label}: ${c.detail}${c.fix ? `\n      fix: node harness/cli.mjs fix ${c.fix.id}  (${c.fix.label})` : ''}`);
      }
      return checks.some((c) => !c.ok && !c.optional) ? 1 : 0;
    }
    case 'fix': return print(await h.applyFix(a)), 0;
    case 'settings': {
      const change = Object.fromEntries(Object.entries(f).filter(([k]) => k !== '_' && k !== 'crawl'));
      return print(Object.keys(change).length ? await h.saveSettings(change) : await h.loadSettings()), 0;
    }
    case 'new': {
      const story = f['story-file'] ? readFileSync(f['story-file'], 'utf8') : f.story;
      const run = await h.createRun({ story, title: f.title, crawl: f.crawl !== false });
      console.log(`Started ${run.slug} in ${run.dir}`);
      console.log(run.crawl ? `Next: start ${run.slug} instance-check, read the crawl brief (cat ${run.slug} crawl-brief.md), check-brief, then start ${run.slug} crawler.` : `Next: start ${run.slug} requirements.`);
      return 0;
    }
    case 'runs': {
      const runs = await h.listRuns();
      if (!runs.length) console.log('No runs yet.');
      for (const r of runs) console.log(`${r.stage.padEnd(11)} ${r.slug}  ${r.title}`);
      return 0;
    }
    case 'show': return print(await h.readRun(a)), 0;
    case 'cat': return process.stdout.write(await h.readRunFile(a, b)), 0;
    case 'check-brief': return print((await h.checkCrawlBrief(a, { name: f.name })).checked), 0;
    case 'acceptance': {
      const acc = await h.readAcceptance(a);
      console.log(acc.signedOff ? `Signed off by ${acc.signedOff.name} on ${acc.signedOff.date}.` : 'Not signed off.');
      for (const c of acc.criteria) console.log(`${c.id} ${c.title}\n   Given ${c.given}\n   When ${c.when}\n   Then ${c.then}`);
      if (acc.openQuestions.length) console.log(`Open questions:\n${acc.openQuestions.map((q) => `- ${q}`).join('\n')}`);
      return 0;
    }
    case 'sign-off': {
      const acc = await h.signOff(a, { name: f.name || (await h.loadSettings()).signer });
      console.log(`Signed off by ${acc.signedOff.name} on ${acc.signedOff.date}. The developer and tester can start.`);
      return 0;
    }
    case 'start': {
      const { done, stop } = await h.startRole(a, b, { onLog: (l) => console.log(l), ...(f.agent ? { agent: f.agent } : {}), ...(f.round ? { round: f.round } : {}) });
      process.on('SIGINT', () => { console.log('Stopping...'); stop(); });
      const r = await done;
      return r.code === 0 && !r.problems.length ? 0 : 1;
    }
    case 'agents': {
      const all = a ? await h.setRoleAgent(a, b === 'default' ? null : b) : await h.roleAgents();
      for (const [role, x] of Object.entries(all.roles)) console.log(`${role.padEnd(13)} ${x.current}${x.current !== x.default ? `  (default ${x.default})` : ''}`);
      return 0;
    }
    case 'record-install': {
      const r = await h.recordInstall(a, { name: f.name || (await h.loadSettings()).signer, ...(f.tree ? { tree: f.tree } : {}) });
      console.log(`Recorded the install of ${r.tree} at ${r.commit.slice(0, 8)} by ${r.by}. Next: start ${a} ${r.tree === 'pr' ? 'tester-2' : 'developer --round test'}.`);
      return 0;
    }
    case 'allow-round': {
      const r = await h.allowRound(a, { role: b, name: f.name || (await h.loadSettings()).signer });
      const run = await h.readRun(a);
      const allowed = run.extraRounds.filter((x) => x.role === b).length;
      console.log(`${r.by} allowed ${b} one more fix round (${allowed} past the limit in this run). Next: start ${a} ${b} --round fix.`);
      return 0;
    }
    case 'merge': {
      const r = await h.mergeRun(a, { onLog: (l) => console.log(l) });
      const settings = await h.loadSettings();
      console.log(`Merged dev ${r.dev.slice(0, 8)} and acceptance ${r.acceptance.slice(0, 8)} at ${r.commit.slice(0, 8)}${r.built ? ', built' : ''}.`);
      console.log(`Next: in ${r.tree} run now-sdk install${settings.sdkAlias ? ` --auth ${settings.sdkAlias}` : ''}, then record-install ${a} --tree pr, then start ${a} tester-2.`);
      return 0;
    }
    case 'record-pr': {
      const r = await h.recordPr(a, { url: f.url, ...(f.base ? { base: f.base } : {}) });
      console.log(`Recorded ${r.url} at ${r.commit.slice(0, 8)} on ${r.branch}. Next: start ${a} reviewer.`);
      return 0;
    }
    case 'post-review': {
      const r = await h.postReview(a);
      console.log(`Posted on ${r.url}:\n${r.body}`);
      return 0;
    }
    case 'gate': {
      const r = await h.runGate(a);
      console.log(r.passed ? `Proof gate passed on ${r.commit.slice(0, 8)}. The run is done.` : `Proof gate failed on ${r.commit.slice(0, 8)}: ${r.problems.length} problem(s).\n- ${r.problems.join('\n- ')}`);
      return r.passed ? 0 : 1;
    }
    default:
      console.log(USAGE);
      return cmd ? 2 : 0;
  }
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
  console.error(e instanceof HarnessError ? `${e.code}: ${e.message}` : e.stack || e.message);
  process.exitCode = 1;
});
