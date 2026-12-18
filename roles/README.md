# kiwistack roles: one sandbox per role

kiwi-team runs every specialist as a subagent of one Claude Code session. This folder splits that team into
roles, each run unattended in its own sandbox (a Docker Sandboxes microVM, `sbx`), so that:

- the agent that reads untrusted web pages holds no instance credentials;
- only one role can write to the instance;
- testing and review can run on a different model from the build.

The roles pass work to each other through the same run folder kiwi-team uses (`.kiwi/runs/<story>/` in the app
repo), never through a shared session. The agents and skills are kiwistack's own, unchanged: each role file says
which briefs to follow and what is different when they run alone.

Each role's folder holds its instruction file (`CLAUDE.md` for Claude Code, `AGENTS.md` for Codex) and, for Claude
Code, a `settings.json` of denied tools. The harness copies the instruction file into the sandbox's working folder and
`settings.json` to `.claude/settings.json` there, where Claude Code reads it. Sandboxes don't
install the kiwistack plugin: its bundled MCP server would start inside the sandbox without credentials, and its
approval hook needs a person. Roles read kiwistack's skills and briefs by path, from `$KIWI_ROOT`.

## The roles

| Role | Sandbox | Agent | Follows | MCP server mode | Web | Writes to the run folder |
| --- | --- | --- | --- | --- | --- | --- |
| Crawler | `crawler` | Claude Code | `plugins/kiwistack/agents/kiwi-crawler.md` | none | Firecrawl | `requirements.md` |
| Requirements | `requirements` | Claude Code | `plugins/kiwistack/skills/kiwi-mode/playbooks/gather-requirements.md`, kiwi-recon, kiwi-domain | `readonly` | none | `recon.md`, `domain.md`, `decisions.md`, `acceptance.md` |
| Developer | `developer` | Claude Code | `plugins/kiwistack/skills/fluent-sdk/SKILL.md`, kiwi-designer and kiwi-builder for pages | `bench` | none | `build.md`, `fixes.md`, and the app source |
| Tester | `tester` | Codex | `plugins/kiwistack/agents/kiwi-qa.md` | `tester` | none | acceptance ATF tests, `tests.md`, `qa.md` |
| Reviewer | `reviewer` | Codex | kiwi-reviewer, kiwi-security, kiwi-slop-checker | `readonly` | none | `review.md`, `security.md`, `slop.md` |
| Verifier | `verifier` | Gemini 4 Neon (`agy`), or Muse Wonder (`muse`) | `roles/verifier/AGENTS.md`, findings.md | `readonly` | none | `verify.md`, advisory: not part of the gate |

The crawler and requirements roles together are the "requirements gatherer". They are two sandboxes because the
crawler reads untrusted pages: it must not share a sandbox with anything that can see the instance, the app repo or
the story. It sees only its brief.

## MCP server modes

The ServiceNow MCP server takes `--mode=<mode>` (or `KIWISTACK_MODE`). See `plugins/kiwistack/mcp/servicenow/src/modes.mjs`.

| Mode | Offers | Refuses |
| --- | --- | --- |
| `full` | Every tool. The default, for interactive use with the approval hook. | Nothing extra |
| `bench` | Every tool except `sn_delete`. | Any call with `user_approved`, so an unattended agent can't approve its own out-of-scope, OOTB or data writes |
| `readonly` | `sn_instance_info`, `sn_query`, `sn_get`, `sn_schema`, `sn_plugins`, `sn_component_catalog`, `sn_ux_export_page`, `sn_app_audit`, and `sn_update_set` actions `current`, `contents`, `capture_audit` | Every write |
| `tester` | `readonly`, plus `sn_atf_run_suite` | Every other write |

Register one server per mode on the host, so instance credentials never enter a sandbox:

`sbx mcp add` passes arguments to the server through `--args`, as one comma-separated value. Without the `=`,
`sbx` reads `--mode` as its own flag and refuses it. Checked against `sbx` 0.55.0:

```
sbx mcp add kiwi-sn-bench    --command node "--args=<SnowDev>/plugins/kiwistack/mcp/servicenow/src/index.mjs,--mode=bench,--files-root=<host worktree>,--sandbox-root=/work"
sbx mcp add kiwi-sn-readonly --command node "--args=<SnowDev>/plugins/kiwistack/mcp/servicenow/src/index.mjs,--mode=readonly,--files-root=<host worktree>,--sandbox-root=/work"
sbx mcp add kiwi-sn-tester   --command node "--args=<SnowDev>/plugins/kiwistack/mcp/servicenow/src/index.mjs,--mode=tester,--files-root=<host worktree>,--sandbox-root=/work"
```

A path with a comma in it would split; keep the worktree paths free of commas. The server runs on the host as you,
so it finds the instance credentials in `~/.kiwistack/` as usual; nothing is passed to the sandbox. Give each
sandbox only its own server when you create it, and mount its worktree at the `--sandbox-root` path:

