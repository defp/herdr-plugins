# Command Center

Herdr's own layout for people running many coding agents at once, with one place for what needs you: an Inbox of
blocked and finished agents, Slack asks, failed CI and review requests; your Linear and Jira issues linked to the
agents on them; a summary of each task; a Board of all work; and a standup draft.

![Command Center](preview.png)

## What you see

- Herdr's `main` look and structure, unchanged except as below: a 268 px sidebar (`spaces`, `agents`), a 42 px tab
  bar, terminals in a flat sheet flush under the tab bar (8 px right margin, 1 px pane gaps, 6/18 px terminal
  padding, 30 px `pane` header, `accent` border on the focused pane only when a tab has more than one), the side
  panel flush beside them behind a 1 px divider (no top or bottom gutter), a 28 px status bar. All colours come
  from `theme()`, so every theme works, light and dark.
- **Tab bar**: at the left a two-way toggle, **Terminals | Board** (13 px icons, 24 px tall, `selected` when on),
  then the tabs (a Linear or Jira ID such as `ENG-412` in `accent` after a tab's name when its branch belongs to an
  issue), then `+` and panel buttons **Inbox · Linear · Jira · Tasks · Files · Changes**. Inbox carries a count in `blocked`.
- **Side panel**, 392 px (280–900), one panel at a time:
  - **Inbox**: filter chips (All, Agents, Slack, GitHub), a Slack sweep line (time swept, next, Check now), then
    sections NEEDS YOU NOW, REVIEW, NEW FOR YOU. Each row: a 50 px kind tag (AGENT `blocked`, DONE `done`, SLACK
    `working`, CI `blocked`, PR `accent`), title, age, body, and buttons. A blocked agent's body is its screen's
    question and options. At the foot, the standup: "Standup for Monday · Written 23:00 · next 11:00", Copy, Write now.
  - **Linear**: "My issues", groups by state (started first, Backlog folded), rows with ID, title, Urgent/High,
    and either the linked space › tab with its agent status and PR checks, or **Start**.
  - **Jira**: "Active sprint", groups by status (started first, Done folded), the same rows and links, or **Start**.
  - **Tasks**: the shown space's tabs in git repos, then for the selected one: title, notes file and summary age, a red
    WAITING ON YOU box when its agent asks something, YOUR NOTES, then the summary: GOAL, PLAN (✓ ◐ ○), DECISIONS AND
    ASSUMPTIONS (tagged DECISION, ASSUMPTION, YOU SAID), CHANGES (files with +/−, commits, PR), NOT DONE OR RISKY;
    Review diff, Summarize (with its progress or error beside it), Open notes.
- **Board** (in the centre, instead of the terminals): columns Needs you, In progress, In review, Todo, one card
  per piece of work: Linear or Jira ID and space › tab, title, a status line with a dot, and buttons (Open, Fix CI, PR #,
  Start, Linear/Jira). Filter chips by repo folder.
- **Sidebar foot** (above Settings): "Claude" and "Codex", each limit as three lines: name and percentage, a 5 px
  bar (`muted`, `working` from 70 %, `blocked` from 90 %), "resets on Mon 02:30" in `dim` 10.5 px.
- **Status bar**: machine, branch, agent count, then "2 Slack to do", "Slack 10m ago", "Linear 5m ago", "Jira 5m
  ago", "GitHub just now", **Settings**, the palette hint.
- **Dialogs**: Start from issue, Hand to agent (Slack), Settings (with a daily cost estimate); the standup opens as
  a pane beside the terminals.

## How it behaves

- Agent status: `blocked` → Inbox NEEDS YOU NOW and Board Needs you (red border); `done` → Inbox REVIEW and
  Board Needs you; `working` → Board In progress with time in state; `idle` → off the Board unless its branch
  has an issue or an open PR.
