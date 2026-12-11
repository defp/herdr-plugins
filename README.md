# Command Center for Herdr

[Herdr](https://herdr.dev)'s own layout with one thing added: a **Tasks** sidebar on the right. It lists the GitLab
issues assigned to you, your Linear issues and Feishu tasks, the GitHub issues assigned to you, the pull requests that ask
for your review and every agent that
works on none of those, as one list in stages: **In progress**, **In review**, **Ready**, **Shipped** and
**To do**, plus **Offline** while a machine with agents can't be reached. The task of the pane you are in is marked and scrolled to. Click a task for its details: its agents,
its branch's pull request, your notes and a summary of the agent's work.

![Command Center: the task list](preview.png)

![A task's details](docs/details.png)

Needs macOS (`open` for links), the Herdr app, Node, `gh` signed in, `glab` signed in to your GitLab host, `lark-cli`
signed in to Feishu, and pi for summaries (settings can name another agent). GitLab is read with `glab`'s login for the
host in settings; Linear is read with a personal API key and Feishu tasks with `lark-cli`'s login.

Both screenshots are made by `node scripts/preview.mjs` from made-up data (`scripts/preview/demo.json`) in a
separate Herdr window with its own home folder and herdr-core, so it never touches your spaces or logins.

## Install

```sh
node install.mjs            # copy layouts/, mods/cc-* and themes/*.json into ~/.config/herdr-app, then check each mod
node install.mjs --switch   # and switch the window to it (⌘⇧L cycles back)
node install.mjs --uninstall
```

Edit here, then run `node install.mjs` again: Herdr reloads the mods in place. The installer only replaces folders
it installed itself (marked `.cc-managed`), removes the mods earlier versions shipped, and binds ⌘⌥T (show or hide
Tasks) and ⌘⇧T (the new-tab menu) in `keys.json`, leaving a key you already use. The layout starts with the choices
you made for Herdr's own layout in Settings > Look.

Herdr starts Cursor as `agent`, a name the `grok-build` cask also installs for Grok. Where `agent` is Grok, the
installer points Cursor at `cursor-agent` in `~/.config/herdr-app/programs.json`, so Cursor is offered only when it
is installed, in Start and in Herdr's own new-tab menu (where it then shows as not installed). An entry you wrote
for Cursor yourself is left alone, and `--uninstall` removes the installer's.

The new-tab menu (⌘⇧T, or `herdr-app do mod.open --name cc-new-menu`) lists the apps in
`mods/cc-new-menu/apps.js` — FZF Agent (`a`), Git Changes, i.e. tuicr (`r`), Neovim (`e`), Lazygit (`g`) and Yazi
(`y`) — then the agents installed here (`1`–`9`), then New space (`n`), New worktree (`w`) and Open worktree (`o`).
Enter opens a plain terminal. Change a letter in `apps.js` and run `node install.mjs` again; a letter needs to be
left alone by the other apps and the menu's own keys.

The installer gives an app an entry in `~/.config/herdr-app/programs.json` only where its executable is installed
(`command -v` in your login shell), so Herdr's own new-tab menu lists it too. It remembers what it wrote in
`command-center-programs.json`: a later install updates those entries and `--uninstall` takes them back, while an
entry you wrote yourself is left alone. Our menu starts an app without `exec`: Herdr's wrapper refuses it under fish,
so quitting the app leaves a shell in its tab. The icons of the apps Herdr doesn't know are Lucide glyphs in
`mods/cc-new-menu/icons/`.

The layout uses `catppuccin-latte` in light mode and Herdr's `graphite` in dark mode. Themes are terminal palettes
(`themes/<name>.json`), installed into `themes/` next to your own. One you edited is kept as
`<name>.json.before-command-center` when the installer replaces it, and `--uninstall` only deletes theme files
still byte-for-byte the ones it copied.

## Tasks

| Task | From | An agent belongs to it when |
|---|---|---|
| GitLab issue | open issues assigned to you (`glab` for settings' `gitlab.host`) | its checkout has the issue's project as a remote and its branch starts with the number (`193-…`, `gl-193-…`) |
| Linear issue | your open issues (Linear API) | its branch is the issue's branch name, or holds the key as a word (`eng-412-…`) |
| Feishu task | your incomplete tasks (`lark-cli`) | its branch holds the key as a word (`todo-39a00ff6-…`) |
| GitHub issue | open issues assigned to you (`gh`) | its checkout has the issue's repo as a remote and its branch starts with the number (`57-…`, `gh-57-…`) |
| Review | open PRs that ask for your review (`gh`) | its checkout has the PR's repo as a remote and its branch is the PR's |
| Agent | every other agent | one task per tab |

An agent can also be linked to a task by hand, whatever its branch. In a task's details, **Link to task…** in the
Agents heading (or a right click on an agent when there are several) opens a search box over your tasks: type a key
or some of the title, pick one with ↑ ↓ and Enter or a click. "By its branch" undoes the link and "No task" keeps
the agent on its own. In the list, a right click on an agent that has no task offers the same. The link is the
terminal's `cc.task` label, so it lasts as long as the agent does and an agent can set it itself:

```sh
hc label $HC_TERMINAL_ID cc.task=SC-1234   # or fiber#931, group/project#193, todo-39a00ff6, or none; cc.task= removes it
```

An agent with no task can get a new ticket instead: **Create ticket…** in its details' Agents heading, or
**Create a ticket…** in its right-click menu. The dialog drafts a title and description from the agent's transcript
(one pi run, 10–30 s, Claude Code and pi only), which you can change or have drafted again. Pick GitLab and type its
project (`group/project`; settings' `create.gitlab.project` is the default), or Linear with a team, and press Create:
the ticket is made assigned to you, and the agent is linked to it. Nothing
is sent before you press Create.

A task's pull requests are the newest one from each of its agents' branches, in any GitHub repo the checkout has as
a remote (so a fork's PR in its upstream is found), whoever opened it; and for an issue, any of your 50 most recent
PRs from a branch named after it, unless it was closed without merging. Each shows its number, Draft / Open /
Merged, checks, and review state.

The sidebar shows one view at a time, picked in its header:

- **Tasks**, the list. Each task is two lines: its title, then who is on it, up to two of its labels, what needs you
  ("needs you", "finished"), its PR, priority and due date, and its key. The task of the pane you are in is highlighted, and
  the list scrolls to it when you move to another pane. Click a task's key (`SC-1234`, `docs#57`) to open the issue
  or PR in the browser; click anywhere else on the task to open its details. The search box filters by key or text.
  A right click on a task opens a menu: the stages to move it to (for one In review, Ready or Shipped), Set
  parent, and for an issue or PR, Start and Open in the browser; for an agent on no task, Link to a task and Create
  a ticket.
- **Details**, one task: its labels, where it stands and its PR (click it to open it), then sections you can fold: Agents
  (click one to go to its terminal; **Start work** is here), Notes, Summary, Description and Properties. It shows
  the task you clicked, and when you move to another pane, that pane's task. Opening a task's details brings its
  first agent's pane forward, unless you are already in a pane of one of its agents; when a task has several
  agents, the one of the pane you are in is marked.

The pills under the header filter the list: **GitLab**, **Linear**, **Feishu**, **GitHub** (issues, reviews, and
agents whose branch has a PR) and **No task** (agents with neither an issue nor a PR), each with its count. With
none on, everything shows; a source that is turned off has no pill.

The workflow the stages follow: start a task with an agent, review what it did, mark it ready, get it shipped.

| Stage | A task is there when |
|---|---|
| In progress | one of its agents needs you (those come first, marked "needs you") or is working |
| In review | it has agents, and they are idle or have finished |
| Ready | you put it there |
| Shipped | you put it there |
| Offline | all its agents are on a machine that can't be reached now (shown only then, before To do) |
| To do | it has no agent |

Open the details of a task that isn't In progress or To do and pick **In review**, **Ready** or **Shipped** under
"Move to". Ready
and Shipped hold until one of the task's agents works again: the task is then In progress, and when the agent
stops it is back In review, since there is something new to review. A task stays where you put it after its agents'
tabs are closed. A PR's state moves nothing by itself; it is shown on the task for you to act on.

A task's parent is the one its tracker gives it, when that one is in the list too: Linear's parent issue.
Otherwise it is the one you set: **Set parent…** in its
details or in its right-click menu opens the same search box over your tasks. For two Linear issues the
choice is set there as well, so the tracker stays the record; a choice the tracker can't hold is kept in the sidebar only. "No parent" clears
the tracker's too. There are two levels at most, so a task with children can't have a parent and a child can't be
one. Children are listed under their parent, indented, and stand in the stage it is in; each child's dot still shows
its own state, from its own agents: working, needs you, to do. A child whose agents have stopped shows its parent's
In review, Ready or Shipped. The parent's stage comes
from the agents of the whole family, its own and its children's, and Ready or Shipped is set on the parent. A line
runs from a parent's dot down to each child. The count at the end of a parent's row says how many children it has, with a chevron that
shows whether they are folded. Click the count or the parent's dot to fold and unfold them; the dot turns into a
chevron under the pointer. A parent's details list them under Subtasks, and a
child's details name its parent.

A task its tracker calls done (or cancelled) is not listed, nor are the agents on its branch; the same goes for a
task whose key is in settings' `ignore`. An agent that is a
task of its own goes when its tab is closed. To do is shown last, under the work that is under way.

The **Tasks** button at the end of the tab row (or ⌘⌥T) shows and hides the sidebar. The header's ↻ checks GitLab,
Linear, Feishu and GitHub now, and the gear opens the settings file. The palette has "Tasks:
show or hide", "Tasks: refresh" and "Tasks: settings".

## Start

**Start work** in a task's details (or **Start another** when it has agents) asks for:

- the repo (the repos open in Herdr, then every repo under `repoRoots`; a GitHub or GitLab task suggests its own),
  and a new worktree or a new tab in the repo;
- the agent: any agent Herdr knows is installed, or a shell;
- the model: typed, or one of the models listed for that agent in settings' `models` (none by default, so it is
  empty). It is passed as `--model`; empty means the agent's default.
  The last one is remembered per agent. OpenCode takes a model only in its minimal interface, so with a model it
  starts as `opencode mini --model …`;
- for Claude Code, plan mode, auto mode or ask first;
- anything to add to the first message;
- for Linear, whether to move the issue to In Progress.

The dialog closes at once. In the background, `cc-sync` makes the worktree where Herdr's own New worktree puts them
(`<worktrees.directory>/<repo>/<branch>`, default `~/.herdr/worktrees`; a branch that already has a checkout opens
that one), reads the whole issue (description and comments), and opens a space without taking the keyboard. A toast
says when it is ready; click it to go there. A review gets a worktree on the PR's branch (fetched from
`refs/pull/<number>/head`, fast-forward only, so a local branch of that name with commits of its own is opened as
it is) and a first message asking for a review. A shell gets the prompt on the clipboard.

Herdr's own start (the + menu, New worktree) picks an agent but has no model, first message or setup step, which
is why this dialog exists.

### Worktree setup

A new worktree is set up with `worktree.setup` from the settings, run with `sh` in the worktree, with the repo's
main checkout in `$ROOT_WORKTREE_PATH`. The default is:

```sh
git-wta --setup "$ROOT_WORKTREE_PATH" .
```

Start runs it in the new terminal ahead of the agent, so you see its output; if it fails, the agent isn't started
and the shell stays with the error. Worktrees made with Herdr's own New worktree get it too, in a shell split below
that closes when the setup succeeds. `"setup": ""` turns it off.

## Notes and summary

They are in a task's details, in the Notes and Summary sections. A task has them when it has an agent on this
computer in a git repo. They live in the repo, in `.agents/tasks/` (added to
`.git/info/exclude`): `<ISSUE>.md` for a Linear issue or Feishu task (also once the issue is finished and no longer
listed, as long as the branch carries its key), `<repo>-<number>.md` for a GitHub or GitLab issue or review, else
`<space>.md` with a `## <tab>` section.

- **Open notes** opens the file in your editor, in a new tab; quitting the editor leaves a shell in the tab.
- **Summarize** reads the transcript of the task's first agent (Claude Code: the session `~/.claude/sessions` names
  for that terminal; pi: the newest session under `~/.pi/agent/sessions` for its folder) and has the agent settings'
  `ai.summary` names (pi by default, 10–30 s) write `.agents/tasks/.summary/<key>.json`: goal, plan, decisions and
  assumptions, what's not done.
  Pressed again, it reads only what happened since. Other agents aren't read yet.
- **Clear** deletes the summary; your notes stay.

Nothing in `~/.claude` is changed for this.

## Settings

`~/.config/herdr-app/command-center.json`, edited by hand (the gear opens it in your notes editor) and applied as
soon as you save it. The installer writes it, readable only by you, when it's missing. Tokens stay in this file: mods other
than `cc-sync` see only whether a source is ready.

| Key | Default | |
|---|---|---|
| `repoRoots` | `null` | folders Start lists repos from, three levels deep; `null`: the parent folders of the repos open in Herdr |
| `ignore` | `[]` | tasks to leave out of the sidebar, by key as it shows them: `["SC-1234", "fiber#931"]` |
| `models` | `{}` | the models Start offers for an agent, by its name in the dialog (`"pi"`, `"Claude Code"`) or its key; add agents as you need: `"pi": ["openai-codex/gpt-6.1-sol"]` |
| `create` | `{ "linear": { "team": "" }, "gitlab": { "project": "" } }` | where Create ticket starts from; empty: what you used last |
| `ai` | see below | which agent writes summaries, ticket drafts and first messages, with which model and effort |
| `notes.editor` | `"nvim"` | the command and arguments; the file goes last |
| `worktree.setup` | `git-wta --setup "$ROOT_WORKTREE_PATH" .` | see Worktree setup |
| `github` | `{ "enabled": false, "everyMin": 3, "reviews": "direct" }` | `"reviews": "all"` adds your teams' review requests; off by default |
| `gitlab` | `{ "enabled": true, "everyMin": 15, "host": "" }` | issues assigned to you, through `glab auth login --hostname <host>`; empty host: nothing is fetched |
| `linear` | `{ "enabled": false, "everyMin": 15, "apiKey": "" }` | a personal API key (linear.app → Settings → Security & access); off by default |
| `feishu` | `{ "enabled": false, "everyMin": 15 }` | incomplete tasks assigned to you, through `lark-cli auth login`; off by default |

`ai` has one entry per thing written for you, each `{ "agent", "model", "effort" }`:

```json
"ai": {
  "summary": { "agent": "pi", "model": "", "effort": "" },
  "ticket": { "agent": "pi", "model": "", "effort": "" },
  "prompt": { "agent": "", "model": "", "effort": "" }
}
```

`summary` is a task's summary, `ticket` the title and description Create ticket drafts, and `prompt` the first
message of an agent you Start. `prompt` has no agent at first, and then the issue is sent as it is; name one and
that agent writes the message from the issue instead (10–30 s more before the space opens). `agent` is `pi`,
`claude` or `opencode`, run once without tools; `model` and `effort` are as that agent names them (`--model` and
`--effort` for Claude Code, `--model` and `--thinking` for pi, `provider/model#variant` for OpenCode), empty for
its default.

A source that is on but has no token or host says
so at the top of the sidebar; `"enabled": false` hides it. A read that fails is tried again each minute, and is
mentioned there only once the list is two intervals old.

## What's in it

| Part | Where | What it does |
|---|---|---|
| `layouts/command-center.json` | | Herdr's `main` (0.1.21) with a `tasks` column in the sheet and `cc-sync` in the strip under it |
| `cc-tasks` | right sidebar | The task list, its stages, and a task's notes and summary. Reads shared state; fetches nothing |
| `cc-sync` | the 8 px strip under the terminals | Draws nothing. The only fetcher (GitLab `glab api`, the Linear API, Feishu `lark-cli`, one `gh api graphql` request), runs Start's jobs, sets up new worktrees |
| `cc-start` | dialog | Start: repo, agent, model, first message |

`node --test test/` runs the tests of how tasks are built and staged (`mods/cc-tasks/tasks.js`).

Neither GitLab, Linear, Feishu nor GitHub reads go through Claude or cost anything. Three things write to a tracker,
each only when you ask: moving an issue to In Progress (one Linear `issueUpdate`) when you tick it in Start, Create
ticket (GitLab `POST /projects/:id/issues`, or Linear `issueCreate`), and Set parent between two Linear issues
(one `issueUpdate`).

## Credits

Ideas and approaches from [Bettr](https://github.com/dissimulate/bettr) (the separate-window preview script). The
code here is new.

## Licence

MIT, see [LICENSE](LICENSE).
