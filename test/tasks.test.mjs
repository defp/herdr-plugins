// node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTasks, onBranch, sourceOf, label } from "../mods/cc-tasks/tasks.js";

const linear = (identifier, more = {}) => ({ provider: "linear", identifier, title: identifier, stateType: "unstarted", state: "Todo", branchName: "", ...more });
const prOf = (branch, state, repo = "acme/api") => ({ number: 1, title: "pr", url: "", repo, branch, state, ci: "pass", review: null });

// One space with a tab and an agent per entry: [status, branch].
function live(...agents) {
  const tabs = agents.map((_, i) => ({ id: `tab${i}`, name: `tab ${i}`, named: true }));
  return {
    spaces: [{ id: "s", name: "api", machine: null, tabs }],
    panes: agents.map(([, branch], i) => ({ pane: `p${i}`, tab: `tab${i}`, cwd: `/code/${i}`, branch })),
    agents: agents.map(([status], i) => ({ address: `t${i}`, pane: `p${i}`, space: "s", tab: `tab${i}`, status, title: `agent ${i}` })),
  };
}
const repos = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`/code/${i}`, { root: `/code/${i}`, main: "/code/api", slugs: ["me/api", "acme/api"] }]));
const stages = (tasks) => Object.fromEntries(tasks.map((t) => [t.key, t.stage]));

test("an issue key matches a branch as a whole word", () => {
  assert.ok(onBranch(linear("SC-12"), "sc-12-fix-login"));
  assert.ok(onBranch(linear("SC-12"), "ian/SC-12"));
  assert.ok(!onBranch(linear("SC-12"), "sc-123-other"));
  assert.ok(onBranch(linear("SC-12", { branchName: "ian/fix-login" }), "ian/fix-login"));
});

test("GitHub issues and reviews match only in their repo", () => {
  const issue = { provider: "github", identifier: "acme/api#57", number: 57, repo: "acme/api" };
  assert.ok(onBranch(issue, "57-broken-links", "acme/api"));
  assert.ok(onBranch(issue, "ian/gh-57-links", "Acme/API"));
  assert.ok(!onBranch(issue, "57-broken-links", "acme/web"));
  assert.ok(!onBranch(issue, "570-other", "acme/api"));
  const review = { provider: "review", identifier: "acme/api#9", number: 9, repo: "acme/api", branch: "feature" };
  assert.ok(onBranch(review, "feature", "acme/api"));
  assert.ok(!onBranch(review, "feature", null));
});

test("GitLab issues match only in their repo, by number", () => {
  const issue = { provider: "gitlab", identifier: "group/incidents#193", number: 193, repo: "gitlab.example.com/group/incidents" };
  assert.ok(onBranch(issue, "193-fix-pods", "gitlab.example.com/group/incidents"));
  assert.ok(onBranch(issue, "ian/gl-193-fix", "gitlab.example.com/group/incidents"));
  assert.ok(!onBranch(issue, "193-fix-pods", "gitlab.example.com/group/other"));
  assert.ok(!onBranch(issue, "1930-other", "gitlab.example.com/group/incidents"));
});

test("a GitLab issue is a task of its own, keyed by its project path", () => {
  const data = { gitlab: { issues: [{ provider: "gitlab", identifier: "group/incidents#193", number: 193,
    repo: "gitlab.example.com/group/incidents", title: "Pending pods" }] } };
  const task = buildTasks(data, live()).find((t) => t.key === "gitlab:group/incidents#193");
  assert.equal(task.item.title, "Pending pods");
  assert.equal(sourceOf(task), "gitlab");
});

test("a Feishu task is named by its short GUID and linked by hand", () => {
  const item = { provider: "feishu", identifier: "todo-39a00ff6", title: "Rotate the staging keys", url: "u" };
  const data = { feishu: { tasks: [item] }, repos: repos(1) };
  const [task] = buildTasks(data, { ...live(["idle", "main"]), links: { t0: "todo-39a00ff6" } });
  assert.deepEqual([label(task.item), sourceOf(task), task.agents.length, task.stage, task.notes.file],
    ["todo-39a00ff6", "feishu", 1, "review", "todo-39a00ff6.md"]);
  // Its branch carries the key as a word, as Start names it.
  assert.ok(onBranch(item, "todo-39a00ff6-retire-old-key"));
  assert.ok(!onBranch(item, "todo-39a00ff60-other"));
  // An unlinked one is still listed, with no agents; ignore hides it by the same short key.
  assert.deepEqual(buildTasks(data, live()).filter((t) => t.key.startsWith("feishu:")).map((t) => [t.key, t.agents.length]),
    [["feishu:todo-39a00ff6", 0]]);
  assert.deepEqual(buildTasks({ ...data, ignore: ["TODO-39A00FF6"] }, live()).filter((t) => t.key.startsWith("feishu:")), []);
});

