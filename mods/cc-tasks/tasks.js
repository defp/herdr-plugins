// One list of tasks from everything cc-sync fetched and every agent Herdr runs, each in a stage. No Herdr imports:
// the sidebar passes the live data in, and test/tasks.test.mjs runs this under Node.

// The workflow: start a task with an agent (To do → In progress), review what it did (In review), mark it Ready,
// get its PR merged and out (Shipped). A task its tracker calls done is not listed. To do is shown last, under the work
// that is under way; before it, Offline: tasks whose agents are all on a machine that can't be reached now.
export const STAGES = [["progress", "In progress"], ["review", "In review"], ["ready", "Ready"], ["shipped", "Shipped"], ["offline", "Offline"], ["todo", "To do"]];
// Where a task can be put by hand; In review is where it is without that.
export const MANUAL = ["review", "ready", "shipped"];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "space";
// An agent's terminal title without its leading status glyph.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").trim();
// Whether a GitHub repo ("owner/name") is one of a checkout's: any of its remotes, since a fork's issues and PRs
// live in its upstream.
const inRepo = (wanted, slugs) => Boolean(wanted) && [].concat(slugs ?? []).some((slug) => slug && slug.toLowerCase() === wanted.toLowerCase());

// As cc-sync keys "cc.repos".byCwd: a remote space's folders are another machine's.
export const repoKey = (cwd, machine) => (machine ? `${machine}:${cwd}` : cwd);

// Whether a branch is work on the item. Linear: the issue's own branch name, or its key as a whole word
// (sc-12 is not in sc-123-fix). GitHub and GitLab issues: the number leading the branch (12-fix, gh-12-fix,
// me/12-fix) in that repo. Reviews: the PR's head branch in that repo.
export function onBranch(item, branch, slugs) {
  if (!branch) return false;
  const b = branch.toLowerCase();
  if (item.provider === "review") return inRepo(item.repo, slugs) && branch === item.branch;
  if (item.provider === "github") return inRepo(item.repo, slugs) && new RegExp(`(^|/)(gh-|issue-)?${item.number}(-|$)`).test(b);
  if (item.provider === "gitlab") return inRepo(item.repo, slugs) && new RegExp(`(^|/)(gl-|issue-)?${item.number}(-|$)`).test(b);
  return b === (item.branchName ?? "").toLowerCase() || new RegExp(`(^|[^a-z0-9])${esc(item.identifier.toLowerCase())}($|[^0-9])`).test(b);
}

// What the filter pills go by. An agent that is its own task counts as GitHub's once its branch has a PR; "none" is
// an agent with neither an issue nor a PR.
export const FILTERS = [["gitlab", "GitLab"], ["linear", "Linear"], ["github", "GitHub"], ["feishu", "Feishu"], ["none", "No task"]];
export const sourceOf = (task) => task.item ? (task.item.provider === "review" ? "github" : task.item.provider) : task.pr ? "github" : "none";

// A task's key as the sidebar shows it: ENG-412 as it is, a GitHub issue or PR as repo#12.
export const label = (item) => (item.repo ? `${item.repo.split("/").pop()}#${item.number}` : item.identifier);

const PR_ORDER = ["open", "draft", "merged", "closed"];
// Whether a key as someone types it names the item: short (fiber#931) or with the owner, in any case.
const named = (item, key) => label(item).toLowerCase() === key || item.identifier.toLowerCase() === key;
const finished = (item) => item?.stateType === "completed" || item?.stateType === "canceled";