```
sbx create --name <story>-dev --static-mcp kiwi-sn-bench claude <host worktree>:/work <SnowDev>:ro
```

Check the mount syntax with a Windows path before relying on it: the `HOST:SANDBOX_PATH` form meets the drive
letter's colon.

The server runs on the host but its file arguments (`out_path`, `spec_path`, `bundle_path`, `values_from_files`)
come from the sandbox. Outside `full` mode it translates a path under `--sandbox-root` to the same path under
`--files-root`, and refuses any path that doesn't resolve inside `--files-root`, so no role can make it read or write
other host files, such as the credentials file. Without `--files-root` it refuses every file argument.

Firecrawl is registered the same way, as a server named `firecrawl`, for the crawler only, with
`FIRECRAWL_API_KEY` set on the host. `roles/crawler/settings.json` denies Firecrawl's other tools by name
(`mcp__firecrawl__firecrawl_crawl` and so on): check those names against the Firecrawl MCP server you install.

## Mounts and credentials

| Sandbox | App repo | SnowDev | Instance | Other |
| --- | --- | --- | --- | --- |
| Crawler | none: only a folder holding `crawl-brief.md` | read-only, for its brief | none | the model API, and Firecrawl through the host |
| Requirements | its own worktree, read-write | read-only | `kiwi-sn-readonly` | none |
| Developer | its own worktree, read-write | read-only | `kiwi-sn-bench`, plus a now-sdk login from the instance's `sdk` block in `~/.kiwistack/config.json` (best an OAuth client credentials client, which needs no MFA); without one it builds only | npm registry |
| Tester | its own worktree, read-write; in phase 1 it holds no build | read-only | `kiwi-sn-tester` | npm registry |
| Reviewer | its own worktree, read-only except the run folder | read-only | `kiwi-sn-readonly` | none |
| Verifier | the pr worktree, read-only except `verify.md` | read-only | `kiwi-sn-readonly`, through the sandbox's MCP gateway | for `agy`, Google's installer and download server, allowed for that sandbox only |

**Gemini and Muse.** `agy` (Google's Antigravity CLI, Gemini 4 Neon) and `muse` (Meta's Muse Code CLI, Muse Wonder)
are not sbx built-in agents, so their sandboxes are plain shells. The harness installs `agy` itself with Google's
script, which checks the build's checksum, and writes `~/.gemini/config/mcp_config.json` pointing at the sandbox's MCP
gateway. A person signs in once per sandbox with `sbx exec -it <sandbox> /home/agent/.local/bin/agy` and a Google
account. The harness doesn't install `muse`: its install site and headless flags are unconfirmed, so a person installs
it, signs in and picks `muse-wonder-1.0` with `/model`, and it gets no ServiceNow server until its MCP config is known.
Pick either with `start <slug> verifier --agent muse` once, or `agents verifier muse` from now on.

**Model sign-in.** For now the Claude sandboxes use a person's Claude subscription: run `/login` in the sandbox and
choose the Claude account, not the Console. `sbx` keeps the session token on the host, never in the sandbox. Don't
store an `anthropic` secret with `sbx secret set` while you want this: an API key takes precedence and bills API
usage. Whether Codex can sign in with a ChatGPT account the same way is unchecked. Token counts from each CLI's usage output still
measure cost per story.

`KIWI_ROOT` is the SnowDev mount path in every sandbox. No sandbox holds Git or GitHub credentials: the host
harness commits each role's files, pushes the branches, opens the pull request and posts review comments.
Before it commits, the harness checks each role touched only its own paths: the tester only
`src/fluent/acceptance/` and its run folder files, the developer never `src/fluent/acceptance/`.

## Branches and worktrees

No two sandboxes ever mount the same working tree. The harness gives each role its own `git worktree` on the host
and mounts only that one:

| When | Branch | Worktree goes to |
| --- | --- | --- |
| Before sign-off | `story/<slug>` | Requirements |
| Sign-off | The harness commits the run folder, with the signed `acceptance.md`, on `story/<slug>`. That commit is the base. | |
| In parallel | `story/<slug>-dev`, from the base | Developer |
| In parallel | `story/<slug>-acceptance`, from the base | Tester, phase 1 |
| Merge | `story/<slug>-pr`: the harness cuts it from `-dev` and merges `-acceptance` in (`merge`), builds it on the host and commits the build's ids. The pull request is opened from `-pr`. After a fix round it merges both branches in again. | |
| After the merge | `story/<slug>-pr`, once the person has installed it and recorded the install (`record-install --tree pr`) | Tester phase 2, then reviewer |
| Fix rounds | `story/<slug>-dev` and `story/<slug>-acceptance`, each with tester-2's `qa.md` committed into its run folder first | Developer fix round and tester-1 fix round, then merge again |

So the tester can't read the build in phase 1: the developer's code is on another branch, in a worktree its
sandbox doesn't have. Both branches carry their own copy of the run folder, but each role writes different files in
it (`build.md` against `tests.md`), so the merge doesn't conflict. If it does, the path check above has already
failed.

