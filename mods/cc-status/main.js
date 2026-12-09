// Status bar, and the layout's only fetcher: other cc-* mods read what it writes to shared state.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, panes, theme, run, exec, hc, keys, window, shared, setShared, home, appHome, notify, nextCommand, layout, openOverlay } from "herdr";
import { SLACK_TIMEOUT, SLACK_TOOLS, SLACK_SCHEMA, slackPrompt, loadState, saveState, merge, apply, publish } from "./slack.js";
import { STANDUP_TIMEOUT, STANDUP_TOOLS, STANDUP_SCHEMA, ASK_SCHEMA, windowFor, gatherLocal, standupPrompt, standupSlot,
  toBullets, toText, remember, applyEdit, askPrompt, applyAsk } from "./standup.js";
import * as fs from "fs/promises";
import { USAGE_EVERY, claudeUsage, codexUsage, backoff } from "./usage.js";
import { openIssues, moveToStarted as linearMove } from "./linear.js";
import { sprintIssues, moveToStarted as jiraMove } from "./jira.js";
import { withDefaults, patch, loadSettings, saveSettings, inHours } from "./settings.js";

// Claude Code installs to ~/.local/bin, which a GUI-launched app often lacks on PATH; elsewhere it's on PATH.
let claudePath;
function claudeBin() {
  const local = `${home()}/.local/bin/claude`;
  claudePath ??= Promise.resolve().then(() => fs.exists(local)).then((ok) => (ok ? local : "claude"), () => "claude");
  return claudePath;
}

// Claude Code lists connectors that need a sign-in here: a free way to know Slack isn't connected before
// paying for a run that would find out. Not an official interface, so it's only a hint.
async function needsAuth(name) {
  try { return Object.keys(JSON.parse(await fs.readFile(`${home()}/.claude/mcp-needs-auth-cache.json`, "utf8"))).some((k) => k.includes(name)); }
  catch { return false; }
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const f = find(child, id); if (f) return f; }
  return null;
}

// Built-in tools these runs never need: connectors do the reading. ToolSearch stays, so the connector tools load.
const OFF_TOOLS = "Bash,Edit,Read,Write,Agent,ListAgents,ScheduleWakeup,ShareOnboardingGuide,Skill,ReportFindings,Workflow,CronCreate,CronDelete,CronList,DesignSync,EnterWorktree,ExitWorktree,LSP,McpTaskCheck,Monitor,NotebookEdit,PublishPlugin,PushNotification,RemoteTrigger,SendMessage,TaskStop,WebSearch,advisor";

// Linear and Jira are read straight from their APIs with the tokens in settings, so a read costs nothing and
// can run often: on settings' schedule, or when asked (cc.linear.request, cc.jira.request).
const REVIEWS_EVERY = 5 * 60_000;
const DEFAULT_BRANCHES = new Set(["main", "master", "develop", "trunk"]);
const FAILED = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "ERROR", "STARTUP_FAILURE"]);

function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

function ciState(rollup) {
  if (!rollup?.length) return { ci: "none", failed: [] };
  const failed = [];
  let pending = false;
  for (const c of rollup) {
    const result = (c.conclusion || c.state || "").toUpperCase();
    if (FAILED.has(result)) failed.push({ name: c.name || c.context || "check", url: c.detailsUrl || c.targetUrl || null });
    else if ((c.__typename === "CheckRun" && (c.status || "").toUpperCase() !== "COMPLETED") || result === "PENDING" || result === "EXPECTED") pending = true;
  }
  return { ci: failed.length ? "fail" : pending ? "pending" : "pass", failed };
}

