// The Tasks sidebar: Linear and Jira issues, GitHub issues, PRs that ask for your review and agents on nothing of
// the kind. One view at a time, picked in its header: the list, in stages, with the task of the pane you are in
// marked and scrolled to; or the details of one task (its agents, PR, your notes and a summary of the agent's work,
// from <repo>/.agents/tasks/). Clicking a task opens its details; moving to another pane shows that pane's task.
// cc-sync fetches; this reads shared state and Herdr's live data. With props { button: true } it is the Tasks button
// at the end of the tab row instead; with props { menu: {…} } a task's popup menu (its Move button, or a right
// click on it); with props { link: {…} } or { parent: {…} } the popup that links an agent to a task, or gives a
// task a parent; with props { create: {…} } the dialog that makes a ticket for an agent that has none.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { spaces, panes, agents, terminals, machines, focused, shared, setShared, theme, run, exec, hc, readTextFile, watchFolder, openOverlay, closeOverlay, appHome, props, layout, nextCommand } from "herdr";
import { STAGES, MANUAL, FILTERS, buildTasks, sourceOf, label } from "./tasks.js";

const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
const SCRIPT = () => `${appHome()}/mods/cc-tasks/cc-task.mjs`;
const SOURCE = { linear: "Linear", jira: "Jira", github: "GitHub", review: "GitHub" };
const STEP = { done: ["✓", "done"], now: ["◐", "working"], todo: ["○", "dim"] };
const KIND = { decision: ["DECISION", "accent"], assumption: ["ASSUMPTION", "working"], you_said: ["YOU SAID", "done"] };
const PRIORITY = { 1: ["Urgent", "blocked"], 2: ["High", "working"] };
const AGENT = { working: "working", blocked: "needs you", done: "finished", idle: "idle", offline: "offline" };
const PR_STATE = { open: ["Open", "accent"], draft: ["Draft", "dim"], merged: ["Merged", "done"], closed: ["Closed", "dim"] };
const PR_CI = { pass: ["checks ✓", "done"], fail: ["checks ✗", "blocked"], pending: ["checks …", "working"] };
const PR_REVIEW = { approved: ["approved", "done"], changes: ["changes requested", "blocked"], required: ["review required", "dim"] };
const STAGE_TONE = { progress: "working", review: "accent", ready: "ansi2", shipped: "ansi5", offline: "unknown", todo: "dim" };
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
    // Red once it is overdue, green on the day, blue the day before; otherwise as the text around it.
    tone: days < 0 ? "blocked" : days === 0 ? "ansi2" : days === 1 ? "ansi4" : "dim" };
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

// Ready and Shipped are kept per task in shared "cc.stage"; In review is the absence of either. With `live` (the keys
// of the tasks there are), those of tasks that are gone (a closed tab, a finished issue) drop out.
// Each is kept with the time it was chosen, which is how it ends once an agent works again.
function setStage(key, stage, live) {
  const at = Date.now();
  const chosen = Object.fromEntries(Object.entries(shared("cc.stage") ?? {}).filter(([k]) => k !== key && (!live || live.has(k)))
    .map(([k, v]) => [k, typeof v === "string" ? { stage: v, at } : v]));
  if (stage !== "review") chosen[key] = { stage, at };
  setShared("cc.stage", chosen);
}

// An agent belongs to the task its terminal's `cc.task` label names (a key as the sidebar shows it, or "none"),
// else to the one its branch names. The label is the terminal's own, so it lasts as long as the agent, every Herdr
// window sees it, and an agent can set it itself: hc label $HC_TERMINAL_ID cc.task=SC-1234
const LINK = "cc.task";
// An issue's labels as { name, color }; what was fetched before labels had colours is bare names.
const labelsOf = (item) => (item?.labels ?? []).map((l) => (typeof l === "string" ? { name: l, color: null } : l));
const linkTo = (agent) => openOverlay({ mod: "cc-tasks", kind: "popup", width: 360, height: 330,
  props: { link: { address: agent.address, name: agent.label, current: agent.link } } });

// A task's parent is kept in shared "cc.parents" ({ <child's key>: <parent's key> }); with `live`, the entries of
// tasks that are gone drop out.
function setParent(key, parent, live) {
  const next = Object.fromEntries(Object.entries(shared("cc.parents") ?? {}).filter(([child, p]) => child !== key && (!live || (live.has(child) && live.has(p)))));
  if (parent) next[key] = parent;
  setShared("cc.parents", next);
}
// of: { key, title, current }, the task and its parent's key now ("" for none).
const parentOf = (of) => openOverlay({ mod: "cc-tasks", kind: "popup", width: 360, height: 330, props: { parent: of } });

