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
  start <slug> <role>                    Run a role in its sandbox: crawler, requirements, developer, tester-1,
                                         tester-2 or reviewer.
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
      console.log(run.crawl ? `Next: check the crawl brief (cat ${run.slug} crawl-brief.md), then check-brief, then start ${run.slug} crawler.` : `Next: start ${run.slug} requirements.`);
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
      const { done, stop } = await h.startRole(a, b, { onLog: (l) => console.log(l) });
      process.on('SIGINT', () => { console.log('Stopping...'); stop(); });
      const r = await done;
      return r.code === 0 && !r.problems.length ? 0 : 1;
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