// The agents' states come first, the most pressing one winning (an agent on an offline machine has none): an agent that needs you makes the task In progress
// and marked `needsYou`, which lists it ahead of the rest there; else a working agent makes it In progress.
// Otherwise Ready or Shipped if you put it there, until an agent works again: what it did then is to review, so the
// task comes back In review. Without agents it stays where you put it. Otherwise In review with an agent (idle, or
// finished), To do without one.
// chosen: { stage, at }; an agent whose state changed after `at` has worked since. A bare stage (how it was first
// stored) has no time and holds.
function stageOf(agents, chosen) {
  const at = (stage, movable = false, needsYou = false) => ({ stage, movable, needsYou });
  // An agent on a machine that is offline says nothing now: what Herdr last heard of it doesn't count.
  const here = agents.filter((a) => !a.offline);
  if (here.some((a) => a.status === "blocked")) return at("progress", false, true);
  if (here.some((a) => a.status === "working")) return at("progress");
  const [stage, since] = typeof chosen === "string" ? [chosen, Infinity] : [chosen?.stage, chosen?.at ?? 0];
  if ((stage === "ready" || stage === "shipped") && agents.every((a) => (a.since ?? 0) <= since)) return at(stage, true);
  if (agents.length && !here.length) return at("offline");
  return here.length ? at("review", true) : at("todo");
}