test("a task without agents is To do, whatever its tracker or PR says; one its tracker finished is not listed", () => {
  const data = { linear: { issues: [linear("A-1"), linear("A-2", { stateType: "started", state: "In Progress" }), linear("A-4"),
    linear("A-7", { stateType: "completed", state: "Done" }), linear("A-8", { stateType: "canceled", state: "Won't do" })] },
    github: { prs: [prOf("a-4-x", "merged")], issues: [{ provider: "github", identifier: "acme/api#7", number: 7, repo: "acme/api", title: "i" }],
      reviews: [{ provider: "review", identifier: "acme/api#8", number: 8, repo: "acme/api", title: "r", branch: "b", pr: prOf("b", "open") }] } };
  const tasks = buildTasks(data, live());
  assert.deepEqual(stages(tasks), { "linear:A-1": "todo", "linear:A-2": "todo", "linear:A-4": "todo", "github:acme/api#7": "todo", "review:acme/api#8": "todo" });
  assert.equal(tasks.find((t) => t.key === "linear:A-4").pr.state, "merged");
  assert.ok(tasks.every((t) => !t.movable));
});

test("agents join their issue; the rest are tasks of their own", () => {
  const tasks = buildTasks({ linear: { issues: [linear("A-1")] }, repos: repos(3) }, live(["working", "a-1-x"], ["idle", "a-1-x"], ["idle", "main"]));
  assert.equal(tasks.length, 2);
  const issue = tasks.find((t) => t.key === "linear:A-1"), own = tasks.find((t) => t.key === "tab:tab2");
  assert.equal(issue.agents.length, 2);
  assert.equal(issue.stage, "progress");
  assert.ok(!issue.movable);
  assert.equal(own.title, "tab 2");
  assert.deepEqual([own.stage, own.movable], ["review", true]);
  assert.equal(own.notes.file, "api.md");
  assert.equal(issue.notes.key, "A-1");
});

test("the most pressing agent decides: one that needs you, then one working, then In review", () => {
  const of = (...agents) => { const [t] = buildTasks({ linear: { issues: [linear("A-1")] }, repos: repos(agents.length) }, live(...agents.map((status) => [status, "a-1-x"]))); return [t.stage, Boolean(t.needsYou)]; };
  assert.deepEqual(["blocked", "working", "idle", "done"].map((status) => of(status)), [["progress", true], ["progress", false], ["review", false], ["review", false]]);
  assert.deepEqual(of("working", "blocked", "idle"), ["progress", true]);
  assert.deepEqual(of("idle", "working"), ["progress", false]);
});

test("tasks that need you come first In progress", () => {
  const data = { linear: { issues: [linear("A-1", { priority: 1 }), linear("A-2", { priority: 4 })] }, repos: repos(3) };
  const tasks = buildTasks(data, live(["working", "a-1-x"], ["blocked", "a-2-x"], ["working", "main"]));
  assert.deepEqual(tasks.filter((t) => t.stage === "progress").map((t) => t.key), ["linear:A-2", "linear:A-1", "tab:tab2"]);
});

