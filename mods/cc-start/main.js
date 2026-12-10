// Start work on a task: pick the repo, the agent and its model, and cc-sync does the rest in the background (a
// worktree on the task's branch, its setup, the whole issue as the agent's first message). props: { item, overlay }

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, Input, Scrollbar } from "gpui-base";
import { spaces, panes, props, theme, knownAgents, closeOverlay, shared, setShared, home, appHome, notify, readTextFile } from "herdr";

const SHELL = { key: "shell", name: "Shell", run: null };
const MODES = [{ id: "plan", label: "Plan mode" }, { id: "auto", label: "Auto mode" }, { id: "manual", label: "Ask first" }];
// The models to offer when settings name none: Claude Code's aliases for its latest ones.
const MODELS = { claude: ["fable", "opus", "sonnet", "haiku"] };
const SOURCE = { linear: "Linear", jira: "Jira", github: "GitHub", review: "GitHub" };

const tilde = (p) => p.replace(home(), "~");
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
const shortTitle = (s) => s.split(/\s+/).reduce((acc, w) => (acc.length + w.length < 26 ? `${acc} ${w}`.trim() : acc), "");
const label = (item) => (item.repo ? `${item.repo.split("/").pop()}#${item.number}` : item.identifier);
const saved = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };

// install.mjs gives the new-tab menu's apps (Lazygit, Neovim, ...) programs.json entries too, so they count as
// "installed agents"; what starts work on a task leaves them out.
async function menuApps() {
  try { return new Set(JSON.parse((await readTextFile(`${appHome()}/command-center-programs.json`)) ?? "{}").apps ?? []); }
  catch { return new Set(); }
}

// A review is checked out on the PR's own branch; a Linear issue brings its branch name; the rest get one.
const branchOf = (item) => item.provider === "review" ? item.branch
  : item.branchName || `${item.provider === "github" ? item.number : item.identifier.toLowerCase()}-${slug(item.title)}`;

