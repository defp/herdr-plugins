// The layout's background worker, in the 8 px strip under the terminals (always shown, so always running; it draws
// nothing). It is the only fetcher: Linear, Jira and GitHub go to shared "cc.linear", "cc.jira" and "cc.github",
// the repos behind the open terminals to "cc.repos". It also runs Start's jobs and sets up new worktrees.

import { View, div } from "gpui-kit";
import { spaces, panes, terminals, theme, run, exec, shared, setShared, home, appHome, notify, nextCommand, checking, watchFolder } from "herdr";
import * as fs from "fs/promises";
import { openIssues, moveToStarted as linearMove } from "./linear.js";
import { sprintIssues, moveToStarted as jiraMove } from "./jira.js";
import { github } from "./github.js";
import { withDefaults, loadSettings } from "./settings.js";
import { repoOf, remotesOf } from "./git.js";
import { WorktreeSetup } from "./setup.js";
import { StartJobs } from "./start.js";
import { CreateJobs } from "./create.js";

const SOURCES = {
  linear: { ready: (s) => Boolean(s.linear.apiKey), read: async (s) => ({ issues: await openIssues(s.linear.apiKey) }) },
  jira: { ready: (s) => Boolean(s.jira.site && s.jira.email && s.jira.apiToken), read: async (s, _branches, linked) => ({ issues: await sprintIssues(s.jira, linked) }) },
  github: { ready: () => true, read: (s, branches) => github(s.github.reviews, branches) },
};
const DEFAULT_BRANCHES = new Set(["main", "master", "develop", "trunk"]);
const RESCAN = 10 * 60_000;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// As cc-tasks keys a pane's folder: a remote space's folders are another machine's.
const repoKey = (cwd, machine) => (machine ? `${machine}:${cwd}` : cwd);

