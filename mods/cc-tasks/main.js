// The Tasks sidebar, as the three blocks the layout makes of this mod:
//   no props            the task list: Linear and Jira issues, GitHub issues, PRs that ask for your review and agents
//                       on nothing of the kind, in stages, each with its agents and its branch's PR
//   { pane: "notes" }   under it, the task of the tab you are in (or the one you clicked): your notes and a summary
//                       of its agent's work, from <repo>/.agents/tasks/
//   { button: true }    the Tasks button at the end of the tab row
// The two panes are layout blocks, so the line between them drags like any other; a click on a pane's header folds
// it to that header. cc-sync fetches; this reads shared state and Herdr's live data.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, agents, focused, shared, setShared, theme, run, exec, readTextFile, watchFolder, openOverlay, appHome, props, layout, nextCommand } from "herdr";
import { STAGES, MANUAL, FILTERS, buildTasks, sourceOf } from "./tasks.js";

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

const PANES = { list: "tasks-list", notes: "tasks-notes" };
const HEADER = 32;

const isFolded = (which) => { const px = findNode(layout(), PANES[which])?.size?.px; return px !== undefined && px <= HEADER + 1; };

// Folds a pane to its header and gives the other the room, or opens it again with both as they were before.
function togglePane(which) {
  const root = layout(), other = which === "list" ? "notes" : "list";
  const size = { list: findNode(root, PANES.list)?.size, notes: findNode(root, PANES.notes)?.size };
  if (!size.list || !size.notes) return;
  const resize = (name, to) => run("layout.resize", { id: PANES[name], ...to });
  if (isFolded(which)) {
    const was = shared("cc.tasks.sizes") ?? { list: { weight: 1 }, notes: { px: 420 } };
    resize("list", was.list);
    resize("notes", was.notes);
  } else {
    if (!isFolded(other)) setShared("cc.tasks.sizes", size);
    resize(which, { px: HEADER });
    resize(other, { weight: 1 });
  }
}

// ENG-412 as it is; a GitHub issue or PR as repo#12.
const label = (item) => (item.repo ? `${item.repo.split("/").pop()}#${item.number}` : item.identifier);