test("Ready and Shipped are set by hand, and end when an agent works again", () => {
  const data = (chosen) => ({ linear: { issues: [linear("A-1")] }, repos: repos(1), github: { prs: [prOf("a-1-x", "merged")] }, chosen: { "linear:A-1": chosen } });
  // The agent's state last changed at `since`.
  const of = (chosen, status, since) => {
    const l = status ? live([status, "a-1-x"]) : live();
    if (status) l.agents[0].since = since;
    const [task] = buildTasks(data(chosen), l);
    return [task.stage, Boolean(task.movable)];
  };
  assert.deepEqual(of(undefined, "idle", 100), ["review", true]); // a merged PR moves nothing by itself
  assert.deepEqual(of({ stage: "ready", at: 200 }, "idle", 100), ["ready", true]);
  assert.deepEqual(of({ stage: "ready", at: 200 }, "working", 300), ["progress", false]);
  assert.deepEqual(of({ stage: "ready", at: 200 }, "idle", 400), ["review", true]); // it worked and stopped: review it again
  assert.deepEqual(of({ stage: "shipped", at: 200 }, "blocked", 400), ["progress", false]); // needs you: In progress
  assert.deepEqual(of({ stage: "shipped", at: 200 }, "done", 400), ["review", true]);
  assert.deepEqual(of({ stage: "shipped", at: 200 }, "done", 150), ["shipped", true]);
  assert.deepEqual(of({ stage: "shipped", at: 200 }), ["shipped", true]); // its agents are gone: it stays
  assert.deepEqual(of("ready", "idle", 400), ["ready", true]); // stored before stages had a time
  assert.deepEqual(of({ stage: "review", at: 200 }), ["todo", false]);
});

test("a finished issue hides the agents on its branch too", () => {
  const tasks = buildTasks({ linear: { issues: [linear("SC-9", { stateType: "completed" })] }, repos: repos(2) }, live(["idle", "sc-9-x"], ["idle", "main"]));
  assert.deepEqual(tasks.map((t) => t.key), ["tab:tab1"]);
});

test("a review with an agent keeps its PR and gets notes of its own", () => {
  const review = { provider: "review", identifier: "acme/api#8", number: 8, repo: "acme/api", title: "r", branch: "b", pr: prOf("b", "open") };
  const [task] = buildTasks({ github: { reviews: [review] }, repos: repos(1) }, live(["idle", "b"]));
  assert.deepEqual([task.agents.length, task.stage, task.pr.number, task.notes.key], [1, "review", 1, "api-8"]);
});

test("an agent is called by its tab's name, or by its own title in a tab nobody named", () => {
  const l = live(["idle", "main"], ["idle", "main"]);
  l.spaces[0].tabs[1] = { id: "tab1", name: "2", named: false };
  l.agents[1].title = "✳ Fix the login redirect";
  const tasks = buildTasks({ repos: repos(2) }, l);
  assert.deepEqual(tasks.map((t) => [t.title, t.agents[0].label]), [["tab 0", "tab 0"], ["Fix the login redirect", "Fix the login redirect"]]);
});

test("a branch named after an issue that is no longer listed keeps that issue's notes file", () => {
  const [gone, other] = buildTasks({ linear: { issues: [linear("A-9")] }, repos: repos(2) }, live(["idle", "ian/a-7-old-work"], ["idle", "ba-7-unrelated"]))
    .filter((t) => !t.item);
  assert.deepEqual([gone.notes.key, gone.notes.file, gone.notes.section], ["A-7", "A-7.md", null]);
  assert.equal(other.notes.file, "api.md");
});

test("a PR is found in any of the checkout's remotes, by branch", () => {
  const [task] = buildTasks({ repos: repos(1), github: { prs: [prOf("fix", "open", "other/api"), { ...prOf("fix", "merged"), number: 2 }] } }, live(["idle", "fix"]));
  assert.equal(task.pr.number, 2);
});

test("filters: an issue by its tracker, a review and an agent with a PR by GitHub, an agent with neither as no task", () => {
  const review = { provider: "review", identifier: "acme/api#8", number: 8, repo: "acme/api", title: "r", branch: "b", pr: prOf("b", "open") };
  const tasks = buildTasks({ linear: { issues: [linear("A-1")] },
    github: { reviews: [review], prs: [prOf("fix", "open")] }, repos: repos(2) }, live(["idle", "fix"], ["idle", "main"]));
  assert.deepEqual(Object.fromEntries(tasks.map((t) => [t.key, sourceOf(t)])),
    { "linear:A-1": "linear", "review:acme/api#8": "github", "tab:tab0": "github", "tab:tab1": "none" });
});

