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
  - `Check = { id, label, ok: boolean, detail: string, fix?: { id, label } }`
  - ids: `node`, `git`, `sbx`, `sbx-login`, `hypervisor`, `kiwistack-config`, `app-repo`, `mcp-kiwi-sn-bench`,
    `mcp-kiwi-sn-readonly`, `mcp-kiwi-sn-tester`, `claude`, `codex`.
  - An `mcp-*` check fails when the server is missing, or registered with a path that doesn't exist, an empty
    `--files-root`, or the wrong `--mode`.
- `applyFix(fixId) -> { ok, detail }`. Fixes: `install-sbx` (winget), `register-mcp-kiwi-sn-bench` (and the other
  two: remove, then add with the settings' paths).

## Runs

A run is a folder `.kiwi/runs/<slug>/` in the app repo, as in kiwi-team.

- `createRun({ story, title?, crawl = true }) -> Run`: writes `TASK.md` (the story word for word), `goal.md` (with
  `Started (UTC):`), and either `crawl-brief.md` or `decisions.md` with `Crawl: skipped (<reason>)`.
- `listRuns() -> RunSummary[]`, newest first. `RunSummary = { slug, title, created, stage }`.
- `readRun(slug) -> Run`. `Run = { slug, dir, title, created, stage, files: { [name]: { size, modified } } }`.
- `stage` is derived from the files: `new`, `crawled`, `criteria` (acceptance.md written), `signed-off`, `building`,
  `testing`, `reviewing`, `gated`, `done`.

## Acceptance

- `readAcceptance(slug) -> { text, signedOff: { name, date } | null, criteria: Criterion[], openQuestions: string[] }`
  - `Criterion = { id: 'AC1', title, given, when, then, definition, fact, requirement }`
- `saveAcceptance(slug, text) -> same as readAcceptance`. Refused (`SIGNED_OFF`) once signed off.
- `signOff(slug, { name }) -> same as readAcceptance`. Writes `Signed off: <name>, YYYY-MM-DD`; refused
  (`NO_CRITERIA`) when there is no `### AC` criterion. The proof gate (`check-run.mjs`) reads the same line.

## Roles

- `startRole(slug, role, { onLog }) -> { done: Promise<{ code }>, stop() }`. `role` is `crawler`, `requirements`,
  `developer`, `tester-1`, `tester-2` or `reviewer`. `onLog(line)` streams the sandbox's output.