export default class Sync extends View {
  init(_props, cx) {
    this.settings = withDefaults({});
    this.settingsPath = `${appHome()}/command-center.json`;
    this.loaded = false;
    this.busy = {};
    this.started = {};
    this.folders = new Map();
    this.refreshed = shared("cc.refresh") ?? 0;
    this.scanAsked = shared("cc.repos.scan") ?? 0;
    this.setup = new WorktreeSetup();
    this.jobs = new StartJobs();
    this.creating = new CreateJobs();
    if (checking()) return;
    // Settings first, then the first tick: before they load, every source would look unconfigured.
    cx.spawn(async (cx) => {
      await this.readSettings();
      this.loaded = true;
      if (this.settings.demo) await this.loadDemo();
      this.tick(cx);
    });
    cx.timer.every(60_000, (cx) => this.tick(cx));
    // The settings file is edited by hand: a save applies at once, not at the next tick.
    cx.spawn(async (cx) => {
      for (;;) {
        const changed = await watchFolder(appHome()).catch(() => null);
        if (!changed) { await cx.sleep(30_000); continue; }
        if (this.loaded && changed.some((path) => path === appHome() || path.endsWith("/command-center.json"))) { await this.readSettings(); cx.notify(); }
      }
    });
    cx.timer.every(2000, (cx) => {
      if (!this.loaded) return;
      this.jobs.check(cx, this);
      if (!this.settings.demo) this.creating.check(cx, this);
      if (!this.settings.demo) this.setup.check(cx, (this.settings.worktree.setup ?? "").trim());
    });
    // The palette's entries, and the Tasks header's buttons.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "refresh") this.refresh(cx);
        if (c === "settings") this.openSettings();
        cx.notify();
      }
    });
  }

  // The file is edited by hand, so it is read again when it changes and each minute; one that doesn't parse keeps
  // the last good settings.
  // Tokens stay out of shared state (and so out of shared.json): other mods see only whether a source is ready.
  async readSettings() {
    const { settings, error } = await loadSettings(this.settingsPath);
    if (settings) this.settings = settings;
    const s = this.settings;
    const next = { file: this.settingsPath, error, demo: Boolean(s.demo), notes: s.notes, worktree: s.worktree, ignore: s.ignore, models: s.models, create: s.create, ai: s.ai,
      ...Object.fromEntries(Object.entries(SOURCES).map(([name, src]) => [name, { enabled: s[name].enabled !== false, ready: Boolean(src.ready(s)), everyMin: s[name].everyMin }])) };
    if (!same(next, shared("cc.settings"))) setShared("cc.settings", next);
  }

  openSettings() {
    const editor = (this.settings.notes?.editor ?? "").trim().split(/\s+/).filter(Boolean);
    run("terminal.open", { argv: ["exec", ...(editor.length ? editor : ["nvim"]), this.settingsPath], place: "tab", name: "Command Center settings" });
  }

  // Demo mode (settings "demo": true, used by scripts/preview.mjs): no fetching; the shared state comes from
  // command-center-demo.json beside the settings, with times given as seconds ago and due dates as days from today.
  async loadDemo() {
    let demo = {};
    try { demo = JSON.parse(await fs.readFile(`${appHome()}/command-center-demo.json`, "utf8")); } catch { return; }
    const now = Date.now();
    const day = (n) => {
      const d = new Date();
      d.setDate(d.getDate() + n);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    };
    const dated = (v) => (Array.isArray(v) ? v.map(dated) : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k,
        k === "at" && typeof x === "number" ? now - x * 1000 : k === "dueDate" && typeof x === "number" ? day(x) : dated(x)]))
      : v);
    for (const [key, value] of Object.entries(dated(demo.shared ?? {}))) setShared(key, value);
  }

  tick(cx) {
    if (!this.loaded) return;
    cx.spawn(async (cx) => {
      await this.readSettings();
      const now = Date.now();
      if (!this.settings.demo) for (const name of Object.keys(SOURCES)) {
        const cfg = this.settings[name], state = shared(`cc.${name}`) ?? {};
        // A source turned off, or without its token, shows nothing rather than its last list.
        if (cfg.enabled === false || !SOURCES[name].ready(this.settings)) { if (Object.keys(state).length) setShared(`cc.${name}`, {}); continue; }
        // A read that failed is tried again a minute later, not an interval later; so is GitHub once a terminal is
        // on a branch it hasn't been asked about.
        const soon = state.error || (name === "github" && JSON.stringify(this.branches()) !== this.askedBranches)
          || (name === "jira" && JSON.stringify(this.linked()) !== this.askedLinked);
        const wait = soon ? 60_000 : cfg.everyMin * 60_000;
        if (now - Math.max(soon ? 0 : state.at ?? 0, this.started[name] ?? 0) >= wait) this.fetch(cx, name);
      }
      if (now - (this.scannedAt ?? 0) >= RESCAN) await this.scanRepos(true);
    });
  }

  refresh(cx) {
    if (this.settings.demo) return;
    for (const name of Object.keys(SOURCES)) if (this.settings[name].enabled !== false && SOURCES[name].ready(this.settings)) this.fetch(cx, name);
  }

  fetch(cx, name) {
    if (this.busy[name]) return;
    this.busy[name] = true;
    this.started[name] = Date.now();
    cx.spawn(async (cx) => {
      const key = `cc.${name}`, prev = shared(key) ?? {}, branches = this.branches(), linked = this.linked();
      setShared(key, { ...prev, running: true });
      // A failed read keeps the last good list: tasks stay linked to their agents meanwhile.
      try {
        setShared(key, { ...(await SOURCES[name].read(this.settings, branches, linked)), at: Date.now(), running: false, error: null });
        if (name === "github") this.askedBranches = JSON.stringify(branches);
        if (name === "jira") this.askedLinked = JSON.stringify(linked);
      }
      catch (e) { setShared(key, { ...prev, running: false, error: String(e?.message ?? e).slice(0, 160), failedAt: Date.now() }); }
      this.busy[name] = false;
      cx.notify();
    });
  }

  // The Jira keys agents are linked to by hand (their terminals' `cc.task` label): read with the sprint, in it or not.
  linked() {
    return [...new Set(terminals().map((x) => String(x.labels?.["cc.task"] ?? "").trim().toUpperCase()).filter((key) => /^[A-Z][A-Z0-9_]*-\d+$/.test(key)))].sort();
  }

  // Every feature branch checked out in a terminal, once per GitHub repo its PR could be in.
  branches() {
    const out = new Map();
    for (const s of spaces()) {
      const tabs = new Set(s.tabs.map((t) => t.id));
      for (const p of panes()) {
        if (!p.terminal || !p.cwd || !p.branch || DEFAULT_BRANCHES.has(p.branch) || !tabs.has(p.tab)) continue;
        for (const repo of this.folders.get(repoKey(p.cwd, s.machine))?.slugs ?? []) out.set(`${repo}|${p.branch}`, { repo, branch: p.branch });
      }
    }
    return [...out.values()].sort((a, b) => `${a.repo}|${a.branch}`.localeCompare(`${b.repo}|${b.branch}`)).slice(0, 40);
  }

  // Start asks for this once its job has opened the space.
  moveIssue(cx, item) {
    cx.spawn(async (cx) => {
      try {
        const state = item.provider === "jira" ? await jiraMove(this.settings.jira, item.identifier) : await linearMove(this.settings.linear.apiKey, item.identifier);
        notify({ title: `${item.identifier} moved to ${state || "In Progress"}`, level: "success" });
      } catch (e) {
        notify({ title: `Couldn't move ${item.identifier}`, body: String(e?.message ?? e).slice(0, 160), level: "warning" });
      }
      this.fetch(cx, item.provider);
    });
  }

  // The repo behind every terminal's folder (its checkout, main checkout and GitHub name), which links agents to
  // GitHub issues and PRs. A folder is asked about once; one on a machine that didn't answer, again every few minutes.
  syncRepos(cx) {
    const wanted = new Map();
    for (const s of spaces()) {
      const tabs = new Set(s.tabs.map((t) => t.id));
      for (const p of panes()) if (p.terminal && p.cwd && tabs.has(p.tab)) wanted.set(repoKey(p.cwd, s.machine), { cwd: p.cwd, on: s.machine });
    }
    const asking = [...wanted].filter(([key]) => {
      const known = this.folders.get(key);
      return known === undefined || (known?.failedAt && Date.now() - known.failedAt > 5 * 60_000);
    });
    // This computer's first: a machine that doesn't answer takes its time to say so.
    asking.sort(([, a], [, b]) => Number(Boolean(a.on)) - Number(Boolean(b.on)));
    for (const [key] of asking) this.folders.set(key, null);
    const byCwd = () => Object.fromEntries([...wanted.keys()].map((key) => [key, this.folders.get(key)]).filter(([, repo]) => repo?.root));
    const stale = () => !same(byCwd(), shared("cc.repos")?.byCwd ?? {});
    const publish = () => { if (stale()) setShared("cc.repos", { ...(shared("cc.repos") ?? {}), byCwd: byCwd() }); };
    // Nothing to ask: only a closed terminal's folder to drop.
    if (!asking.length) { if (stale()) cx.spawn(async () => publish()); return; }
    cx.spawn(async () => {
      for (const [key, { cwd, on }] of asking) {
        this.folders.set(key, await repoOf(cwd, on).catch(() => ({ failedAt: Date.now() })));
        publish();
      }
      await this.scanRepos(false);
    });
  }

  // Every repo Start can pick: main checkouts up to three levels under settings' repoRoots, or when unset under the
  // parent folders of the repos open in Herdr. -type d: a worktree's .git is a file, so only main checkouts are listed.
  // Unforced, it only looks when those folders changed.
  async scanRepos(force) {
    const open = [...this.folders].filter(([key, repo]) => repo?.main && !key.includes(":")).map(([, repo]) => repo.main);
    const roots = this.settings.repoRoots ?? [...new Set(open.map((main) => main.replace(/\/[^/]+$/, "")))].sort();
    const prev = shared("cc.repos") ?? {};
    if (!force && same(roots, prev.roots)) return;
    this.scannedAt = Date.now();
    const list = [];
    if (roots.length) {
      const script = 'find "$@" -maxdepth 3 -name .git -type d -not -path "*/node_modules/*" 2>/dev/null | while read -r g; do d=${g%/.git}; printf "%s\\t%s\\n" "$d" "$(git -C "$d" remote -v 2>/dev/null | tr "\\n" " ")"; done';
      const r = await exec("sh", ["-c", script, "sh", ...roots.map((d) => d.replace(/^~(?=\/|$)/, home()))], { timeout: 30_000 }).catch(() => null);
      for (const line of (r?.stdout ?? "").split("\n").filter(Boolean)) {
        const [root, ...remotes] = line.split("\t");
        list.push({ root, name: root.split("/").pop(), slugs: remotesOf(remotes.join(" ")).map((r) => r.slug) });
      }
      list.sort((a, b) => a.name.localeCompare(b.name));
    }
    if (!same([roots, list], [prev.roots, prev.list])) setShared("cc.repos", { ...(shared("cc.repos") ?? {}), roots, list });
  }

  render(cx) {
    if (this.loaded && !checking()) {
      this.syncRepos(cx);
      const asked = shared("cc.refresh") ?? 0, scan = shared("cc.repos.scan") ?? 0;
      if (asked > this.refreshed) { this.refreshed = asked; this.refresh(cx); }
      if (scan > this.scanAsked) { this.scanAsked = scan; cx.spawn(() => this.scanRepos(true)); }
    }
    return div().size_full().bg(theme().chrome);
  }
}
