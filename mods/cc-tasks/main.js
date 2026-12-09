// What each task in the shown space is about: your notes, and a summary of the agent's work (goal, plan, decisions and
// assumptions, what's not done) that Summarize writes from the agent's transcript. Reads <repo>/.agents/tasks/; changes
// come from git.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, agents, shared, theme, run, exec, readTextFile, watchFolder, layout, appHome } from "herdr";

const STEP = { done: ["✓", "done"], now: ["◐", "working"], todo: ["○", "dim"] };
const SCRIPT = () => `${appHome()}/mods/cc-tasks/cc-task.mjs`;
const KIND = { decision: ["DECISION", "accent"], assumption: ["ASSUMPTION", "working"], you_said: ["YOU SAID", "done"] };

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "space";
function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
}
// The wall-clock time a summary was written: today just the time, else the day before it.
function at(ms) {
  const d = new Date(ms), now = new Date();
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return time;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return `yesterday ${time}`;
  const day = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === now.getFullYear() ? `${day} ${time}` : `${d.getFullYear()}/${day} ${time}`;
}
function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const f = find(child, id); if (f) return f; }
  return null;
}

// A tab's own section of the space's notes file ("## <tab>"), or the whole file for an issue's notes, without its title.
function notesSection(text, section) {
  if (!text) return "";
  if (!section) return text.replace(/^# .*\n?/, "").trim();
  const part = text.split(/\n(?=## )/).find((p) => p.startsWith(`## ${section}\n`));
  return (part ? part.slice(`## ${section}`.length) : "").trim();
}

// The Linear or Jira issue on the branch (a file of its own), else the space's file and a
// section for the tab.
function keyOf(branch, space, tab) {
  const issues = [...(shared("cc.linear")?.issues ?? []), ...(shared("cc.jira")?.issues ?? [])];
  const b = (branch ?? "").toLowerCase();
  const hit = b && issues.find((i) => b === (i.branchName ?? "").toLowerCase() || b.includes(i.identifier.toLowerCase()));
  if (hit) return { key: hit.identifier, issue: hit, file: `${hit.identifier}.md`, section: null, heading: `${hit.identifier}: ${hit.title}` };
  const teams = [...new Set(issues.map((i) => i.identifier.split("-")[0].toLowerCase()))].map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const m = b && teams.length ? b.match(new RegExp(`(?:^|[^a-z])(${teams.join("|")})-(\\d+)`)) : null;
  if (m) { const id = `${m[1].toUpperCase()}-${m[2]}`; return { key: id, issue: null, file: `${id}.md`, section: null, heading: id }; }
  return { key: `${slug(space.name)}--${slug(tab.name)}`, issue: null, file: `${slug(space.name)}.md`, section: tab.name, heading: space.name };
}

export default class Tasks extends View {
  init(_props, cx) {
    this.roots = {};
    this.summaries = {};
    this.changes = {};
    this.watching = new Set();
    this.running = {};
    this.clearing = {};
    this.message = {};
    this.selected = null;
    cx.timer.every(30_000, (cx) => { if (this.visible()) { this.loadChanges(cx, true); cx.notify(); } });
  }

  visible() {
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    return panel && !panel.hidden && body?.active === "tasks";
  }

  // Each tab of the shown space with its repo, branch and task key.
  tasks(cx) {
    const space = spaces().find((s) => s.active);
    if (!space) return { space: null, list: [] };
    const all = panes();
    const list = [];
    for (const tab of space.tabs) {
      const pane = all.find((p) => p.tab === tab.id && p.cwd && p.terminal);
      if (!pane) continue;
      if (!(pane.cwd in this.roots)) {
        this.roots[pane.cwd] = undefined;
        cx.spawn(async (cx) => {
          const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: pane.cwd, on: space.machine }).catch(() => null);
          this.roots[pane.cwd] = r?.code === 0 ? r.stdout.trim() : null;
          cx.notify();
        });
      }
      const root = this.roots[pane.cwd];
      if (!root) continue;
      const k = keyOf(pane.branch, space, tab);
      const agent = agents().find((a) => a.tab === tab.id);
      const agentCwd = agent && all.find((p) => p.pane === agent.pane)?.cwd;
      list.push({ ...k, tab, root, cwd: pane.cwd, agentCwd: agentCwd ?? pane.cwd, branch: pane.branch, agent, machine: space.machine });
    }
    return { space, list };
  }

  load(cx, task) {
    const dir = `${task.root}/.agents/tasks`;
    if (!this.watching.has(dir) && !task.machine) {
      this.watching.add(dir);
      cx.spawn(async (cx) => {
        for (;;) {
          // A repo with no notes folder yet can't be watched: look again in a while rather than at once.
          if (!(await watchFolder(dir).then(() => true, () => false))) await cx.sleep(30_000);
          for (const k of Object.keys(this.summaries)) if (this.summaries[k]?.dir === dir) delete this.summaries[k];
          cx.notify();
        }
      });
    }
    if (task.key in this.summaries) return;
    this.summaries[task.key] = { dir, loading: true };
    cx.spawn(async (cx) => {
      const [text, md] = await Promise.all([
        readTextFile(`${dir}/.summary/${task.key}.json`, { on: task.machine }).catch(() => null),
        readTextFile(`${dir}/${task.file}`, { on: task.machine }).catch(() => null),
      ]);
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = null; }
      this.summaries[task.key] = { dir, data, notes: notesSection(md, task.section) };
      cx.notify();
    });
  }

  loadChanges(cx, force) {
    const task = this.current;
    if (!task || (!force && this.changes[task.key])) return;
    this.changes[task.key] ??= { files: [], commits: 0 };
    cx.spawn(async (cx) => {
      const on = task.machine, cwd = task.cwd;
      // The branch's base: the remote's default branch, else a local main or master, else just uncommitted work.
      let base = "HEAD";
      for (const ref of ["origin/HEAD", "origin/main", "origin/master", "main", "master"]) {
        const r = await exec("git", ["merge-base", "HEAD", ref], { cwd, on }).catch(() => null);
        if (r?.code === 0 && r.stdout.trim()) { base = r.stdout.trim(); break; }
      }
      const diff = await exec("git", ["diff", "--numstat", base], { cwd, on }).catch(() => null);
      const log = await exec("git", ["rev-list", "--count", `${base}..HEAD`], { cwd, on }).catch(() => null);
      const files = (diff?.stdout ?? "").split("\n").filter(Boolean).map((l) => { const [a, d, path] = l.split("\t"); return { path, add: a, del: d }; });
      // New files git doesn't track yet count too: every line is an addition.
      const added = await exec("sh", ["-c", "git ls-files --others --exclude-standard -z | xargs -0 -r wc -l 2>/dev/null | grep -v ' total$'"], { cwd, on }).catch(() => null);
      for (const line of (added?.stdout ?? "").split("\n").filter(Boolean)) {
        const m = line.trim().match(/^(\d+)\s+(.+)$/);
        if (m) files.push({ path: m[2], add: m[1], del: "0" });
      }
      // Task notes are not code: never count them as changes.
      this.changes[task.key] = { files: files.filter((f) => !f.path.startsWith(".agents/")), commits: Number(log?.stdout.trim() ?? 0) || 0 };
      cx.notify();
    });
  }

  // Your notes in their own tab: the settings' editor on the file, with the tab's "## <tab>" section in it, and the
  // repo as the folder. `exec` replaces the shell Herdr starts programs under, so quitting the editor ends the
  // terminal and its tab instead of leaving a shell behind.
  openNotes(cx, task) {
    const dir = `${task.root}/.agents/tasks`;
    const editor = (shared("cc.settings")?.notes?.editor ?? "nvim").trim();
    const command = (editor || "nvim").split(/\s+/);
    const argv = command[0] === "exec" ? [...command] : ["exec", ...command];
    argv.push(`${dir}/${task.file}`);
    cx.spawn(async () => {
      if (task.machine) await exec("mkdir", ["-p", dir], { on: task.machine }).catch(() => null);
      else await exec("node", [SCRIPT(), "notes", JSON.stringify({ root: task.root, file: task.file, section: task.section, heading: task.heading })]).catch(() => null);
      run("terminal.open", { argv, folder: task.root, place: "tab", name: `Notes: ${task.file.replace(/\.md$/, "")}` });
    });
  }

  // A Haiku run over the tab's agent's transcript, since the last summary (cc-task.mjs summarize): up to three minutes.
  summarize(cx, task, title) {
    if (this.running[task.key] || this.clearing[task.key] || !task.agent) return;
    this.running[task.key] = true;
    delete this.message[task.key];
    cx.notify();
    const arg = JSON.stringify({ root: task.root, key: task.key, file: task.file, section: task.section, title, branch: task.branch,
      agent: task.agent.app ?? task.agent.program?.key, cwd: task.agentCwd, terminal: task.agent.address });
    cx.spawn(async (cx) => {
      const r = await exec("node", [SCRIPT(), "summarize", arg], { cwd: task.root, timeout: 240_000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
      delete this.running[task.key];
      const said = (r.code === 0 ? r.stdout : r.stderr || r.stdout || "Summarize failed").trim().split("\n").pop();
      if (said) this.message[task.key] = { text: said, error: r.code !== 0 };
      delete this.summaries[task.key];
      cx.notify();
    });
  }

  // Deletes the stored summary (cc-task.mjs clear), so the panel shows the notes alone until Summarize runs again.
  clear(cx, task) {
    if (this.running[task.key] || this.clearing[task.key] || !this.summaries[task.key]?.data) return;
    this.clearing[task.key] = true;
    delete this.message[task.key];
    this.summaries[task.key].data = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const arg = JSON.stringify({ root: task.root, key: task.key });
      const r = await exec("node", [SCRIPT(), "clear", arg]).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
      delete this.clearing[task.key];
      const said = (r.code === 0 ? r.stdout : r.stderr || r.stdout || "Couldn't clear the summary").trim().split("\n").pop();
      if (said) this.message[task.key] = { text: said, error: r.code !== 0 };
      delete this.summaries[task.key];
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    const { space, list } = this.tasks(cx);
    const activeTab = space?.tabs.find((x) => x.active);
    if (!list.some((x) => x.key === this.selected)) this.selected = (list.find((x) => x.tab.id === activeTab?.id) ?? list[0])?.key ?? null;
    const task = list.find((x) => x.key === this.selected) ?? null;
    if (task?.key !== this.current?.key) { this.current = task; this.loadChanges(cx, false); }
    this.current = task;
    for (const x of list) this.load(cx, x);
    const s = task ? this.summaries[task.key]?.data : null;
    const title = task ? task.issue?.title ?? s?.title ?? (task.section ? `${space.name} › ${task.tab.name}` : task.key) : "";
    const running = task && this.running[task.key];
    const clearing = task && this.clearing[task.key];
    const message = task && this.message[task.key];
    const notes = task ? this.summaries[task.key]?.notes : "";
    const changes = task ? this.changes[task.key] : null;
    const pr = task && (shared("cc.github")?.prs ?? []).find((p) => p.branch === task.branch);
    const snippet = task?.agent?.status === "blocked" ? (shared("cc.snippets") ?? {})[task.agent.address] : null;

    const label = (text, right) => h_flex().gap(8).items_center().pb(2)
      .child(div().text_size(11).font_medium().text_color(t.dim).child(text))
      .when(Boolean(right), (el) => el.child(div().flex_1()).child(right));
    const button = (id, text, primary, action) => div().id(id).flex_none().px(10).py(4).rounded(5).text_size(11.5).font_medium().border_1()
      .border_color(primary ? t.solid : t.border).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .when(Boolean(action), (el) => el.hover((st) => st.opacity(0.85)).on_click((_e, cx) => action(cx)))
      .when(!action, (el) => el.opacity(0.5)).child(text);
    const dot = (status) => status === "working" ? div().size(9).rounded(5).border_2().border_color(t.working)
      : div().size(8).rounded(4).bg(status ? t[status] : t.dim);

    const listRow = (x) => h_flex().id(`tk-${x.key}`).px(8).py(6).gap(8).items_center().rounded(6).text_size(12.5)
      .bg(x.key === this.selected ? t.selected : t.background).hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => { this.selected = x.key; cx.notify(); })
      .child(dot(x.tab.status))
      .child(div().flex_none().text_size(11).text_color(t.accent).child(x.issue || /^[A-Z]+-\d+$/.test(x.key) ? x.key : ""))
      .child(div().flex_1().min_w(0).truncate().child(x.issue?.title ?? x.tab.name))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(x.tab.name));

    const body = !task ? [div().p(20).text_color(t.dim).child(space ? "No tabs in a git repo here" : "No space")]
      : [
        v_flex().gap(3)
          .child(div().text_size(15).font_semibold().child(title))
          .child(div().text_size(11).text_color(t.dim).child(`.agents/tasks/${task.file}${s?.updatedAt ? ` · summarized ${ago(s.updatedAt)} at ${at(s.updatedAt)}` : ""}`)),
        ...(snippet ? [v_flex().p(10).gap(6).rounded(8).bg(t.raised).border_1().border_color(t.blocked)
          .child(div().text_size(11).font_semibold().text_color(t.blocked).child("WAITING ON YOU"))
          .child(div().text_size(12.5).child(snippet))
          .child(h_flex().child(button("tk-open", "Open", true, () => run("agent.focus", { terminal: task.agent.address }))))] : []),
        ...(notes ? [v_flex().gap(3).child(label("YOUR NOTES"))
          .children(notes.split("\n").filter((l) => l.trim()).map((l, n) => div().id(`nt-${n}`).text_size(12.5)
            .text_color(/^#/.test(l) ? t.muted : t.foreground).child(l.replace(/^#+\s*/, ""))))] : []),
        ...(!s ? (notes ? [] : [div().text_size(12.5).text_color(t.dim).child("No notes or summary yet. Open notes to write yours; Summarize reads the agent's transcript.")]) : [
          v_flex().gap(4).child(label("GOAL")).child(div().text_size(12.5).text_color(t.foreground).child(s.goal)),
          ...(s.steps?.length ? [v_flex().gap(3)
            .child(label("PLAN", s.planFile ? div().text_size(11).text_color(t.accent).truncate().child(s.planFile.split("/").pop()) : null))
            .children(s.steps.map((st, n) => h_flex().id(`st-${n}`).gap(8).items_start().text_size(12.5)
              .child(div().w(14).flex_none().text_color(t[STEP[st.state]?.[1] ?? "dim"]).child(STEP[st.state]?.[0] ?? "○"))
              .child(div().flex_1().min_w(0).text_color(st.state === "done" ? t.muted : t.foreground).child(st.text))))] : []),
          ...(s.decisions?.length ? [v_flex().gap(5).child(label("DECISIONS AND ASSUMPTIONS"))
            .children(s.decisions.map((d, n) => h_flex().id(`dc-${n}`).gap(8).items_start().text_size(12.5)
              .child(div().flex_none().mt(1).px(5).py(1).rounded(4).bg(t.raised).text_size(9.5).font_semibold().text_color(t[KIND[d.kind]?.[1] ?? "muted"]).child(KIND[d.kind]?.[0] ?? d.kind))
              .child(div().flex_1().min_w(0).text_color(t.foreground).child(d.text))))] : []),
        ]),
        v_flex().gap(3)
          .child(label("CHANGES", div().text_size(11).text_color(t.dim).child([
            changes?.commits ? `${changes.commits} commit${changes.commits === 1 ? "" : "s"}` : "",
            pr ? `PR #${pr.number} ${pr.ci === "fail" ? "✗" : pr.ci === "pass" ? "✓" : "⋯"}` : "",
          ].filter(Boolean).join(" · "))))
          .children((changes?.files ?? []).slice(0, 8).map((f, n) => h_flex().id(`ch-${n}`).gap(10).text_size(11.5)
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(f.path))
            .child(div().text_color(t.done).child(f.add === "-" ? "" : `+${f.add}`))
            .child(div().text_color(t.blocked).child(f.del === "-" || f.del === "0" ? "" : `−${f.del}`))))
          .when(!(changes?.files ?? []).length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No changes against the base branch"))),
        ...(s?.notDone?.length ? [v_flex().gap(3).child(label("NOT DONE OR RISKY"))
          .children(s.notDone.map((r, n) => h_flex().id(`nd-${n}`).gap(8).text_size(12.5)
            .child(div().flex_none().text_color(t.working).child("!")).child(div().flex_1().min_w(0).child(r))))] : []),
      ];

    return v_flex().id("cc-tasks").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Tasks"))
        .child(div().text_size(11).text_color(t.dim).child(space?.name ?? "")))
      .when(list.length > 1, (el) => el.child(v_flex().flex_none().p(6).gap(1).border_b(1).border_color(t.border).children(list.map(listRow))))
      .child(v_flex().id("cc-tasks-body").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(12).gap(14).children(body))
      .when(Boolean(task), (el) => el.child(h_flex().flex_none().px(14).py(9).gap(8).items_center().border_t(1).border_color(t.border).bg(t.chrome)
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(message?.error ? t.blocked : t.dim).child(
          running ? `Reading ${task.agent?.program?.name ?? "the agent"}'s transcript…`
            : message ? message.text
            : !task.agent ? "No agent in this tab to summarize"
            : task.machine ? "Summarize works on this computer's spaces only" : ""))
        .child(button("tk-diff", "Review diff", true, () => { run("tab.select", { id: task.tab.id }); run("layout.select", { stack: "panel-body", child: "changes" }); }))
        .child(button("tk-sum", running ? "Summarizing…" : "Summarize", false, running || clearing || !task.agent || task.machine ? null : (cx) => this.summarize(cx, task, title)))
        .when(Boolean(s) && !clearing, (el) => el.child(button("tk-clear", "Clear", false, running || task.machine ? null : (cx) => this.clear(cx, task))))
        .child(button("tk-notes", "Open notes", false, (cx) => this.openNotes(cx, task)))));
  }
}