test("an ignored key hides its task, by short or full key, whatever the case", () => {
  const issue = (number) => ({ provider: "github", identifier: `nervosnetwork/fiber#${number}`, number, repo: "nervosnetwork/fiber", title: "i" });
  const data = { linear: { issues: [linear("A-1"), linear("A-2")] }, github: { issues: [issue(931), issue(932), issue(933)] }, ignore: ["fiber#931", "NervosNetwork/Fiber#932", "a-1"] };
  assert.deepEqual(buildTasks(data, live()).map((t) => t.key), ["linear:A-2", "github:nervosnetwork/fiber#933"]);
});

test("a task has every PR of its agents' branches, and others named after it unless closed", () => {
  const pr = (number, branch, state) => ({ ...prOf(branch, state), number, url: `u${number}` });
  const data = { linear: { issues: [linear("SC-9")] }, repos: repos(2),
    github: { prs: [pr(1, "sc-9-remaining", "open"), pr(2, "SC-9-SC-10-integration", "draft"), pr(3, "sc-9-old", "closed"), pr(4, "sc-9-earlier", "merged"), pr(5, "other", "open")] } };
  const [task] = buildTasks(data, live(["idle", "SC-9-SC-10-integration"], ["idle", "sc-9-remaining"]));
  assert.deepEqual(task.prs.map((p) => p.number), [1, 2, 4]);
  assert.deepEqual(task.agents.map((a) => a.pr.number), [2, 1]);
  assert.equal(task.pr.number, 1);
  // An agent's own branch counts even when its PR was closed.
  const [closed] = buildTasks(data, live(["idle", "sc-9-old"]));
  assert.deepEqual(closed.prs.map((p) => p.number), [1, 2, 4, 3]);
});

test("an agent linked by hand belongs to that task whatever its branch, and with none to no task", () => {
  const data = { linear: { issues: [linear("A-1"), linear("A-2")] }, repos: repos(3) };
  const tasks = (links) => Object.fromEntries(buildTasks(data, { ...live(["idle", "a-1-x"], ["idle", "main"], ["idle", "a-2-x"]), links }).map((t) => [t.key, t.agents.map((a) => a.address)]));
  assert.deepEqual(tasks({}), { "linear:A-1": ["t0"], "linear:A-2": ["t2"], "tab:tab1": ["t1"] });
  assert.deepEqual(tasks({ t1: "A-1", t2: "a-1" }), { "linear:A-1": ["t0", "t1", "t2"], "linear:A-2": [] });
  assert.deepEqual(tasks({ t0: "none" }), { "linear:A-1": [], "linear:A-2": ["t2"], "tab:tab0": ["t0"], "tab:tab1": ["t1"] });
  // A key that names no task leaves the agent where its branch puts it.
  assert.deepEqual(tasks({ t0: "A-99" }), { "linear:A-1": ["t0"], "linear:A-2": ["t2"], "tab:tab1": ["t1"] });
});

test("a parent stands where the agents of its family put it, and its children stand with it", () => {
  const data = (parents, chosen) => ({ linear: { issues: [linear("A-1"), linear("A-2"), linear("A-3"), linear("A-4")] }, repos: repos(3), parents, chosen });
  const of = (parents, agents, chosen) => buildTasks(data(parents, chosen), live(...agents)).map((t) => [t.key.slice(7), t.stage, t.parent?.key.slice(7) ?? null]);
  const family = { "linear:A-2": "linear:A-1", "linear:A-3": "linear:A-1" };
  // Nobody on any of them: all to do, children right after their parent.
  assert.deepEqual(of(family, []), [["A-1", "todo", null], ["A-2", "todo", "A-1"], ["A-3", "todo", "A-1"], ["A-4", "todo", null]]);
  // A child's agent works: the parent is in progress and its other child with it.
  assert.deepEqual(of(family, [["working", "a-3-x"]]), [["A-1", "progress", null], ["A-2", "progress", "A-1"], ["A-3", "progress", "A-1"], ["A-4", "todo", null]]);
  // The parent's Ready holds for the family; a child's own doesn't count.
  assert.deepEqual(of(family, [["idle", "a-2-x"]], { "linear:A-1": { stage: "ready", at: 200 }, "linear:A-2": { stage: "shipped", at: 200 } }).slice(0, 2),
    [["A-1", "ready", null], ["A-2", "ready", "A-1"]]);
  const tasks = buildTasks(data(family), live(["blocked", "a-2-x"], ["idle", "a-1-x"]));
  assert.deepEqual([tasks[0].key, tasks[0].needsYou, tasks[0].movable, tasks[1].movable], ["linear:A-1", true, false, false]);
  // A child keeps its own standing for its mark: by its own agents, whatever its parent's stage.
  const shipped = buildTasks(data(family, { "linear:A-1": { stage: "shipped", at: 200 } }), live(["idle", "a-2-x"]));
  // One whose agents have stopped goes by its parent's In review, Ready or Shipped; one without agents is still to do.
  assert.deepEqual(shipped.slice(0, 3).map((t) => [t.stage, t.own]), [["shipped", undefined], ["shipped", "shipped"], ["shipped", "todo"]]);
  const busy = buildTasks(data(family), live(["idle", "a-2-x"], ["working", "a-3-x"]));
  assert.deepEqual(busy.slice(0, 3).map((t) => [t.stage, t.own]), [["progress", undefined], ["progress", "review"], ["progress", "progress"]]);
});

