// One list of tasks from everything cc-sync fetched and every agent Herdr runs, each in a stage. No Herdr imports:
// the sidebar passes the live data in, and test/tasks.test.mjs runs this under Node.

// The workflow: start a task with an agent (To do → In progress), review what it did (In review), mark it Ready,
// get its PR merged (Merged). A task its tracker calls done is not listed. To do is shown last, under the work
// that is under way.
export const STAGES = [["progress", "In progress"], ["review", "In review"], ["ready", "Ready"], ["merged", "Merged"], ["todo", "To do"]];
// Where a task can be put by hand; In review is where it is without that.
export const MANUAL = ["review", "ready", "merged"];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "space";
// An agent's terminal title without its leading status glyph.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").trim();
// Whether a GitHub repo ("owner/name") is one of a checkout's: any of its remotes, since a fork's issues and PRs
// live in its upstream.
const inRepo = (wanted, slugs) => Boolean(wanted) && [].concat(slugs ?? []).some((slug) => slug && slug.toLowerCase() === wanted.toLowerCase());

// As cc-sync keys "cc.repos".byCwd: a remote space's folders are another machine's.
export const repoKey = (cwd, machine) => (machine ? `${machine}:${cwd}` : cwd);

// Whether a branch is work on the item. Linear and Jira: the issue's own branch name, or its key as a whole word
// (sc-12 is not in sc-123-fix). GitHub issues: the number leading the branch (12-fix, gh-12-fix, me/12-fix) in that
// repo. Reviews: the PR's head branch in that repo.
export function onBranch(item, branch, slugs) {
  if (!branch) return false;
  const b = branch.toLowerCase();
  if (item.provider === "review") return inRepo(item.repo, slugs) && branch === item.branch;
  if (item.provider === "github") return inRepo(item.repo, slugs) && new RegExp(`(^|/)(gh-|issue-)?${item.number}(-|$)`).test(b);
  return b === (item.branchName ?? "").toLowerCase() || new RegExp(`(^|[^a-z0-9])${esc(item.identifier.toLowerCase())}($|[^0-9])`).test(b);
}

// What the filter pills go by. An agent that is its own task counts as GitHub's once its branch has a PR; "none" is
// an agent with neither an issue nor a PR.
export const FILTERS = [["linear", "Linear"], ["jira", "Jira"], ["github", "GitHub"], ["none", "No task"]];
export const sourceOf = (task) => task.item ? (task.item.provider === "review" ? "github" : task.item.provider) : task.pr ? "github" : "none";

// A task's key as the sidebar shows it: ENG-412 as it is, a GitHub issue or PR as repo#12.
export const label = (item) => (item.repo ? `${item.repo.split("/").pop()}#${item.number}` : item.identifier);

const PR_ORDER = ["open", "draft", "merged", "closed"];
const finished = (item) => item?.stateType === "completed" || item?.stateType === "canceled";

// A working agent: In progress. Otherwise Ready or Merged if you put it there, and it stays there, agents or not.
// Otherwise In review with an agent (it needs your input, is idle, or has finished), To do without one.
function stageOf(task, chosen) {
  if (task.agents.some((a) => a.status === "working")) return { stage: "progress" };
  if (chosen === "ready" || chosen === "merged") return { stage: chosen, movable: true };
  return task.agents.length ? { stage: "review", movable: true } : { stage: "todo" };
}

// Where a task's notes and summary live, in the repo of its first local agent: <repo>/.agents/tasks/<ISSUE>.md for an
// issue or PR, else <space>.md with a "## <tab>" section. null without such an agent. A branch named after an issue
// that is no longer listed (finished, or out of the sprint) keeps that issue's file: `teams` are the known key
// prefixes ("eng", "sc").
function notesOf(task, teams) {
  const lead = task.agents.find((a) => !a.machine && a.repo?.root);
  if (!lead) return null;
  const { item } = task, base = { root: lead.repo.root, agent: lead };
  if (item?.provider === "linear" || item?.provider === "jira")
    return { ...base, key: item.identifier, file: `${item.identifier}.md`, section: null, heading: `${item.identifier}: ${item.title}` };
  if (item) {
    const key = `${slug(item.repo.split("/").pop())}-${item.number}`;
    return { ...base, key, file: `${key}.md`, section: null, heading: `${item.identifier}: ${item.title}` };
  }
  const m = teams.length ? (lead.branch ?? "").toLowerCase().match(new RegExp(`(?:^|[^a-z0-9])(${teams.join("|")})-(\\d+)`)) : null;
  if (m) { const id = `${m[1].toUpperCase()}-${m[2]}`; return { ...base, key: id, file: `${id}.md`, section: null, heading: id }; }
  return { ...base, key: `${slug(lead.spaceName)}--${slug(lead.tabName)}`, file: `${slug(lead.spaceName)}.md`, section: lead.tabName, heading: lead.spaceName };
}

