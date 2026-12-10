// node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTasks, onBranch, sourceOf } from "../mods/cc-tasks/tasks.js";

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

test("an agent that is blocked, idle or finished puts its task In review; a working one In progress", () => {
  const stage = (...agents) => buildTasks({ linear: { issues: [linear("A-1")] }, repos: repos(agents.length) }, live(...agents.map((status) => [status, "a-1-x"])))[0].stage;
  assert.deepEqual(["blocked", "idle", "done", "working"].map((status) => stage(status)), ["review", "review", "review", "progress"]);
  assert.equal(stage("blocked", "working"), "progress");
});

test("Ready and Merged are set by hand and stay: through more work, and after the agents are gone", () => {
  const data = (chosen) => ({ linear: { issues: [linear("A-1")] }, repos: repos(1), github: { prs: [prOf("a-1-x", "merged")] }, chosen: { "linear:A-1": chosen } });
  const of = (chosen, ...agents) => { const [task] = buildTasks(data(chosen), live(...agents)); return [task.stage, Boolean(task.movable)]; };
  assert.deepEqual(of(undefined, ["idle", "a-1-x"]), ["review", true]); // a merged PR moves nothing by itself
  assert.deepEqual(of("ready", ["idle", "a-1-x"]), ["ready", true]);
  assert.deepEqual(of("ready", ["working", "a-1-x"]), ["progress", false]);
  assert.deepEqual(of("merged", ["blocked", "a-1-x"]), ["merged", true]);
  assert.deepEqual(of("merged"), ["merged", true]);
  assert.deepEqual(of("review"), ["todo", false]);
});

test("a finished issue hides the agents on its branch too", () => {
  const tasks = buildTasks({ jira: { issues: [{ ...linear("SC-9", { stateType: "completed" }), provider: "jira" }] }, repos: repos(2) }, live(["idle", "sc-9-x"], ["idle", "main"]));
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
  const tasks = buildTasks({ linear: { issues: [linear("A-1")] }, jira: { issues: [{ ...linear("SC-2"), provider: "jira" }] },
    github: { reviews: [review], prs: [prOf("fix", "open")] }, repos: repos(2) }, live(["idle", "fix"], ["idle", "main"]));
  assert.deepEqual(Object.fromEntries(tasks.map((t) => [t.key, sourceOf(t)])),
    { "linear:A-1": "linear", "jira:SC-2": "jira", "review:acme/api#8": "github", "tab:tab0": "github", "tab:tab1": "none" });
});

test("an ignored key hides its task, by short or full key, whatever the case", () => {
  const issue = (number) => ({ provider: "github", identifier: `nervosnetwork/fiber#${number}`, number, repo: "nervosnetwork/fiber", title: "i" });
  const data = { linear: { issues: [linear("A-1"), linear("A-2")] }, github: { issues: [issue(931), issue(932), issue(933)] }, ignore: ["fiber#931", "NervosNetwork/Fiber#932", "a-1"] };
  assert.deepEqual(buildTasks(data, live()).map((t) => t.key), ["linear:A-2", "github:nervosnetwork/fiber#933"]);
});

test("a task has every PR of its agents' branches, and others named after it unless closed", () => {
  const pr = (number, branch, state) => ({ ...prOf(branch, state), number, url: `u${number}` });
  const data = { jira: { issues: [{ ...linear("SC-9"), provider: "jira" }] }, repos: repos(2),
    github: { prs: [pr(1, "sc-9-remaining", "open"), pr(2, "SC-9-SC-10-integration", "draft"), pr(3, "sc-9-old", "closed"), pr(4, "sc-9-earlier", "merged"), pr(5, "other", "open")] } };
  const [task] = buildTasks(data, live(["idle", "SC-9-SC-10-integration"], ["idle", "sc-9-remaining"]));
  assert.deepEqual(task.prs.map((p) => p.number), [1, 2, 4]);
  assert.deepEqual(task.agents.map((a) => a.pr.number), [2, 1]);
  assert.equal(task.pr.number, 1);
  // An agent's own branch counts even when its PR was closed.
  const [closed] = buildTasks(data, live(["idle", "sc-9-old"]));
  assert.deepEqual(closed.prs.map((p) => p.number), [1, 2, 4, 3]);
});
