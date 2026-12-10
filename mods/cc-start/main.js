// Start from a Linear or Jira issue: a worktree (or a tab) with an agent whose first message is the issue.
// props: { issue, overlay }

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, Input, Scrollbar } from "gpui-base";
import { spaces, panes, props, theme, run, exec, knownAgents, closeOverlay, shared, setShared, pickFolder, home, appHome, readTextFile } from "herdr";
import * as fs from "fs/promises";
import { fetchIssue, providerName } from "./api.js";
import { copyText } from "./clipboard.js";

// Folders scanned for git repos, three levels deep: settings' repoRoots, or when unset the parent folders of
// the repos open in Herdr (cc-status works them out). "Change folders" saves them to settings.
const repoRoots = () => shared("cc.settings")?.roots ?? [];
const tilde = (p) => p.replace(home(), "~");
const untilde = (p) => p.trim().replace(/^~(?=\/|$)/, home());

// The repo whose name appears in the issue's project or title (inbound-se for "… Inbound SE"); longest wins.
function suggest(issue, repos) {
  const text = ` ${`${issue.project ?? ""} ${issue.title}`.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  return repos.filter((r) => r.name.length >= 4 && text.includes(` ${r.name.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `))
    .sort((a, b) => b.name.length - a.name.length)[0] ?? null;
}

const MESSAGE_ROWS = 7;
const MESSAGE_H = 160;

const MODES = [
  { id: "plan", label: "Plan mode" },
  { id: "auto", label: "Auto mode" },
  { id: "manual", label: "Ask first" },
];

// A repo's main checkout, which names its worktrees' folder, also when started from another worktree.
async function mainOf(root) {
  const r = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: root }).catch(() => null);
  const dir = r?.code === 0 ? r.stdout.trim() : "";
  return dir.endsWith("/.git") ? dir.slice(0, -5) : root;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);

// Where Herdr's own New worktree puts checkouts: <worktrees.directory>/<repo>/<branch>, the directory from
// settings.json (default ~/.herdr/worktrees) and slashes in the branch as dashes, as the shipped worktree mod does.
async function worktreesRoot() {
  let directory = "~/.herdr/worktrees";
  try { directory = JSON.parse((await readTextFile(`${appHome()}/settings.json`)) ?? "{}")?.worktrees?.directory || directory; } catch {}
  return untilde(directory).replace(/\/+$/, "");
}
const folderOf = (branch) => branch.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || "branch";
const repoName = (main) => { const parts = main.split("/"); return parts.at(-1) === ".bare" ? parts.at(-2) : parts.at(-1); };

// What explains a failed setup: from the first error line (pnpm's ERR_PNPM_…, git's fatal:, …) on, else the last lines,
// and always git-wta's closing "Command failed …". Node's TLS warning is noise.
function failure(out) {
  const lines = out.split(/\r?\n/).map((l) => l.trimEnd())
    .filter((l) => l.trim() && !/^\(node:\d+\) Warning|^\(Use `node --trace-warnings/.test(l));
  const at = lines.findIndex((l) => /ERR_|ERR!|\berror\b|fatal:/i.test(l));
  const shown = at >= 0 ? lines.slice(at, at + 7) : lines.slice(-8);
  if (lines.length && !shown.includes(lines.at(-1))) shown.push(lines.at(-1));
  return shown.join("\n");
}
const shortTitle = (s) => s.split(/\s+/).reduce((acc, w) => (acc.length + w.length < 26 ? `${acc} ${w}`.trim() : acc), "");

// full: what fetchIssue read, or null when it failed and only the list's start of the description is known.
function firstMessage(i, full) {
  const source = providerName(i);
  const head = `Work on ${i.identifier}: ${i.title}\n${i.url}`;
  const tail = `Keep notes on your plan, decisions and assumptions as you go. When done, open a PR titled "${i.identifier}: …" and stop.`;
  if (!full) {
    const start = (i.description ?? "").trim();
    return [head, `The full issue couldn't be loaded from ${source} when this started. Read it there first (description, comments, attachments); if you can't, stop and say so.`,
      start && `All that is copied here is the start of its description:\n\n${start}…`, tail].filter(Boolean).join("\n\n");
  }
  const said = full.comments.map((c) => `${c.author?.name ?? "Someone"}, ${String(c.createdAt).slice(0, 10)}:\n${String(c.body ?? "").trim()}`).join("\n\n");
  return [head, full.description.trim(), said && `Comments, oldest first:\n\n${said}`, full.partial && "Some comments may be missing here.",
    `The description and comments above were copied from ${source} when this started. Before planning, read the issue in ${source} yourself if you can, for its images, attachments and anything added since.`,
    tail].filter(Boolean).join("\n\n");
}