// A GitHub issue or PR names its repo. Otherwise the repo whose name appears in the issue's project or title
// (inbound-se for "… Inbound SE"); longest wins.
function suggest(item, repos) {
  if (item.repo) return repos.find((r) => (r.slugs ?? []).some((slug) => slug.toLowerCase() === item.repo.toLowerCase())) ?? null;
  const text = ` ${`${item.project ?? ""} ${item.title}`.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  return repos.filter((r) => r.name.length >= 4 && text.includes(` ${r.name.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `))
    .sort((a, b) => b.name.length - a.name.length)[0] ?? null;
}

// The repos open as local spaces (the shown one's first), then every repo cc-sync found under the folders. A repo is
// its main checkout, whichever of its worktrees is open: a new worktree's branch starts from the main checkout's HEAD.
function repoList() {
  const known = shared("cc.repos") ?? {}, byMain = new Map();
  for (const s of [...spaces()].sort((a, b) => Number(b.active) - Number(a.active))) {
    if (s.machine) continue;
    const tabs = new Set(s.tabs.map((t) => t.id));
    for (const p of panes()) {
      const repo = tabs.has(p.tab) && p.cwd ? known.byCwd?.[p.cwd] : null;
      if (!repo) continue;
      const entry = byMain.get(repo.main) ?? { root: repo.main, name: repo.name, slugs: repo.slugs, open: true, space: null };
      // "New tab in the repo" goes to the space that is on the main checkout itself.
      if (repo.root === repo.main) entry.space ??= s.id;
      byMain.set(repo.main, entry);
    }
  }
  return [...byMain.values(), ...(known.list ?? []).filter((r) => !byMain.has(r.root))];
}

export default class Start extends View {
  init(_props, cx) {
    const item = props()?.item;
    if (!item) return;
    const last = saved("last", {});
    this.where = "worktree";
    this.agent = last.agent ?? "claude";
    this.mode = last.mode ?? "plan";
    this.models = saved("models", {});
    this.move = (item.provider === "linear" || item.provider === "jira") && item.stateType !== "started";
    this.agents = [{ key: "claude", name: "Claude Code", run: ["claude"] }, SHELL];
    this.repo = null;
    this.query = "";
    this.filter = InputState.new({ placeholder: "Filter repos" });
    this.filter.on("change", (_e, cx) => { this.query = this.filter.value().trim().toLowerCase(); cx.notify(); });
    this.model = InputState.new({ placeholder: "the agent's default", value: this.models[this.agent] ?? "" });
    this.model.on("change", (_e, cx) => { this.models[this.agent] = this.model.value().trim(); cx.notify(); });
    this.extra = TextareaState.new({ rows: 3, placeholder: "Anything to add to the issue (optional)" });
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => {
      setShared("cc.repos.scan", Date.now());
      const menu = await menuApps();
      const found = (await knownAgents().catch(() => [])).filter((a) => a.installed && !menu.has(a.key));
      if (found.length) this.agents = [...found.map((a) => ({ key: a.key, name: a.name, run: a.run })), SHELL];
      if (!this.agents.some((a) => a.key === this.agent)) this.pick(this.agents[0].key);
      cx.notify();
    });
  }

  pick(agent) {
    this.agent = agent;
    this.model.set_value(this.models[agent] ?? "");
  }

  start(repo) {
    const item = props().item, key = `${item.provider}:${item.identifier}`;
    const jobs = shared("cc.start.jobs") ?? [];
    closeOverlay(props().overlay);
    if (jobs.some((j) => `${j.item.provider}:${j.item.identifier}` === key))
      return notify({ title: `${label(item)} is already on its way`, level: "info", timeout: 4000 });
    const agent = this.agents.find((a) => a.key === this.agent), model = (this.models[this.agent] ?? "").trim();
    localStorage.setItem("last", JSON.stringify({ agent: this.agent, mode: this.mode }));
    localStorage.setItem("models", JSON.stringify(this.models));
    setShared("cc.start.jobs", [...jobs, { id: `${Date.now()}-${key}`, at: Date.now(), item, where: this.where, repoRoot: repo.root, space: repo.space ?? null,
      branch: branchOf(item), name: `${label(item)} ${shortTitle(item.title)}`, agent: agent?.run ? { key: agent.key, run: agent.run } : null, mode: this.mode, model, extra: this.extra.value().trim(), move: this.move }]);
    notify({ title: `Starting ${label(item)}`, body: this.where === "worktree" ? `A worktree of ${repo.name} on ${branchOf(item)}` : `A tab in ${repo.name}`, level: "info", timeout: 5000 });
  }

  render() {
    const t = theme();
    const item = props()?.item;
    if (!item) return div();
    const repos = repoList(), suggested = suggest(item, repos);
    // Your pick, else the suggestion, else the first: the list fills in as cc-sync scans.
    const repo = repos.find((r) => r.root === this.repo) ?? suggested ?? repos[0] ?? null;
    const shown = repos.filter((r) => !this.query || r.name.toLowerCase().includes(this.query) || r.root.toLowerCase().includes(this.query));
    const model = this.models[this.agent] ?? "";
    // Settings' `models` lists the ones you use, per agent, by its key ("claude") or its name here ("Claude Code").
    const agent = this.agents.find((a) => a.key === this.agent), listed = shared("cc.settings")?.models ?? MODELS;
    const names = [this.agent, agent?.name ?? ""].map((n) => n.toLowerCase());
    const offered = [...new Set(Object.entries(listed).filter(([name, list]) => names.includes(name.toLowerCase()) && Array.isArray(list)).flatMap(([, list]) => list.map(String)))];
    const setup = (shared("cc.settings")?.worktree?.setup ?? "").trim();

    const heading = (text) => div().pt(14).pb(6).text_size(11).font_medium().text_color(t.dim).child(text);
    const seg = (id, options, value, pick) => h_flex().p(3).gap(2).rounded(8).bg(t.background).border_1().border_color(t.border).children(options.map((o) =>
      div().id(`${id}-${o.id}`).flex_1().py(6).rounded(6).text_center().text_size(12.5).cursor_pointer()
        .bg(value === o.id ? t.selected : t.background).text_color(value === o.id ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { pick(o.id); cx.notify(); }).child(o.label)));
    const button = (id, text, primary, action, enabled = true) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).opacity(enabled ? 1 : 0.5)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(enabled ? 0.88 : 0.5)).on_click(() => enabled && action()).child(text);

    return v_flex().id("cc-start").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .w_full().p(20).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(12).text_color(t.accent).child(label(item)))
        .child(div().text_size(11.5).text_color(t.dim).child([item.provider === "review" ? "Review requested" : SOURCE[item.provider], item.state, item.project].filter(Boolean).join(" · ")))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().pt(6).text_size(16).font_semibold().child(item.title))
      .child(heading("WHERE"))
      .child(seg("where", [{ id: "worktree", label: "New worktree" }, { id: "tab", label: "New tab in the repo" }], this.where, (v) => { this.where = v; }))
      .child(Input.new(this.filter).mt(8).h(30).px(9).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12.5))
      // overflow_y_scrollbar() would wrap the list and clip its border, so the frame and the scrolling list are separate.
      .child(div().mt(8).h(150).flex_none().relative().rounded(8).border_1().border_color(t.border).bg(t.background).overflow_hidden()
        .child(v_flex().id("repo-list").absolute().inset_0().overflow_y_scroll().p(4).gap(1)
          .children(shown.map((r, n) => h_flex().id(`repo-${n}`).flex_none().h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
            .bg(repo === r ? t.selected : t.background).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { this.repo = r.root; cx.notify(); })
            .child(div().flex_none().text_size(12.5).text_color(repo === r ? t.foreground : t.muted).child(r.name))
            .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(tilde(r.root)))
            .when(Boolean(r.open), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.done).child("open")))
            .when(suggested === r, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.accent).child("suggested")))))
          .when(!repos.length, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child("Looking for repos… Open one as a space, or list folders in settings' repoRoots."))))
        .child(Scrollbar.vertical("repo-list").absolute().inset_0()))
      .child(div().pt(6).text_size(11.5).text_color(t.dim).child(!repo ? "Pick a repo"
        : this.where === "worktree" ? `Branch ${branchOf(item)}, in a new space${setup ? `; set up with ${setup}` : ""}`
        : `In ${tilde(repo.root)}, on the branch it has checked out${repo.space ? "" : ", as a new space"}`))
      .child(heading("AGENT"))
      .child(seg("agent", this.agents.map((a) => ({ id: a.key, label: a.name })), this.agent, (v) => this.pick(v)))
      .when(this.agent === "claude", (el) => el.child(div().pt(8)).child(seg("mode", MODES, this.mode, (v) => { this.mode = v; })))
      .when(this.agent !== "shell", (el) => el
        .child(h_flex().pt(8).gap(6).items_center()
          .child(div().flex_none().text_size(12).text_color(t.muted).child("Model"))
          .child(Input.new(this.model).flex_1().h(30).px(9).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12.5)))
        .when(this.agent === "opencode" && Boolean(model), (el) => el.child(div().pt(6).text_size(11.5).text_color(t.dim)
          .child("OpenCode takes a model only in its minimal interface, so this starts `opencode mini`.")))
        .when(offered.length > 0, (el) => el.child(h_flex().pt(6).gap(6).flex_wrap()
          .children(offered.map((m, n) => div().id(`model-${n}`).flex_none().px(8).py(4).rounded(6).border_1().text_size(12).cursor_pointer()
            .border_color(model === m ? t.accent : t.border).text_color(model === m ? t.accent : t.muted).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { this.models[this.agent] = model === m ? "" : m; this.model.set_value(this.models[this.agent]); cx.notify(); }).child(m))))))
      .child(heading(this.agent === "shell" ? "PROMPT, COPIED WHEN THE SHELL OPENS: THE WHOLE ISSUE, THEN" : "FIRST MESSAGE: THE WHOLE ISSUE, THEN"))
      .child(div().h(76).px(10).py(8).rounded(8).border_1().border_color(t.input).bg(t.background).child(Textarea.new(this.extra).size_full().text_size(12.5)))
      .when(item.provider === "linear" || item.provider === "jira", (el) => el.child(h_flex().id("move").pt(14).gap(8).items_center().cursor_pointer()
        .on_click((_e, cx) => { this.move = !this.move; cx.notify(); })
        .child(div().size(14).rounded(3).border_1().border_color(this.move ? t.accent : t.input).bg(this.move ? t.accent : t.background)
          .text_size(10).text_color(t.accent_foreground).text_center().child(this.move ? "✓" : ""))
        .child(div().text_size(12.5).child(`Move ${item.identifier} to In Progress`))))
      .child(h_flex().pt(18).gap(8).items_center()
        .child(div().flex_1().text_size(11.5).text_color(t.dim).child("Starts in the background; a toast says when it's ready"))
        .child(button("cs-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
        .child(button("cs-start", "Start", true, () => this.start(repo), Boolean(repo))));
  }
}