const URGENCY = { blocked: 0, done: 1, working: 2, idle: 3 };
const rank = (task) => [Math.min(4, ...task.agents.map((a) => URGENCY[a.status] ?? 3)), task.item ? task.item.priority || 5 : 6, task.item?.dueDate || "9"];

// data: { linear, jira, github, repos, chosen, ignore } from shared state; live: { agents, panes, spaces } from Herdr.
export function buildTasks(data, live) {
  const gh = data.github ?? {};
  // Settings' ignore list names tasks by key, short (fiber#931) or with the owner (nervosnetwork/fiber#931).
  const ignore = new Set((Array.isArray(data.ignore) ? data.ignore : []).map((key) => String(key).trim().toLowerCase()));
  const ignored = (item) => Boolean(item) && (ignore.has(label(item).toLowerCase()) || ignore.has(item.identifier.toLowerCase()));
  // Anything without a provider and key is not ours: shared state can still hold what an older version saved.
  const items = [...(data.linear?.issues ?? []), ...(data.jira?.issues ?? []), ...(gh.issues ?? []), ...(gh.reviews ?? [])]
    .filter((item) => item?.provider && item.identifier);
  // An open PR before a merged one, when a branch has had both.
  const prs = [...(gh.prs ?? [])].sort((a, b) => Number(b.state === "open" || b.state === "draft") - Number(a.state === "open" || a.state === "draft"));
  const teams = [...new Set(items.filter((i) => i.provider === "linear" || i.provider === "jira").map((i) => esc(i.identifier.split("-")[0].toLowerCase())))];
  const tasks = items.map((item) => ({ key: `${item.provider}:${item.identifier}`, item, title: item.title, agents: [] }));
  const own = new Map();

  for (const a of live.agents) {
    const space = live.spaces.find((s) => s.id === a.space);
    const tab = space?.tabs.find((t) => t.id === a.tab);
    const pane = live.panes.find((p) => p.pane === a.pane);
    if (!space || !tab) continue;
    const repo = pane?.cwd ? data.repos?.[repoKey(pane.cwd, space.machine)] ?? null : null;
    const agent = { address: a.address, status: a.status, app: a.app ?? a.program?.key, program: a.program?.name,
      space: space.id, spaceName: space.name, tab: tab.id, tabName: tab.name, machine: space.machine ?? null,
      // What tells it apart in a list: the tab's name, or for a tab nobody named, what the agent calls its work.
      label: tab.named ? tab.name : clean(a.title) || a.program?.name || tab.name,
      cwd: pane?.cwd ?? null, branch: pane?.branch ?? null, repo };
    // An agent on no issue's branch is a task of its own, one per tab: an agent and its helpers in panes beside it.
    let task = tasks.find((t) => onBranch(t.item, agent.branch, repo?.slugs));
    if (!task) {
      task = own.get(tab.id);
      if (!task) own.set(tab.id, task = { key: `tab:${tab.id}`, item: null, title: agent.label, agents: [] });
    }
    task.agents.push(agent);
  }

  return [...tasks, ...own.values()].map((task) => {
    const { item, agents } = task;
    // Its PRs: each agent's branch's, and for an issue any other whose branch is named after it, unless that one
    // was closed without merging. A review is its own PR. `pr` is the first, for where one stands for the task.
    for (const a of agents) a.pr = a.branch ? prs.find((p) => p.branch === a.branch && inRepo(p.repo, a.repo?.slugs)) ?? null : null;
    const found = item?.provider === "review" ? [item.pr]
      : [...agents.map((a) => a.pr).filter(Boolean), ...(item ? prs.filter((p) => p.state !== "closed" && onBranch(item, p.branch, p.repo)) : [])];
    task.prs = found.filter((p, n) => found.findIndex((q) => q.url === p.url) === n)
      .sort((a, b) => PR_ORDER.indexOf(a.state) - PR_ORDER.indexOf(b.state) || b.number - a.number);
    task.pr = task.prs[0] ?? null;
    Object.assign(task, stageOf(task, data.chosen?.[task.key]), { notes: notesOf(task, teams), rank: rank(task) });
    return task;
  // A finished issue goes, and the agents on its branch with it; so does one you ignore.
  }).filter((task) => !finished(task.item) && !ignored(task.item)).sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || String(a.rank[2]).localeCompare(String(b.rank[2])));
}