- Clicking an Inbox row opens the agent, thread or PR. Slack asks: **Hand to agent** (a dialog: a new Claude in
  plan mode or a free agent in this space, optionally search Slack first, editable message; it never posts),
  **Done** (counts toward the standup), **Skip** (doesn't); FYIs: **Seen**; closed ones: **Undo**.
- Board: clicking a card selects its tab and opens Tasks beside the Board; **Open** goes to the terminal; clicking
  any tab returns to Terminals. Cards for one issue or PR on several tabs merge (the agent's tab wins), except two
  agents on the issue: each agent is a card of its own.
- Linear and Jira panels: an issue lists every tab working on it, one line each (space › tab, its agent's status and
  its branch's PR checks), since an issue can have two agents, in different worktrees or with a sub-agent in a tab of
  its own. Clicking a line goes to that tab; clicking the row goes to the first.
- Linear and Jira **Start**: worktree on the issue's branch name at `<worktrees.directory>/<repo>/<branch>` as Herdr's New worktree does
  (default `~/.herdr/worktrees`; a branch that already has a checkout opens that one), set up with `git-wta --setup`
  when it is on the PATH (Start without setup if that fails), in a new space, or a
  tab, Claude (plan, auto or ask-first) or Codex or a shell, the whole issue as the first message (a shell gets it
  on the clipboard), repos listed
  from settings' folders with one suggested, and optionally Move to In Progress. The dialog reads the issue's full
  description and comments from the Linear GraphQL or Jira REST API as it opens (the list holds only the start of
  each description); Start waits for that, and a failed read offers Retry or a first message that says it is incomplete.
  Start itself doesn't wait: the dialog closes at once and cc-status makes the worktree, sets it up and opens the space
  (focus: false, so it doesn't take the keyboard from wherever you are), then toasts "<issue> is ready" (click it to go
  there). A failed setup toasts what went wrong, keeps the full output in `data/cc-start/setup.log` and leaves the
  checkout's `cc-start-setup-pending` marker, so Start again retries the setup and shows the error with
  "Start without setup".
- Standup pane: click a bullet to edit, × drops it, press on one and release on another to move it, ✦ asks
  Claude to change one bullet, the box below changes the whole draft, Undo (10 steps).
- Keys: ⌘⌥1 Terminals, ⌘⌥2 Board, ⌘⌥I Inbox, ⌘⌥L Linear, ⌘⌥J Jira, ⌘⌥T Tasks. Clicking an open panel's button hides it;
  each space remembers its panel.
- When Linear has no API key or Jira no site/email/token, its place says what to add (**Open settings**, **I don't
  use …**) and scheduled reads wait. Slack still has its connector's Connect message when not signed in.

## Built from

- `layouts/command-center.json`: Herdr's `main` tree with `tabs` → `cc-tabs`, `status` → `cc-status`, the `main`
  tab block wrapped in a `stack` `center` with a `board` block (`cc-board`), `panel-body` children `inbox`
  (`cc-inbox`), `linear` (`cc-linear`), `jira` (`cc-jira`), `tasks` (`cc-tasks`), `files`, `changes`. Shipped mods
  kept: `workspace-chrome`, `spaces`, `agents`, `pane`, `files`, `changes`, `worktree`, `menu`, `new-menu`.
- `cc-status` is the only fetcher, on a one-minute `cx.timer`: `gh pr view` per local space's branch, `gh search
  prs`, `hc read` when an agent becomes blocked, the Linear GraphQL and Jira REST APIs with the tokens in settings,
  headless `claude -p` runs (`--json-schema`, read-only tool lists) for the Slack sweep, the standup and standup
  edits. It writes shared state (`cc.github`, `cc.snippets`, `cc.linear`, `cc.jira`, `cc.slack`, `cc.standup`,
  `cc.settings`), redacting the API tokens; every other mod only reads, and sends changes back as `cc.*.request` /
  `cc.*.action` / `cc.settings.update`. It owns `command-center.json` and `data/cc-slack`, `data/cc-standup`.
- `mods/cc-status/setup.js`, every 2 s: a new local space on a linked checkout under `worktrees.directory` that git
  made in the last 10 minutes (Herdr's own New worktree has no setup step) gets a shell split below its first
  terminal that runs `git-wta --setup <checkout>`, when `git-wta` is installed and the repo has `.worktreeinclude`
  or `.agents`/`.cursor` `worktrees.json`. A `cc-setup-done` file in the checkout's git folder makes it once; Start
  from issue writes it for the checkouts it set up itself.
- `mods/cc-status/start.js`, every 2 s: Start from issue's jobs (`cc.start.jobs` in shared state), one at a time: the
  checkout, `git-wta --setup` unless it is skipped, the `cc-setup-done` marker, then `space.new {focus: false}` and the
  Move to In Progress request, with a toast at the end. They run here because a dialog's own tasks are cancelled when
  it closes (`cx.spawn`'s owner is the copy, and even `{ owner: null }` leaves its host calls tied to it), and the job
  is only taken off the queue when it is done: a copy that goes away mid-job (a layout switch) has it picked up again,
  waiting for the `git-wta --setup` that copy left running (`ps`) rather than running a second one in the same checkout.
  A job that waited an hour for cc-status (Start in a layout without it) is dropped with a toast.
- Dialogs and panes: `cc-start`, `cc-handoff`, `cc-settings` (overlays), `cc-standup` (`pane.split {mod}`).
- `mods/cc-tasks/cc-task.mjs` (Node), run by the Tasks panel: `notes` (creates the notes file and the tab's section
  for Open notes), `summarize` (finds the tab's agent's transcript: Claude Code by `~/.claude/sessions/<pid>.json`,
  pi by `~/.pi/agent/sessions` and the folder; reads it from where the last summary stopped; one Haiku run writes
  `<repo>/.agents/tasks/.summary/<key>.json`). Nothing in `~/.claude` is changed to feed it.
- Herdr commands used: `layout.select`, `layout.show/hide/resize`, `space.select`, `tab.select`, `tab.new`,
  `space.new`, `pane.split`, `pane.focus`, `agent.focus`.

## Watch out

- Herdr's `fs/promises` has no `rename`, and reads only inside HOME: write state files directly, keep them under
  the app home.
- `setShared` works only inside a `cx.spawn` task (or a handler), not in a bare promise callback: it fails silently.
- A dialog's tasks die with it, `{ owner: null }` or not: its `exec` calls stop settling once the copy closes. Work that
  must outlive the dialog (a worktree, its setup, the space) runs in a mounted mod, asked through shared state
  (`cc.start.jobs`) — and is taken off that queue only when done, so a mod copy that goes away mid-job leaves it for
  the next one.
- Publishing shared state: spread the previous value first and the fresh fields last, or stale values win.
- Gate paid schedules on an in-memory "started" time as well as saved state, or a failed save re-runs every minute.
- The first tick must wait for saved state to load, or a reload looks like "never ran".
- `claude -p` with `--json-schema` returns the answer in `structured_output`. Ask the model for `connected: false`
  rather than parsing its error text.
- Linear's personal API key goes in `Authorization` with no `Bearer`; GraphQL errors can come with HTTP 200, so
  check `errors`. Jira Cloud search is `POST /rest/api/3/search/jql` (page with `nextPageToken`); the old
  `/rest/api/3/search` is only a fallback. `openSprints()` errors on boards without sprints, so surface the text.
- Keep tokens out of shared state (and `shared.json`): publish `apiKeySet` / `apiTokenSet`, scrub the dialog's
  `cc.settings.update` patch once read, and let cc-start read the settings file itself for Start's full issue. Write
  `command-center.json` with mode 600.
- `gh search prs --review-requested=@me` includes team requests (often dozens); `user-review-requested:@me` is direct.
- `git diff --numstat` skips untracked files; list them with `git ls-files --others --exclude-standard`.
- Claude Code's `~/.claude/mcp-needs-auth-cache.json` lists connectors needing sign-in; it's a hint, not an API.
- macOS only as built: `open`. Copying uses the first of `wl-copy` (Wayland), `pbcopy`, `xclip` and `clip.exe` (WSL).

## Done when

- `node install.mjs` prints `ok` for all twelve `cc-*` mods and `herdr-app status` shows no errors.
- `node scripts/preview.mjs` saves `preview.png` and `docs/board.png` showing the Inbox with five items and the
  Board with six cards, Tasks showing ENG-412's goal, plan, decisions, three changed files and two commits.
- ⌘⌥2 shows the Board and ⌘⌥1 the terminals; ⌘⌥I/L/J/T switch the panel.
- With a Linear API key, the Linear panel lists your issues; with Jira's site, email and token, the Jira panel
  lists the active sprint and the Board shows its unstarted and started issues. A Check now in the Inbox fills the
  Slack section when its connector is signed in; when it isn't, Slack shows its Connect message.
- Settings → Save changes `~/.config/herdr-app/command-center.json`, and the status bar follows within a minute.
