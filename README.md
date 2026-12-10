# Command Center for Herdr

A [Herdr](https://herdr.dev) app layout for running many coding agents at once, built on Herdr's own `main`: the same
spaces and agents sidebar, plus an **Inbox** of what needs you (blocked or finished agents, Slack asks, failed CI,
review requests), your **Linear** and **Jira** issues linked to the agents working on them, a **Tasks** summary per
issue, a **Board** of all work, and a **standup** draft.

![Command Center: terminals with the Inbox](preview.png)

![The Board, with the Tasks panel](docs/board.png)

Needs macOS (`open` for links), the Herdr app, Node, `gh` signed in, and Claude Code. Linear is read with a
personal API key and Jira with a site URL, email and API token; add them in **Settings**. Slack is read through the
claude.ai Slack connector, so connect that in claude.ai if you want it.

Both screenshots are made by `node scripts/preview.mjs` from made-up data (`scripts/preview/demo.json`) in a
separate Herdr window with its own home folder and herdr-core, so it never touches your spaces or logins.

## Install

```sh
node install.mjs            # copy layouts/, mods/cc-* and themes/*.json into ~/.config/herdr-app, then check each mod
node install.mjs --switch   # and switch the window to it (⌘⇧L cycles back)
node install.mjs --uninstall
```

Edit here, then run `node install.mjs` again: Herdr reloads the mods in place. The installer only replaces folders
it installed itself (marked `.cc-managed`), and binds ⌘⌥1 and ⌘⌥2 (Terminals, Board) and ⌘⌥I, ⌘⌥L, ⌘⌥J, ⌘⌥T (Inbox,
Linear, Jira, Tasks) in `keys.json`, leaving any key you already use.

Themes are terminal palettes (`themes/<name>.json`: background, foreground, selection, cursor and the 16 `ansi`
colours), installed into `themes/` next to your own. `catppuccin-latte` is a light one:

```sh
herdr-app do app.theme '{"name":"catppuccin-latte"}'   # app.theme with no name switches back
```

A theme you edited in `themes/` is kept as `<name>.json.before-command-center` when the installer replaces it, and
`--uninstall` only deletes theme files still byte-for-byte the ones it copied.

## Settings

`~/.config/herdr-app/command-center.json`, edited from **Settings** in the status bar or by hand (read again each
minute; written with mode 600). The installer writes it only when it's missing. New installs start with the paid
Claude runs off:

| | Default | Cost |
|---|---|---|
| GitHub | on, every 3 min, review requests asked of you | free (`gh`) |
| Linear | on, every 15 min, 07–22, personal API key | free (Linear API) |
| Jira | on, every 15 min, 07–22, active sprint of your account | free (Jira Cloud API) |
| Slack sweep | **off**; when on, hourly, 09–19, Sonnet | 30–45¢ a run on Sonnet |
| Standup draft | **off**; when on, 23:00 on weekdays, Sonnet | about 25¢ a run |
| Repo folders | the folders of the repos open in Herdr | |
| Notes editor | `nvim`; any command and arguments, the notes file goes last | free |

The dialog shows what a day costs at the settings you pick. Tokens are kept only in `command-center.json`
(mode 600). The dialog's update request transiently carries them in shared state (and so in `shared.json` on disk);
cc-status scrubs that request as soon as it reads it, and the shared settings every mod sees carry just
`apiKeySet` / `apiTokenSet`. If cc-status stops or crashes first, the next run scrubs it and that save must be
entered again. When Linear has no API key, or Jira is missing its site, email or token, its panel says what to add
(with **Open settings** and **I don't use …**) and its scheduled reads wait. Slack still shows its connector's
Connect message when signed out; a free check of Claude Code's "needs sign-in" list catches most of those first.

Jira's **Sprint JQL** defaults to `assignee = currentUser() AND sprint in openSprints() ORDER BY rank ASC`; use
`sprint in openSprints() ORDER BY rank ASC` for the whole team's sprint.

## What's in it

| Mod | Where | What it does |
|---|---|---|
| `cc-tabs` | tab bar | Herdr's tab bar, with a Terminals | Board toggle (⌘⌥1, ⌘⌥2) and Inbox · Linear · Jira · Tasks · Files · Changes buttons (⌘⌥I, ⌘⌥L, ⌘⌥J, ⌘⌥T), the Inbox count and each tab's Linear or Jira issue |
| `cc-board` | center (stack with the terminals) | One card per piece of work (agent, Linear or Jira issue and PR joined by branch) in Needs you, In progress, In review and Todo, with the issue's due date (Overdue, today, tomorrow, then the day); two agents on one issue get a card each; filters by the Start dialog's folders; click selects the tab and shows Tasks, Open goes to the terminal, plus Fix CI, PR, Start and Linear/Jira |
| `cc-inbox` | side panel | Blocked agents with their prompt, finished agents, Slack asks, failed CI on your branches' PRs (Fix CI starts Claude with `/fix-ci`), PRs that request your review directly; the standup draft at its foot |
| `cc-linear` | side panel | Your open Linear issues by state, each linked to every space and tab working on it (its branch name carries the identifier), with priority, due date, agent status and PR checks; Start on unlinked ones |
| `cc-jira` | side panel | Your active sprint's Jira issues by status (Done folded), each linked to every space and tab working on it (its branch name carries the identifier), with priority, due date, agent status and PR checks; Start on unlinked ones |
| `cc-start` | dialog | Start from issue: a new worktree on the issue's branch name where Herdr puts its own (`~/.herdr/worktrees/<repo>/<branch>`, or settings.json's `worktrees.directory`), set up with `git-wta --setup` when that is installed (or a tab), Claude in plan, auto or ask-first mode, the whole issue as its first message (or, for a shell, on the clipboard) (description and comments, read from the Linear or Jira API as the dialog opens), and optionally move the issue to In Progress. Start hands the worktree, its setup and its space to cc-status, so the dialog closes at once and the work carries on, with a toast when the space is ready (click it to go there) or when it isn't |
| `cc-tasks` | side panel | For each tab of the shown space: your notes, and a summary of its agent's work (goal, plan, decisions, assumptions, what's not done) that Summarize writes from the agent's transcript, plus changed files, commits and PR checks from git; a red box when the agent is waiting on you |
| `cc-handoff` | dialog | Hand a Slack ask to an agent: a new one (plan mode) or a free one in this space, optionally searching Slack first; the message is editable |
| `cc-standup` | pane | The standup draft as bullets: click to edit, × to drop, press-and-release on another bullet to move it there, ✦ or the box below to have Claude change one bullet or the whole draft; Undo (10 steps), Write now, Copy. Opened from the Inbox footer |
| `cc-status` | status bar | Status bar, and the only fetcher: writes `cc.github`, `cc.snippets`, `cc.linear`, `cc.jira` and `cc.slack` to shared state. Also makes Start from issue's worktrees and runs `git-wta --setup`, in a split below, for worktrees made with Herdr's New worktree |

