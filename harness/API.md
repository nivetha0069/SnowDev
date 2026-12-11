# Harness API

The harness is the host-side backbone of the role split (`roles/README.md`): it checks the machine, creates story
runs, writes the crawl brief, starts each role's sandbox, records the sign-off, and later merges branches, opens the
pull request and runs the proof gate. It is plain Node (ESM, no dependencies) so a script, the CLI and the desktop
app all drive the same code.

`harness/index.mjs` exports the functions below. `harness/cli.mjs` exposes the same ones as commands
(`node harness/cli.mjs check`, `... new`, `... runs`, `... show <slug>`, `... sign-off <slug> --name "<name>"`,
`... start <slug> <role>`). Every function is async and throws `HarnessError` (`{ code, message }`) on failure.

## Settings

`~/.kiwistack/harness.json`, created by `saveSettings` or the first `check`:

```json
{
  "kiwiRoot": "C:\\...\\SnowDev",
  "appRepo": "C:\\...\\app-smoke",
  "worktrees": "C:\\...\\.snowdev-worktrees",
  "sandboxRoot": "/work",
  "signer": "Nivetha"
}
```

- `loadSettings() -> Settings` (defaults filled in: `kiwiRoot` is this repo, `sandboxRoot` is `/work`).
- `saveSettings(partial) -> Settings`

## Setup

- `checkSetup() -> Check[]`
  - `Check = { id, label, ok: boolean, detail: string, fix?: { id, label }, optional?: true }`. `optional` checks
    (`claude`, `codex` on the host) are notes, not blockers.
  - ids: `node`, `git`, `sbx`, `sbx-login`, `hypervisor`, `kiwistack-config`, `app-repo`, `mcp-kiwi-sn-bench`,
    `mcp-kiwi-sn-readonly`, `mcp-kiwi-sn-tester`, `claude`, `codex`.
  - An `mcp-*` check fails when the server is missing, or registered with a path that doesn't exist, an empty
    `--files-root`, or the wrong `--mode`.