export default class Start extends View {
  init(_props, cx) {
    const i = props()?.issue;
    if (!i) return;
    this.where = "worktree";
    this.mode = "plan";
    this.agent = "claude";
    this.move = i.stateType !== "started";
    this.repos = [];
    this.repo = null;
    this.agents = [{ key: "claude", name: "Claude Code", run: ["claude"] }, { key: "shell", name: "Shell", run: null }];
    this.message = TextareaState.new({ rows: MESSAGE_ROWS });
    this.query = "";
    this.filter = InputState.new({ placeholder: "Filter repos" });
    this.filter.on("change", (_e, cx) => { this.query = this.filter.value().trim().toLowerCase(); cx.notify(); });
    this.editingRoots = false;
    this.rootsInput = InputState.new({ value: repoRoots().map(tilde).join(", ") });
    this.rootsInput.on("submit", (_e, cx) => this.saveRoots(cx));
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => {
      this.wtRoot = await worktreesRoot();
      const r = await exec("sh", ["-c", "command -v git-wta"]).catch(() => null);
      this.wta = r?.code === 0 ? r.stdout.trim() : null;
      cx.notify();
    });
    cx.spawn(async (cx) => {
      const found = await knownAgents().catch(() => []);
      const list = found.filter((a) => a.installed && (a.key === "claude" || a.key === "codex"));
      if (list.length) this.agents = [...list.map((a) => ({ key: a.key, name: a.name, run: a.run })), { key: "shell", name: "Shell", run: null }];
      cx.notify();
    });
    this.scan(cx, true);
    this.load(cx);
  }

  load(cx) {
    const i = props().issue;
    // Demo issues (scripts/preview.mjs) aren't in Linear or Jira.
    if (shared("cc.settings")?.demo) return this.message.set_value(firstMessage(i, { description: i.description ?? "", comments: [] }));
    this.loading = true;
    this.loadError = "";
    cx.spawn(async (cx) => {
      try { this.message.set_value(firstMessage(i, await fetchIssue(i))); }
      catch (e) {
        this.loadError = String(e?.message ?? e).replace(/\.$/, "");
        this.message.set_value(firstMessage(i, null));
      }
      this.loading = false;
      cx.notify();
    });
  }

  // Repos open as local spaces (the shown one first), then every repo under the folders.
  scan(cx, pick, roots = repoRoots()) {
    cx.spawn(async (cx) => {
      const byRoot = new Map();
      const ordered = [...spaces()].sort((a, b) => Number(b.active) - Number(a.active));
      for (const s of ordered) {
        if (s.machine) continue;
        const tabIds = new Set(s.tabs.map((t) => t.id));
        const cwd = panes().find((p) => tabIds.has(p.tab) && p.cwd)?.cwd ?? s.folder;
        if (!cwd) continue;
        const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd }).catch(() => null);
        const root = r?.code === 0 ? r.stdout.trim() : null;
        if (root && !byRoot.has(root)) byRoot.set(root, { root, main: await mainOf(root), name: root.split("/").pop(), space: s.id });
      }
      const scanned = [];
      // -type d: a worktree's .git is a file, so only main checkouts are listed.
      for (const dir of roots) {
        const r = await exec("find", [dir, "-maxdepth", "3", "-name", ".git", "-type", "d", "-not", "-path", "*/node_modules/*"], { timeout: 15_000 }).catch(() => null);
        for (const line of (r?.stdout ?? "").split("\n").filter(Boolean)) {
          const root = line.replace(/\/\.git$/, "");
          if (!byRoot.has(root)) scanned.push({ root, main: root, name: root.split("/").pop(), space: null });
        }
      }
      scanned.sort((a, b) => a.name.localeCompare(b.name));
      const picked = this.repo?.root;
      this.repos = [...byRoot.values(), ...scanned];
      this.suggested = suggest(props().issue, this.repos);
      this.repo = (picked && this.repos.find((r) => r.root === picked)) || (pick && this.suggested) || this.repos[0] || null;
      cx.notify();
    });
  }

  saveRoots(cx) {
    const roots = this.rootsInput.value().split(",").map(untilde).filter(Boolean);
    setShared("cc.settings.update", { patch: { repoRoots: roots.length ? roots : null }, at: Date.now() });
    this.editingRoots = false;
    this.scan(cx, false, roots);
    cx.notify();
  }

  pickRepo(cx) {
    cx.spawn(async (cx) => {
      const folder = await pickFolder({ prompt: "Use this repo" });
      if (!folder) return;
      const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder }).catch(() => null);
      if (r?.code !== 0) { this.pickError = "That folder isn't in a git repo."; cx.notify(); return; }
      const root = r.stdout.trim();
      this.pickError = null;
      this.repo = this.repos.find((x) => x.root === root) ?? { root, main: await mainOf(root), name: root.split("/").pop(), space: null };
      if (!this.repos.includes(this.repo)) this.repos.push(this.repo);
      cx.notify();
    });
  }

  branch() {
    const i = props().issue;
    return i.branchName || `${i.identifier.toLowerCase()}-${slug(i.title)}`;
  }

  worktreePath() {
    return `${this.wtRoot}/${repoName(this.repo.main)}/${folderOf(this.branch())}`;
  }

  // The branch's checkout: the one it already has anywhere, else a new one at worktreePath(). A new branch starts from
  // the picked checkout's HEAD. Returns { path, created } or { error }.
  async checkout(branch) {
    const git = (args) => exec("git", args, { cwd: this.repo.root, timeout: 600_000 });
    try {
      // A checkout whose folder was deleted still holds its branch until pruned.
      await git(["worktree", "prune"]);
      const list = await git(["worktree", "list", "--porcelain"]);
      const held = list.stdout.split(/\n\n+/).map((b) => b.split("\n")).find((lines) => lines.includes(`branch refs/heads/${branch}`));
      if (held) return { path: held[0].slice("worktree ".length), created: false };
      const path = this.worktreePath();
      const exists = (await git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
      const r = await git(exists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, "HEAD"]);
      return r.code === 0 ? { path, created: true } : { error: (r.stderr || r.stdout || "").trim() || "git worktree add failed." };
    } catch (error) { return { error: String(error) }; }
  }

  // git-wta --setup copies .worktreeinclude files and runs .agents/worktrees.json's setup commands. It finds the
  // main checkout from its working folder, so it runs inside the new one. Not --quiet: that drops the failing
  // command's stdout, where pnpm writes its errors. Returns an error (the full output in data/cc-start) or "".
  async setup(path) {
    let r;
    try { r = await exec(this.wta, ["--setup", path], { cwd: path, timeout: 600_000 }); }
    catch (error) { return `git-wta --setup failed: ${String(error?.message ?? error)}`; }
    if (r.code === 0) return "";
    const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
    const log = `${appHome()}/data/cc-start/setup.log`;
    let saved = false;
    try {
      await fs.mkdir(`${appHome()}/data/cc-start`, { recursive: true });
      await fs.writeFile(log, `$ git-wta --setup ${path}\n\n${out}`);
      saved = true;
    } catch {}
    return `git-wta --setup failed:\n${failure(out) || `exit code ${r.code}`}${saved ? `\nFull output: ${tilde(log)}` : ""}`;
  }

  start(cx, skipSetup = false) {
    if (this.busy || this.loading) return;
    const i = props().issue;
    const msg = this.message.value().trim();
    const agent = this.agents.find((a) => a.key === this.agent);
    const name = `${i.identifier} ${shortTitle(i.title)}`;
    const argv = !agent?.run ? null : agent.key === "claude" ? [...agent.run, "--permission-mode", this.mode] : [...agent.run];
    const move = () => { if (this.move) setShared(i.provider === "jira" ? "cc.jira.move" : "cc.linear.move", { identifier: i.identifier, provider: i.provider ?? "linear", at: Date.now() }); };
    if (this.where === "worktree") {
      this.busy = "Creating the worktree…";
      this.error = "";
      this.setupFailed = false;
      cx.notify();
      cx.spawn(async (cx) => {
        const co = await this.checkout(this.branch());
        if (co.error) { this.error = co.error; this.busy = false; return cx.notify(); }
        // A checkout made here keeps a marker in its git folder until it is set up or Started without setup, so a later
        // Start (from any dialog) sets up one whose setup failed or was cut short; one found without it is ready.
        const gitDir = (await exec("git", ["rev-parse", "--absolute-git-dir"], { cwd: co.path }).catch(() => null))?.stdout.trim();
        const pending = gitDir ? `${gitDir}/cc-start-setup-pending` : null;
        if (co.created && pending) await exec("touch", [pending]).catch(() => null);
        const needed = co.created || (pending && (await exec("test", ["-e", pending]).catch(() => null))?.code === 0);
        if (this.wta && needed && !skipSetup) {
          this.busy = "Setting up the worktree…";
          cx.notify();
          this.error = await this.setup(co.path);
          if (this.error) { this.setupFailed = true; this.busy = false; return cx.notify(); }
        }
        if (pending) await exec("rm", ["-f", pending]).catch(() => null);
        // cc-status sets up new worktree spaces that lack this; this one is handled.
        if (gitDir) await exec("touch", [`${gitDir}/cc-setup-done`]).catch(() => null);
        // A shell gets no first message: the prompt goes to the clipboard to paste where it's wanted.
        if (!argv && msg && (this.error = await copyText(msg))) { this.busy = false; return cx.notify(); }
        this.busy = false;
        // The first message goes on the agent's command line.
        run("space.new", { folder: co.path, tab: name, argv: argv ? [...argv, ...(msg ? [msg] : [])] : undefined });
        move();
        closeOverlay(props().overlay);
      });
      return;
    }
    const open = () => {
      closeOverlay(props().overlay);
      if (this.repo.space) {
        run("tab.new", { space: this.repo.space, name, folder: this.repo.root, argv: argv ?? undefined, task: argv && msg ? msg : undefined });
      } else {
        run("space.new", { folder: this.repo.root, tab: name, argv: argv ?? undefined, task: argv && msg ? msg : undefined });
      }
      move();
    };
    if (argv || !msg) return open();
    // Closing the dialog cancels its calls, so the copy finishes first.
    this.busy = "Copying the prompt…";
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      this.error = await copyText(msg);
      this.busy = false;
      if (this.error) return cx.notify();
      open();
    });
  }

  render() {
    const t = theme();
    const i = props()?.issue;
    if (!i) return div();
    const label = (text) => div().pt(14).pb(6).text_size(11).font_medium().text_color(t.dim).child(text);
    const seg = (id, options, value, pick) => h_flex().p(3).gap(2).rounded(8).bg(t.background).border_1().border_color(t.border).children(options.map((o) =>
      div().id(`${id}-${o.id}`).flex_1().py(6).rounded(6).text_center().text_size(12.5).cursor_pointer()
        .bg(value === o.id ? t.selected : t.background).text_color(value === o.id ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { pick(o.id); cx.notify(); }).child(o.label)));
    const button = (id, text, primary, action, enabled = true) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised).opacity(enabled ? 1 : 0.5)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(enabled ? 0.88 : 0.5)).on_click((_e, cx) => enabled && action(cx)).child(text);
    const check = (id, on, text, toggle) => h_flex().id(id).gap(8).items_center().cursor_pointer().on_click((_e, cx) => { toggle(); cx.notify(); })
      .child(div().size(14).rounded(3).border_1().border_color(on ? t.accent : t.input).bg(on ? t.accent : t.background)
        .text_size(10).text_color(t.accent_foreground).text_center().child(on ? "✓" : ""))
      .child(div().text_size(12.5).child(text));
    const branch = this.branch();
    const ready = Boolean(this.repo) && (this.where !== "worktree" || Boolean(this.wtRoot));
    const waiting = Boolean(this.loading);

    return v_flex().id("cc-start").track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .w_full().p(20).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(12).text_color(t.accent).child(i.identifier))
        .child(div().text_size(11.5).text_color(t.dim).child([i.state, i.cycle, i.project].filter(Boolean).join(" · ")))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().pt(6).text_size(16).font_semibold().child(i.title))
      .child(label("WHERE"))
      .child(seg("where", [{ id: "worktree", label: "New worktree" }, { id: "tab", label: "New tab in its space" }], this.where, (v) => { this.where = v; }))
      .child(h_flex().pt(8).gap(8).items_center()
        .child(Input.new(this.filter).flex_1().h(30).px(9).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12.5))
        .child(div().id("repo-other").flex_none().text_size(12).text_color(t.muted).cursor_pointer()
          .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => this.pickRepo(cx)).child("Other repo…")))
      // overflow_y_scrollbar() would wrap the list and clip its border, so the frame and the scrolling list are separate.
      .child(div().mt(8).h(150).flex_none().relative().rounded(8).border_1().border_color(t.border).bg(t.background).overflow_hidden()
        .child(v_flex().id("repo-list").absolute().inset_0().overflow_y_scroll().p(4).gap(1)
        .children(this.repos.filter((r) => !this.query || r.name.toLowerCase().includes(this.query) || r.root.toLowerCase().includes(this.query)).map((r, n) =>
          h_flex().id(`repo-${n}`).flex_none().h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
            .bg(this.repo === r ? t.selected : t.background).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => { this.repo = r; cx.notify(); })
            .child(div().flex_none().text_size(12.5).text_color(this.repo === r ? t.foreground : t.muted).child(r.name))
            .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(tilde(r.root)))
            .when(Boolean(r.space), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.done).child("open")))
            .when(this.suggested === r, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.accent).child("suggested"))))))
        .child(Scrollbar.vertical("repo-list").absolute().inset_0()))
      .child(h_flex().pt(8).gap(6).items_center().text_size(11.5).text_color(t.dim)
        .when(!this.editingRoots, (el) => el
          .child(div().flex_1().min_w(0).truncate().child(`Repos under ${repoRoots().map(tilde).join(", ")}`))
          .child(div().id("roots-edit").flex_none().cursor_pointer().hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => { this.editingRoots = true; this.rootsInput.focus(); cx.notify(); }).child("Change folders")))
        .when(this.editingRoots, (el) => el
          .child(Input.new(this.rootsInput).flex_1().h(28).px(8).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(12))
          .child(div().id("roots-save").flex_none().cursor_pointer().text_color(t.foreground).on_click((_e, cx) => this.saveRoots(cx)).child("Save"))))
      .when(Boolean(this.pickError), (el) => el.child(div().pt(6).text_size(11.5).text_color(t.blocked).child(this.pickError)))
      .child(div().pt(6).text_size(11.5).text_color(t.dim).child(!ready ? "Pick a repo"
        : this.where === "worktree" ? `Branch ${branch}, in a new space at ${this.wtRoot ? tilde(this.worktreePath()) : "…"}${this.wta ? ", set up with git-wta --setup" : ""}`
        : `In ${this.repo.name}, on the branch it has checked out`))
      .child(label("AGENT"))
      .child(seg("agent", this.agents.map((a) => ({ id: a.key, label: a.name })), this.agent, (v) => { this.agent = v; }))
      .when(this.agent === "claude", (el) => el.child(label("START IN")).child(seg("mode", MODES, this.mode, (v) => { this.mode = v; })))
      .child(label(this.agent === "shell" ? "PROMPT, COPIED WHEN THE SHELL OPENS" : "FIRST MESSAGE"))
      .child(div()
        .when(Boolean(this.loading), (el) => el.child(div().h(MESSAGE_H).px(10).py(8).rounded(8).border_1().border_color(t.input).bg(t.background)
          .text_size(12.5).text_color(t.dim).child(`Loading the full issue from ${providerName(i)}…`)))
        // The padding is on a frame around the textarea: its own padding is inside the area it scrolls, so the last line
        // ended up under the bottom edge.
        .when(!this.loading, (el) => el.child(div().h(MESSAGE_H).px(10).py(8).rounded(8).border_1().border_color(t.input).bg(t.background)
          .child(Textarea.new(this.message).size_full().text_size(12.5))))
        .when(Boolean(this.loadError) && !this.loading, (el) => el.child(h_flex().pt(6).gap(8).items_start().text_size(11.5)
          .child(div().flex_1().min_w(0).text_color(t.blocked).child(`Couldn't load the full issue from ${providerName(i)}: ${this.loadError}. Starting now sends only the start of its description, marked as incomplete.`))
          .child(div().id("issue-retry").flex_none().cursor_pointer().text_color(t.foreground).on_click((_e, cx) => { this.load(cx); cx.notify(); }).child("Retry")))))
      .when(i.stateType !== "started", (el) => el.child(div().pt(14).child(check("move", this.move, `Move ${i.identifier} to In Progress`, () => { this.move = !this.move; }))))
      .when(Boolean(this.error), (el) => el.child(h_flex().pt(10).gap(8).items_start().text_size(11.5)
        .child(div().flex_1().min_w(0).text_color(t.blocked).child(this.error))
        .when(Boolean(this.setupFailed), (el) => el.child(div().id("cs-skip-setup").flex_none().cursor_pointer().text_color(t.foreground)
          .hover((s) => s.opacity(0.8)).on_click((_e, cx) => this.start(cx, true)).child("Start without setup")))))
      .child(h_flex().pt(18).gap(8).items_center()
        .child(div().flex_1().text_size(11.5).text_color(t.dim).child(this.busy
          || `Opens a tab named “${i.identifier} ${shortTitle(i.title)}”${this.agent === "shell" ? " and copies the prompt" : ""}`))
        .child(button("cs-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
        .child(button("cs-start", this.busy ? "Starting…" : "Start", true, (cx) => this.start(cx), ready && !waiting && !this.busy)));
  }
}