// A tab's own section of the space's notes file ("## <tab>"), or the whole file for an issue's notes, without its title.
function notesSection(text, section) {
  if (!text) return "";
  if (!section) return text.replace(/^# .*\n?/, "").trim();
  const part = text.split(/\n(?=## )/).find((p) => p.startsWith(`## ${section}\n`));
  return (part ? part.slice(`## ${section}`.length) : "").trim();
}

export default class Tasks extends View {
  init(_props, cx) {
    this.role = props()?.button ? "button" : props()?.pane === "notes" ? "notes" : "list";
    if (this.role === "button") return;
    this.folded = JSON.parse(localStorage.getItem("folded") ?? "{}");
    this.filter = new Set(JSON.parse(localStorage.getItem("filter") ?? "[]"));
    this.files = {};
    this.watching = new Set();
    this.running = {};
    this.message = {};
    cx.timer.every(60_000, (cx) => cx.notify());
    // `cc-tasks.list` and `cc-tasks.notes` (a key, or `herdr-app do`) fold and unfold a pane, as its header does.
    if (this.role === "list") cx.spawn(async (cx) => {
      for (;;) { const c = await nextCommand(); if (c in PANES) togglePane(c); cx.notify(); }
    });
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

  // Ready and Merged are kept per task in shared "cc.stage"; In review is the absence of either. Tasks that are gone
  // (a closed tab, an issue its tracker finished) drop out here.
  move(task, stage, tasks) {
    const live = new Set(tasks.map((t) => t.key));
    const chosen = Object.fromEntries(Object.entries(shared("cc.stage") ?? {}).filter(([key]) => live.has(key) && key !== task.key));
    if (stage !== "review") chosen[task.key] = stage;
    setShared("cc.stage", chosen);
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
    const settings = shared("cc.settings") ?? {};
    const sources = ["linear", "jira", "github"].map((name) => ({ name, ...(settings[name] ?? {}), ...(shared(`cc.${name}`) ?? {}) }));
    const tasks = buildTasks({ linear: shared("cc.linear"), jira: shared("cc.jira"), github: shared("cc.github"),
      repos: shared("cc.repos")?.byCwd, chosen: shared("cc.stage") }, { agents: agents(), panes: panes(), spaces: spaces() });
    // The open task follows the tab you are in; a click on another holds until you change tabs.
    const tab = focused()?.tab ?? null, picked = shared("cc.tasks.picked");
    const open = (picked?.tab === tab && tasks.find((x) => x.key === picked.key)) || tasks.find((x) => x.agents.some((a) => a.tab === tab)) || null;
    const starting = new Set((shared("cc.start.jobs") ?? []).map((j) => `${j.item.provider}:${j.item.identifier}`));
    const stop = (_e, cx) => cx.stop_propagation();

    const button = (id, text, primary, action) => div().id(id).flex_none().px(9).py(3).rounded(5).text_size(11.5).font_medium().border_1()
      .border_color(primary ? t.solid : t.border).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .when(Boolean(action), (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); action(cx); }))
      .when(!action, (el) => el.opacity(0.5)).child(text);
    const icon = (id, path, tip, action) => div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted)
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); action(); }).child(svg(path).size(14));
    // A task's key (ENG-412, docs#57), which opens the issue or PR in the browser.
    const key = (item) => div().id(`key-${item.provider}-${item.identifier}`).flex_none().text_size(11).text_color(t.accent).cursor_pointer()
      .hover((s) => s.opacity(0.7)).tooltip(`Open in ${SOURCE[item.provider]}`).on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); exec("open", [item.url]); }).child(label(item));
    // A pane's header: a click anywhere on it but its buttons folds the pane, or opens it again.
    const head = (which, ...children) => h_flex().id(`cc-${which}-head`).h(HEADER).flex_none().pl(10).pr(6).gap(6).items_center().cursor_pointer()
      .on_click(() => togglePane(which))
      .child(svg(ICON(isFolded(which) ? "chevron-right" : "chevron-down")).size(11).flex_none().text_color(t.dim))
      .children(children);
    const heading = (text) => div().pt(4).text_size(10.5).font_medium().text_color(t.dim).child(text);
    const start = (task) => starting.has(task.key) ? div().flex_none().text_size(11).text_color(t.dim).child("starting…")
      : button(`start-${task.key}`, task.agents.length ? "Start another" : "Start", false,
        () => openOverlay({ mod: "cc-start", kind: "dialog", width: 600, props: { item: task.item } }));

    const agentLine = (task, a) => h_flex().id(`ag-${task.key}-${a.address}`).gap(7).items_center().text_size(11.5).text_color(t.muted).cursor_pointer()
      .hover((s) => s.text_color(t.foreground)).on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); run("space.select", { id: a.space }); run("tab.select", { id: a.tab }); run("pane.focus", { terminal: a.address }); })
      .child(a.status === "working" ? svg(ICON("spinner")).size(11).flex_none().text_color(t.working).spin(900)
        : div().size(7).mx(2).flex_none().rounded(4).bg(t[a.status] ?? t.dim))
      // An agent that is its own task has its name as the title already.
      .when(Boolean(task.item) || a.label !== task.title, (el) => el.child(div().flex_none().max_w(200).truncate().child(a.label)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(a.spaceName))
      .child(div().flex_none().text_color(a.status === "blocked" ? t.blocked : a.status === "done" ? t.done : t.dim).child(AGENT[a.status] ?? a.status));

    const prLine = (task, pr) => {
      const parts = [PR_STATE[pr.state], pr.state === "open" || pr.state === "draft" ? PR_CI[pr.ci] : null, pr.state === "open" ? PR_REVIEW[pr.review] : null].filter(Boolean);
      return h_flex().id(`pr-${task.key}`).gap(7).items_center().text_size(11.5).text_color(t.muted).cursor_pointer()
        .hover((s) => s.text_color(t.foreground)).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); exec("open", [pr.url]); })
        .child(svg(ICON("git-compare")).size(11).flex_none())
        .child(div().flex_none().child(`#${pr.number}`))
        .children(parts.map(([text, tone]) => div().flex_none().text_color(t[tone]).child(text)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(task.item?.provider === "review" ? `by ${pr.author}` : pr.title));
    };

    const detail = (task) => {
      const n = task.notes, files = n ? this.load(cx, n) : null, s = files?.summary, busy = n && this.running[n.key], said = n && this.message[n.key];
      const canRead = n?.agent && ["claude-code", "claude", "pi"].includes(n.agent.app);
      return v_flex().id("cc-task-open").flex_1().min_h(0).overflow_y_scrollbar().px(12).pb(12).gap(8)
        .when(Boolean(task.item?.description) && !task.agents.length, (el) => el.child(div().text_size(12).text_color(t.muted).child(`${task.item.description.trim().slice(0, 280)}…`)))
        .child(h_flex().gap(6).flex_wrap()
          .when(Boolean(task.item), (el) => el.child(button(`open-${task.key}`, `Open in ${SOURCE[task.item.provider]}`, false, () => exec("open", [task.item.url]))).child(start(task)))
          .when(Boolean(n), (el) => el
            .child(button(`notes-${task.key}`, "Open notes", false, (cx) => this.script(cx, n, "notes", { root: n.root, file: n.file, section: n.section, heading: n.heading })))
            .child(button(`sum-${task.key}`, busy === "summarize" ? "Summarizing…" : "Summarize", false, busy || !canRead ? null
              : (cx) => this.script(cx, n, "summarize", { root: n.root, key: n.key, file: n.file, section: n.section, title: task.title, branch: n.agent.branch,
                agent: n.agent.app, cwd: n.agent.cwd, terminal: n.agent.address }, 240_000)))
            .when(Boolean(s), (el) => el.child(button(`clear-${task.key}`, "Clear", false, busy ? null : (cx) => this.script(cx, n, "clear", { root: n.root, key: n.key }))))))
        .when(Boolean(task.movable), (el) => el.child(h_flex().gap(6).items_center().text_size(11.5).text_color(t.dim).child("Move to")
          .children(STAGES.filter(([id]) => MANUAL.includes(id)).map(([id, name]) => {
            const on = task.stage === id;
            return div().id(`mv-${task.key}-${id}`).px(7).py(2).rounded(5).border_1().border_color(on ? t.accent : t.border).text_color(on ? t.accent : t.muted)
              .cursor_pointer().hover((st) => st.bg(t.hover)).on_mouse_down("left", stop)
              .on_click((_e, cx) => { cx.stop_propagation(); this.move(task, id, tasks); cx.notify(); }).child(name);
          }))))
        .when(Boolean(said) || (Boolean(n) && !canRead), (el) => el.child(div().text_size(11).text_color(said?.error ? t.blocked : t.dim)
          .child(said?.text ?? "Summarize reads Claude Code and pi transcripts only")))
        .when(Boolean(files?.notes), (el) => el.child(heading("YOUR NOTES")).child(v_flex().gap(2)
          .children(files.notes.split("\n").filter((l) => l.trim()).map((l) => div().text_size(12).text_color(/^#/.test(l) ? t.muted : t.foreground).child(l.replace(/^#+\s*/, ""))))))
        .when(Boolean(s), (el) => el
          .child(heading(`GOAL · summarized ${ago(s.updatedAt)}`)).child(div().text_size(12).child(s.goal))
          .when(Boolean(s.steps?.length), (el) => el.child(heading("PLAN")).child(v_flex().gap(2).children(s.steps.map((st) => h_flex().gap(7).items_start().text_size(12)
            .child(div().w(12).flex_none().text_color(t[STEP[st.state]?.[1] ?? "dim"]).child(STEP[st.state]?.[0] ?? "○"))
            .child(div().flex_1().min_w(0).text_color(st.state === "done" ? t.muted : t.foreground).child(st.text))))))
          .when(Boolean(s.decisions?.length), (el) => el.child(heading("DECISIONS AND ASSUMPTIONS")).child(v_flex().gap(4).children(s.decisions.map((d) => h_flex().gap(7).items_start().text_size(12)
            .child(div().flex_none().mt(1).px(4).rounded(4).bg(t.raised).text_size(9.5).font_semibold().text_color(t[KIND[d.kind]?.[1] ?? "muted"]).child(KIND[d.kind]?.[0] ?? d.kind))
            .child(div().flex_1().min_w(0).child(d.text))))))
          .when(Boolean(s.notDone?.length), (el) => el.child(heading("NOT DONE OR RISKY")).child(v_flex().gap(2).children(s.notDone.map((r) => h_flex().gap(7).text_size(12)
            .child(div().flex_none().text_color(t.working).child("!")).child(div().flex_1().min_w(0).child(r)))))))
        .when(Boolean(n) && !files?.notes && !s && !said, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("No notes or summary yet. Open notes to write yours; Summarize reads the agent's transcript.")))
        .when(!n, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("Notes and a summary come with an agent on this computer, in a git repo.")));
    };

    if (this.role === "notes") {
      return v_flex().id("cc-task-notes").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12.5)
        .child(head("notes",
          ...(open?.item ? [key(open.item)] : []),
          div().flex_1().min_w(0).truncate().when(Boolean(open), (el) => el.font_medium()).when(!open, (el) => el.text_color(t.dim))
            .child(open?.title ?? "Notes and summary")))
        .when(!isFolded("notes"), (el) => el.child(open ? detail(open)
          : div().px(12).text_size(11.5).text_color(t.dim).child("The task of the tab you are in shows here, or the one you click in the list.")));
    }

    const row = (task) => {
      const { item } = task, on = open === task, pri = PRIORITY[item?.priority], when = due(item);
      return v_flex().id(`task-${task.key}`).w_full().px(12).py(7).gap(4).cursor_pointer()
        .when(on, (el) => el.bg(t.raised)).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click(() => { setShared("cc.tasks.picked", { key: task.key, tab }); if (isFolded("notes")) togglePane("notes"); })
        .child(h_flex().gap(7).items_center()
          .when(Boolean(item), (el) => el.child(key(item)))
          .when(item?.provider === "review", (el) => el.child(div().flex_none().px(4).rounded(4).bg(t.raised).text_size(9.5).font_semibold().text_color(t.working).child("REVIEW")))
          .child(div().flex_1().min_w(0).text_size(12.5).truncate().child(task.title))
          .when(Boolean(pri), (el) => el.child(div().flex_none().text_size(11).text_color(t[pri[1]]).child(pri[0])))
          .when(Boolean(when), (el) => el.child(div().flex_none().text_size(11).text_color(t[when.tone]).child(when.label)))
          .when(Boolean(item) && !task.agents.length && !on, (el) => el.child(start(task))))
        .children(task.agents.map((a) => agentLine(task, a)))
        .when(Boolean(task.pr), (el) => el.child(prLine(task, task.pr)));
    };

    // No pill on shows everything; with some on, only their tasks. A source that is turned off has no pill.
    const pills = FILTERS.filter(([id]) => settings[id]?.enabled !== false);
    const wanted = pills.filter(([id]) => this.filter.has(id)).map(([id]) => id);
    const shown = wanted.length ? tasks.filter((x) => wanted.includes(sourceOf(x))) : tasks;
    const pill = ([id, name]) => {
      const active = this.filter.has(id);
      return h_flex().id(`filter-${id}`).flex_none().h(22).px(8).gap(5).items_center().rounded(11).border_1().text_size(11.5).cursor_pointer()
        .border_color(active ? t.accent : t.border).text_color(active ? t.accent : t.muted).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (active) this.filter.delete(id); else this.filter.add(id);
          localStorage.setItem("filter", JSON.stringify([...this.filter]));
          cx.notify();
        })
        .child(name).child(div().text_color(t.dim).child(String(tasks.filter((x) => sourceOf(x) === id).length)));
    };

    const section = ([id, name]) => {
      const list = shown.filter((x) => x.stage === id), folded = Boolean(this.folded[id]);
      return [
        h_flex().id(`stage-${id}`).px(12).pt(10).pb(3).gap(6).items_center().text_size(11).cursor_pointer()
          .on_click((_e, cx) => { this.folded[id] = !folded; localStorage.setItem("folded", JSON.stringify(this.folded)); cx.notify(); })
          .child(svg(ICON(folded ? "chevron-right" : "chevron-down")).size(11).text_color(t.dim))
          .child(div().font_semibold().text_color(t.muted).child(name.toUpperCase()))
          .child(div().text_color(t.dim).child(String(list.length))),
        ...(folded ? [] : list.map(row)),
      ];
    };

    const running = sources.some((s) => s.running);
    const last = Math.max(0, ...sources.map((s) => s.at ?? 0));
    const notices = [
      settings.error && `command-center.json has an error: ${settings.error}`,
      // cc-sync tries a failed read again each minute: it is worth a line only once the list is getting old.
      ...sources.filter((s) => s.enabled && s.error && Date.now() - (s.at ?? 0) > 2 * (s.everyMin ?? 15) * 60_000).map((s) => `${SOURCE[s.name]}: ${s.error}`),
      ...sources.filter((s) => s.enabled && s.ready === false && !settings.demo).map((s) =>
        `${SOURCE[s.name]}: add ${s.name === "linear" ? "linear.apiKey" : "jira.site, email and apiToken"} in settings, or set enabled to false`),
    ].filter(Boolean);

    return v_flex().id("cc-tasks").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(12.5)
      .child(head("list",
        div().font_medium().child("Tasks"),
        div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(running ? "checking…" : last ? ago(last) : ""),
        icon("cc-refresh", "mods/cc-tasks/refresh.svg", "Check Linear, Jira and GitHub now", () => run("cc-sync.refresh")),
        icon("cc-settings", ICON("settings"), "Settings (command-center.json)", () => run("cc-sync.settings"))))
      .when(!isFolded("list"), (el) => el
        .children(notices.map((text) => div().flex_none().px(14).py(4).text_size(11.5).text_color(t.blocked).child(text)))
        .child(h_flex().flex_none().px(12).pt(2).pb(4).gap(5).flex_wrap().children(pills.map(pill)))
        .child(v_flex().id("cc-tasks-list").flex_1().min_h(0).overflow_y_scrollbar().pb(10).children(STAGES.flatMap(section))));
  }
}