// The last meaningful lines of a blocked agent's screen: usually its question or permission prompt.
function snippet(text) {
  const lines = (text ?? "").split("\n")
    .map((l) => l.replace(/[│─╭╮╰╯┌┐└┘├┤┬┴┼═║▔▁▏▕]/g, " ").replace(/\s+/g, " ").trim())
    .filter((l) => /[\p{L}\p{N}]/u.test(l));
  // A question then its options (a permission or choice prompt): start at the question, so it's what you read first.
  const asked = lines.slice(-8).findLastIndex((l) => l.endsWith("?"));
  return (asked >= 0 ? lines.slice(-8).slice(asked) : lines.slice(-4)).join(" · ").slice(0, 240);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export default class CcStatus extends View {
  init(_props, cx) {
    this.roots = {};
    this.busy = false;
    this.lastRun = 0;
    this.reviewsAt = 0;
    this.error = null;
    this.reading = new Set();
    this.linearBusy = false;
    this.jiraBusy = false;
    this.handled = { request: shared("cc.linear.request") ?? 0, move: shared("cc.linear.move")?.at ?? 0,
      jiraRequest: shared("cc.jira.request") ?? 0, jiraMove: shared("cc.jira.move")?.at ?? 0,
      slackRequest: shared("cc.slack.request") ?? 0, slackAction: shared("cc.slack.action")?.at ?? 0 };
    this.slackBusy = false;
    this.slackPath = `${appHome()}/data/cc-slack/state.json`;
    this.slackQueue = Promise.resolve();
    this.standupPath = `${appHome()}/data/cc-standup/standup.json`;
    this.standupBusy = false;
    this.handled.standup = shared("cc.standup.request") ?? 0;
    this.handled.standupAction = shared("cc.standup.action")?.at ?? 0;
    this.su = {};
    this.suQueue = Promise.resolve();
    this.settings = withDefaults({});
    this.settingsLoaded = false;
    this.settingsPath = `${appHome()}/command-center.json`;
    this.handled.settings = shared("cc.settings.update")?.at ?? 0;
    // Settings first, then what the last sweep saved (dropping a "running" left by a build replaced mid-sweep).
    // Only then the first tick: before this, the schedule would think Slack was never swept.
    cx.spawn(async (cx) => {
      // Never keep a secret-bearing settings update in shared state. A patch saved just before a reload is
      // dropped on purpose: applying it before the file is read could overwrite the credentials file.
      const pending = shared("cc.settings.update");
      await this.readSettings();
      this.settingsLoaded = true;
      if (pending && shared("cc.settings.update")?.at === pending.at) setShared("cc.settings.update", { at: pending.at ?? 0 });
      if (this.settings.demo) { await this.loadDemo(); return; }
      await this.slackChange(() => ({ running: false }));
      try { this.su = JSON.parse(await fs.readFile(this.standupPath, "utf8")); } catch { this.su = {}; }
      if (!this.su.bullets && this.su.text) this.su.bullets = toBullets(this.su.text);
      this.publishStandup({ running: false, asking: false });
      this.tick(cx);
    });
    cx.timer.every(60_000, (cx) => this.tick(cx));
    // `herdr-app do cc-status.linear` / `cc-status.github`: check now.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "linear") this.linear(cx, true);
        if (c === "jira") this.jira(cx, true);
        if (c === "github") this.refresh(cx, true);
        if (c === "slack") this.slack(cx, true);
        if (c === "standup") this.standup(cx);
        if (c === "usage") this.usage(cx, true);
        if (c === "settings") openOverlay({ mod: "cc-settings", kind: "dialog", width: 640, height: 0.85 });
        cx.notify();
      }
    });
  }

  // Claude and Codex plan usage into shared "cc.usage". Claude's endpoint is rate-limited, so failures back off;
  // a click (forced) asks at once, but not twice within 30 seconds.
  usage(cx, forced = false) {
    const now = Date.now();
    this.usageState ??= { next: 0, failures: 0, last: 0 };
    const u = this.usageState;
    if (this.usageBusy || (forced ? now - u.last < 30_000 : now < u.next)) return;
    this.usageBusy = true;
    u.last = now;
    u.next = now + USAGE_EVERY;
    cx.spawn(async (cx) => {
      const prev = shared("cc.usage") ?? {};
      const out = { ...prev };
      try {
        out.claude = this.settings.usage.claude ? { windows: await claudeUsage(), at: Date.now(), error: null } : null;
        u.failures = 0;
      } catch (e) {
        u.failures = Math.min(u.failures + 1, 8);
        u.next = Date.now() + backoff(u.failures, e.retryAfter);
        out.claude = { ...(prev.claude ?? {}), error: String(e?.message ?? e).slice(0, 120) };
      }
      try {
        const windows = this.settings.usage.codex ? await codexUsage() : null;
        out.codex = windows ? { windows, at: Date.now(), error: null } : prev.codex ?? null;
      } catch (e) {
        out.codex = { ...(prev.codex ?? {}), error: String(e?.message ?? e).slice(0, 120) };
      }
      if (!same(out, prev)) setShared("cc.usage", out);
      this.usageBusy = false;
      cx.notify();
    });
  }

  // The settings file, read again each minute so hand edits apply; call from inside a task.
  async readSettings() {
    const { settings, error } = await loadSettings(this.settingsPath);
    this.settingsError = error;
    if (!same(settings, this.settings) || !shared("cc.settings")) { this.settings = settings; this.publishSettings(); }
  }

  // What every mod reads: the settings, plus `roots` (repoRoots, or the parents of the repos open in Herdr).
  // Tokens stay out of shared state (and so out of shared.json on disk); the dialog sees only whether one is set.
  publishSettings() {
    const { apiKey, ...linear } = this.settings.linear ?? {};
    const { apiToken, ...jira } = this.settings.jira ?? {};
    const next = { ...this.settings, linear: { ...linear, apiKeySet: Boolean(apiKey) }, jira: { ...jira, apiTokenSet: Boolean(apiToken) },
      roots: this.settings.repoRoots ?? this.autoRoots ?? [], file: this.settingsPath, fileError: this.settingsError ?? null };
    if (!same(next, shared("cc.settings"))) setShared("cc.settings", next);
  }

  // The folders that hold the repos open in local spaces, for settings with no repoRoots.
  async findAutoRoots() {
    const parents = new Set();
    for (const s of spaces()) {
      if (s.machine) continue;
      const tabIds = new Set(s.tabs.map((t) => t.id));
      for (const p of panes().filter((x) => tabIds.has(x.tab) && x.cwd)) {
        const repo = await this.repoOf(p.cwd);
        if (repo) parents.add(repo.replace(/\/[^/]+$/, ""));
      }
    }
    const roots = [...parents].sort();
    if (!same(roots, this.autoRoots)) { this.autoRoots = roots; this.publishSettings(); }
  }

  // Demo mode (settings "demo": true, used by scripts/preview.mjs): no fetching and no Claude runs; the shared
  // state comes from command-center-demo.json beside the settings, with times given as seconds ago.
  async loadDemo() {
    let demo = {};
    try { demo = JSON.parse(await fs.readFile(`${appHome()}/command-center-demo.json`, "utf8")); } catch { return; }
    const now = Date.now();
    const ago = (v) => (Array.isArray(v) ? v.map(ago) : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /^(at|lastAt|tickedAt|resetsAt|updatedAt)$/.test(k) && typeof x === "number" ? now - x * 1000 : ago(x)]))
      : v);
    for (const [key, value] of Object.entries(ago(demo.shared ?? {}))) setShared(key, value);
    if (demo.standup) { this.su = ago(demo.standup); this.publishStandup({ running: false, asking: false }); }
  }

  tick(cx) {
    if (this.settings.demo) { cx.notify(); return; }
    const st = this.settings, now = Date.now(), hour = new Date().getHours();
    cx.spawn(async () => { await this.readSettings(); if (!st.repoRoots) await this.findAutoRoots(); });
    this.usage(cx);
    if (st.github.enabled && now - this.lastRun >= st.github.everyMin * 60_000) this.refresh(cx, false);
    // While there's no token, scheduled reads wait; opening the panel or Check again asks.
    const l = shared("cc.linear") ?? {};
    if (st.linear.enabled && st.linear.apiKey && !l.notConfigured && inHours(hour, st.linear.hours)
      && now - Math.max(l.at ?? 0, l.failedAt ?? 0, this.linearStarted ?? 0) >= st.linear.everyMin * 60_000) this.linear(cx);
    // Jira with no site, email or token can't run: the panel asks for them instead of failing every interval.
    const j = shared("cc.jira") ?? {};
    if (st.jira.enabled && st.jira.site && st.jira.email && st.jira.apiToken && !j.notConfigured && inHours(hour, st.jira.hours)
      && now - Math.max(j.at ?? 0, j.failedAt ?? 0, this.jiraStarted ?? 0) >= st.jira.everyMin * 60_000) this.jira(cx);
    // this.slackStarted also counts: a sweep whose result failed to save must not rerun every minute.
    const sl = shared("cc.slack") ?? {};
    if (st.slack.enabled && !sl.notConnected && inHours(hour, st.slack.hours)
      && now - Math.max(sl.lastAt ?? 0, sl.failedAt ?? 0, this.slackStarted ?? 0) >= st.slack.everyMin * 60_000) this.slack(cx);
    // Standup at settings' times; a slot missed while Herdr was closed or asleep runs once within 12 hours.
    // A draft written after the slot's time (Write now, say) already covers it.
    // A draft you've edited for that day is yours: the slot passes without a run.
    const slot = st.standup.enabled ? standupSlot(new Date(), st.standup.times, st.standup.weekdaysOnly) : null, su = this.su;
    if (slot && slot.id !== su.slot && (su.at ?? 0) < slot.at && now - slot.at < 12 * 3600_000
      && now - (this.standupStarted ?? 0) > 30 * 60_000) {
      if (su.edited && su.key === windowFor(new Date(slot.at), st.standup.cutover).key) cx.spawn(async () => { await this.changeStandup((s) => { s.slot = slot.id; }); });
      else this.standup(cx, slot);
    }
    cx.notify();
  }

  // What the Inbox footer and the Standup pane read: the draft without its undo history.
  publishStandup(status = {}) {
    const { history, ...rest } = this.su;
    this.suStatus = { ...(this.suStatus ?? {}), ...status };
    setShared("cc.standup", { ...rest, text: toText(this.su.bullets), canUndo: Boolean(history?.length), ...this.suStatus });
  }

  // One change at a time, saved and published; call from inside a cx.spawn task.
  async changeStandup(change, status = {}) {
    const before = this.suQueue;
    let release;
    this.suQueue = new Promise((r) => { release = r; });
    await before;
    try {
      change(this.su);
      await fs.mkdir(this.standupPath.replace(/\/[^/]+$/, ""), { recursive: true });
      await fs.writeFile(this.standupPath, JSON.stringify(this.su, null, 2));
      this.publishStandup(status);
    } catch (e) {
      console.log("cc-status standup:", e);
    } finally {
      release();
    }
  }

  standup(cx, slot = null) {
    if (this.standupBusy) return;
    this.standupBusy = true;
    this.standupStarted = Date.now();
    // A scheduled run writes the day its slot belongs to, even when caught up later.
    const win = windowFor(slot ? new Date(slot.at) : new Date(), this.settings.standup.cutover);
    this.publishStandup({ running: true, error: null });
    cx.spawn(async (cx) => {
      try {
        const local = await gatherLocal(win);
        const r = await this.claude(standupPrompt(win, local), STANDUP_TOOLS, ["--json-schema", STANDUP_SCHEMA], STANDUP_TIMEOUT, this.settings.standup.model, "1");
        const out = JSON.parse(r.stdout || "{}");
        const s = out.structured_output;
        if (!s?.text) throw new Error(String(out.result || s?.error || r.stderr || `claude exited ${r.code}`).split("\n")[0]);
        await this.changeStandup((st) => {
          // A rewrite of the same day can be undone; a new day starts fresh.
          if (st.key === win.key) remember(st); else st.history = [];
          Object.assign(st, { key: win.key, label: win.label, date: win.date, bullets: toBullets(s.text), edited: false,
            note: s.error || null, at: Date.now(), slot: slot?.id ?? st.slot ?? null,
            sources: { commits: local.commits.length, prs: local.prs.length, tasks: local.tasks.length, asks: local.slack.length }, cost: out.total_cost_usd });
        }, { running: false, error: null });
      } catch (e) {
        // A failed scheduled run still uses up its slot; Write now retries.
        const error = String(e?.message ?? e).slice(0, 160);
        await this.changeStandup((st) => { if (slot) st.slot = slot.id; }, { running: false, error });
      } finally {
        this.standupBusy = false;
        cx.notify();
      }
    });
  }

  // Edits from the Standup pane; "ask" has Claude change one bullet or the whole draft.
  standupAction(cx, a) {
    if (a.op !== "ask") { cx.spawn(async () => { await this.changeStandup((st) => applyEdit(st, a)); }); return; }
    if (this.suAsking || !this.su.bullets?.length) return;
    this.suAsking = true;
    this.publishStandup({ asking: a.id ?? "all", askError: null });
    cx.spawn(async (cx) => {
      try {
        const r = await this.claude(askPrompt(this.su, a.instruction, a.id), [], ["--json-schema", ASK_SCHEMA], 180_000, this.settings.standup.model, "0.3");
        const out = JSON.parse(r.stdout || "{}");
        const bullets = out.structured_output?.bullets;
        if (!Array.isArray(bullets)) throw new Error(String(out.result || r.stderr || `claude exited ${r.code}`).split("\n")[0]);
        await this.changeStandup((st) => applyAsk(st, a.id, bullets), { asking: false });
      } catch (e) {
        this.publishStandup({ asking: false, askError: String(e?.message ?? e).slice(0, 160) });
      } finally {
        this.suAsking = false;
        cx.notify();
      }
    });
  }

  async claude(prompt, tools, extra, timeout, model = "haiku", budget = "0.5") {
    const dir = `${appHome()}/data/cc-claude`;
    await exec("mkdir", ["-p", dir]);
    return exec(await claudeBin(), [
      "-p", prompt, "--model", model, "--allowedTools", tools.join(","), "--disallowedTools", OFF_TOOLS,
      "--output-format", "json", "--no-session-persistence", "--max-budget-usd", budget, ...extra,
    ], { cwd: dir, timeout });
  }

  // Reads, changes and writes the Slack state one at a time, so a tick never races a sweep.
  // Awaited from inside a cx.spawn task: Herdr calls like setShared need one.
  async slackChange(change) {
    const before = this.slackQueue;
    let release;
    this.slackQueue = new Promise((r) => { release = r; });
    await before;
    try {
      const state = await loadState(this.slackPath);
      const status = change(state) ?? {};
      await saveState(this.slackPath, state);
      setShared("cc.slack", publish(state, { ...(shared("cc.slack") ?? {}), ...status }));
    } catch (e) {
      console.log("cc-status slack:", e);
    } finally {
      release();
    }
  }

  // forced: you asked (Check now), so it runs even when Claude Code says Slack needs a sign-in.
  slack(cx, forced = false) {
    if (this.slackBusy) return;
    this.slackBusy = true;
    this.slackStarted = Date.now();
    cx.spawn(async (cx) => {
      const started = Date.now();
      if (!forced && await needsAuth("Slack")) {
        await this.slackChange(() => ({ running: false, notConnected: true, error: null, failedAt: started }));
        this.slackBusy = false;
        return;
      }
      setShared("cc.slack", { ...(shared("cc.slack") ?? {}), running: true });
      try {
        const state = await loadState(this.slackPath);
        const r = await this.claude(slackPrompt(state, started), SLACK_TOOLS, ["--json-schema", SLACK_SCHEMA], SLACK_TIMEOUT, this.settings.slack.model, "1");
        const out = JSON.parse(r.stdout || "{}");
        const s = out.structured_output;
        if (!s) throw new Error(String(out.result || r.stderr || `claude exited ${r.code}`).split("\n")[0]);
        if (s.connected === false) {
          await this.slackChange(() => ({ running: false, notConnected: true, error: null, failedAt: started }));
          return;
        }
        if (s.error) throw new Error(s.error);
        let fresh = [];
        await this.slackChange((st) => {
          fresh = merge(st, s, started);
          st.runs = [...st.runs, { at: started, ok: true, cost: out.total_cost_usd, items: s.items.length }].slice(-50);
          return { running: false, error: null, failedAt: null, notConnected: false };
        });
        for (const it of fresh.slice(0, 3)) notify({ title: `${it.from} in ${it.channel}`, body: it.text, level: "warning", timeout: 15_000 });
      } catch (e) {
        const error = String(e?.message ?? e).slice(0, 160);
        await this.slackChange((st) => { st.runs = [...st.runs, { at: started, ok: false, error }].slice(-50); return { running: false, error, failedAt: Date.now() }; });
      } finally {
        this.slackBusy = false;
        cx.notify();
      }
    });
  }

  // forced: you asked (panel, Check again, status bar); the API is free, so it just skips the schedule.
  linear(cx, forced = false) {
    if (this.linearBusy) return;
    this.linearBusy = true;
    this.linearStarted = Date.now();
    cx.spawn(async (cx) => {
      const prev = shared("cc.linear") ?? {};
      const key = this.settings.linear?.apiKey;
      if (!key) {
        setShared("cc.linear", { ...prev, running: false, notConfigured: true, failedAt: Date.now() });
        this.linearBusy = false;
        return;
      }
      setShared("cc.linear", { ...prev, running: true, notConfigured: false });
      try {
        const issues = await openIssues(key);
        setShared("cc.linear", { issues, at: Date.now(), running: false, notConfigured: false, error: null });
      } catch (e) {
        // Keep the last good list: cc-tasks and cc-tabs derive notes files and links from it.
        setShared("cc.linear", { ...prev, running: false, notConfigured: Boolean(e?.notConfigured), error: String(e?.message ?? e).slice(0, 160), failedAt: Date.now() });
      } finally {
        this.linearBusy = false;
        cx.notify();
      }
    });
  }

  jira(cx, forced = false) {
    if (this.jiraBusy) return;
    this.jiraBusy = true;
    this.jiraStarted = Date.now();
    cx.spawn(async (cx) => {
      const prev = shared("cc.jira") ?? {};
      const cfg = this.settings.jira ?? {};
      if (!cfg.site || !cfg.email || !cfg.apiToken) {
        setShared("cc.jira", { ...prev, running: false, notConfigured: true, failedAt: Date.now() });
        this.jiraBusy = false;
        return;
      }
      setShared("cc.jira", { ...prev, running: true, notConfigured: false });
      try {
        const issues = await sprintIssues(cfg);
        setShared("cc.jira", { issues, at: Date.now(), running: false, notConfigured: false, error: null });
      } catch (e) {
        setShared("cc.jira", { ...prev, running: false, notConfigured: Boolean(e?.notConfigured), error: String(e?.message ?? e).slice(0, 160), failedAt: Date.now() });
      } finally {
        this.jiraBusy = false;
        cx.notify();
      }
    });
  }

  // Start from issue asks for this once the dialog has closed.
  moveIssue(cx, move) {
    const provider = move.provider === "jira" ? "jira" : "linear";
    cx.spawn(async (cx) => {
      let ok = false, text = "";
      try {
        text = provider === "jira"
          ? await jiraMove(this.settings.jira, move.identifier)
          : await linearMove(this.settings.linear?.apiKey, move.identifier);
        ok = true;
      } catch (e) {
        text = String(e?.message ?? e);
      }
      notify({ title: ok ? `${move.identifier} moved to ${text || "In Progress"}` : `Couldn't move ${move.identifier}`, body: ok ? undefined : text.slice(0, 160), level: ok ? "success" : "warning" });
      if (provider === "jira") this.jira(cx); else this.linear(cx);
    });
  }

  syncRequests(cx) {
    if (this.settings.demo) return;
    // Settings changes from the dialog or the Start dialog: merged, saved, published.
    const up = shared("cc.settings.update");
    if (this.settingsLoaded && up?.at > this.handled.settings) {
      this.handled.settings = up.at;
      if (up.patch) {
        const next = patch(this.settings, up.patch);
        setShared("cc.settings.update", { at: up.at });
        cx.spawn(async (cx) => {
          try { await saveSettings(this.settingsPath, next); await exec("chmod", ["600", this.settingsPath]).catch(() => {}); this.settings = next; this.settingsError = null; }
          catch (e) { this.settingsError = String(e?.message ?? e); }
          this.publishSettings();
          if (!next.repoRoots) await this.findAutoRoots();
          if (up.patch?.linear) {
            if (next.linear.enabled === false) setShared("cc.linear", { issues: [], at: null, running: false, error: null, notConfigured: false });
            else if (next.linear.apiKey) this.linear(cx, true);
          }
          if (up.patch?.jira) {
            if (next.jira.enabled === false) setShared("cc.jira", { issues: [], at: null, running: false, error: null, notConfigured: false });
            else if (next.jira.site && next.jira.email && next.jira.apiToken) this.jira(cx, true);
          }
        });
      }
    }
    const request = shared("cc.linear.request") ?? 0, move = shared("cc.linear.move");
    if (request > this.handled.request) { this.handled.request = request; this.linear(cx, true); }
    if (move?.at > this.handled.move) { this.handled.move = move.at; this.moveIssue(cx, move); }
    const jreq = shared("cc.jira.request") ?? 0, jmove = shared("cc.jira.move");
    if (jreq > this.handled.jiraRequest) { this.handled.jiraRequest = jreq; this.jira(cx, true); }
    if (jmove?.at > this.handled.jiraMove) { this.handled.jiraMove = jmove.at; this.moveIssue(cx, jmove); }
    const ureq = shared("cc.usage.request") ?? 0;
    if (ureq > (this.handled.usage ?? 0)) { this.handled.usage = ureq; this.usage(cx, true); }
    const streq = shared("cc.standup.request") ?? 0;
    if (streq > this.handled.standup) { this.handled.standup = streq; this.standup(cx); }
    const sua = shared("cc.standup.action");
    if (sua?.at > this.handled.standupAction) { this.handled.standupAction = sua.at; this.standupAction(cx, sua); }
    const sreq = shared("cc.slack.request") ?? 0, sact = shared("cc.slack.action");
    if (sreq > this.handled.slackRequest) { this.handled.slackRequest = sreq; this.slack(cx, true); }
    if (sact?.at > this.handled.slackAction) {
      this.handled.slackAction = sact.at;
      cx.spawn(async () => { await this.slackChange((st) => { apply(st, sact, Date.now()); }); });
    }
  }

  async repoOf(cwd) {
    if (!(cwd in this.roots)) {
      const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd }).catch(() => null);
      this.roots[cwd] = r?.code === 0 ? r.stdout.trim() : null;
    }
    return this.roots[cwd];
  }

  // One PR lookup per (repo, branch) shown in a local space.
  async targets() {
    const all = panes(), out = new Map();
    for (const s of spaces()) {
      if (s.machine) continue;
      const tabIds = new Set(s.tabs.map((t) => t.id));
      for (const p of all) {
        if (!tabIds.has(p.tab) || !p.cwd || !p.branch || DEFAULT_BRANCHES.has(p.branch)) continue;
        const repo = await this.repoOf(p.cwd);
        const key = `${repo}|${p.branch}`;
        if (repo && !out.has(key)) out.set(key, { space: s.id, spaceName: s.name, repo, branch: p.branch });
      }
    }
    return [...out.values()];
  }

  refresh(cx, forceReviews) {
    if (this.busy) return;
    this.busy = true;
    this.lastRun = Date.now();
    cx.spawn(async (cx) => {
      try {
        const prev = shared("cc.github") ?? {};
        const prs = [];
        for (const t of await this.targets()) {
          const r = await exec("gh", ["pr", "view", t.branch, "--json", "number,title,url,state,isDraft,reviewDecision,statusCheckRollup"], { cwd: t.repo, timeout: 20_000 }).catch(() => null);
          if (r?.code !== 0) continue;
          const pr = JSON.parse(r.stdout);
          if (pr.state !== "OPEN") continue;
          prs.push({ ...t, number: pr.number, title: pr.title, url: pr.url, draft: pr.isDraft, review: pr.reviewDecision, ...ciState(pr.statusCheckRollup) });
        }
        let reviews = prev.reviews ?? [];
        if (forceReviews || Date.now() - this.reviewsAt >= REVIEWS_EVERY) {
          // Direct requests by default: team requests (review-requested) can flood the list.
          const scope = this.settings.github.reviews === "all" ? "--review-requested=@me" : "user-review-requested:@me";
          const r = await exec("gh", ["search", "prs", scope, "--state=open", "--json", "number,title,url,repository,author", "--limit", "20"], { timeout: 20_000 });
          if (r.code !== 0) throw new Error(r.stderr.trim().split("\n")[0] || "gh search failed");
          reviews = JSON.parse(r.stdout).map((x) => ({ number: x.number, title: x.title, url: x.url, repo: x.repository?.nameWithOwner ?? "", author: x.author?.login ?? "" }));
          this.reviewsAt = Date.now();
        }
        const next = { prs, reviews };
        if (!same(next, { prs: prev.prs, reviews: prev.reviews })) setShared("cc.github", next);
        this.error = null;
      } catch (e) {
        this.error = String(e?.message ?? e).slice(0, 120);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  // Reads a blocked agent's screen once per blocked spell; drops agents that moved on.
  syncSnippets(cx) {
    const blocked = new Set(agents().filter((a) => a.status === "blocked").map((a) => a.address));
    const stored = shared("cc.snippets") ?? {};
    const kept = Object.fromEntries(Object.entries(stored).filter(([k]) => blocked.has(k)));
    if (!same(kept, stored)) setShared("cc.snippets", kept);
    for (const address of blocked) {
      if (address in kept || this.reading.has(address)) continue;
      this.reading.add(address);
      cx.spawn(async () => {
        const r = await hc(["read", address, "--lines", "0"]).catch(() => null);
        this.reading.delete(address);
        if (r?.code === 0) setShared("cc.snippets", { ...(shared("cc.snippets") ?? {}), [address]: snippet(r.stdout) });
      });
    }
  }

  hint() {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  render(cx) {
    this.syncSnippets(cx);
    this.syncRequests(cx);
    const t = theme();
    const space = spaces().find((s) => s.active);
    const list = agents();
    const needs = list.filter((a) => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    const sync = this.error ? `GitHub: ${this.error}` : this.busy ? "GitHub: checking…" : this.lastRun ? `GitHub ${ago(this.lastRun)}` : "GitHub";
    const st = this.settings;
    const lin = shared("cc.linear") ?? {};
    const linSync = lin.running ? "Linear: checking…" : !st.linear.apiKey ? "Linear: no token" : lin.error ? "Linear: failed" : lin.at ? `Linear ${ago(lin.at)}` : "Linear";
    const j = shared("cc.jira") ?? {};
    const jiraReady = Boolean(st.jira.site && st.jira.email && st.jira.apiToken);
    const jiraSync = j.running ? "Jira: checking…" : !jiraReady ? "Jira: setup" : j.error ? "Jira: failed" : j.at ? `Jira ${ago(j.at)}` : "Jira";
    const sl = shared("cc.slack") ?? {};
    const asks = (sl.items ?? []).filter((i) => i.kind === "ask" && !i.ticked).length;
    const slSync = sl.running ? "Slack: sweeping…" : sl.notConnected ? "Slack: not connected" : sl.error ? "Slack: failed" : sl.lastAt ? `Slack ${ago(sl.lastAt)}` : "Slack";
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), (el) => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} agents`)
        .when(needs > 0, (el) => el.child(div().text_color(t.blocked).child(`· ${needs} needs you`))))
      .child(div().flex_1())
      .when(st.slack.enabled && asks > 0, (el) => el.child(h_flex().id("cc-slack-asks").gap(4).cursor_pointer()
        .on_click(() => { run("layout.select", { stack: "panel-body", child: "inbox" }); run("layout.show", { id: "panel" }); setShared("cc.inbox.filter", "slack"); })
        .child(div().font_semibold().text_color(t.blocked).child(String(asks))).child("Slack to do")))
      .when(st.slack.enabled, (el) => el.child(div().id("cc-slack-sync").text_color(sl.error || sl.notConnected ? t.blocked : t.dim).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.slack(cx, true); cx.notify(); }).child(slSync)))
      .when(st.linear.enabled, (el) => el.child(div().id("cc-linear-sync").text_color(lin.error ? t.blocked : t.dim).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.linear(cx, true); cx.notify(); }).child(linSync)))
      .when(st.jira.enabled, (el) => el.child(div().id("cc-jira-sync").text_color(j.error ? t.blocked : t.dim).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.jira(cx, true); cx.notify(); }).child(jiraSync)))
      .when(st.github.enabled, (el) => el.child(div().id("cc-sync").text_color(this.error ? t.blocked : t.dim).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.refresh(cx, true); cx.notify(); }).child(sync)))
      .child(div().id("cc-settings").text_color(this.settingsError ? t.blocked : t.dim).hover((s) => s.text_color(t.foreground))
        .on_click(() => openOverlay({ mod: "cc-settings", kind: "dialog", width: 640, height: 0.85 }))
        .child(this.settingsError ? "Settings: file has an error" : "Settings"))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint()));
  }
}