// A ticket for a task that is only an agent: drafted from that agent's transcript, made by cc-sync.
const createFor = (task) => {
  const agent = task.notes?.agent ?? task.agents[0];
  return { address: agent.address, name: agent.label, app: agent.app, cwd: agent.cwd, title: task.title, root: task.notes?.root ?? null, key: task.notes?.key ?? null };
};
const createTicket = (create) => openOverlay({ mod: "cc-tasks", kind: "dialog", width: 640, props: { create } });
const TYPES = ["Story", "Task", "Bug", "Chore"];

function allTasks() {
  const settings = shared("cc.settings") ?? {};
  const links = Object.fromEntries(terminals().filter((x) => x.labels?.[LINK]).map((x) => [x.address, x.labels[LINK]]));
  return buildTasks({ linear: shared("cc.linear"), jira: shared("cc.jira"), github: shared("cc.github"),
    repos: shared("cc.repos")?.byCwd, chosen: shared("cc.stage"), ignore: settings.ignore, parents: shared("cc.parents") },
    { agents: agents(), panes: panes(), spaces: spaces(), links, offline: machines().filter((m) => m.name && m.layout === "unavailable").map((m) => m.name) });
}

export default class Tasks extends View {
  init(_props, cx) {
    this.role = props()?.button ? "button" : props()?.menu ? "menu" : props()?.link || props()?.parent ? "pick" : props()?.create ? "create" : "panel";
    if (this.role === "create") this.initCreate(cx);
    if (this.role === "pick") {
      this.query = "";
      this.at = 0;
      this.scroll = ScrollHandle.new();
      this.search = InputState.new({ placeholder: "Search tasks · SC-123 or text" });
      this.search.on("change", (_e, cx) => { this.query = this.search.value().trim().toLowerCase(); this.at = 0; cx.notify(); });
      this.search.on("submit", (_e, cx) => this.choose(cx, this.choices()[this.at]));
      this.search.focus();
    }
    if (this.role !== "panel") return;
    this.view = localStorage.getItem("view") === "details" ? "details" : "list";
    this.folded = JSON.parse(localStorage.getItem("folded") ?? "{}");
    this.closedParents = new Set(JSON.parse(localStorage.getItem("closedParents") ?? "[]"));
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

  // fish refuses `exec` where Herdr runs a tab's program, so quitting the editor leaves a shell in the tab.
  edit(file, folder, name) {
    const editor = (shared("cc.settings")?.notes?.editor ?? "").trim().split(/\s+/).filter(Boolean);
    run("terminal.open", { argv: [...(editor.length ? editor : ["nvim"]), file], folder, place: "tab", name });
  }

  // The Create ticket dialog: where the ticket goes (what settings name, else what was used last, else for Jira the
  // project most of your sprint is in), and a title and description that are drafted as it opens.
  initCreate(cx) {
    const settings = shared("cc.settings") ?? {};
    let last = {};
    try { last = JSON.parse(localStorage.getItem("ticket")) ?? {}; } catch {}
    const projects = {};
    for (const issue of shared("cc.jira")?.issues ?? []) { const key = issue.identifier.split("-")[0]; projects[key] = (projects[key] ?? 0) + 1; }
    const usual = Object.entries(projects).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
    this.targets = ["linear", "jira"].filter((name) => settings[name]?.enabled !== false && settings[name]?.ready);
    this.provider = this.targets.includes(last.provider) ? last.provider : this.targets[0] ?? null;
    this.team = InputState.new({ placeholder: "ENG", value: settings.create?.linear?.team || last.team || "" });
    this.project = InputState.new({ placeholder: "SC", value: settings.create?.jira?.project || last.project || usual });
    this.type = InputState.new({ placeholder: "Task", value: last.type || settings.create?.jira?.type || "Task" });
    this.heading = InputState.new({ placeholder: "Title" });
    this.body = TextareaState.new({ rows: 13, placeholder: "Description" });
    for (const input of [this.team, this.project, this.type, this.heading]) input.on("change", (_e, cx) => cx.notify());
    this.handle = cx.focus_handle();
    cx.spawn(async () => setShared("cc.create.meta.request", { at: Date.now(), project: this.project.value().trim().toUpperCase() }));
    this.draft(cx);
  }

  // One run over the agent's transcript (cc-task.mjs draft), by the agent and model settings' ai.ticket names. It
  // fills only what you haven't written yourself.
  draft(cx) {
    if (this.drafting) return;
    const c = props().create;
    this.drafting = true;
    this.error = "";
    cx.spawn(async (cx) => {
      const r = await exec("node", [SCRIPT(), "draft", JSON.stringify({ agent: c.app, cwd: c.cwd, terminal: c.address, title: c.title, root: c.root, key: c.key, ai: shared("cc.settings")?.ai?.ticket })], { timeout: 240_000 })
        .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
      this.drafting = false;
      let made = null;
      try { made = r.code === 0 ? JSON.parse(r.stdout.trim().split("\n").pop()) : null; } catch {}
      if (!made) this.error = (r.stderr || r.stdout || "The draft failed").trim().split("\n").pop();
      else {
        if (!this.heading.value().trim()) this.heading.set_value(made.title);
        if (!this.body.value().trim()) this.body.set_value(made.description);
      }
      cx.notify();
    });
  }

  ticket() {
    const jira = this.provider === "jira";
    return { provider: this.provider, title: this.heading.value().trim(), description: this.body.value().trim(),
      ...(jira ? { project: this.project.value().trim().toUpperCase(), type: this.type.value().trim() } : { team: this.team.value().trim().toUpperCase() }) };
  }

  // Creating is cc-sync's: it has the tokens. The dialog stays until it says how it went, so a refusal keeps your text.
  send() {
    const ticket = this.ticket(), id = `${Date.now()}`;
    localStorage.setItem("ticket", JSON.stringify({ provider: ticket.provider, team: this.team.value().trim(), project: this.project.value().trim(), type: this.type.value().trim() }));
    setShared("cc.create.jobs", [...(shared("cc.create.jobs") ?? []), { id, at: Date.now(), address: props().create.address, ...ticket }]);
    this.sent = id;
    this.error = "";
  }

  creator(t) {
    const c = props().create, meta = shared("cc.create.meta") ?? {}, ticket = this.ticket(), jira = this.provider === "jira";
    const result = shared("cc.create.result");
    if (this.sent && result?.id === this.sent) {
      if (result.ok) { closeOverlay(props().overlay); return div(); }
      this.error = result.error;
      this.sent = null;
    }
    const ready = Boolean(this.provider && ticket.title && (jira ? ticket.project && ticket.type : ticket.team)) && !this.sent;
    const label = (text) => div().flex_none().text_size(12).text_color(t.muted).child(text);
    const field = (state, width) => Input.new(state).h(30).px(9).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12.5)
      .when(Boolean(width), (el) => el.w(width).flex_none()).when(!width, (el) => el.flex_1());
    const chip = (id, text, on, pick) => div().id(id).flex_none().px(8).py(4).rounded(6).border_1().text_size(12).cursor_pointer()
      .border_color(on ? t.accent : t.border).text_color(on ? t.accent : t.muted).hover((st) => st.bg(t.hover)).on_click((_e, cx) => { pick(); cx.notify(); }).child(text);
    const button = (id, text, primary, action, enabled = true) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).opacity(enabled ? 1 : 0.5)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((st) => st.opacity(enabled ? 0.88 : 0.5)).on_click((_e, cx) => { if (enabled) { action(cx); cx.notify(); } }).child(text);
    const types = jira && meta.jira?.project === ticket.project ? TYPES.filter((name) => meta.jira.types?.includes(name)) : [];

