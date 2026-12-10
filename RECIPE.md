# Command Center

Herdr's own layout with a Tasks sidebar on the right: Linear and Jira issues, GitHub issues, PRs that ask for your
review and every other agent, as one list in the stages In progress, In review, Ready, Merged and To do. Each task
shows its agents and its branch's pull request; under the list, the task of the tab you are in shows your notes and
a summary of its agent's work.

![Command Center](preview.png)

## What you see

- Herdr's `main` (0.1.21), unchanged: the sidebar (`sheet-side`: search, spaces, agents, foot), the 46 px tab row
  (`sheet-tabs`, with Files and Changes), the rounded sheet with the shown tab's panes (`sheet-pane` headers) and
  the Files / Changes panel. Theme `catppuccin-latte` in light mode, `graphite` in dark; all mod colours come from
  `theme()`.
- **Tasks**, a 380 px column (280–900) at the sheet's right edge, behind a 1 px divider, on `background`, in two
  panes: the task list, and the open task's notes and summary.
  - The list's header: "Tasks", when the sources were last read ("2m ago", "checking…"), a refresh icon, a gear.
  - Under the header, filter pills (22 px, fully rounded, `accent` when on) with counts: Linear, Jira, GitHub,
    No task. None on shows everything; the choice is kept in the list copy's `localStorage`.
  - Under it, in `blocked`, one line per problem: a source's error, a source that is on with no token, a settings
    file that doesn't parse.
  - Five sections, each a chevron, its name in capitals and a count: IN PROGRESS, IN REVIEW, READY, MERGED, TO DO.
    Click a heading to fold it.
  - A task row (12 px sides, 7 px above and below): its key in `accent` 11 px (`ENG-412`, `docs#57`; a review also
    has a REVIEW tag), the title at 12.5 px, then Urgent / High, the due date (Due today, Due tomorrow, Overdue 2d,
    Due Dec 12), and **Start** when it has no agent. Below, one 11.5 px line per agent (a spinner in `working`, or a
    7 px dot in the status colour; the tab's name, or the agent's title in a tab nobody named, then its space in
    `dim`; working, needs you, finished, idle) and one for the pull request
    (`#88`, Open / Draft / Merged / Closed, `checks ✓ ✗ …`, approved / changes requested / review required, then
    its title, or "by <author>" on a review).
  - The open task's row has a `raised` background.
  - Each pane starts with a 32 px header that folds it when clicked: a chevron, then "Tasks", the age and the two
    icons, or the open task's key and title.
  - The notes pane, 420 px at first, behind a 1 px line that turns `accent` under the pointer and drags: the start
    of the description when the task has no agent; buttons **Open in Linear/Jira/GitHub**, **Start** or **Start
    another**, **Open notes**, **Summarize**, **Clear**; "Move to" with In review, Ready, Merged (the current one in
    `accent`) unless it is In progress or To do; YOUR NOTES; then the summary: GOAL, PLAN (✓ ◐ ○), DECISIONS AND
    ASSUMPTIONS (tagged DECISION, ASSUMPTION, YOU SAID), NOT DONE OR RISKY.
- **Tasks button**, an 88 px block at the end of the tab row, drawn like `sheet-tabs`' Files and Changes buttons
  (28 px tall, 14 px icon, `selected` while the column shows).
- **Start**, a 600 px dialog: the task's key, source and title; WHERE (New worktree | New tab in the repo), a repo
  filter and a 150 px repo list ("open", "suggested"), a line saying the branch and the setup command; AGENT (every
  installed agent, then Shell), for Claude Code Plan mode | Auto mode | Ask first; a Model field with chips `fable`,
  `opus`, `sonnet`, `haiku` for Claude Code; a three-row box for anything to add to the first message; "Move … to
  In Progress" for Linear and Jira; Cancel and Start.

## How it behaves

- Stage: an agent `working` → In progress. Otherwise Ready or Merged when chosen by hand (shared `cc.stage`,
  `{key: "ready" | "merged"}`), which stays through later work and after the agents are gone. Otherwise In review
  with an agent (`blocked`, `idle` or `done`), To do without one. A PR's state moves nothing.
- An issue whose tracker state is completed or cancelled is not listed, and neither are the agents on its branch.
- The open task is the one with an agent in the focused tab; clicking a row opens that one until the tab changes
  (shared `cc.tasks.picked`), and unfolds the notes pane.
- Folding a pane resizes its block to 32 px and gives the other `weight: 1`; opening it puts both back as they were
  (shared `cc.tasks.sizes`). `cc-tasks.list` and `cc-tasks.notes` do the same from a key.
- Within a stage: tasks with a blocked agent first, then finished, working, idle; then by priority and due date.
- An agent joins the first task whose branch matches (see README's table); otherwise its tab is a task of its own,
  titled with the tab's name, or the agent's title when nobody named the tab.
- Clicking a row opens it in the notes pane; an agent line goes to its space, tab and terminal; a task's key, a PR
  line and Open in … open the browser.
- A task's filter is its tracker; GitHub for a GitHub issue, a review, or an agent with a PR on its branch; No task
  for an agent with neither.
- Start posts a job and closes. `cc-sync` makes the worktree (or reuses the branch's checkout), marks it set up,
  reads the whole issue, and opens a space with `focus: false`, whose terminal runs the setup command and then the
  agent with the issue as its argument. Toasts: "Starting …", "… is ready" (click to go there), "… didn't start".
- ⌘⌥T and the Tasks button show or hide the column (`layout.toggle {id: "tasks"}`).

## Built from

- `layouts/command-center.json`: Herdr's `main.json` with root `title` and `theme`, a column `tasks` (blocks
  `tasks-list` → `cc-tasks` and `tasks-notes` → `cc-tasks` with props `{pane: "notes"}`, a divider between them)
  as the last child of `sheet`, `work-bottom` (the 8 px row under the sheet) turned
  into a block showing `cc-sync`, and the `tabs` block put in a row `tab-row` with a block `tasks-button`
  (`cc-tasks` with props `{button: true}`) after it. The `pane_gaps` option gives `tasks` what it gives `panel`.
- `cc-sync` (always shown, so always running; draws `chrome`):
  - `settings.js`: `command-center.json` with defaults; read each minute; published without tokens as `cc.settings`.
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
  `cc-task.mjs` (Node) makes the notes file, summarizes an agent's transcript with one Haiku run, clears a summary.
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
- Keep tokens out of shared state (and `shared.json`): publish only whether a source is ready.
- Match an issue key in a branch as a whole word (`sc-12` is not in `sc-123-…`), and GitHub numbers only in the
  issue's own repo, which for a fork is a remote other than origin.
- `gh api graphql` exits 1 when one aliased repo can't be seen, with the rest of the answer intact: read the
  answer, not the exit code. Fetch a PR's head without `+`, or a local branch of the same name loses its commits.
- Compare queued jobs by id: two reads of shared state are not the same objects.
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
- `node scripts/preview.mjs` saves `preview.png`: one task In progress, two In review, one Ready, one Merged, six
  To do, and under them ENG-412 open with two notes, its goal, four plan steps and three decisions.
- ⌘⌥T and the Tasks button hide and show the Tasks column; the gear opens `command-center.json` in a new tab.
- With a Linear API key and Jira's site, email and token, their issues appear within a minute; a branch named
  after an issue puts its agent under that issue, and its open PR shows there.