- `applyFix(fixId) -> { ok, detail }`. Fixes: `install-sbx` (winget), `init-app-repo` (git init and a first commit),
  `register-mcp-kiwi-sn-bench` (and the other two: remove, then add with the settings' paths).
- The `kiwistack-config` check also fails when the instance host no longer resolves (a released PDI).

## Runs

A run is a folder `.kiwi/runs/<slug>/` in the app repo, as in kiwi-team.

- `createRun({ story, title?, crawl = true, scope? }) -> Run`: writes `TASK.md` (the story word for word), `goal.md` (with
  `Started (UTC):`), and either `crawl-brief.md` or `decisions.md` with `Crawl: skipped (<reason>)`.
  - `scope = { name, text }`: a scope document (BRD, runbook, statement of work) as text, saved as `scope.md`. `story`
    may then be empty. The crawl is off, since a scope document names the client. The requirements role splits it into
    `stories.md` and lists what it can't build under `## Not in this story`. `readRun(slug).scope` is `{ name }`.
    Refused (`BAD_INPUT`) when `text` is empty.
- Runs live under `settings.worktrees/<slug>/`: `story/` is the worktree of branch `story/<slug>`, and after
  sign-off `dev/` and `acceptance/` hold `story/<slug>-dev` and `story/<slug>-acceptance`.
- `readRunFile(slug, name) -> string`: one file from the run folder, from whichever branch has it.
- `checkCrawlBrief(slug, { name, text? }) -> { text, checked: { name, date } }`: saves the brief (when `text` is
  given) and writes `Checked by: <name>, YYYY-MM-DD`. Refused (`PRIVATE_DETAIL`) while it names an instance host or
  scope. The crawler won't start until the instance check has run (`NO_INSTANCE_CHECK`) and a person has checked the
  brief (`BRIEF_NOT_CHECKED`). The instance check rewrites the brief and clears a `Checked by:` line, so check the
  brief after it.
- `listRuns() -> RunSummary[]`, newest first. `RunSummary = { slug, title, created, stage }`.
- `readRun(slug) -> Run`. `Run = { slug, dir, title, created, crawl, stage, branches, roles, files: { [name]: { size, modified, where } } }`.
  `roles[role] = { code, finished, problems }` once a role has run.
- `stage` is derived from the files: `new`, `instance-checked` (instance.md written), `crawled`, `criteria` (acceptance.md written), `signed-off`, `building`,
  `testing`, `reviewing`, `gated`, `done`.

## Acceptance

- `readAcceptance(slug) -> { text, signedOff: { name, date } | null, criteria: Criterion[], openQuestions: string[] }`
  - `Criterion = { id: 'AC1', title, given, when, then, definition, fact, requirement }`
- `saveAcceptance(slug, text) -> same as readAcceptance`. Refused (`SIGNED_OFF`) once signed off.
- `signOff(slug, { name }) -> same as readAcceptance`. Writes `Signed off: <name>, YYYY-MM-DD`, commits, and cuts the
  `-dev` and `-acceptance` branches; refused (`NO_CRITERIA`) when there is no `### AC` criterion. The proof gate
  (`check-run.mjs`) reads the same line.

## Roles

- `recordInstall(slug, { name, tree = 'dev' }) -> { commit, tree, by, at }`. Call it after a person ran
  `now-sdk install` in a worktree with their own login (an account with MFA can't install from a sandbox): `dev`
  before the developer's test round, `pr` before tester-2. Records the commit in `readRun(slug).installs`; an entry
  with no `tree` (recorded before trees were named) is a dev install. Refused (`DIRTY`) while the worktree has
  uncommitted changes, because the install then matches no commit.
- `mergeRun(slug, { onLog }) -> { commit, dev, acceptance, built, at, tree }`. Step 4: merges `story/<slug>-dev` and
  `story/<slug>-acceptance` into `story/<slug>-pr` (cut from dev the first time, in the `pr` worktree), runs `npm ci`
  when the dependencies are missing, the lock file changed, or they were installed for another platform (a sandbox's
  Linux packages: `foreignNative`), then `now-sdk build` on the host, and commits the
  build's ids. A conflict only in `src/fluent/generated/` or `package-lock.json` takes the incoming side, because the
  build rewrites them; any other conflict undoes the merge (`MERGE_CONFLICT`) for a person to resolve. Refused
  (`DIRTY`) while dev, acceptance or pr has uncommitted changes; `BUILD_FAILED` leaves the merge commits but commits
  nothing after them. Each merge is kept in `readRun(slug).merges`. `tree` is the pr worktree's path, to install from.
- `installTarget(slug, { tree = 'dev' }) -> { alias, aliasHost, host }`: where `installTree` would install, without
  installing. `alias` is `settings.sdkAlias`; `aliasHost` is that alias's host in `now-sdk auth --list`; `host` is the
  instance the kiwistack guard checks. now-sdk runs from this computer's own copy of the worktree's packages, not the
  worktree's `node_modules` (a sandbox installs those, for Linux, and reinstalls them each round): `package.json` and
  `package-lock.json` are copied to `~/.kiwistack/host-sdk/<slug>/<tree>/` and given `npm ci --ignore-scripts` there,
  again only when they change; the worktree stays the project (`cwd`). Refusals: `NO_SDK_ALIAS`, `NO_BRANCH`, `NO_SDK`
  (no package files in the worktree yet, or that `npm ci` failed), `SDK_AUTH_UNREADABLE`, `PRODUCTION`,
  `INSTANCE_UNREACHABLE`, and `ALIAS_MISMATCH` when the alias and the guarded instance differ. Nothing is installed
  unless they are the same development instance.
- `installTree(slug, { tree = 'dev', name, automatic?, expect?, onLog }) -> { commit, tree, by, at, automatic }`:
  installs a worktree from this computer (`now-sdk install --auth <alias>` in it, which uploads what was built
  there and builds nothing), then `recordInstall`s it as `name`'s. The credentials stay in now-sdk's own store on the
  host; nothing goes into a sandbox. Refused (`DIRTY`) with uncommitted changes, by every `installTarget` refusal,
  `INSTALL_FAILED` on a non-zero exit, and `TARGET_CHANGED` when `expect: { alias, host }` (what a person confirmed
  earlier) differs from the target now, or the worktree's commit moved during the install. `automatic`: the name of
  whoever turned auto-advance on, when auto-advance started it; it is kept on the install entry.
- `prTargetOf(slug) -> { remote, base, branch }`: where `openPr` would push and open the pull request. `remote` is
  origin's URL with any user name or token taken out; `base` is origin's default branch (from `origin/HEAD`, else
  `gh repo view`; `NO_BASE` if neither says). Before the merge it reads the story worktree, with the branch the merge
  will cut.
- `openPr(slug, { automatic?, expect?, onLog }) -> { url, branch, base, commit, at, automatic }`: pushes the pr branch
  to origin (`git push -u`, never forced; `PUSH_FAILED`), reuses an open pull request for it or opens one with
  `gh pr create` (`GH_FAILED`), then `recordPr`s it. Refused (`DIRTY`) with uncommitted changes other than
  `diff.patch`, and (`TARGET_CHANGED`) when `expect: { remote }` differs from origin now, or `expect` is given with
  no remote. The pull request's body says when auto-advance opened it.
- Auto-advance. `setAutoAdvance(slug, { on, name, verifier, alias, host, remote, stopped? })` saves
  `readRun(slug).autoAdvance = { on, by, at, verifier, alias, host, remote }` (what was confirmed when it was turned
  on); off, it keeps those and adds `offBy`, `offAt` and `stopped: { code, text }` when it turned itself off.
  `noteAutoStep(slug, { step, detail })` adds to `readRun(slug).autoLog` (each `{ step, detail?, by, at }`, the last
  200). The harness takes no step by itself: the app decides the next step and calls `installTree`, `startRole`,
  `mergeRun`, `openPr` and `runGate` with `automatic`, and those record it (`installs[]`, `merges[]`, `pr`, `gate`
  and `roles[key].automatic`).
- `startRole(slug, 'developer', { round: 'test', onLog })`: the developer's test round. It runs its ATF suite on the
  instance, fixes what fails and rebuilds, but can't install. Refused (`NOT_INSTALLED`) unless the last recorded
  install is the dev worktree's current commit. Its result is stored as `roles['developer:test']`.
- `startRole(slug, 'tester-2', { onLog })`: phase 2 on the `pr` worktree. Refused (`NO_BRANCH`) before a merge and
  (`NOT_INSTALLED`) unless the last recorded `pr` install is the pr worktree's current commit. It commits `qa.md` only.
  tester-1 and tester-2 share the `kiwi-sn-tester` registration: don't run them at the same time.
- `startRole(slug, 'developer' | 'tester-1', { round: 'fix', onLog })`: a fix round from tester-2's `qa.md`. The harness
  copies `qa.md` (and, for tester-1, the dev branch's `decisions.md`) into the role's run folder and commits it on the
  role's branch first, so the role's own changes stay within its paths; refused (`DIRTY`) if that worktree has
  uncommitted changes, and (`NO_FILE`) before tester-2 has written `qa.md`. Each role gets `MAX_FIX_ROUNDS` (2), then
  `ROUNDS_SPENT`: a person takes over. Only a round the agent finished (exit 0, not `limited`) counts; one cut short by a usage limit or an API error doesn't. `allowRound(slug, { role, name })` (CLI `allow-round`) gives a role one
  round past the limit for this run; each call is one round, kept in `readRun(slug).extraRounds` with who allowed it. Results are stored as `roles['<role>:fix<n>']`, the count in
  `readRun(slug).fixRounds`, and each round's usage in `usage-<role>-fix<n>.json`. Merge again after the rounds.
- Agents. Each role has a default agent: Claude for the crawler, requirements and the developer, Codex for the testers and the
  reviewer. `AGENTS` is `claude` and `codex`, sbx's built-in agents that run headless here.
  - `roleAgents() -> { agents, about: { [agent]: { label, proven, models } }, roles: { [role]: { default, current, model } } }`.
    `models` is what a run may choose on that agent (`{ id, label, proven? }`; empty: the agent's default only), and
    a role's `model` is what it asks for on its default agent when the run chooses none (`null`: the agent's default).
  - `setRoleAgent(role, agent | null)`: switches a role from now on, for example when Codex is out of tokens. It's saved as
    `settings.agents`; `null` puts the role back on its default.
  - `startRole(slug, role, { agent })`: switches it for this run only.
  - A role on another agent gets its own sandbox (`sd-<slug>-<role>-<agent>`). It gets its role file under the name
    that agent reads (`CLAUDE.md` or `AGENTS.md`).
  - Sandbox names are `sd-<slug>-<role>`, cut short for sbx: a slug over 37 characters keeps its first part plus a
    6-character hash of the whole slug, so runs whose names start the same never share a sandbox.
  - A tester or reviewer on the developer's agent logs a warning: its findings are no longer independent of the build.
  - `roles[role].agent` records which agent ran.
- Models, per run. `setRunModel(slug, role, model | null)` chooses the model a role runs on in this run, saved in the
  run's meta and returned by `readRun(slug).models` (`{ [role]: model }`); `null` goes back to the role's default. Only
  a model an agent offers is accepted (`BAD_INPUT` otherwise): Claude's `claude-opus-5-5`, `claude-sonnet-5-5`,
  `claude-haiku-5-5`, `claude-fable-5-2` (`--model`), and Codex's ids from `codex debug models` (`-m`, not run here
  yet). agy and Muse run on their own model only. The developer's test and fix rounds use the developer's choice.
  `startRole` refuses (`MODEL_NOT_FOR_AGENT`) when the agent the role runs on doesn't offer the chosen model.
  `roles[key].model` and the usage file's `model_requested` record the model asked for on the command line (`null`:
  the CLI's own default); what the agent's log reports it ran on (Claude's `modelUsage`) stays as written.
- `sandboxesOf(slug, { check }) -> [{ role, agent, current, sandbox, exists, status, signedIn, setUp, command }]`. A
  run's sandboxes: each role on its current agent, plus any sandbox it has on another agent. Without `check` nothing
  is started and `signedIn` is null. With `check: true` each existing sandbox is asked (a stopped one starts for it);
  `command` is the terminal command that signs it in or sets it up. Sign-ins are per sandbox for Codex and `agy`.
  Claude uses sbx's account-wide `anthropic` secret, so its `signedIn` stays null.
- `startRole(slug, role, { onLog }) -> { done: Promise<{ code, agent, problems, needsInstall, limited }>, stop() }`.
  `limited` is true when the agent stopped because its tokens ran out. The log then names the agent to switch to;
  the partial work stays in the worktree for it. `needsInstall`
  is true when the developer changed source and had no now-sdk login: install, `recordInstall`, then the test round. `role` is
  `instance-check` (first; Claude on Sonnet 5.5, `claude-sonnet-5-5`, unless another agent is set. The harness reads the
  default instance on the host first, reads only: the build tag, time zone and active ServiceNow applications, into
  `instance.json`. The model, with no instance, web or shell, writes `instance.md`. The harness then writes the release
  and the chosen products, checked against `instance.json`, into `crawl-brief.md`. Refusals: `PRODUCTION` when the instance
  has `glide.installation.production=true`, `INSTANCE_UNREACHABLE`), `crawler`,
  `requirements`, `developer`, `tester-1`, `tester-2`, `reviewer` or `verifier` (on `agy`, Gemini 4 Neon, or `muse`,
  Muse Wonder: pass `{ agent }` or use `setRoleAgent`; it writes `verify.md`, advisory, and needs `qa.md` in the pr
  run folder). `onLog(line)` streams progress lines (`> ...`)
  and the agent's JSON output lines. `problems` lists paths the role changed outside its own; then nothing is
  committed. Refusals: `NO_INSTANCE_CHECK`, `BRIEF_NOT_CHECKED`, `NOT_SIGNED_OFF`, `NO_BRANCH` (`tester-2` before a merge), `NO_PR`
  (`reviewer` before `recordPr`), `NOT_INSTALLED`, `BAD_INPUT` (a round the role doesn't have), `NOT_SIGNED_IN` (a Codex
  or agy sandbox not yet signed in), `NOT_SET_UP` (muse not installed in its sandbox: a person installs it) and
  `SETUP_FAILED` (installing agy failed), `SANDBOX_OF_OTHER_RUN` (a sandbox with this role's name has another run's
  folders attached: remove it with `sbx rm --force <sandbox>` and start again). These three carry `error.command`, the command the person runs in a
  terminal to fix it, such as `sbx exec -it <sandbox> codex login --device-auth`; the message says the rest.