    return v_flex().id("cc-create").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .w_full().p(20).gap(10).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(16).font_semibold().child(`Create a ticket for ${c.name}`))
        .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")))
      .when(!this.targets.length, (el) => el.child(div().text_color(t.muted).child("Linear and Jira are off or have no token: add one in settings to create tickets there.")))
      .when(this.targets.length > 0, (el) => el
        .child(h_flex().gap(8).items_center().flex_wrap()
          .children(this.targets.map((name) => chip(`to-${name}`, SOURCE[name], this.provider === name, () => { this.provider = name; })))
          .when(!jira, (el) => el.child(label("Team")).child(field(this.team, 90))
            .children((meta.linear?.teams ?? []).slice(0, 6).map((team) => chip(`team-${team.key}`, team.key, ticket.team === team.key, () => this.team.set_value(team.key)))))
          .when(jira, (el) => el.child(label("Project")).child(field(this.project, 80)).child(label("Type")).child(field(this.type, 110))
            .children(types.map((name) => chip(`type-${name}`, name, ticket.type === name, () => this.type.set_value(name))))))
        .child(h_flex().child(field(this.heading)))
        .child(div().h(270).px(10).py(8).rounded(8).border_1().border_color(t.input).bg(t.background).child(Textarea.new(this.body).size_full().text_size(12.5)))
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).text_size(11.5).text_color(this.error ? t.blocked : t.dim).child(
            this.sent ? "Creating…" : this.drafting ? "Drafting from the agent's transcript…" : this.error
              || `It is assigned to you, and ${c.name} is linked to it. Nothing is sent until you press Create.`))
          .child(button("cc-redraft", "Draft again", false, (cx) => { this.heading.set_value(""); this.body.set_value(""); this.draft(cx); }, !this.drafting && !this.sent))
          .child(button("cc-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
          .child(button("cc-create-go", `Create in ${SOURCE[this.provider] ?? "…"}`, true, () => this.send(), ready))));
  }

  // What the popup offers, narrowed by what is typed. For an agent: its branch's task again, no task, or any issue
  // or PR; `value` is what the label is set to. For a task: no parent, or any other task that is nobody's child;
  // `value` is the parent's key.
  choices() {
    const tasks = allTasks(), of = props().parent;
    const matches = (x) => !this.query || `${x.item ? `${label(x.item)} ${x.item.identifier}` : ""} ${x.title}`.toLowerCase().includes(this.query);
    const found = tasks.filter((x) => (of ? x.key !== of.key && !x.parent : x.item) && matches(x))
      .map((x) => ({ value: of ? x.key : x.item.identifier, key: x.item ? label(x.item) : "", title: x.title }));
    if (this.query) return found;
    return [...(of ? [{ value: "", title: "No parent" }] : [{ value: "", title: "By its branch (automatic)" }, { value: "none", title: "No task: on its own" }]), ...found];
  }

  // A label is set before the popup goes: closing it stops what this copy has under way.
  choose(cx, choice) {
    if (!choice || this.busy) return;
    if (props().parent) {
      const tasks = allTasks(), child = tasks.find((x) => x.key === props().parent.key)?.item, parent = tasks.find((x) => x.key === choice.value)?.item;
      setParent(props().parent.key, choice.value, new Set(tasks.map((x) => x.key)));
      // Two issues of one tracker: cc-sync sets it there as well, where the sidebar reads it back from. Jira takes
      // a parent only one level up, so anything else stays here. "No parent" clears the one the tracker has.
      const there = child && (child.provider === "linear" || child.provider === "jira")
        && (choice.value ? parent?.provider === child.provider && (child.provider !== "jira" || (parent.level ?? 0) === (child.level ?? 0) + 1) : Boolean(child.parent));
      if (there) setShared("cc.parent.jobs", [...(shared("cc.parent.jobs") ?? []),
        { id: `${Date.now()}`, provider: child.provider, child: child.identifier, parent: choice.value ? parent.identifier : null }]);
      return closeOverlay(props().overlay);
    }
    this.busy = true;
    cx.notify();
    cx.spawn(async () => {
      await hc(["label", props().link.address, `${LINK}=${choice.value}`]).catch(() => null);
      closeOverlay(props().overlay);
    });
  }

  // The popup that links an agent to a task, or gives a task a parent: type to search, ↑ ↓ and Enter or a click to
  // choose.
  picker(t) {
    const of = props().parent, { name, current } = of ?? props().link, choices = this.choices();
    this.at = Math.max(0, Math.min(this.at, choices.length - 1));
    const linked = (c) => (of ? current === c.value : (current ?? "") === c.value.toLowerCase() || (Boolean(c.key) && current === c.key.toLowerCase()));
    return v_flex().id("cc-link").size_full().p(8).gap(6).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if ((e.key === "down" || e.key === "up") && choices.length) {
          this.at = (this.at + (e.key === "down" ? 1 : choices.length - 1)) % choices.length;
          this.scroll.scroll_to_item(this.at);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(div().px(2).text_size(11.5).text_color(t.dim).truncate().child(this.busy ? "Linking…" : of ? `Parent of ${of.title}` : `Link ${name} to`))
      .when(Boolean(of), (el) => el.child(div().px(2).text_size(11).text_color(t.dim).child("Set in Linear or Jira too when both are issues there and it allows it.")))
      .child(Input.new(this.search).flex_none().h(30).px(9).rounded(7).border_1().border_color(t.accent).bg(t.background).text_size(12.5))
      .child(v_flex().id("cc-link-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(choices.map((c, n) => h_flex().id(`link-${n}`).h(30).px(8).gap(8).rounded(7).items_center().flex_none().cursor_pointer()
          .when(n === this.at, (el) => el.bg(t.selected)).when(n !== this.at, (el) => el.hover((st) => st.bg(t.hover)))
          .on_click((_e, cx) => this.choose(cx, c))
          .when(Boolean(c.key), (el) => el.child(div().flex_none().text_size(11).text_color(t.accent).child(c.key)))
          .child(div().flex_1().min_w(0).truncate().when(!c.key, (el) => el.text_color(t.muted)).child(c.title))
          .when(linked(c), (el) => el.child(svg(ICON("check")).size(13).flex_none().text_color(t.muted)))))
        .when(!choices.length, (el) => el.child(div().p(8).text_color(t.dim).child("No task matches."))));
  }

  // A task's right-click menu: Start and Open in the browser for an issue, or for an agent on no task linking it to
  // one and making it a ticket; a parent to set; the stages it can be moved to, the current one ticked.
  // menu: { key, stage, movable, item, agents, agent, create, parent }.
  menu(t) {
    const m = props().menu;
    // The action first: closing the popup stops what this copy has under way.
    const row = (id, mark, name, action, ticked) => h_flex().id(`menu-${id}`).h(30).px(9).gap(9).rounded(7).items_center().flex_none().cursor_pointer()
      .hover((st) => st.bg(t.selected)).on_click(() => { action(); closeOverlay(props().overlay); })
      .child(div().w(14).flex_none().flex().justify_center().child(mark)).child(div().flex_1().child(name))
      .when(Boolean(ticked), (el) => el.child(svg(ICON("check")).size(13).flex_none().text_color(t.muted)));
    const actions = m.item ? [
      row("start", svg(ICON("plus")).size(13).text_color(t.muted), m.agents ? "Start another…" : "Start work…",
        () => openOverlay({ mod: "cc-start", kind: "dialog", width: 600, props: { item: m.item } })),
    ] : m.agent ? [
      row("link", svg(ICON("git-branch")).size(13).text_color(t.muted), "Link to a task…", () => linkTo(m.agent)),
      row("create", svg(ICON("square-pen")).size(13).text_color(t.muted), "Create a ticket…", () => createTicket(m.create)),
    ] : [];
    if (m.parent) actions.push(row("parent", svg(ICON("layers")).size(13).text_color(t.muted), m.parent.current ? "Change parent…" : "Set parent…", () => parentOf(m.parent)));
    // Opening it in the browser comes after what acts on the task.
    if (m.item) actions.push(row("browse", svg("mods/cc-tasks/open.svg").size(13).text_color(t.muted), `Open in ${SOURCE[m.item.provider]}`, () => exec("open", [m.item.url])));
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
    if (this.role === "pick") return this.picker(t);
    if (this.role === "create") return this.creator(t);
    const settings = shared("cc.settings") ?? {};
    const sources = ["linear", "jira", "github"].map((name) => ({ name, ...(settings[name] ?? {}), ...(shared(`cc.${name}`) ?? {}) }));
    const tasks = allTasks();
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
    // An issue's label as its tracker has it: a dot in its colour (Jira's have none) and its name.
    const tag = (l, n) => h_flex().id(`tag-${n}-${l.name}`).flex_none().max_w(110).h(16).px(5).gap(4).items_center().rounded(8).border_1().border_color(t.border).text_size(10.5).text_color(t.muted)
      .child(div().size(6).flex_none().rounded(3).bg(l.color ?? t.dim)).child(div().min_w(0).truncate().child(l.name));
    const badge = (text) => div().flex_none().px(5).rounded(4).border_1().border_color(t.border).text_size(10.5).text_color(t.dim).child(String(text));
    const dot = (tone) => div().size(8).flex_none().rounded(4).bg(t[tone] ?? t.dim);
    // The most urgent thing about a task's agents, as its mark: a spinner while one works, else a dot in the colour
    // of what needs you, else of its stage. A child's is its own (To do without agents, In review with idle ones),
    // whatever stage its parent has taken it to.
    // A parent's is its whole family's: its own agents and its children's.
    const state = (task) => URGENT.find((status) => (task.family ?? task.agents).some((a) => !a.offline && a.status === status)) ?? null;
    const tone = (task) => state(task) ?? STAGE_TONE[task.own ?? task.stage];
    const mark = (task) => state(task) === "working" ? svg(ICON("spinner")).size(10).flex_none().text_color(t.working).spin(900) : dot(tone(task));
    // A task's key (ENG-412, docs#57), which opens the issue or PR in the browser.
    const key = (item, tone) => div().id(`key-${item.provider}-${item.identifier}`).flex_none().text_size(11).text_color(t[tone]).cursor_pointer()
      .hover((s) => s.text_color(t.accent)).tooltip(`Open in ${SOURCE[item.provider]}`).on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); browse(item.url); }).child(label(item));
    const prBits = (pr) => [PR_STATE[pr.state], pr.state === "open" || pr.state === "draft" ? PR_CI[pr.ci] : null, pr.state === "open" ? PR_REVIEW[pr.review] : null].filter(Boolean);

    const tab = (view, name, count) => {
      const on = this.view === view;
      return h_flex().id(`view-${view}`).h(26).px(11).gap(6).flex_none().items_center().rounded(13).border_1().cursor_pointer()
        .border_color(on ? t.selected : t.border).when(on, (el) => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.show(view); cx.notify(); })
        .child(div().font_medium().child(name)).when(count !== undefined, (el) => el.child(div().text_color(t.dim).child(String(count))));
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

    if (this.view === "details") return root(open ? this.details(cx, t, open, tasks, { icon, badge, dot, mark, key, tag, prBits, browse, go, stop, starting, at })
      : div().p(20).text_color(t.dim).child("Click a task in the list, or go to a pane with an agent, to see it here."));

    // No pill on shows everything; with some on, only their tasks. A source that is turned off has no pill.
    const pills = FILTERS.filter(([id]) => settings[id]?.enabled !== false);
    const wanted = pills.filter(([id]) => this.filter.has(id)).map(([id]) => id);
    const match = (x) => (!wanted.length || wanted.includes(sourceOf(x)))
      && (!this.query || `${x.item ? label(x.item) : ""} ${x.item?.identifier ?? ""} ${x.title}`.toLowerCase().includes(this.query));
    // A family shows together: a parent with the children that match, a child with the parent that does.
    const shown = tasks.filter((x) => match(x) || (x.parent && match(x.parent)) || x.children.some(match));
    const pill = ([id, name]) => {
      const on = this.filter.has(id);
      return h_flex().id(`filter-${id}`).flex_none().h(24).px(10).gap(6).items_center().rounded(12).border_1().text_size(12).cursor_pointer()
        .border_color(on ? t.selected : t.border).when(on, (el) => el.bg(t.selected)).text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (on) this.filter.delete(id); else this.filter.add(id);
          localStorage.setItem("filter", JSON.stringify([...this.filter]));
          cx.notify();
        })
        .child(name).child(div().text_color(t.dim).child(String(tasks.filter((x) => sourceOf(x) === id).length)));
    };

    // Two lines: what it is, then who is on it and how its PR stands, with its key at the end.
    // last: for a child, whether it is the last of its parent's shown here, where the guide line ends.
    const row = (task, last) => {
      // A folded parent stands in for its children: it is marked when the active task is one of them.
      const kids = task.children.length, folded = this.closedParents.has(task.key);
      // A parent's mark folds and unfolds its children, as the count at the end of its row does: under the pointer it
      // is a chevron in the mark's own colour (pointing right while they are folded away), and the mark again once
      // the pointer leaves.
      const chevron = kids > 0 && this.overMark === task.key;
      const fold = (_e, cx) => {
        cx.stop_propagation();
        if (folded) this.closedParents.delete(task.key); else this.closedParents.add(task.key);
        localStorage.setItem("closedParents", JSON.stringify([...this.closedParents]));
        cx.notify();
      };
      const guide = () => div().absolute().left(30).w(1).bg(t.border);
      const { item, prs } = task, on = active === task || (folded && task.children.includes(active)), status = state(task), pri = PRIORITY[item?.priority], when = due(item);
      const first = task.agents[0];
      const tags = labelsOf(item), room = 2 - (prs.length ? 1 : 0) - (status === "blocked" || status === "done" ? 1 : 0);
      const who = task.agents.length > 1 ? `${task.agents.length} agents · ${first.spaceName}`
        : first ? [first.label !== task.title && first.label, first.spaceName].filter(Boolean).join(" · ")
        : item.provider === "review" ? `Review asked by ${item.author}` : [item.state, item.project || item.repo].filter(Boolean).join(" · ");
      // A right click opens what the task has: Start and Open in the browser for an issue, linking and a new ticket
      // for an agent on no task, a parent to set, the stages for one that can be moved by hand.
      const menu = () => {
        const movable = Boolean(task.movable), agent = item ? null : first;
        // A task with children of its own can't be given a parent: two levels at most.
        const parent = kids ? null : { key: task.key, title: task.title, current: task.parent?.key ?? "" };
        const above = (item || agent ? 2 : 0) + (parent ? 1 : 0), rows = above + (movable ? 3 : 0);
        if (rows) openOverlay({ mod: "cc-tasks", kind: "popup", width: 190, height: rows * 30 + 10 + (above && movable ? 9 : 0),
          props: { menu: { key: task.key, stage: task.stage, movable, item, agents: task.agents.length, parent,
            agent: agent && { address: agent.address, label: agent.label, link: agent.link }, create: agent && createFor(task) } } });
      };
      // Its mark stands under the dot of its stage's heading (past the chevron); a child's a step further in, at
      // the end of a line that comes down from its parent's mark and turns to it.
      return v_flex().id(`task-${task.key}`).relative().flex_none().mx(8).pl(task.parent ? 39 : 21).pr(8).py(6).gap(2).rounded(8).cursor_pointer()
        .when(kids > 0 && !folded && task.children.some((child) => shown.includes(child)), (el) => el.child(guide().top(27).bottom(0)))
        .when(Boolean(task.parent), (el) => el
          .child(last ? guide().top(0).h(10) : guide().top(0).bottom(0))
          .child(div().absolute().left(30).top(9).w(10).h(8).border_l(1).border_b(1).rounded_bl(6).border_color(t.border)))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); menu(); })
        .when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => {
          this.picked = task.key;
          this.show("details");
          // Its first agent's pane comes forward, unless you are already in a pane of one of its agents.
          if (task.agents.length && !task.agents.some((a) => a.address === at?.terminal)) go(task.agents[0]);
          cx.notify();
        })
        .child(h_flex().h(22).gap(4).items_center()
          .child(div().id(`mark-${task.key}`).w(18).h(22).flex_none().flex().items_center().justify_center()
            .when(kids > 0, (el) => el.cursor_pointer().tooltip(folded ? `Show its ${kids} subtask${kids === 1 ? "" : "s"}` : "Hide its subtasks")
              .on_hover((over, cx) => {
                if (over) this.overMark = task.key; else if (this.overMark === task.key) this.overMark = null;
                cx.notify();
              })
              .on_mouse_down("left", stop).on_click(fold))
            .child(chevron ? svg(ICON(folded ? "chevron-right" : "chevron-down")).size(12).text_color(t[tone(task)] ?? t.dim) : mark(task)))
          .child(div().id(`title-${task.key}`).flex_1().min_w(0).truncate().text_size(13).font_medium().tooltip(task.title).child(task.title))
          // How many children it has, with a chevron that says whether they are shown; it folds them as the mark does.
          .when(kids > 0, (el) => el.child(h_flex().id(`fold-${task.key}`).flex_none().h(20).px(5).gap(3).items_center().rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
            .hover((st) => st.bg(t.raised).text_color(t.foreground)).tooltip(folded ? "Show its subtasks" : "Hide its subtasks").on_mouse_down("left", stop).on_click(fold)
            .child(String(kids)).child(svg(ICON(folded ? "chevron-right" : "chevron-down")).size(10))))
          .when(starting.has(task.key), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("starting…"))))
        .child(h_flex().pl(22).gap(8).items_center().text_size(11.5).text_color(t.dim)
          .child(div().id(`who-${task.key}`).flex_1().min_w(0).truncate().tooltip(task.agents.map((a) => a.label).join(", ") || who).child(who))
          // Up to two of its labels, one fewer for each of a PR and a status the line also has to hold, the rest as a
          // count; all of them are in its details.
          .children(tags.slice(0, room).map((l) => tag(l, task.key)))
          .when(room > 0 && tags.length > room, (el) => el.child(div().id(`tags-${task.key}`).flex_none().tooltip(tags.map((l) => l.name).join(", ")).child(`+${tags.length - room}`)))
          .when(status === "blocked" || status === "done", (el) => el.child(div().flex_none().text_color(t[status]).child(AGENT[status])))
          .when(task.stage === "offline", (el) => el.child(div().flex_none().child(`${task.agents[0].machine} is offline`)))
          // One PR with its state and checks; several with a mark each (checks while open, else the state).
          .children(prs.slice(0, 2).map((pr) => h_flex().id(`prn-${task.key}-${pr.number}`).flex_none().gap(4).tooltip(pr.title).child(`#${pr.number}`)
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
      // How many of its tasks have an agent of their own waiting for you (a parent is not counted for its children).
      const waiting = list.filter((x) => x.agents.some((a) => a.status === "blocked")).length;
      // Offline is there only while something is.
      if (id === "offline" && !list.length) return;
      rows.push({ el: h_flex().id(`stage-${id}`).flex_none().h(32).mx(8).mt(n > 0 ? 6 : 8).mb(2).px(8).gap(7).items_center().rounded(8).text_size(12.5).cursor_pointer().bg(t.raised)
        .on_click((_e, cx) => { this.folded[id] = !folded; localStorage.setItem("folded", JSON.stringify(this.folded)); cx.notify(); })
        .child(svg(ICON(folded ? "chevron-right" : "chevron-down")).size(11).flex_none().text_color(t.dim))
        .child(dot(STAGE_TONE[id])).child(div().font_medium().child(name)).child(div().text_color(t.dim).child(String(list.length)))
        .when(waiting > 0, (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(`${waiting} need${waiting === 1 ? "s" : ""} you`))) });
      if (!folded) list.forEach((task, i) => {
        if (task.parent && this.closedParents.has(task.parent.key)) return;
        rows.push({ task, el: row(task, list[i + 1]?.parent !== task.parent) });
      });
    });
    if (this.reveal && active) {
      const index = rows.findIndex((r) => r.task === active || (r.task && this.closedParents.has(r.task.key) && r.task.children.includes(active)));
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

    // With one agent, linking it to a task is offered in the heading; with several, by a right click on one.
    const start = [
      ...(task.agents.length === 1 ? [action("link", "Link to task…", () => linkTo(task.agents[0]))] : []),
      ...(!item && task.agents.length ? [action("create", "Create ticket…", () => createTicket(createFor(task)))] : []),
      ...(!item ? [] : [ui.starting.has(task.key) ? action("starting", "starting…", null)
        : action("start", task.agents.length ? "Start another" : "Start work", () => openOverlay({ mod: "cc-start", kind: "dialog", width: 600, props: { item } }))]),
    ];
    // With several agents, the one of the pane you are in (else of the tab you are in) is marked as the list marks
    // the active task.
    const mine = task.agents.length > 1 && (task.agents.find((a) => a.address === ui.at?.terminal) ?? task.agents.find((a) => a.tab === ui.at?.tab));
    const agentRows = task.agents.map((a) => h_flex().id(`ag-${task.key}-${a.address}`).flex_none().mx(8).px(4).py(4).gap(8).items_center().rounded(7).cursor_pointer()
      .when(a === mine, (el) => el.bg(t.selected)).when(a !== mine, (el) => el.hover((st) => st.bg(t.hover)))
      .on_click(() => ui.go(a)).on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); linkTo(a); })
      .tooltip([a.label, a.spaceName, a.branch, a.link && `linked to ${a.link} by hand`].filter(Boolean).join(" · "))
      .child(div().w(10).flex_none().flex().justify_center().child(a.offline ? ui.dot("unknown")
        : a.status === "working" ? svg(ICON("spinner")).size(10).text_color(t.working).spin(900) : ui.dot(a.status === "idle" ? "dim" : a.status)))
      .child(div().flex_none().max_w(190).truncate().child(a.label))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child([a.spaceName, a.branch].filter(Boolean).join(" · ")))
      .when(Boolean(a.pr), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.muted).child(`#${a.pr.number}`)))
      .child(div().flex_none().text_size(11.5).text_color(a.offline ? t.dim : a.status === "blocked" ? t.blocked : a.status === "done" ? t.done : t.dim)
        .child(a.offline ? AGENT.offline : AGENT[a.status] ?? a.status)));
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
        .when(labelsOf(item).length > 0, (el) => el.child(h_flex().pl(18).gap(5).flex_wrap().children(labelsOf(item).map((l) => ui.tag(l, "details")))))
        // Its parent, which it stands with; a task with children of its own can't have one.
        .when(!task.children.length, (el) => el.child(h_flex().pl(18).gap(8).items_center().text_size(11.5).text_color(t.dim)
          .when(Boolean(task.parent), (el) => el.child("Part of").child(h_flex().id(`parent-${task.key}`).flex_1().min_w(0).gap(6).cursor_pointer()
            .tooltip([task.parent.item && label(task.parent.item), task.parent.title, !task.parentTracked && "(set here, not in the tracker)"].filter(Boolean).join(" "))
            .hover((st) => st.opacity(0.75)).on_click((_e, cx) => { this.picked = task.parent.key; cx.notify(); })
            .when(Boolean(task.parent?.item), (el) => el.child(div().flex_none().text_color(t.accent).child(label(task.parent.item))))
            .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(task.parent?.title ?? ""))))
          .when(!task.parent, (el) => el.child(div().flex_1()))
          .child(action("parent", task.parent ? "Change parent…" : "Set parent…", () => parentOf({ key: task.key, title: task.title, current: task.parent?.key ?? "" })))))
        .child(v_flex().px(10).py(8).gap(7).rounded(8).bg(t.raised).text_size(12)
          .child(h_flex().gap(8).items_center()
            .child(ui.dot(STAGE_TONE[task.stage])).child(div().font_medium().child(stage?.[1] ?? task.stage))
            .when(Boolean(task.needsYou), (el) => el.child(div().text_color(t.blocked).child("needs you")))
            .when(Boolean(pri), (el) => el.child(div().text_color(t[pri[1]]).child(pri[0])))
            .when(Boolean(when), (el) => el.child(div().text_color(t[when.tone]).child(when.label))))
          .children(prs.map((pr) => h_flex().id(`pr-${task.key}-${pr.number}`).gap(7).items_center().cursor_pointer().hover((st) => st.opacity(0.75)).on_click(() => ui.browse(pr.url))
            .tooltip(`#${pr.number} ${pr.title}`)
            .child(svg(ICON("git-compare")).size(11).flex_none().text_color(t.dim)).child(div().flex_none().text_color(t.muted).child(`PR #${pr.number}`))
            .children(ui.prBits(pr).map(([text, tone]) => div().flex_none().text_color(t[tone]).child(text)))
            .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(item?.provider === "review" ? `by ${pr.author}` : pr.title))))
          .when(Boolean(task.parent), (el) => el.child(div().text_color(t.dim).child("It stands where its parent does.")))
          .when(Boolean(task.movable), (el) => el.child(h_flex().gap(6).items_center().text_color(t.dim).child("Move to")
            .children(STAGES.filter(([id]) => MANUAL.includes(id)).map(([id, name]) => {
              const on = task.stage === id;
              return div().id(`mv-${task.key}-${id}`).px(7).py(2).rounded(5).border_1().border_color(on ? t.accent : t.border).text_color(on ? t.accent : t.muted)
                .cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => { setStage(task.key, id, new Set(tasks.map((x) => x.key))); cx.notify(); }).child(name);
            }))))))
      .when(task.children.length > 0, (el) => el.child(section("subtasks", "Subtasks", task.children.length, [],
        task.children.map((child) => h_flex().id(`sub-${child.key}`).flex_none().mx(8).px(4).py(4).gap(8).items_center().rounded(7).cursor_pointer().tooltip(child.title)
          .hover((st) => st.bg(t.hover)).on_click((_e, cx) => { this.picked = child.key; cx.notify(); })
          .child(div().w(10).flex_none().flex().justify_center().child(ui.mark(child)))
          .child(div().flex_1().min_w(0).truncate().child(child.title))
          .when(child.agents.length > 0, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${child.agents.length} agent${child.agents.length === 1 ? "" : "s"}`)))
          .when(Boolean(child.item), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(label(child.item))))), true)))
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
            agent: n.agent.app, cwd: n.agent.cwd, terminal: n.agent.address, ai: shared("cc.settings")?.ai?.summary }, 240_000)),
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
