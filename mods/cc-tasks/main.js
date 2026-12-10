// The Tasks sidebar: Linear and Jira issues, GitHub issues, PRs that ask for your review and agents on nothing of
// the kind. One view at a time, picked in its header: the list, in stages, with the task of the pane you are in
// marked and scrolled to; or the details of one task (its agents, PR, your notes and a summary of the agent's work,
// from <repo>/.agents/tasks/). Clicking a task opens its details; moving to another pane shows that pane's task.
// cc-sync fetches; this reads shared state and Herdr's live data. With props { button: true } it is the Tasks button
// at the end of the tab row instead, and with props { menu: {…} } a task's popup menu (its Move button, or a right
// click on it).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, agents, focused, shared, setShared, theme, run, exec, readTextFile, watchFolder, openOverlay, closeOverlay, appHome, props, layout, nextCommand } from "herdr";
import { STAGES, MANUAL, FILTERS, buildTasks, sourceOf, label } from "./tasks.js";

const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
const SCRIPT = () => `${appHome()}/mods/cc-tasks/cc-task.mjs`;
const SOURCE = { linear: "Linear", jira: "Jira", github: "GitHub", review: "GitHub" };
const STEP = { done: ["✓", "done"], now: ["◐", "working"], todo: ["○", "dim"] };
const KIND = { decision: ["DECISION", "accent"], assumption: ["ASSUMPTION", "working"], you_said: ["YOU SAID", "done"] };
const PRIORITY = { 1: ["Urgent", "blocked"], 2: ["High", "working"] };
const AGENT = { working: "working", blocked: "needs you", done: "finished", idle: "idle" };
const PR_STATE = { open: ["Open", "accent"], draft: ["Draft", "dim"], merged: ["Merged", "done"], closed: ["Closed", "dim"] };
const PR_CI = { pass: ["checks ✓", "done"], fail: ["checks ✗", "blocked"], pending: ["checks …", "working"] };
const PR_REVIEW = { approved: ["approved", "done"], changes: ["changes requested", "blocked"], required: ["review required", "dim"] };
const STAGE_TONE = { progress: "working", review: "accent", ready: "ansi2", merged: "ansi5", todo: "dim" };
const URGENT = ["blocked", "done", "working"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
}

// A due date is a plain day (YYYY-MM-DD), read against today's local day.
function due(item) {
  const [y, m, d] = String(item?.dueDate ?? "").slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((new Date(y, m - 1, d) - today) / 86_400_000);
  return { label: days === 0 ? "Due today" : days === 1 ? "Due tomorrow" : days < 0 ? `Overdue ${-days}d` : `Due ${MONTHS[m - 1]} ${d}`,
    tone: days < 0 ? "blocked" : days <= 1 ? "working" : "dim" };
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = findNode(child, id); if (found) return found; }
  return null;
}