After the merge, roles run one at a time. The harness creates each worktree fresh at the head of `-dev`, commits
that role's files when it stops, and removes the worktree. Every worktree needs its own `npm install` for
`now-sdk`. Each MCP server's `--files-root` and `--sandbox-root` must point at the worktree that role has, so the
harness registers the server for each story and phase.

## One story, start to finish

```mermaid
flowchart TD
    story["Story"] --> brief["Harness writes crawl-brief.md"]
    brief --> crawler["Crawler sandbox<br/>Firecrawl, no instance<br/>writes requirements.md"]
    story -. "or skip the crawl" .-> req
    crawler --> req["Requirements sandbox<br/>readonly MCP<br/>recon.md, domain.md, decisions.md, acceptance.md"]
    req --> signoff{"A person signs off<br/>acceptance.md?"}
    signoff -- "no: questions back" --> req
    signoff -- yes --> dev["Developer sandbox, -dev worktree<br/>Claude Code, bench MCP<br/>Fluent source, own ATF, build.md"]
    signoff -- yes --> t1["Tester phase 1, -acceptance worktree<br/>Codex, tester MCP, no build in sight<br/>acceptance ATF tests, tests.md"]
    dev --> merge["Harness: merge the -acceptance branch into -dev,<br/>build, install to dev, open the PR"]
    t1 --> merge
    merge --> ci["CI: build, install to test,<br/>ATF, Instance Scan"]
    ci --> t2["Tester phase 2<br/>runs both suites, counts, source audit<br/>writes qa.md"]
    t2 --> rev["Reviewer sandbox<br/>Codex, readonly MCP<br/>security.md, slop.md, review.md"]
    rev --> red{"CI red or a<br/>must finding stands?"}
    red -- "yes, under 2 rounds" --> fix["Developer fix round<br/>triage into fixes.md, fix"]
    fix --> merge
    red -- "yes, 2 rounds spent" --> human["A person takes over"]
    red -- no --> gate{"check-run.mjs<br/>proof gate passes?"}
    gate -- no --> fix
    gate -- yes --> done["Ready for a person<br/>to review and merge"]
```

1. **Crawler.** The harness writes `crawl-brief.md` from the story, following kiwi-team's step 0, and puts it alone in
   the crawler's folder. The crawler writes `requirements.md` next to it, and the harness copies that into the run
   folder. Or the harness skips the crawl and writes `Crawl: skipped (<reason>)` into `decisions.md`.
2. **Requirements** runs kiwi-recon and kiwi-domain on it, adopts or drops each requirement in `decisions.md`, and
   writes `acceptance.md`. A person reads `acceptance.md` and adds the sign-off line. Nothing is built before that.
3. **Developer** and **tester phase 1** run in parallel, each in its own worktree on its own branch. The developer
   builds to `acceptance.md`; the tester writes acceptance ATF tests from `acceptance.md` into
   `src/fluent/acceptance/`. It can't read the build, because the build isn't in its worktree.
4. **Harness** merges the developer's and the tester's branches into `-pr` and runs `now-sdk build` on the host
   (`merge`). A person installs the pr worktree and records it (`record-install --tree pr`). Later: open the pull
   request, and CI runs build, install to test, ATF and Instance Scan. CI isn't built yet.
5. **Tester phase 2** runs the suites on the installed merge, checks the counts and the capture audit, and writes
   `qa.md`. Each finding names its owner: `developer` (the build is wrong), `tester` (the test is wrong) or `person`
   (an admin step on the instance).
6. **Reviewer** writes `review.md`, `security.md` and `slop.md`. The harness posts their verdicts on the pull request.
7. **Fix rounds** if CI is red or a `must` finding stands: the developer (`start <slug> developer --round fix`) triages
   every finding into `fixes.md` and fixes its own; tester-1 (`start <slug> tester-1 --round fix`) fixes or disputes
   the findings against its tests. They can run at the same time: different branches and servers. Back to step 4.
   Two fix rounds each at most, then a person takes over.
8. **Harness** runs `node plugins/kiwistack/scripts/check-run.mjs .kiwi/runs/<story>`. The run isn't done until it passes.

## Where kiwi-team's coordinator steps went

| kiwi-team step | In the split |
| --- | --- |
| 0. Gather | Crawler |
| 1. Understand | Requirements |
| 2. Reconcile | Requirements, then the person who signs off `acceptance.md` |
| 3. Design, 4. Build | Developer |
| 5. Verify | Tester (QA), then Reviewer (review, security, slop) |
| 6. Triage | Developer, at the start of each fix round |
| 7. Fix | Developer |
| 8. Gate and report | Harness |

The approval hook (`plugins/kiwistack/hooks/`) only works inside an interactive Claude Code session. In the
sandboxes, the MCP server mode does its job: nobody is there to answer a prompt, so nothing can be approved.
