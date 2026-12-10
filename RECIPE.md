# Command Center

Herdr's own layout with a Tasks sidebar on the right: Linear and Jira issues, GitHub issues, PRs that ask for your
review and every other agent, as one list in the stages In progress, In review, Ready, Shipped, Offline and To do.
Each task
shows its agents and its branch's pull request; under the list, the task of the tab you are in shows your notes and
a summary of its agent's work.

![Command Center](preview.png)

## What you see

- Herdr's `main` (0.1.21), unchanged: the sidebar (`sheet-side`: search, spaces, agents, foot), the 46 px tab row
  (`sheet-tabs`, with Files and Changes), the rounded sheet with the shown tab's panes (`sheet-pane` headers) and
  the Files / Changes panel. Theme `catppuccin-latte` in light mode, `graphite` in dark; all mod colours come from
  `theme()`.
- **Tasks**, a 380 px column (280–900) at the sheet's right edge, behind a 1 px divider, on `background`. One view
  at a time:
  - A 40 px header over a 1 px line: two pills, **Tasks** with a count and **Details** (26 px, fully rounded; the
    shown one filled `selected`), then when the sources were last read ("2m ago", "checking…"), a refresh
    icon and a gear. Under it, in `blocked`, one line per problem: a source's error, a source that is on with no
    token, a settings file that doesn't parse.
  - **The list**: a search box (30 px, `raised`), then filter pills with counts (24 px, fully rounded, filled
    `selected` when on): Linear, Jira, GitHub, No task. Then the groups, as Linear draws them: each under a 32 px
    `raised` bar with 8 px corners, 8 px in from the sides: a chevron, a dot in the stage's colour (In progress
    `working`, In review `accent`, Ready `ansi2`, Shipped `ansi5`, Offline `unknown`, To do `dim`), its name and a
    count. Click a heading to fold it. Offline is there only while it has tasks.
  - A task is two lines, indented so its mark stands under the heading's dot (a child task 18 px more). A 1 px
    `border` line comes down from a parent's mark and turns, with a 6 px corner, to each child's; it ends at the
    last. A parent has its children's count and a chevron (right while folded, down otherwise) at the end of
    its first line. That and the parent's mark both fold its children when clicked; the mark is a chevron in its own
    colour under the pointer, and the mark otherwise. First its mark (a spinner in `working` while an agent works, else an 8 px dot: `blocked`
    when one needs you, `done` when one finished, else the stage's colour) and its title, 13 px medium. Then in
    `dim` 11.5 px: who is on it (the tab's name or the agent's title, and the space; "3 agents"; for a task without
    agents its tracker state and project), up to two labels, one fewer for each of a PR and a status on the line (16 px pills: a
    6 px dot in the label's colour, `dim` for Jira's, and its name; more as `+2`), "needs you" or "finished", `#88` with the PR's state and a ✓ ✗ … (two PRs as `#88 ✓ #91 ✗`, more as `+1`), Urgent
    / High, the due date, and at the end its key (`ENG-412`, `docs#57`). The task of the pane you are in has a `selected` background with 8 px corners; rows are 8 px in from
    the sides. The agent text and each PR number show their full names in a tooltip.
  - A task being started says "starting…" at the end of its first line. A right click on a task opens a 190 px
    popup, each part when it applies: Start work… / Start another… and Open in Linear/Jira/GitHub (or, for an
    agent on no task, Link to a task… and Create a ticket…), Set parent…, then the stages In review, Ready and
    Shipped (a dot, the name, a tick on the current one).
  - **The details**: the mark, the title at 14 px semibold and an open-in-browser icon; the key in `accent` with
    its source and project; all its labels as pills; a `raised` box with the stage, priority and due date, a line per PR (`PR #88`, Open /
    Draft / Merged / Closed, `checks ✓ ✗ …`, approved / changes requested / review required, its title) and "Move
    to" with In review, Ready, Shipped (the current one in `accent`) unless it is In progress or To do. Then
    sections behind 1 px lines, each a chevron, a name, sometimes a count badge, and text buttons at the end:
    Agents (**Start work** / **Start another**; a row per agent: its mark, name, space and branch, its PR's number, status), Notes
    (**Open notes**), Summary (**Summarize**, **Clear**; GOAL, PLAN ✓ ◐ ○, DECISIONS AND ASSUMPTIONS tagged
    DECISION, ASSUMPTION, YOU SAID, NOT DONE OR RISKY), Description, Properties (name left, value right).
- **Tasks button**, an 88 px block at the end of the tab row, drawn like `sheet-tabs`' Files and Changes buttons
  (28 px tall, 14 px icon, `selected` while the column shows).
- **Create ticket**, a 640 px dialog: "Create a ticket for <agent>"; chips Linear and Jira (those with a token);
  for Linear a Team field and a chip per team, for Jira Project and Type fields and chips Story, Task, Bug, Chore
  where the project has them; a Title field; a 270 px Description box; a line saying what happens (or "Drafting from
  the agent's transcript…", "Creating…", or the error in `blocked`); Draft again, Cancel, Create in Linear/Jira.
- **Start**, a 600 px dialog: the task's key, source and title; WHERE (New worktree | New tab in the repo), a repo
  filter and a 150 px repo list ("open", "suggested"), a line saying the branch and the setup command; AGENT (every
  installed agent, then Shell), for Claude Code Plan mode | Auto mode | Ask first; a Model field and under it a chip per model settings' `models`
  lists for that agent (`fable`, `opus`, `sonnet`, `haiku` for Claude Code by default); a three-row box for anything to add to the first message; "Move … to
  In Progress" for Linear and Jira; Cancel and Start.

## How it behaves

- Stage: an agent `blocked` → In progress and "needs you", listed first there; else an agent `working` → In
  progress. Otherwise Ready or Shipped when chosen by hand (shared `cc.stage`,
  `{key: {stage, at}}`), which holds while no agent's `since` is later than `at`: once one has worked again the
  task comes back In review. It stays after the agents are gone. Otherwise In review with an agent (`idle` or
  `done`), To do without one. A PR's state moves nothing. A group's heading says in `blocked` how many of its
  tasks need you.
- Parents: the tracker's first (Linear `parent { identifier }`, Jira `fields.parent.key`, when that issue is
  listed), else shared `cc.parents` (`{child's key: parent's key}`), set from "Set parent…" (details, right-click
  menu) with the link popup listing "No parent" and every task that is nobody's child. A choice between two issues
  of one tracker also goes to shared `cc.parent.jobs`, and `cc-sync` sets it there (Linear `issueUpdate` with
  `parentId`; Jira `PUT /issue` with `fields.parent`, asked only when the parent's `issuetype.hierarchyLevel` is
  one above the child's), toasting how it went. Two levels: a task that is a
  parent is nobody's child. A parent's stage, mark and "needs you" come from its family's agents with its own
  Ready or Shipped; children take the parent's stage and can't be moved, but keep their own mark (by their own agents: To do's
  colour without any; with idle ones the parent's In review, Ready or Shipped). A folded parent (kept in `localStorage`)
  is marked as the active task when the active one is among its children. Details: Subtasks on a parent, "Part of"
  on a child.
- Offline: an agent in a space whose machine's `machines()` layout is `unavailable` has no state; a task whose
  agents are all such is Offline, unless you put it in Ready or Shipped.
- Create ticket: `cc-task.mjs draft` (one Haiku run over the transcript) fills the title and description; Create
  posts a job to shared `cc.create.jobs`; `cc-sync` creates the issue assigned to you (Linear `issueCreate`, Jira
  `POST /rest/api/3/issue` with the description as ADF), labels the terminal `cc.task=<key>`, reads the source again
  and answers in `cc.create.result`, which closes the dialog or shows the error. Jira's search also reads the keys
  agents are linked to (`key in (…)`), falling back to the plain JQL if that fails.
- An issue whose tracker state is completed or cancelled is not listed, and neither are the agents on its branch;
  nor is one whose key (`SC-1234`, `fiber#931` or `owner/fiber#931`, any case) is in settings' `ignore`.
- The active task is the one with an agent in the focused pane (else in the focused tab). When the focused pane
  changes: the list scrolls to the active task (`ScrollHandle.scroll_to_item`), unfolding its stage; the details
  show it, dropping the task that was clicked. Clicking a task shows its details and goes to its first agent
  (`space.select`, `tab.select`, `pane.focus`), unless the focused pane is one of its agents'. With several
  agents, the row of the focused pane's agent has the list's `selected` background.
  `cc-tasks.list` and `cc-tasks.details` switch the view from a key.
- Within a stage: tasks with a blocked agent first, then finished, working, idle; then by priority and due date.
- An agent joins the task its terminal's `cc.task` label names (a key as shown, with or without the owner; "none"
  for no task), else the first task whose branch matches (see README's table); otherwise its tab is a task of its
  own, titled with the tab's name, or the agent's title when nobody named the tab.
- Linking: "Link to task…" in the Agents heading of a one-agent task, a right click on an agent's row, or "Link to
  a task…" in the list's menu of an agent-only task opens a 360 × 330 popup: a search input, then "By its branch
  (automatic)", "No task: on its own" and every issue and PR (key in `accent`, title, a tick on the linked one),
  narrowed as you type; ↑ ↓ and Enter or a click runs `hc label <terminal> cc.task=<key>` and closes.
- In the details, an agent's row goes to its space, tab and terminal; a task's key, the PR line and the icon beside
  the title open the browser.
- A task's filter is its tracker; GitHub for a GitHub issue, a review, or an agent with a PR on its branch; No task
  for an agent with neither.
- Start posts a job and closes. `cc-sync` makes the worktree (or reuses the branch's checkout), marks it set up,
  reads the whole issue, and opens a space with `focus: false`, whose terminal runs the setup command and then the
  agent with the issue as its argument. Toasts: "Starting …", "… is ready" (click to go there), "… didn't start".
- ⌘⌥T and the Tasks button show or hide the column (`layout.toggle {id: "tasks"}`).

## Built from

- `layouts/command-center.json`: Herdr's `main.json` with root `title` and `theme`, a column `tasks` (block
  `tasks-body` → `cc-tasks`) as the last child of `sheet`, `work-bottom` (the 8 px row under the sheet) turned
  into a block showing `cc-sync`, and the `tabs` block put in a row `tab-row` with a block `tasks-button`
  (`cc-tasks` with props `{button: true}`) after it. The `pane_gaps` option gives `tasks` what it gives `panel`.
- `cc-sync` (always shown, so always running; draws `chrome`):
  - `settings.js`: `command-center.json` with defaults; read when it changes (`watchFolder` on the app home) and each
    minute; published without tokens as `cc.settings`.
  - `linear.js`, `jira.js`, `github.js` → shared `cc.linear`, `cc.jira` (`{issues, at, running, error}`) and
    `cc.github` (`{issues, reviews, prs, …}`, one `gh api graphql` request: three searches, and the newest PR of
    every branch checked out in a terminal, per GitHub remote), each on its `everyMin`, or at once on
    `cc-sync.refresh` / shared `cc.refresh`. A failed read is tried again a minute later.
  - `git.js`: per terminal folder, `git rev-parse` and `git remote -v` → shared `cc.repos.byCwd`
    (`{root, main, name, slugs}`, every GitHub remote, origin first); a `find` under the repo folders →
    `cc.repos.list` for Start.
  - `start.js`: jobs from shared `cc.start.jobs`, one at a time, removed when done. `setup.js`: every 2 s, a new
    local space on a fresh linked checkout under `worktrees.directory` with no `cc-setup-done` marker gets a shell
    split below that runs the setup command and exits on success.
  - The setup command is `env ROOT_WORKTREE_PATH=<main checkout> sh -c '<worktree.setup>'` in the worktree.
- `cc-tasks`: `tasks.js` is plain JavaScript (`buildTasks`, tested by `node --test test/`); `main.js` draws it.
  `cc-task.mjs` (Node) makes the notes file, summarizes an agent's transcript, drafts a ticket, writes a first
  message and clears a summary. Each AI job is one run without tools of the agent settings' `ai` names for it
  (`claude -p --json-schema`, `pi -p --no-session --no-tools`, or `opencode run --archived`), Claude Code with Haiku
  when nothing is set.
  A task's popup menu is the same mod, opened with `openOverlay({ kind: "popup", props: { menu: {…} } })`, and so
  is the link popup (`props: { link: {…} }`). Links are read from `terminals()`' `labels`.
  The stage chosen by hand is shared `cc.stage`.
- `cc-start`: `knownAgents()` for the agents; repos from `cc.repos`; the job goes to `cc.start.jobs`.
- Herdr commands used: `layout.toggle`, `space.select`, `tab.select`, `pane.focus`, `space.new`, `tab.new`,
  `pane.split`, `terminal.open`. Shipped mods: `sheet-side`, `sheet-tabs`, `sheet-pane`, `files`, `changes`,
  `worktree`, `menu`, `new-menu`; icons from `workspace-chrome`.

## Watch out

- A mod copy starts the first time its block shows. The fetcher and the job runner are in the strip, not the Tasks
  column, so hiding the column stops nothing.
- A dialog's tasks die with it: work that must outlive Start runs in `cc-sync`, asked through shared state, and is
  taken off the queue only when done.
- Shipped `sheet-tabs` draws buttons only for Files and Changes and hides the panel on a space switch when its
  child isn't one of them: Tasks is a column of its own, not a child of `panel-body`.
- `setShared` works in a `cx.spawn` task or a handler; spread the previous value first when publishing.
- The first tick must wait for the settings, or every source looks unconfigured.
- Set a label before closing the popup that asked for it (`await hc(...)` first): closing a copy stops its calls.
- Keep tokens out of shared state (and `shared.json`): publish only whether a source is ready.
- Match an issue key in a branch as a whole word (`sc-12` is not in `sc-123-…`), and GitHub numbers only in the
  issue's own repo, which for a fork is a remote other than origin.
- `gh api graphql` exits 1 when one aliased repo can't be seen, with the rest of the answer intact: read the
  answer, not the exit code. Fetch a PR's head without `+`, or a local branch of the same name loses its commits.
- Compare queued jobs by id: two reads of shared state are not the same objects.
- Agents differ in how they take a model and a first message: most `--model <model> <message>`, OpenCode 2.4
  `--prompt <message>` with a model only under `opencode mini`. Check `--help` before adding one.
- `exec` has no env option: pass variables with `env NAME=value sh -c …`. The setup's `sh` doesn't know shell
  functions or aliases, so the agent's command must be a program on the PATH.
- Linear's personal API key goes in `Authorization` with no `Bearer`; GraphQL errors can come with HTTP 200.
  Jira Cloud search is `POST /rest/api/3/search/jql`; `openSprints()` errors on boards without sprints.
- `user-review-requested:@me` is direct requests; `review-requested:@me` includes teams (often dozens).
- Herdr's `fs/promises` reads only inside HOME and writes only under the app home.
- macOS only as built: `open`. Copying uses the first of `wl-copy`, `pbcopy`, `xclip` and `clip.exe`.

## Done when

- `node install.mjs` prints `ok` for `cc-start`, `cc-sync` and `cc-tasks`, and `herdr-app status` shows no errors.
- `node --test test/` passes.
- `node scripts/preview.mjs` saves `preview.png` (the list: the active task highlighted In progress, two In
  review, one Ready, one Shipped, six To do) and `docs/details.png` (ENG-412: its PR, two agents with the focused
  one marked, two notes, its
  goal, four plan steps and three decisions).
- Going to another agent's pane moves the highlight there and scrolls it into view; with Details shown, it shows
  that agent's task.
- ⌘⌥T and the Tasks button hide and show the Tasks column; the gear opens `command-center.json` in a new tab.
- With a Linear API key and Jira's site, email and token, their issues appear within a minute; a branch named
  after an issue puts its agent under that issue, and its open PR shows there.