What it runs: `git rev-parse` once per folder, `gh pr view` for each local space's feature branch every 3 minutes,
`gh search prs user-review-requested:@me` every 5, and `hc read` once when an agent becomes blocked. Remote spaces
and `main`/`master` branches are skipped. Click the GitHub time in the status bar to check now.

Linear is read from `https://api.linear.app/graphql` with your personal API key on the schedule in settings, or
when you click refresh. Moving an issue to In Progress is one `issueUpdate` mutation, only when you tick it in Start
from issue. Jira is read from the Jira Cloud REST API (`/rest/api/3/search/jql`) with your site, email and API
token, for the active sprint; Start's Move to In Progress follows the issue's workflow transition to the first
started status. Issues bring their due date (Linear's `dueDate`, Jira's `duedate`), shown beside the priority in both
panels and on the Board card. Neither call costs anything, and neither goes through Claude.

Jira's panel groups the sprint by status (completed statuses folded), and the Board
takes the sprint's issues for its Todo, In progress and In review columns, linked to tabs by the issue key in the
branch name.

Slack: a headless sweep of your DMs and @-mentions since the last sweep, on the schedule in settings, or Check now
in the Inbox. Read-only Slack tools only; it never posts. It also marks earlier
asks resolved once you've replied. Done means handled; Skip means set aside; FYIs get Seen. State is
`~/.config/herdr-app/data/cc-slack/state.json`; Done, Skip, Seen, Undo and Clear in
the Inbox go through cc-status, which owns that file. Urgent or dated new asks become toasts. Hand to agent opens
Claude in plan mode in the shown space to research the answer across Slack, Linear and the code, and draft a reply.

Standup: the Inbox footer holds a draft answer to "What did you accomplish?" for the previous working day (Friday on
Monday), or for today from 18:00. Your commits in every repo under the Start dialog's folders, your PRs (`gh`), the
day's task summaries and the Slack asks you closed (marked Done, or replied to; never skipped ones, kept two weeks even
after Clear) are gathered locally; one Sonnet run (about $0.25) adds Linear and your own Slack messages and
writes it. It runs at the times in settings (before the "new day from" hour it writes the previous working day, after it
today), catches up a missed time within 12 hours if Herdr was closed or asleep, and runs on demand from Write now in the Inbox footer or `herdr-app do cc-status.standup`. Once you edit a day's draft, the
schedule leaves it alone; Write now still replaces it (Undo brings yours back). Asking Claude to change it is one
Sonnet run with no tools, a few cents.

## Task notes

A task's notes live in `<repo>/.agents/tasks/<ISSUE>.md` when the branch belongs to a Linear or Jira issue, else in
`<repo>/.agents/tasks/<space>.md` under a `## <tab>` section; `.agents/tasks/` goes into the repo's
`.git/info/exclude`. The Tasks panel shows your notes and the summary together:

- **Open notes** opens the file in your editor (nvim by default; set the command in **Settings → Task notes**), in a new
  tab of the space, with the tab's section already in it. Quitting the editor closes the tab.
- **Summarize** reads the transcript of the agent running in the tab (Claude Code: the session `~/.claude/sessions`
  names for that terminal; pi: the newest session under `~/.pi/agent/sessions` for its folder) and has Haiku
  (about 1–2¢, 10–30 s) write `.agents/tasks/.summary/<key>.json`. Pressed again, it reads only what happened since
  the last summary and updates it. Codex, OpenCode and other agents aren't read yet, and remote spaces can't be
  summarized.
- **Clear**, shown with a summary, deletes it and any `.error` file from a failed run; your notes stay, and the next
  Summarize reads the whole transcript again.

Nothing in `~/.claude` is changed for this.


## Credits

Ideas and approaches from [Bettr](https://github.com/dissimulate/bettr) (the separate-window preview script) and
from slack-panel in
[sachin-philip/wizardry](https://github.com/sachin-philip/wizardry) (a headless Claude sweep for Slack asks and a
standup draft). The code here is new.

## Licence

MIT, see [LICENSE](LICENSE).