test("two levels at most: a parent is nobody's child, and a parent that is gone frees its children", () => {
  const data = (parents) => ({ linear: { issues: [linear("A-1"), linear("A-2"), linear("A-3")] }, parents });
  const of = (parents) => Object.fromEntries(buildTasks(data(parents), live()).map((t) => [t.key.slice(7), t.parent?.key.slice(7) ?? null]));
  assert.deepEqual(of({ "linear:A-2": "linear:A-1", "linear:A-1": "linear:A-3" }), { "A-1": null, "A-2": "A-1", "A-3": null });
  assert.deepEqual(of({ "linear:A-2": "linear:A-2", "linear:A-3": "linear:A-9" }), { "A-1": null, "A-2": null, "A-3": null });
});

test("a task whose agents are all on an offline machine is Offline; one with an agent here is not", () => {
  const remote = (...agents) => { const l = live(...agents); l.spaces.push({ id: "r", name: "box", machine: "d7l", tabs: [{ id: "rt", name: "far", named: true }] });
    l.panes.push({ pane: "rp", tab: "rt", cwd: "/srv/api", branch: "a-1-x" }); l.agents.push({ address: "d7l/t1", pane: "rp", space: "r", tab: "rt", status: "working", title: "far" }); return l; };
  const data = { linear: { issues: [linear("A-1")] }, repos: { ...repos(1), "d7l:/srv/api": { root: "/srv/api", main: "/srv/api", slugs: ["acme/api"] } } };
  const of = (l, offline) => { const [task] = buildTasks(data, { ...l, offline }); return [task.stage, task.agents.map((a) => a.offline)]; };
  assert.deepEqual(of(remote(), ["d7l"]), ["offline", [true]]);
  assert.deepEqual(of(remote(), []), ["progress", [false]]); // back online: its own state again
  assert.deepEqual(of(remote(["idle", "a-1-x"]), ["d7l"]), ["review", [false, true]]);
  assert.deepEqual(buildTasks({ ...data, chosen: { "linear:A-1": { stage: "shipped", at: 200 } } }, { ...remote(), offline: ["d7l"] })[0].stage, "shipped");
});

test("a parent the tracker gives comes before one chosen here, when that parent is listed", () => {
  const issues = [linear("A-1"), linear("A-2", { parent: "A-1" }), linear("A-3", { parent: "A-9" }), linear("A-4")];
  const of = (parents) => Object.fromEntries(buildTasks({ linear: { issues }, parents }, live()).map((t) => [t.key.slice(7), [t.parent?.key.slice(7) ?? null, Boolean(t.parentTracked)]]));
  assert.deepEqual(of({}), { "A-1": [null, false], "A-2": ["A-1", true], "A-3": [null, false], "A-4": [null, false] });
  // Chosen here: A-2 under A-4 loses to the tracker's A-1; A-3, whose tracker parent isn't listed, takes it.
  assert.deepEqual(of({ "linear:A-2": "linear:A-4", "linear:A-3": "linear:A-4" }), { "A-1": [null, false], "A-2": ["A-1", true], "A-4": [null, false], "A-3": ["A-4", false] });
});
