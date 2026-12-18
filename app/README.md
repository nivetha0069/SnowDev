# kiwistack

kiwistack is the SnowDev desktop app, under the kiwistack name and kiwi mark (the same as the kiwistack plugin's). It was
called SnowDev until early December 2026 and Stott after that; the installer replaces either one, and your stories and
settings carry over.

A desktop front end for the SnowDev harness (`harness/`). Every decision stays in the harness: the app shows what the
harness reports and passes your clicks back to it. It is made for consultants rather than developers, so it uses plain
words and tells you what to do next.

![Stories](screenshots/04-stories.png)

## Install and run

From the repository root, on Windows (macOS and Linux work too):

```powershell
npm install
npm run app
```

`npm install` installs Electron for `app/` only; the rest of the repository has no dependencies. Electron downloads
its program the first time it runs. If `npm run app` says Electron is missing, run
`node node_modules/electron/install.js` once.

The app opens on the stories list, or on the setup check if there are no stories yet. Settings has the folders
(engine folder, app repository, story work folder) and the name recorded when you check a brief or sign off. The
harness keeps them in `harness.json` in your `.kiwistack` folder.

## Install on Windows

```powershell
npm run app:package
```

This builds `app/dist/kiwistack-Setup-<version>.exe` (about 150 MB, a few minutes) with nothing to download: it uses
the Electron that `npm install` already fetched, plus `tar.exe` and IExpress, which come with Windows. To bundle another copy of the harness, such as a checkout with
changes not committed yet, add `-- --harness <folder>`; the `roles` folder beside it is bundled too, since each
role's sandbox is set up from `roles/<role>`. Run the setup
file and it installs kiwistack for you alone, without admin rights, in `%LOCALAPPDATA%\Programs\kiwistack`. It adds
Start menu and desktop shortcuts, adds kiwistack to Settings, Apps so you can remove it there, and then starts it.
`kiwistack-Setup-<version>.exe /Q` installs without asking. If the app is still installed under its old name
(`Programs\SnowDev`), the installer removes that copy first; stories and settings stay.

The installed app runs the harness it was built with, on the settings in your `.kiwistackharness.json`, so it
shows the same stories as `npm run app`. Removing it leaves your stories, settings and `.kiwistack` folder alone.
The setup file isn't signed, so Windows SmartScreen may warn the first time; choose More info, then Run anyway.

## Screens

| Screen | What you do there |
| --- | --- |
| Setup check | See what this computer is missing, with a button for each one the harness can fix itself. |
| Settings | Choose the folders and your name, pick light, dark or the same as Windows, turn Windows notifications on or off, and turn demo mode on or off. |
| New story | Paste a story or open a TASK.md, give it a title, and choose whether to search the web first. |
| New scope | Give kiwistack a whole scope document (a BRD, runbook or statement of work), or a file of user stories (`## S1 …` headings, each "As a …, I want …, so that …"), instead of one story: drop or open a .md or .txt file, or paste it. It is saved as scope.md. Web research is off unless you tick "Search the web first"; then the run opens on its Crawl brief, written from your document. You can also drop the file anywhere on the window, from any screen, or use "Start from a scope" on Stories. It needs an engine (harness) whose createRun takes a scope; an older one says so. |
| Stories | Every story, with its step (1 to 9) and the ones waiting for you. Search by title, show All, Needs you, Running or Done, and hide a story from the list (remembered on this computer; it changes nothing in the story). |
| Story: Overview | What comes next; one pill each for what QA, the review, security, slop and the proof check say; what the last run of each role used; the run's files with a viewer (Markdown formatted, `diff.patch` file by file, the raw text a click away); its branches, and the roles that have run. |
| Story: Crawl brief | Read and edit the brief, then confirm "Checked, nothing private". If a private detail is left in it, the harness refuses and says which. |
| Story: Criteria and sign-off | Read each criterion as Given / When / Then, with its Definition, Fact, Requirement and Reach (whether a rule applies platform-wide or to the app only), answer each open question in its own box (saved into acceptance.md under "Answered questions", which the developer and testers read), edit acceptance.md, and sign off. The answers and the text editor save one at a time, and sign-off waits for typed answers to be saved. |
| Story: Roles | The roles (the instance check, web research, requirements, developer, the developer's test round, two testers, the merge, the fix rounds, reviewer, verifier). Start and stop each one, follow its output as a readable feed or in full, and see why a role can't start yet. A role that finished but whose changes weren't saved says why. Steps 4 to 8 are here too: merge and build, install the merged build, record the pull request, run the proof check and post the review. |

### Runs from a scope document

For a run started from a scope document, the Overview shows the document's name and the stories the requirements
role split it into (`stories.md`, its `## S1 …` headings), with buttons to read `scope.md` and `stories.md`; the
viewer opens on the stories. On Criteria and sign-off, the `## Not in this story` list from `acceptance.md` comes
before the criteria, in red, and the sign-off bar counts it: signing off agrees those things are left out. Scope
documents need a harness whose `createRun` takes `scope`; with an older one New story shows only the story form.

A file of user stories works the same way: the requirements role keeps `## S<n>` stories as they are instead of
splitting them again. With "Search the web first" ticked, the crawl brief is written from the document's text, with
the instance address, app scope, email addresses and record IDs taken out, and the Crawl brief tab says the rest is
up to you: a scope document usually names the client, people and record values, and the crawler won't start until a
person has checked the brief. An older harness keeps a scope run's crawl off whatever it is asked; kiwistack then says
the run started without web research.

### Which agent runs each role

Each lane on the Roles tab says which agent it runs on (Claude Code, Codex, Gemini 4 Neon or Muse Wonder) and has a
picker beside its Start button; Settings has the same pickers for every role under **Agents**. The pickers use the
harness's own labels (`roleAgents().about`), mark each role's default, and mark an agent nobody has run end to end
here (`proven: false`, Muse today) as **not run yet**. A choice is saved with `setRoleAgent`; **Back to <default>**
beside a switched role puts it back (`setRoleAgent(role, null)`). Once a role has run, its lane says which agent ran
it.

- **Out of tokens.** When a role ends with `limited`, the lane says the agent ran out of tokens and offers
  **Start again on** the other agent, for that run only.
- **Not signed in.** When the agent itself answers 401 (not a ServiceNow call inside the run), the lane says, for
  example, "Codex isn't signed in in this sandbox", with the same button.
- **Sign-in and set-up.** When the harness stops a role with `NOT_SIGNED_IN` (Codex or the Antigravity CLI not signed
  in in that sandbox), `NOT_SET_UP` (the Muse Code CLI not installed: it is installed by hand) or `SETUP_FAILED` (the
  Antigravity CLI's install failed), the lane says **Needs sign-in**, **Not set up** or **Setup failed** and shows the
  harness's words with the exact `sbx exec -it <sandbox> ...` command, a **Run it in the terminal** button that types
  it into the story's terminal, and a copy button. For Muse it also offers **Back to** the default agent. Then press
  **Start again**.
- **Not independent.** A tester, the reviewer or the verifier set to the developer's agent is marking its own side's work, so its
  lane says its findings are no longer independent of the build. The harness logs a `! ` line for this too.

Once a role has run, its lane also shows what the run used, from the `usage-<role>.json` the harness leaves in the
run folder: minutes, turns, tokens in and out, and the list price, or "no price" when the agent gives none (Codex,
Gemini and Muse log no price, so their `cost_usd` is null). Gemini's thinking tokens and cache reads are counted
apart, so the line names them. The developer's test round writes the developer's file, so only the
developer's lane shows it. Harnesses that write no usage files show no usage line.

### Which model runs each role, per story

On harnesses that have `setRunModel`, each lane also has a **Model** picker under its agent picker. The choice is for
this story only, saved in the run (`setRunModel(slug, role, model)`, read back as `readRun(slug).models`).
**Role default** puts it back: that is the role's own model on its usual agent (Sonnet 5.5 for the instance check),
else the agent's own default. The list comes from the harness (`roleAgents().about[agent].models`), so kiwistack names no
model of its own:

- **Claude Code:** Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable 5.2, passed as `claude --model`.
- **Codex:** the models `codex debug models` lists as visible, passed as `codex exec -m`. They come from the Codex
  CLI on this computer, not the sandbox's, so each is marked **not run yet**.
- **Gemini 4 Neon and Muse Wonder:** no choice. agy always runs `gemini-4-neon-high`, and Muse uses the model set in
  its own settings. The picker is disabled and says so.

The developer's test and fix rounds use the developer's choice, so the test-round lane has no picker. A choice the
lane's agent doesn't offer (Opus chosen, then the role switched to Codex) stays in the list, marked as not on that
agent, and **Start** is refused with **The chosen model doesn't suit this agent** until you change one or the other.
A Claude Code run's first feed line names the model it started on. Usage files from harnesses that record it carry
`model_requested`, so the lane's usage line names the model (for example "Last run on Claude Code (Haiku 5.5)"), and
the Overview's usage total adds a **By model** breakdown with the price of each where the agent gives one.

### The instance check

On harnesses that have it, a story with web research starts with the **Instance check** (Claude Code on Sonnet 5.5).
The harness reads the instance first, reading only: its release, time zone and active ServiceNow products. The role
picks the products this story needs and writes `instance.md`; the harness then puts the release and those products
(name and version) into the crawl brief. The order is: instance check, then check the brief, then the crawler. The
crawler refuses until `instance.md` exists, and because the instance check changes the brief, a brief you checked
before it ran needs checking again (the crawl brief tab says so). The story's step is **Instance read** once
`instance.md` is there, and the Overview lists `instance.md` and `instance.json` with the run's files. If the instance
says `glide.installation.production=true`, the check reads nothing and its lane says it's a production instance; if it
can't be reached, the lane says that. On an older harness the lane isn't shown and the crawl brief comes first, as
before. In demo mode the instance facts are made up and no instance is read.

When the crawler finishes without citing a single page (its result's `sourced` is 0), its lane says **Finished,
nothing sourced** in golden kiwi, with what that means for requirements and a button to the setup check, which notes a
missing `firecrawl` sbx server.

### A sandbox from another story

Each role runs in a sandbox named after the story. Before the harness made long names unique, two stories whose names
start the same could get the same sandbox name. If a role finds a sandbox with its name that has another story's
folders attached, it won't run in it: its lane says **Sandbox in the way**, with the `sbx rm --force <sandbox>` command
to copy or run in the story's terminal. Then press Start again, and the role makes a fresh sandbox.

### Sign-ins

Settings has a **Sign-ins** card, with a terminal of its own underneath (in your home folder), so every sign-in can
be done from one place:

- **Docker Sandboxes**: signed in or not, from the setup check, with **Sign in** (`sbx login`) when you aren't.
- **Claude**: one sign-in through sbx covers every Claude sandbox, so there is nothing to do per sandbox.
- **Each story's Codex, Gemini and Muse sandboxes**: these sign in (or, for Muse, are installed) once per sandbox. A
  sandbox exists from the first time its role starts, so a story lists only the ones it has. Listing them only reads
  `sbx ls` and starts nothing. **Check** asks each one (`sandboxesOf(slug, { check: true })`), which starts any that are
  stopped, and then each row says **Signed in**, **Needs sign-in** or **Not set up**, with a **Sign in** or **Set it
  up** button that types the harness's command into the terminal.

You finish every sign-in in the terminal yourself: kiwistack never asks for, sees or stores a password, code or key.
Without the in-app terminal, the buttons copy the command instead. A role that stops for a sign-in shows the same
command in its lane; with a harness that names it (`error.command`), the app uses that rather than reading it out
of the message. The card needs a harness with `sandboxesOf`.

### Steps 4 to 8: merge, pull request, review, proof check

With a harness that has `mergeRun`, `recordPr` and `runGate`, a story goes from build to review without the command
line. The Overview's next-step card says which of these comes next, from the times on the run:

1. **Merge and build** is a lane that runs on this computer, not in a sandbox. It merges the developer's and tester
   1's branches into the pull request branch and builds it, with its output in the lane. It can't be stopped
   half-way. It is offered again after a fix round or a new build.
2. **Install the merged build**: the same install card as the developer's, for the pull request branch
   (`recordInstall` with `tree: 'pr'`). Then tester 2 proves it.
3. **The pull request**: a card with the push command, the link and the base branch. kiwistack records it with
   `recordPr`, which writes `diff.patch`. After a later merge it asks for the pull request again.
4. **Fix rounds**: the developer's and tester 1's fix-round lanes (`round: 'fix'`). Each has two rounds; after that
   the lane offers **Allow one more round**, recorded in the run with your name (`allowRound`).
5. **The proof check** (`runGate`) runs once the reviewer has written `review.md` and writes `gate.txt`. Its card
   shows passed or failed and says when it is older than the reviewer's last run.
6. **Post the review** (`postReview`) puts the reviewer's verdicts on the pull request as a comment, with `gh`. It is
   public, so it asks first and names the pull request; kiwistack refuses if the recorded pull request has changed since.

Two steps never write in the same worktree at once: the merge waits for a fix round, and tester 1 and tester 2
don't run together. A harness without these calls keeps the old card, which gives the command line to use.

### Role output after a restart

Each lane's output is saved as it arrives, to `role-logs\<story>\<lane>.jsonl` in kiwistack's own data folder
(`%APPDATA%\snowdev-app`, its name from before the rename). A lane whose last run was in an earlier session of the app offers **Show its output**, which reads
that file back into the same feed. The file is rewritten each time the lane starts, keeps the raw lines (a long line
is cut at 64 KB), and stops growing at 20,000 lines or 32 MB; a lane shows its last 3,000 lines. The files are never
in the story's worktrees: the run folder is committed onto the pull request branch, so a log there would be
published with it. In demo mode they are in the demo's temporary folder.

While a role runs, its lane says how long it has been running and when its last output came. An agent that prints
little while it works (Gemini through agy says something only at its start and end) shows it is still going, and the
lane counts the agent events it has no summary for; "Show everything" has them.

### Reading the run's files

Markdown files are shown formatted and `diff.patch` file by file, with a list to jump to each file, added and removed
lines coloured, and long files cut at 500 lines until you ask for the rest (in a large patch, files past the first
500 lines start closed and are drawn when you open them). **Show the raw text** gives the file as
it is. The text was written by agents, so it is only ever shown as text: the viewers (`renderer/markdown.js`) build
elements from a fixed set of tags, never set `innerHTML`, and show a link as its words and its address rather than
making it clickable. A test feeds them script tags, event handlers and `javascript:` links against a fake document
that refuses HTML strings.

The Overview's pills say what each file states: QA from `qa.md`'s acceptance test results, the review, security and
slop from their verdict lines (read the way the harness reads them for the pull request comment), and the proof check
from the run. Only the verdicts each role is told to write are coloured (the review's ship, ship with fixes or
don't ship; security's safe, safe with fixes or unsafe; slop's clean or slop found); anything else, a negated verdict
included, is shown as written, neither green nor red. The line
under them adds up the last run of each role (a rerun overwrites its usage file); only Claude Code gives a price, so
when other agents ran it says the story cost more than the priced part.

### Keyboard

A story's tabs are one tab stop: the arrow keys, Home and End move between them. Moving to another screen puts focus
on its heading, so a screen reader reads where you are; changing tab keeps it on the tab; a screen that redraws
itself (a role finishing, say) leaves focus where it was. Notes in the corner are read out politely (`aria-live`).

### Notifications

When a role or the merge ends while kiwistack isn't the window in front, Windows shows a notification: finished, needs
an install, needs a sign-in, ran out of tokens or failed. A stop you asked for shows none. Clicking it opens that
story's Roles tab. The taskbar button shows a moving bar while anything runs, and turns red when something ends badly
while you're away, until you come back to the window. Settings turns the notifications off. If Windows' own settings
hold them back, Settings says so. The installed kiwistack sets its app id on its Start menu shortcut the first time it
starts, since Windows shows notifications only for an app id that a shortcut carries.

### The verifier

The verifier is the last lane: on a third model (Gemini 4 Neon through the Antigravity CLI by default, or Muse
Wonder), it reads the signed-off criteria, tester-2's `qa.md` and the acceptance tests, and checks that each passing
test really proves its criterion. It starts once a pull request is recorded and `qa.md` is on the merged branch;
until then the lane says what it waits for. It writes `verify.md` on the merged branch.

It is advice: the proof check (`gate.txt`) doesn't count it, and the story's step doesn't change. So its verdict is
shown apart, in a dashed box: the lane and the Overview show the line "2 of 3 passing tests prove their criterion",
the number of findings (must and should) and what it couldn't prove, with a button to read `verify.md`. The lane is
there only when the harness has the role (its `roleAgents` lists `verifier`).

This needs a harness with `roleAgents`; with an older one the pickers are hidden and the app refuses an agent
override, because an older harness would quietly run the default.

### A terminal of your own

Some steps need you at a prompt: `sbx mcp auth firecrawl`, `sbx exec -it <sandbox> codex login --device-auth`,
`now-sdk install`. The Roles tab has a **Terminal** card: **Open a terminal here** starts PowerShell in the run
folder, inside the app. It is a real console (a pseudo-terminal from [node-pty](https://github.com/microsoft/node-pty),
drawn by [xterm.js](https://xtermjs.org)), with your own rights, so interactive commands, colours and Ctrl+C work;
Ctrl+C copies instead when text is selected, and Ctrl+V pastes. Each story keeps one shell while the app is open, so
you can go to another tab and come back to it. **End the session** stops it, and closing the app or reloading the
page stops them all.

On the install card, **Open a terminal there** opens the same terminal in the developer's folder, or moves the
running one there (`Set-Location`). **In a new window** opens Windows Terminal instead (or a PowerShell window where
Windows Terminal isn't installed; Terminal on macOS), and a build without node-pty only has that.

**Sandbox dashboard** opens the Docker Sandboxes dashboard (`sbx tui`), where each role's sandbox shows with its
state. It runs in the story's terminal: it starts one in the run folder if none is open, types `sbx tui` at the
prompt if one is, and only brings the dashboard back into view if it is already open. Ctrl+C, then **Yes**, leaves it
for the shell. Without node-pty it opens in a window of its own.

### Installing the developer's build

An account with MFA can't install from a sandbox, so when the developer changes the app without a now-sdk login,
its result says the build needs installing. The Roles tab then shows a card with the command to run in a terminal
(`now-sdk install --auth <your login>` in the developer's folder; set the login under Settings), a button to copy
it, and **I've installed it**, which records the install with your name (`recordInstall`). After that, start the
**Developer: test round** lane: it runs the ATF tests on the instance, fixes what fails and rebuilds. If that
rebuild needs installing again, the card comes back.

This needs a harness with `recordInstall`. With an older one the test-round lane is hidden and the app refuses the
test round, because an older harness would run it as a whole new developer build.

### Auto-advance

Off by default, and set per story on its Roles tab. With it on, kiwistack takes the next step itself each time a lane
finishes, and stops wherever a person has to decide or look:

1. The developer (or its test round) changed the app: **Install on the instance** installs the developer's worktree
   from this computer, records the install, and starts the developer's test round. This repeats until a round
   changes nothing (at most 4 installs).
2. The developer and tester 1 are both done: **Merge and build**, install the merged build, start tester 2.
3. Tester 2 found failing tests (a criterion line under `## ATF` that failed, or `Verdict: FAIL`): the developer's
   fix round, then tester 1's, each within its 2 rounds, then merge, install and tester 2 again.
4. Every test passed: **Pull request** pushes the pr branch to the app repository's origin and opens its pull request
   with `gh` (or reuses the open one), then the reviewer runs, the verifier if you ticked it, then the proof check.

It stops, with a notification, at the crawl brief check, the sign-off, a fix round past the limit, posting the
review, any refusal or error (a failed install, a sign-in, a sandbox from another story, uncommitted changes), a
result that isn't clean, tests it can't count in `qa.md` or that tester 2 disabled, and a failed proof check. A stop turns it off for that
story, with the reason on the card; turn it on again once you've looked. **Turn off** lets a running lane finish.

Installs run now-sdk from this computer's own copy of the worktree's packages (`~/.kiwistack/host-sdk/`, installed
with `npm ci` the first time and whenever the lock file changes), not from the worktree's `node_modules`, which the
developer's sandbox installs for Linux. The first install of a story, or the first check when you turn it on, can
take a minute or two for that.

Before it turns on, the card shows what it will act as and on: your name from Settings, the now-sdk alias and the
instance it installs to (checked through the kiwistack guard: never production, and the alias must point at the
same instance), and the remote and branch it pushes to. Each automatic install and push holds to what you confirmed
and stops if it has changed. Installs use now-sdk's own credentials on this computer; nothing new goes into a
sandbox. Every automatic step is labelled **Automatic** in its lane and recorded in `run.json` with who turned
auto-advance on (`autoAdvance`, `autoLog`, and `automatic` on the install, merge, pull request, gate and role
entries).

If the install target or the remote can't be read yet when you turn it on (the developer's worktree has no now-sdk
until its first build), the card says so, and auto-advance stops before its first install or push to show you the
target: turn it on again there to confirm it. After kiwistack restarts, auto-advance stays on for the story but takes no
step at start-up: it goes on when the next lane finishes, or turn it off and on to have it look now.

The install and pull request lanes can also be started by hand. This needs a harness with `installTree` and `openPr`;
with an older one the card and the two lanes are hidden.

## Light and dark

![Stories in the dark theme](screenshots/15-stories-dark.png)

Both themes are a cut kiwi: seed black and skin brown for the sidebar and dark parts, the flesh greens for buttons and
the hero cards, the cream of the core for the light page, the kiwistack tile's lime for what needs you and golden kiwi
for what is running. A kiwi slice rises from the bottom of the sidebar and is cut off in the corner of every hero card,
and the flesh's rays fan faintly across the page from its top right. Big headings and numbers, flat colour with a coarse
grain over it, solid cards, like a year-in-review poster. Nothing glows or blurs.

Nothing moves behind the screens: the background is still (the page colour, the rays and a grain), so an idle kiwistack
uses next to no processor. (An animated ink background was tried and taken out: it kept a core busy while a build
was running.)

It feels like a kiwi too (`renderer/kiwi.js`, and the kiwi feel section of `styles.css`):
- **Buttons:** a pressed button squashes and wobbles back like jelly.
- **Story rows:** pressing one splashes kiwi juice out from the cursor.
- **The sidebar mark:** it rolls under the cursor.
- **Hero cards:** the slice in a hero card's corner turns when you point at the card.
- **Notes:** they drop in and squash on landing.

Each of these runs once, when you do something; nothing loops. Sounds go with them, all made in the app with Web Audio,
with no sound files:
- a squish when you press a button;
- a slosh when you change screens or a role starts;
- a juicy slosh and two seed pops when a role finishes;
- a squelch when a role ends badly.

Turn the sounds off under Settings, Appearance, **Kiwi sounds**.

Story rows lean towards the cursor on a hard ledge (`renderer/pointer.js`). A running role has a golden strip
marching along the top of its lane, and a lane that changes state gives a small bounce. With reduced motion turned on
in Windows nothing animates.

The dark theme is the default; the
light one is kiwi-core cream with kiwi greens. Choose one under Settings, Appearance, or choose "Same as Windows" to follow
the colour mode in Windows settings. The choice is saved in the app's own preferences and also sets the window's
title bar.

Each role on the Roles screen shows the mark of the agent it runs (Claude Code or Codex). The kiwistack mark in the sidebar (`renderer/img/kiwistack.svg`) is the kiwi slice on its lime
tile from the kiwistack plugin's icon (`plugins/kiwistack/.claude-plugin/icon.png`), drawn as SVG. The same file is the
window and taskbar icon (`icons/`: `icon.svg` is the source, and `icons/render-icon.cjs` says how to remake `icon.png` and
`icon.ico` from it).

## Demo mode

Demo mode lets you try every screen without ServiceNow, Docker or an agent. Start it with:

```powershell
npm run app -- --demo
```

Or turn it on in Settings. That choice is kept in the app's own preferences, not in `harness.json`, and the app
restarts its screens to switch.

Demo mode uses the real harness with these parts faked (`src/demo.mjs`):

- **Home folder.** It uses a temporary folder with a `.kiwistack/config.json` that names a made-up instance
  (`dev000000.service-now.com`) and app scope. Your real settings and `.kiwistack` folder are never read or written.
- **App repository.** It uses a new, empty Git repository in that temporary folder. Branches and commits are real Git.
- **Docker Sandboxes (`sbx`).** A fake answers `sbx` commands. Its registered ServiceNow servers start out with one
  broken and one missing, so the setup check has something to fix. Creating, running and stopping a sandbox only
  pretends.
- **Agents.** Each role "runs" a script that streams output like Claude Code, Codex or the Antigravity CLI and writes
  the files the real role would write: requirements.md, acceptance.md with three criteria and two open questions, a
  build, tests and verify.md. Stop works. A Gemini sandbox is not signed in the first time it is checked and is from
  then on, as if you had signed in from a terminal; Muse is never installed, so it always needs setting up.
- **Other tools.** `where`, `powershell` and `winget` are faked: Claude Code is found and Codex isn't.
- **Seeded stories.** There are four stories at different steps: one needs its crawl brief checked, one waits for a
  sign-off, one has web research off, and one is in testing. With a harness that has the merge step, the one in
  testing is merged, proved by tester-2, has a recorded pull request and the verifier's report (2 of 3), so the
  verifier can run again. Its run files have the shapes the proof check reads, and its reviewer writes review.md,
  security.md and slop.md, so the proof check passes and posting the review comes next; `gh` is faked, so posting
  reaches nothing.

The temporary folder has spaces in its name on purpose, to prove paths with spaces work. It is deleted when the app
quits.

## Screenshots

```powershell
npm run app:screenshots
```

This starts in demo mode, walks through each screen, saves 26 PNGs (13 light, 5 dark, then the verifier's verdict, its sign-in, Settings' sign-ins, the pull request, the proof check, the fix rounds, the crawl brief after the instance check and auto-advance's confirmation, in dark) to `app/screenshots/`, and
quits. It exits with an error if a screen fails or the page logs an error. If a screen fails, it also saves `failed-<name>.png`, which is
git-ignored. To save the PNGs somewhere else, run `npm run app -- --screenshot <folder>`. A relative folder is
resolved against the folder you ran the command from.

## How it fits together

- `main.mjs` is the main process. It opens the window, locks it down and answers IPC calls.
- `src/backend.mjs` calls the harness (`createHarness` from `harness/`). It allows a fixed list of calls, keeps the
  role sessions and sends their output to the window line by line.
- `src/feed.mjs` turns Claude Code's and Codex's JSON output into readable lines.
- `preload.cjs` gives the page a small `window.snowdev` API. Every call returns `{ ok, value }` or
  `{ ok: false, code, message }`, so harness error codes such as `PRIVATE_DETAIL` or `NOT_SIGNED_OFF` reach the
  screens intact.
- `renderer/` holds the screens in plain HTML, CSS and JavaScript, with no build step. `app.js` is an ES module that
  starts the app; the screens are modules beside it, loaded straight from disk: `api.js` (the preload bridge),
  `dom.js` (`h()`, which only ever makes text nodes), `words.js`, `state.js`, `nav.js`, `terminal.js`,
  `screenshots.js`, and one file per screen in `views/`. `verify.js` stays a plain script, so the tests can load it.
- The Roles tab's terminal runs its shell in the main process with node-pty (`term-open`, `term-write`,
  `term-resize`, `term-close`); the page draws it with xterm.js from `renderer/vendor/xterm/`, a copy of
  `@xterm/xterm` and `@xterm/addon-fit` (MIT, licences next to them). xterm.js styles itself with `<style>`
  elements, which the CSP blocks, so `renderer/term-styles.js` turns their text into constructed stylesheets
  instead of allowing inline styles. The packager copies node-pty's JavaScript and Windows binaries into the app.

Security:

- The window runs with `contextIsolation`, `sandbox`, no Node integration and a strict Content Security Policy.
- Only the app's own files load. Every other request is cancelled, and new windows, navigation, webviews and
  permission requests are refused.
- Everything the harness returns, including agent output and pages the crawler read, is shown as text and never
  as HTML.
- The terminal IPC answers only the app's own window, and its shell starts only in a folder that exists.

## Fonts

The text font is [Inter](https://github.com/rsms/inter), and headings, numbers, file names and agent output use
[JetBrains Mono](https://github.com/JetBrains/JetBrainsMono), the IntelliJ font. Both are in `renderer/fonts/` under
the SIL Open Font License. The licence files are next to the fonts.

The Claude and OpenAI marks in `renderer/img/` are from Microsoft's [codicons](https://github.com/microsoft/vscode-codicons)
(CC BY 4.0), unchanged; `renderer/img/CREDITS.txt` has the details. The marks are trademarks of Anthropic and
OpenAI, and the app uses them only to say which agent a role runs.

## Tests

```powershell
node --test app/test/
```

The tests drive the backend in demo mode: setup fixes, a new story through web research, requirements, refusals,
sign-off, the developer and the tester, and stopping a role. They also cover the output feed, and the verifier: its
verdict from verify.md, the command in a sign-in message, and the role in demo mode from "not signed in" to a
verdict, with Muse refused until it is set up, and the sign-ins: a story's sandboxes before and after asking them. The root `npm test`
runs them with the rest of the repository's tests.