// A tab's own section of the space's notes file ("## <tab>"), or the whole file for an issue's notes, without its title.
function notesSection(text, section) {
  if (!text) return "";
  if (!section) return text.replace(/^# .*\n?/, "").trim();
  const part = text.split(/\n(?=## )/).find((p) => p.startsWith(`## ${section}\n`));
  return (part ? part.slice(`## ${section}`.length) : "").trim();
}

// Ready and Merged are kept per task in shared "cc.stage"; In review is the absence of either. With `live` (the keys
// of the tasks there are), those of tasks that are gone (a closed tab, a finished issue) drop out.
function setStage(key, stage, live) {
  const chosen = Object.fromEntries(Object.entries(shared("cc.stage") ?? {}).filter(([k]) => k !== key && (!live || live.has(k))));
  if (stage !== "review") chosen[key] = stage;
  setShared("cc.stage", chosen);
}

export default class Tasks extends View {
  init(_props, cx) {
    this.role = props()?.button ? "button" : props()?.menu ? "menu" : "panel";
    if (this.role !== "panel") return;
    this.view = localStorage.getItem("view") === "details" ? "details" : "list";
    this.folded = JSON.parse(localStorage.getItem("folded") ?? "{}");
    this.closed = JSON.parse(localStorage.getItem("closed") ?? "{}");
    this.filter = new Set(JSON.parse(localStorage.getItem("filter") ?? "[]"));
    this.query = "";
    this.search = InputState.new({ placeholder: "Search · SC-123 or text" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value().trim().toLowerCase(); cx.notify(); });
    this.scroll = ScrollHandle.new();
    this.files = {};
    this.watching = new Set();
    this.running = {};
    this.message = {};
    cx.timer.every(60_000, (cx) => cx.notify());
    // `cc-tasks.list` and `cc-tasks.details` (a key, or `herdr-app do`) switch the view, as the header's tabs do.
    cx.spawn(async (cx) => {
      for (;;) { const c = await nextCommand(); if (c === "list" || c === "details") this.show(c); cx.notify(); }
    });
  }

  show(view) {
    this.view = view;
    if (view === "list") this.reveal = true;
    localStorage.setItem("view", view);
  }

  // Notes and summary of a task, read once and again whenever its folder changes.
  load(cx, n) {
    const dir = `${n.root}/.agents/tasks`;
    if (!this.watching.has(dir)) {
      this.watching.add(dir);
      cx.spawn(async (cx) => {
        for (;;) {
          // A repo with no notes folder yet can't be watched: look again in a while rather than at once.
          if (!(await watchFolder(dir).then(() => true, () => false))) await cx.sleep(30_000);
          for (const k of Object.keys(this.files)) if (this.files[k].dir === dir) delete this.files[k];
          cx.notify();
        }
      });
    }
    const id = `${dir}/${n.key}`;
    if (this.files[id]) return this.files[id];
    this.files[id] = { dir };
    cx.spawn(async (cx) => {
      const [json, md] = await Promise.all([
        readTextFile(`${dir}/.summary/${n.key}.json`).catch(() => null),
        readTextFile(`${dir}/${n.file}`).catch(() => null),
      ]);
      let summary = null;
      try { summary = json ? JSON.parse(json) : null; } catch {}
      this.files[id] = { dir, summary, notes: notesSection(md, n.section) };
      cx.notify();
    });
    return this.files[id];
  }

  // cc-task.mjs does the file work: `notes` makes the file (and the tab's section) before the editor opens it,
  // `summarize` is one Haiku run over the agent's transcript since the last summary, `clear` deletes the summary.
  script(cx, n, command, arg, timeout) {
    if (this.running[n.key]) return;
    this.running[n.key] = command;
    delete this.message[n.key];
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec("node", [SCRIPT(), command, JSON.stringify(arg)], { cwd: n.root, timeout })
        .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
      delete this.running[n.key];
      const said = (r.code === 0 ? r.stdout : r.stderr || r.stdout || `${command} failed`).trim().split("\n").pop();
      if (command === "notes") {
        if (r.code === 0) this.edit(`${n.root}/.agents/tasks/${n.file}`, n.root, `Notes: ${n.file.replace(/\.md$/, "")}`);
      } else if (said) this.message[n.key] = { text: said, error: r.code !== 0 };
      delete this.files[`${n.root}/.agents/tasks/${n.key}`];
      cx.notify();
    });
  }

  // `exec` replaces the shell Herdr starts programs under, so quitting the editor closes its tab.
  edit(file, folder, name) {
    const editor = (shared("cc.settings")?.notes?.editor ?? "").trim().split(/\s+/).filter(Boolean);
    run("terminal.open", { argv: ["exec", ...(editor.length ? editor : ["nvim"]), file], folder, place: "tab", name });
  }

  // A task's popup menu: the stages it can be moved to (the current one ticked) and, from a right click, Start and
  // Open in the browser too. menu: { key, stage, movable, item, agents }; `item` is left out by the Move button.
  menu(t) {
    const m = props().menu;
    // The action first: closing the popup stops what this copy has under way.
    const row = (id, mark, name, action, ticked) => h_flex().id(`menu-${id}`).h(30).px(9).gap(9).rounded(7).items_center().flex_none().cursor_pointer()
      .hover((st) => st.bg(t.selected)).on_click(() => { action(); closeOverlay(props().overlay); })
      .child(div().w(14).flex_none().flex().justify_center().child(mark)).child(div().flex_1().child(name))
      .when(Boolean(ticked), (el) => el.child(svg(ICON("check")).size(13).flex_none().text_color(t.muted)));
    const actions = !m.item ? [] : [
      row("start", svg(ICON("plus")).size(13).text_color(t.muted), m.agents ? "Start another…" : "Start work…",
        () => openOverlay({ mod: "cc-start", kind: "dialog", width: 600, props: { item: m.item } })),
      row("browse", svg("mods/cc-tasks/open.svg").size(13).text_color(t.muted), `Open in ${SOURCE[m.item.provider]}`, () => exec("open", [m.item.url])),
    ];
    const stages = !m.movable ? [] : STAGES.filter(([id]) => MANUAL.includes(id))
      .map(([id, name]) => row(`move-${id}`, div().size(8).rounded(4).bg(t[STAGE_TONE[id]]), name, () => setStage(m.key, id), id === m.stage));
    return v_flex().w_full().p(5).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .children(actions).when(actions.length > 0 && stages.length > 0, (el) => el.child(div().h(1).mx(4).my(4).flex_none().bg(t.border))).children(stages);
  }

  // Sits where sheet-tabs' own Files and Changes buttons end, and looks like them.
  button(t) {
    const column = findNode(layout(), "tasks"), on = Boolean(column) && !column.hidden;
    return h_flex().size_full().items_end().justify_end().pr(12)
      .child(h_flex().h(35).items_center()
        .child(h_flex().id("cc-tasks-toggle").h(28).px(9).gap(6).flex_none().items_center().rounded(7).text_size(12.5)
          .when(on, (el) => el.bg(t.selected)).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => run("layout.toggle", { id: "tasks" }))
          .child(svg("mods/cc-tasks/tasks.svg").size(14)).child("Tasks")));
  }

  render(cx) {
    const t = theme();
    if (this.role === "button") return this.button(t);
    if (this.role === "menu") return this.menu(t);
    const settings = shared("cc.settings") ?? {};
    const sources = ["linear", "jira", "github"].map((name) => ({ name, ...(settings[name] ?? {}), ...(shared(`cc.${name}`) ?? {}) }));
    const tasks = buildTasks({ linear: shared("cc.linear"), jira: shared("cc.jira"), github: shared("cc.github"),
      repos: shared("cc.repos")?.byCwd, chosen: shared("cc.stage"), ignore: settings.ignore }, { agents: agents(), panes: panes(), spaces: spaces() });
    // The active task is the one of the pane you are in. Moving to another pane makes the list scroll to its task,
    // and the details page show it instead of the one you clicked.
    const at = focused(), where = `${at?.tab}|${at?.terminal}`;
    const active = tasks.find((x) => x.agents.some((a) => a.address === at?.terminal)) ?? tasks.find((x) => x.agents.some((a) => a.tab === at?.tab)) ?? null;
    if (where !== this.where) { this.where = where; this.picked = null; this.reveal = true; }
    const open = (this.picked && tasks.find((x) => x.key === this.picked)) || active;
    const starting = new Set((shared("cc.start.jobs") ?? []).map((j) => `${j.item.provider}:${j.item.identifier}`));
    const stop = (_e, cx) => cx.stop_propagation();
    const browse = (url) => exec("open", [url]);
    const go = (a) => { run("space.select", { id: a.space }); run("tab.select", { id: a.tab }); run("pane.focus", { terminal: a.address }); };

    const icon = (id, path, tip, action) => div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted)
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); cx.notify(); }).child(svg(path).size(14));
    const badge = (text) => div().flex_none().px(5).rounded(4).border_1().border_color(t.border).text_size(10.5).text_color(t.dim).child(String(text));
    const dot = (tone) => div().size(8).flex_none().rounded(4).bg(t[tone] ?? t.dim);
    // The most urgent thing about a task's agents, as its mark: a spinner while one works, else a dot in the colour
    // of what needs you, else of its stage.
    const state = (task) => URGENT.find((status) => task.agents.some((a) => a.status === status)) ?? null;
    const mark = (task) => state(task) === "working" ? svg(ICON("spinner")).size(10).flex_none().text_color(t.working).spin(900)
      : dot(state(task) ?? STAGE_TONE[task.stage]);
    // A task's key (ENG-412, docs#57), which opens the issue or PR in the browser.
    const key = (item, tone) => div().id(`key-${item.provider}-${item.identifier}`).flex_none().text_size(11).text_color(t[tone]).cursor_pointer()
      .hover((s) => s.text_color(t.accent)).tooltip(`Open in ${SOURCE[item.provider]}`).on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); browse(item.url); }).child(label(item));
    const prBits = (pr) => [PR_STATE[pr.state], pr.state === "open" || pr.state === "draft" ? PR_CI[pr.ci] : null, pr.state === "open" ? PR_REVIEW[pr.review] : null].filter(Boolean);

    const tab = (view, name, count) => {
      const on = this.view === view;
      return h_flex().id(`view-${view}`).h(26).px(9).gap(6).flex_none().items_center().rounded(6).border_1().cursor_pointer()
        .border_color(on ? t.border : t.background).when(on, (el) => el.bg(t.raised)).text_color(on ? t.foreground : t.muted)
        .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.show(view); cx.notify(); })
        .child(div().font_medium().child(name)).when(count !== undefined, (el) => el.child(badge(count)));
    };
    const running = sources.some((s) => s.running), last = Math.max(0, ...sources.map((s) => s.at ?? 0));
    const header = h_flex().h(40).flex_none().pl(8).pr(6).gap(4).items_center().border_b(1).border_color(t.border)
      .child(tab("list", "Tasks", tasks.length)).child(tab("details", "Details"))
      .child(div().flex_1().min_w(0).truncate().text_right().text_size(11).text_color(t.dim).child(running ? "checking…" : last ? ago(last) : ""))
      .child(icon("cc-refresh", "mods/cc-tasks/refresh.svg", "Check Linear, Jira and GitHub now", () => run("cc-sync.refresh")))
      .child(icon("cc-settings", ICON("settings"), "Settings (command-center.json)", () => run("cc-sync.settings")));
    const notices = [
      settings.error && `command-center.json has an error: ${settings.error}`,
      // cc-sync tries a failed read again each minute: it is worth a line only once the list is getting old.
      ...sources.filter((s) => s.enabled && s.error && Date.now() - (s.at ?? 0) > 2 * (s.everyMin ?? 15) * 60_000).map((s) => `${SOURCE[s.name]}: ${s.error}`),
      ...sources.filter((s) => s.enabled && s.ready === false && !settings.demo).map((s) =>
        `${SOURCE[s.name]}: add ${s.name === "linear" ? "linear.apiKey" : "jira.site, email and apiToken"} in settings, or set enabled to false`),
    ].filter(Boolean);
    const root = (...children) => v_flex().id("cc-tasks").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12.5)
      .child(header).children(notices.map((text) => div().flex_none().px(14).py(4).text_size(11.5).text_color(t.blocked).child(text))).children(children);

    if (this.view === "details") return root(open ? this.details(cx, t, open, tasks, { icon, badge, dot, mark, key, prBits, browse, go, stop, starting, at })
      : div().p(20).text_color(t.dim).child("Click a task in the list, or go to a pane with an agent, to see it here."));

    // No pill on shows everything; with some on, only their tasks. A source that is turned off has no pill.
    const pills = FILTERS.filter(([id]) => settings[id]?.enabled !== false);
    const wanted = pills.filter(([id]) => this.filter.has(id)).map(([id]) => id);
    const shown = tasks.filter((x) => (!wanted.length || wanted.includes(sourceOf(x)))
      && (!this.query || `${x.item ? label(x.item) : ""} ${x.item?.identifier ?? ""} ${x.title}`.toLowerCase().includes(this.query)));
    const pill = ([id, name]) => {
      const on = this.filter.has(id);
      return h_flex().id(`filter-${id}`).flex_none().h(26).px(9).gap(6).items_center().rounded(6).border_1().text_size(12).cursor_pointer()
        .border_color(on ? t.accent : t.border).text_color(on ? t.accent : t.muted).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (on) this.filter.delete(id); else this.filter.add(id);
          localStorage.setItem("filter", JSON.stringify([...this.filter]));
          cx.notify();
        })
        .child(name).child(div().text_color(t.dim).child(String(tasks.filter((x) => sourceOf(x) === id).length)));
    };

    // Two lines: what it is, then who is on it and how its PR stands, with its key at the end.
    const row = (task) => {
      const { item, prs } = task, on = active === task, status = state(task), pri = PRIORITY[item?.priority], when = due(item);
      const first = task.agents[0];
      const who = task.agents.length > 1 ? `${task.agents.length} agents · ${first.spaceName}`
        : first ? [first.label !== task.title && first.label, first.spaceName].filter(Boolean).join(" · ")
        : item.provider === "review" ? `Review asked by ${item.author}` : [item.state, item.project || item.repo].filter(Boolean).join(" · ");
      // The popup holds what the task has: Start and Open in the browser for an issue, the stages for one that can be
      // moved by hand. The Move button asks for the stages alone.
      const menu = (stagesOnly) => {
        const movable = Boolean(task.movable), about = stagesOnly ? null : item, rows = (about ? 2 : 0) + (movable ? 3 : 0);
        if (rows) openOverlay({ mod: "cc-tasks", kind: "popup", width: 190, height: rows * 30 + 10 + (about && movable ? 9 : 0),
          props: { menu: { key: task.key, stage: task.stage, movable, item: about, agents: task.agents.length } } });
      };
      // Under the pointer, a task that can be moved by hand gets Move, one to do Start.
      const act = starting.has(task.key) ? ["starting…", null]
        : this.hovered !== task.key ? null
        : task.stage === "todo" ? ["Start", () => openOverlay({ mod: "cc-start", kind: "dialog", width: 600, props: { item } })]
        : task.movable ? ["Move", () => menu(true)]
        : null;
      return v_flex().id(`task-${task.key}`).flex_none().w_full().pl(12).pr(12).py(6).gap(2).cursor_pointer()
        .on_hover((over, cx) => {
          if (over) this.hovered = task.key; else if (this.hovered === task.key) this.hovered = null;
          cx.notify();
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); menu(false); })
        .border_l(2).border_color(on ? t.accent : t.background)
        .when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => {
          this.picked = task.key;
          this.show("details");
          // Its first agent's pane comes forward, unless you are already in a pane of one of its agents.
          if (task.agents.length && !task.agents.some((a) => a.address === at?.terminal)) go(task.agents[0]);
          cx.notify();
        })
        .child(h_flex().h(22).gap(8).items_center()
          .child(div().w(10).flex_none().flex().justify_center().child(mark(task)))
          .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().child(task.title))
          .when(Boolean(act) && !act[1], (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(act[0])))
          .when(Boolean(act?.[1]), (el) => el.child(h_flex().id(`act-${task.key}`).flex_none().h(20).px(7).gap(3).items_center().rounded(5).border_1().border_color(t.border)
            .bg(t.raised).text_size(11.5).font_medium().cursor_pointer().hover((st) => st.border_color(t.accent)).on_mouse_down("left", stop)
            .on_click((_e, cx) => { cx.stop_propagation(); act[1](); })
            .child(act[0]).when(act[0] === "Move", (el) => el.child(svg(ICON("chevron-down")).size(10).text_color(t.dim))))))
        .child(h_flex().pl(18).gap(8).items_center().text_size(11.5).text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child(who))
          .when(status === "blocked" || status === "done", (el) => el.child(div().flex_none().text_color(t[status]).child(AGENT[status])))
          // One PR with its state and checks; several with a mark each (checks while open, else the state).
          .children(prs.slice(0, 2).map((pr) => h_flex().flex_none().gap(4).child(`#${pr.number}`)
            .children((prs.length === 1 ? prBits(pr).slice(0, 2) : prBits(pr).slice(pr.state === "open" || pr.state === "draft" ? 1 : 0, 2).slice(0, 1))
              .map(([text, tone]) => div().text_color(t[tone]).child(text.replace("checks ", ""))))))
          .when(prs.length > 2, (el) => el.child(div().flex_none().child(`+${prs.length - 2}`)))
          .when(Boolean(pri), (el) => el.child(div().flex_none().text_color(t[pri[1]]).child(pri[0])))
          .when(Boolean(when), (el) => el.child(div().flex_none().text_color(t[when.tone]).child(when.label)))
          .when(Boolean(item), (el) => el.child(key(item, "dim"))));
    };

    // The active task's stage is opened if it was folded, so the list can show it.
    if (this.reveal && active && this.folded[active.stage]) { this.folded[active.stage] = false; localStorage.setItem("folded", JSON.stringify(this.folded)); }
    const rows = [];
    STAGES.forEach(([id, name], n) => {
      const list = shown.filter((x) => x.stage === id), folded = Boolean(this.folded[id]);
      rows.push({ el: h_flex().id(`stage-${id}`).flex_none().px(12).pt(10).pb(4).gap(7).items_center().text_size(12).cursor_pointer()
        .when(n > 0, (el) => el.border_t(1).border_color(t.border))
        .on_click((_e, cx) => { this.folded[id] = !folded; localStorage.setItem("folded", JSON.stringify(this.folded)); cx.notify(); })
        .child(svg(ICON(folded ? "chevron-right" : "chevron-down")).size(11).flex_none().text_color(t.dim))
        .child(dot(STAGE_TONE[id])).child(div().font_medium().text_color(t.muted).child(name)).child(badge(list.length)) });
      if (!folded) for (const task of list) rows.push({ task, el: row(task) });
    });
    if (this.reveal && active) {
      const index = rows.findIndex((r) => r.task === active);
      if (index >= 0) this.scroll.scroll_to_item(index);
      this.reveal = false;
    }

    return root(
      v_flex().flex_none().px(10).pt(10).pb(8).gap(8).border_b(1).border_color(t.border)
        .child(Input.new(this.search).h(30).px(9).rounded(7).border_1().border_color(t.input).bg(t.raised).text_size(12.5))
        .child(h_flex().gap(6).flex_wrap().children(pills.map(pill))),
      v_flex().id("cc-tasks-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).pb(10).children(rows.map((r) => r.el)));
  }

  // One task: what it is and where it stands, then foldable sections for its agents, your notes, the summary of the
  // agent's work, the issue's description and its properties.
  details(cx, t, task, tasks, ui) {
    const { item, prs, notes: n } = task;
    const files = n ? this.load(cx, n) : null, s = files?.summary, busy = n && this.running[n.key], said = n && this.message[n.key];
    const canRead = n?.agent && ["claude-code", "claude", "pi"].includes(n.agent.app);
    const pri = PRIORITY[item?.priority], when = due(item), stage = STAGES.find(([id]) => id === task.stage);

    // A small text button at the end of a section's heading.
    const action = (id, text, run) => div().id(`${id}-${task.key}`).flex_none().text_size(11.5)
      .when(Boolean(run), (el) => el.text_color(t.muted).cursor_pointer().hover((st) => st.text_color(t.foreground)).on_mouse_down("left", ui.stop)
        .on_click((_e, cx) => { cx.stop_propagation(); run(cx); }))
      .when(!run, (el) => el.text_color(t.dim).opacity(0.6)).child(text);
    // flush: the body's rows reach the edges and bring their own padding.
    const section = (id, name, count, actions, body, flush = false) => {
      const closed = Boolean(this.closed[id]);
      return v_flex().flex_none().border_t(1).border_color(t.border)
        .child(h_flex().id(`section-${id}`).px(12).pt(9).pb(6).gap(7).items_center().cursor_pointer()
          .on_click((_e, cx) => { this.closed[id] = !closed; localStorage.setItem("closed", JSON.stringify(this.closed)); cx.notify(); })
          .child(svg(ICON(closed ? "chevron-right" : "chevron-down")).size(11).flex_none().text_color(t.dim))
          .child(div().text_size(12).font_medium().text_color(t.muted).child(name))
          .when(count !== null, (el) => el.child(ui.badge(count)))
          .child(div().flex_1()).children(actions))
        .when(!closed, (el) => el.child(v_flex().px(flush ? 0 : 12).pb(10).gap(flush ? 0 : 4).children(body)));
    };
    const hint = (text) => div().text_size(11.5).text_color(t.dim).child(text);
    const sub = (text) => div().pt(4).text_size(10.5).font_medium().text_color(t.dim).child(text);
    const property = (name, value) => h_flex().gap(10).text_size(12).child(div().flex_none().text_color(t.dim).child(name))
      .child(div().flex_1().min_w(0).truncate().text_right().child(value));

    const start = !item ? [] : [ui.starting.has(task.key) ? action("starting", "starting…", null)
      : action("start", task.agents.length ? "Start another" : "Start work", () => openOverlay({ mod: "cc-start", kind: "dialog", width: 600, props: { item } }))];
    // With several agents, the one of the pane you are in (else of the tab you are in) is marked as the list marks
    // the active task.
    const mine = task.agents.length > 1 && (task.agents.find((a) => a.address === ui.at?.terminal) ?? task.agents.find((a) => a.tab === ui.at?.tab));
    const agentRows = task.agents.map((a) => h_flex().id(`ag-${task.key}-${a.address}`).flex_none().pl(10).pr(12).py(4).gap(8).items_center().cursor_pointer()
      .border_l(2).border_color(a === mine ? t.accent : t.background)
      .when(a === mine, (el) => el.bg(t.selected)).when(a !== mine, (el) => el.hover((st) => st.bg(t.hover)))
      .on_click(() => ui.go(a))
      .child(div().w(10).flex_none().flex().justify_center().child(a.status === "working" ? svg(ICON("spinner")).size(10).text_color(t.working).spin(900) : ui.dot(a.status === "idle" ? "dim" : a.status)))
      .child(div().flex_none().max_w(190).truncate().child(a.label))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child([a.spaceName, a.branch].filter(Boolean).join(" · ")))
      .when(Boolean(a.pr), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.muted).child(`#${a.pr.number}`)))
      .child(div().flex_none().text_size(11.5).text_color(a.status === "blocked" ? t.blocked : a.status === "done" ? t.done : t.dim).child(AGENT[a.status] ?? a.status)));
    const properties = [
      item?.state && ["State", item.state], item?.project && ["Project", item.project], item?.cycle && ["Cycle", item.cycle],
      item?.repo && ["Repo", item.repo], item?.author && ["Author", item.author],
      task.agents[0]?.branch && ["Branch", task.agents[0].branch], n && ["Notes", `.agents/tasks/${n.file}`],
    ].filter(Boolean);

    return v_flex().id("cc-task-details").flex_1().min_h(0).overflow_y_scrollbar()
      .child(v_flex().flex_none().px(12).pt(12).pb(12).gap(8)
        .child(h_flex().gap(8).items_start()
          .child(div().w(10).h(18).flex_none().flex().items_center().justify_center().child(ui.mark(task)))
          .child(div().flex_1().min_w(0).text_size(14).font_semibold().child(task.title))
          .when(Boolean(item), (el) => el.child(ui.icon("cc-open-issue", "mods/cc-tasks/open.svg", `Open in ${SOURCE[item.provider]}`, () => ui.browse(item.url)))))
        .when(Boolean(item), (el) => el.child(h_flex().pl(18).gap(8).items_center().text_size(11.5).text_color(t.dim)
          .child(ui.key(item, "accent")).child([item.provider === "review" ? "Review requested" : SOURCE[item.provider], item.project].filter(Boolean).join(" · "))))
        .child(v_flex().px(10).py(8).gap(7).rounded(8).bg(t.raised).text_size(12)
          .child(h_flex().gap(8).items_center()
            .child(ui.dot(STAGE_TONE[task.stage])).child(div().font_medium().child(stage?.[1] ?? task.stage))
            .when(Boolean(pri), (el) => el.child(div().text_color(t[pri[1]]).child(pri[0])))
            .when(Boolean(when), (el) => el.child(div().text_color(t[when.tone]).child(when.label))))
          .children(prs.map((pr) => h_flex().id(`pr-${task.key}-${pr.number}`).gap(7).items_center().cursor_pointer().hover((st) => st.opacity(0.75)).on_click(() => ui.browse(pr.url))
            .child(svg(ICON("git-compare")).size(11).flex_none().text_color(t.dim)).child(div().flex_none().text_color(t.muted).child(`PR #${pr.number}`))
            .children(ui.prBits(pr).map(([text, tone]) => div().flex_none().text_color(t[tone]).child(text)))
            .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(item?.provider === "review" ? `by ${pr.author}` : pr.title))))
          .when(Boolean(task.movable), (el) => el.child(h_flex().gap(6).items_center().text_color(t.dim).child("Move to")
            .children(STAGES.filter(([id]) => MANUAL.includes(id)).map(([id, name]) => {
              const on = task.stage === id;
              return div().id(`mv-${task.key}-${id}`).px(7).py(2).rounded(5).border_1().border_color(on ? t.accent : t.border).text_color(on ? t.accent : t.muted)
                .cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => { setStage(task.key, id, new Set(tasks.map((x) => x.key))); cx.notify(); }).child(name);
            }))))))
      .child(section("agents", "Agents", task.agents.length, start,
        agentRows.length ? agentRows : [div().px(12).child(hint("No agent is on this yet."))], true))
      .child(section("notes", "Notes", null,
        n ? [action("notes", "Open notes", (cx) => this.script(cx, n, "notes", { root: n.root, file: n.file, section: n.section, heading: n.heading }))] : [],
        !n ? [hint("Notes and a summary come with an agent on this computer, in a git repo.")]
          : files?.notes ? files.notes.split("\n").filter((l) => l.trim()).map((l) => div().text_size(12).text_color(/^#/.test(l) ? t.muted : t.foreground).child(l.replace(/^#+\s*/, "")))
          : [hint("Nothing yet. Open notes to write yours.")]))
      .child(section("summary", s ? `Summary · ${ago(s.updatedAt)}` : "Summary", null,
        n ? [action("sum", busy === "summarize" ? "Summarizing…" : "Summarize", busy || !canRead ? null
          : (cx) => this.script(cx, n, "summarize", { root: n.root, key: n.key, file: n.file, section: n.section, title: task.title, branch: n.agent.branch,
            agent: n.agent.app, cwd: n.agent.cwd, terminal: n.agent.address }, 240_000)),
          ...(s ? [action("clear", "Clear", busy ? null : (cx) => this.script(cx, n, "clear", { root: n.root, key: n.key }))] : [])] : [],
        [
          ...(said ? [div().text_size(11.5).text_color(said.error ? t.blocked : t.dim).child(said.text)] : []),
          ...(!s ? (said ? [] : [hint(!n ? "No agent to summarize." : canRead ? "Summarize reads the agent's transcript: goal, plan, decisions, what's not done." : "Summarize reads Claude Code and pi transcripts only.")]) : [
            sub("GOAL"), div().text_size(12).child(s.goal),
            ...(s.steps?.length ? [sub("PLAN"), ...s.steps.map((st) => h_flex().gap(7).items_start().text_size(12)
              .child(div().w(12).flex_none().text_color(t[STEP[st.state]?.[1] ?? "dim"]).child(STEP[st.state]?.[0] ?? "○"))
              .child(div().flex_1().min_w(0).text_color(st.state === "done" ? t.muted : t.foreground).child(st.text)))] : []),
            ...(s.decisions?.length ? [sub("DECISIONS AND ASSUMPTIONS"), ...s.decisions.map((d) => h_flex().gap(7).items_start().text_size(12)
              .child(div().flex_none().mt(1).px(4).rounded(4).bg(t.raised).text_size(9.5).font_semibold().text_color(t[KIND[d.kind]?.[1] ?? "muted"]).child(KIND[d.kind]?.[0] ?? d.kind))
              .child(div().flex_1().min_w(0).child(d.text)))] : []),
            ...(s.notDone?.length ? [sub("NOT DONE OR RISKY"), ...s.notDone.map((r) => h_flex().gap(7).text_size(12)
              .child(div().flex_none().text_color(t.working).child("!")).child(div().flex_1().min_w(0).child(r)))] : []),
          ]),
        ]))
      .when(Boolean(item?.description), (el) => el.child(section("description", "Description", null, [],
        [div().text_size(12).text_color(t.muted).child(`${item.description.trim()}${item.description.length >= 600 ? "…" : ""}`)])))
      .when(properties.length > 0, (el) => el.child(section("properties", "Properties", null, [], properties.map(([name, value]) => property(name, value)))));
  }
}