// Where a task's notes and summary live, in the repo of its first local agent: <repo>/.agents/tasks/<ISSUE>.md for an
// issue or PR, else <space>.md with a "## <tab>" section. null without such an agent. A branch named after an issue
// that is no longer listed (finished, or out of the sprint) keeps that issue's file: `teams` are the known key
// prefixes ("eng", "sc").
function notesOf(task, teams) {
  const lead = task.agents.find((a) => !a.machine && a.repo?.root);
  if (!lead) return null;
  const { item } = task, base = { root: lead.repo.root, agent: lead };
  if (item?.provider === "linear" || item?.provider === "feishu")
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
const rank = (task, agents = task.agents) => [Math.min(4, ...agents.map((a) => (a.offline ? 4 : URGENCY[a.status] ?? 3))), task.item ? task.item.priority || 5 : 6, task.item?.dueDate || "9"];
const byRank = (a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || String(a.rank[2]).localeCompare(String(b.rank[2]));

// data: { gitlab, linear, github, feishu, repos, chosen, ignore, parents } from shared state; live: { agents,
// panes, spaces, links } from Herdr, where `offline` names the machines that can't be reached now. links: { <agent's
// address>: <task key> }, from the terminals' `cc.task` label: that agent belongs to that task whatever its branch,
// or with "none" to no task but its own.
export function buildTasks(data, live) {
  const gh = data.github ?? {};
  // Settings' ignore list names tasks by key, short (fiber#931) or with the owner (nervosnetwork/fiber#931).
  const ignore = (Array.isArray(data.ignore) ? data.ignore : []).map((key) => String(key).trim().toLowerCase());
  const ignored = (item) => Boolean(item) && ignore.some((key) => named(item, key));
  // Anything without a provider and key is not ours: shared state can still hold what an older version saved.
  const items = [...(data.gitlab?.issues ?? []), ...(data.linear?.issues ?? []), ...(data.feishu?.tasks ?? []),
    ...(gh.issues ?? []), ...(gh.reviews ?? [])]
    .filter((item) => item?.provider && item.identifier);
  // An open PR before a merged one, when a branch has had both.
  const prs = [...(gh.prs ?? [])].sort((a, b) => Number(b.state === "open" || b.state === "draft") - Number(a.state === "open" || a.state === "draft"));
  const teams = [...new Set(items.filter((i) => i.provider === "linear").map((i) => esc(i.identifier.split("-")[0].toLowerCase())))];
  const tasks = items.map((item) => ({ key: `${item.provider}:${item.identifier}`, item, title: item.title, agents: [] }));
  const own = new Map();

  for (const a of live.agents) {
    const space = live.spaces.find((s) => s.id === a.space);
    const tab = space?.tabs.find((t) => t.id === a.tab);
    const pane = live.panes.find((p) => p.pane === a.pane);
    if (!space || !tab) continue;
    const repo = pane?.cwd ? data.repos?.[repoKey(pane.cwd, space.machine)] ?? null : null;
    const agent = { address: a.address, status: a.status, since: a.since ?? null, app: a.app ?? a.program?.key, program: a.program?.name,
      space: space.id, spaceName: space.name, tab: tab.id, tabName: tab.name, machine: space.machine ?? null,
      offline: Boolean(space.machine) && (live.offline ?? []).includes(space.machine),
      // What tells it apart in a list: the tab's name, or for a tab nobody named, what the agent calls its work.
      label: tab.named ? tab.name : clean(a.title) || a.program?.name || tab.name,
      cwd: pane?.cwd ?? null, branch: pane?.branch ?? null, repo, link: String(live.links?.[a.address] ?? "").trim().toLowerCase() || null };
    // Linked by hand first, else by its branch. An agent on no issue's branch is a task of its own, one per tab: an
    // agent and its helpers in panes beside it.
    let task = (agent.link && tasks.find((t) => named(t.item, agent.link)))
      || (agent.link === "none" ? null : tasks.find((t) => onBranch(t.item, agent.branch, repo?.slugs)));
    if (!task) {
      task = own.get(tab.id);
      if (!task) own.set(tab.id, task = { key: `tab:${tab.id}`, item: null, title: agent.label, agents: [] });
    }
    task.agents.push(agent);
  }

  const all = [...tasks, ...own.values()].map((task) => {
    const { item, agents } = task;
    // Its PRs: each agent's branch's, and for an issue any other whose branch is named after it, unless that one
    // was closed without merging. A review is its own PR. `pr` is the first, for where one stands for the task.
    for (const a of agents) a.pr = a.branch ? prs.find((p) => p.branch === a.branch && inRepo(p.repo, a.repo?.slugs)) ?? null : null;
    const found = item?.provider === "review" ? [item.pr]
      : [...agents.map((a) => a.pr).filter(Boolean), ...(item ? prs.filter((p) => p.state !== "closed" && onBranch(item, p.branch, p.repo)) : [])];
    task.prs = found.filter((p, n) => found.findIndex((q) => q.url === p.url) === n)
      .sort((a, b) => PR_ORDER.indexOf(a.state) - PR_ORDER.indexOf(b.state) || b.number - a.number);
    task.pr = task.prs[0] ?? null;
    Object.assign(task, stageOf(agents, data.chosen?.[task.key]), { notes: notesOf(task, teams), rank: rank(task), parent: null, children: [] });
    return task;
  // A finished issue goes, and the agents on its branch with it; so does one you ignore.
  }).filter((task) => !finished(task.item) && !ignored(task.item)).sort(byRank);

  // A task's parent is the one its tracker gives it (Linear's parent issue), when that one is listed too; else the
  // one chosen here, data.parents:
  // { <child's key>: <parent's key> }. Two levels at most: a task that is someone's parent is nobody's child. A parent stands where the agents of the whole family put it (its own and its children's), with its own
  // Ready or Shipped; its children stand with it, right after it in the list, each still marked by its own agents.
  const byKey = new Map(all.map((task) => [task.key, task]));
  const chosen = { ...(data.parents ?? {}) }, tracked = new Set();
  for (const task of all) {
    const parent = task.item?.parent && byKey.get(`${task.item.provider}:${task.item.parent}`);
    if (parent) { chosen[task.key] = parent.key; tracked.add(task.key); }
  }
  const pairs = Object.entries(chosen).filter(([child, parent]) => child !== parent && byKey.has(child) && byKey.has(parent));
  const parents = new Set(pairs.map(([, parent]) => parent));
  for (const [childKey, parentKey] of pairs) {
    if (parents.has(childKey)) continue;
    const child = byKey.get(childKey), parent = byKey.get(parentKey);
    child.parent = parent;
    // Whether the tracker says so, or only this sidebar.
    child.parentTracked = tracked.has(childKey);
    parent.children.push(child);
  }
  for (const parent of all) {
    if (!parent.children.length) continue;
    const family = [...parent.agents, ...parent.children.flatMap((child) => child.agents)];
    Object.assign(parent, stageOf(family, data.chosen?.[parent.key]), { rank: rank(parent, family), family });
    // `own` is what a child's mark shows: where its own agents alone would put it (To do, In progress, Offline),
    // except that one whose agents have all stopped is reviewed, readied and shipped with its parent.
    for (const child of parent.children) {
      const own = stageOf(child.agents).stage;
      Object.assign(child, { own: own === "review" && MANUAL.includes(parent.stage) ? parent.stage : own, stage: parent.stage, movable: false });
    }
  }
  return all.filter((task) => !task.parent).sort(byRank).flatMap((task) => [task, ...task.children]);
}
