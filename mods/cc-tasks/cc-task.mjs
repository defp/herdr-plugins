#!/usr/bin/env node
// Task notes and summaries for the Tasks panel. Files live in <repo>/.agents/tasks/ (kept out of git via info/exclude):
//   <ISSUE>.md               your notes, for work on a Linear or Jira issue's branch
//   <space>.md, "## <tab>"   the same without an issue: one file per space, a section per tab
//   .summary/<key>.json      the summary the Tasks panel shows, written when you press Summarize
//
//   cc-task.mjs notes <json>      create the panel's notes file and section: {root, file, section, heading}
//   cc-task.mjs summarize <json>  summarize the tab's agent from its own transcript (Claude Code, pi):
//                                 {root, key, file, section, title, branch, agent, cwd, terminal}
//   cc-task.mjs clear <json>      delete the stored summary and its error: {root, key}
//   cc-task.mjs draft <json>      draft a ticket (title, description) for an agent's work from its transcript, and
//                                 print it as JSON: {agent, cwd, terminal, title, root?, key?}
//   cc-task.mjs prompt <json>     write an agent's first message from an issue, and print it as JSON: {title, issue}
// summarize, draft and prompt take `ai`: {agent, model, effort}, which program writes it and how (settings' `ai`).

import { spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

const HOME = homedir();
const APP = process.env.HERDR_APP_HOME || join(HOME, ".config", "herdr-app");
const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || join(HOME, ".claude");
const PI_HOME = process.env.PI_CODING_AGENT_DIR || join(HOME, ".pi", "agent");
// Claude Code installs to ~/.local/bin, which isn't always on PATH elsewhere.
const CLAUDE = process.env.CLAUDE_BIN || (existsSync(join(HOME, ".local", "bin", "claude")) ? join(HOME, ".local", "bin", "claude") : "claude");
const EDIT_TOOLS = new Set(["edit", "write", "multiedit", "notebookedit"]);
const ASK_TOOLS = new Set(["askuserquestion", "ask_user", "question"]);
const MODEL = "haiku";
const BUDGET = 24_000;

const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 20_000 });
  return r.status === 0 ? r.stdout.trim() : null;
};
const readJson = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const writeAtomic = (f, text) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(`${f}.tmp`, text); renameSync(`${f}.tmp`, f); };
const list = (dir) => { try { return readdirSync(dir); } catch { return []; } };
const mtime = (f) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
const newest = (files) => files.map((f) => [f, mtime(f)]).filter(([, m]) => m).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
const ESC = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function firstLine(file) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(8192);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return JSON.parse(buf.subarray(0, n).toString("utf8").split("\n")[0]);
  } catch { return null; } finally { closeSync(fd); }
}

function ensureIgnored(root) {
  let common = run("git", ["rev-parse", "--git-common-dir"], root);
  if (!common) return;
  if (!isAbsolute(common)) common = join(root, common);
  const exclude = join(common, "info", "exclude");
  const text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!text.split("\n").includes(".agents/tasks/")) {
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `${text && !text.endsWith("\n") ? "\n" : ""}.agents/tasks/\n`);
  }
}

// The notes file, with "## <section>" in it when the task has one. Returns its path.
function ensureNotes({ root, file, section, heading }) {
  const dir = join(root, ".agents", "tasks");
  const notes = join(dir, file);
  mkdirSync(dir, { recursive: true });
  ensureIgnored(root);
  const text = existsSync(notes) ? readFileSync(notes, "utf8") : "";
  if (!text) writeFileSync(notes, `# ${heading}\n\n${section ? `## ${section}\n\n` : ""}`);
  else if (section && !text.split("\n").includes(`## ${section}`)) appendFileSync(notes, `${text.endsWith("\n") ? "" : "\n"}\n## ${section}\n\n`);
  return notes;
}

// Whether a process was started in that Herdr terminal, to tell apart two agents in one folder.
function inTerminal(pid, terminal) {
  if (!pid || !terminal) return false;
  const proc = `/proc/${pid}/environ`;
  if (existsSync(proc)) { try { return readFileSync(proc, "utf8").split("\0").includes(`HC_TERMINAL_ID=${terminal}`); } catch { return false; } }
  const out = run("ps", ["-E", "-ww", "-p", String(pid), "-o", "command="]);
  return Boolean(out && new RegExp(`(?:^|\\s)HC_TERMINAL_ID=${ESC(terminal)}(?:\\s|$)`).test(out));
}

// Claude Code: ~/.claude/sessions/<pid>.json names the live session; its transcript is projects/<folder>/<id>.jsonl.
function claudeTranscript(cwd, terminal) {
  const projects = join(CLAUDE_HOME, "projects");
  const folder = (dir) => join(projects, dir.replace(/[^a-zA-Z0-9]/g, "-"));
  const sdir = join(CLAUDE_HOME, "sessions");
  const sessions = list(sdir).filter((f) => /^\d+\.json$/.test(f)).map((f) => readJson(join(sdir, f))).filter((s) => s?.sessionId);
  const live = sessions.find((s) => inTerminal(s.pid, terminal))
    ?? sessions.filter((s) => s.cwd === cwd).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
  if (live) {
    const file = [folder(live.cwd ?? cwd), ...list(projects).map((d) => join(projects, d))]
      .map((d) => join(d, `${live.sessionId}.jsonl`)).find(existsSync);
    if (file) return file;
  }
  return newest(list(folder(cwd)).filter((f) => f.endsWith(".jsonl")).map((f) => join(folder(cwd), f)));
}

// The folder of the agent process in that terminal, where /proc shows it: the pane's folder can be a shell's.
function agentCwd(terminal, names) {
  if (!terminal || !existsSync("/proc/self/environ")) return null;
  for (const pid of list("/proc").filter((d) => /^\d+$/.test(d))) {
    try {
      const argv0 = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[0].trim();
      if (!names.includes(argv0.split("/").pop()) || !inTerminal(pid, terminal)) continue;
      return realpathSync(`/proc/${pid}/cwd`);
    } catch { /* gone, or not ours */ }
  }
  return null;
}

// pi: sessions/<folder>/<time>_<id>.jsonl, the first line naming the folder it ran in.
function piTranscript(cwd, terminal) {
  cwd = agentCwd(terminal, ["pi"]) ?? cwd;
  const root = join(PI_HOME, "sessions");
  const latest = list(root).map((d) => newest(list(join(root, d)).filter((f) => f.endsWith(".jsonl")).map((f) => join(root, d, f)))).filter(Boolean);
  return newest(latest.filter((f) => firstLine(f)?.cwd === cwd));
}

const AGENTS = { "claude-code": ["Claude Code", claudeTranscript], claude: ["Claude Code", claudeTranscript], pi: ["pi", piTranscript] };

const stripReminders = (s) => s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
const resultText = (content) => (typeof content === "string" ? content : (content ?? []).map((x) => x.text ?? "").join("\n")).trim();

// Both formats as one list of messages: { line, role, parts: [{ text } | { tool, id, input } | { result, id, ok, text }] }.
function readTranscript(file) {
  // Whole lines only: the last piece is "" or a line still being written, left for the next run.
  const lines = readFileSync(file, "utf8").split("\n").slice(0, -1);
  const messages = [];
  lines.forEach((raw, line) => {
    if (!raw) return;
    let o;
    try { o = JSON.parse(raw); } catch { return; }
    const parts = [];
    if ((o.type === "user" || o.type === "assistant") && o.message && !o.isMeta && !o.isSidechain) {
      const content = typeof o.message.content === "string" ? [{ type: "text", text: o.message.content }] : o.message.content ?? [];
      for (const c of content) {
        if (c.type === "text") parts.push({ text: stripReminders(c.text ?? "") });
        else if (c.type === "tool_use") parts.push({ tool: c.name, id: c.id, input: c.input ?? {} });
        else if (c.type === "tool_result") parts.push({ result: true, id: c.tool_use_id, ok: !c.is_error, text: resultText(c.content) });
      }
      messages.push({ line, role: o.type, parts });
    } else if (o.type === "message" && o.message) {
      const m = o.message;
      if (m.role === "toolResult") parts.push({ result: true, id: m.toolCallId, ok: !m.isError, text: resultText(m.content) });
      else if (m.role === "user" || m.role === "assistant") {
        for (const c of typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content ?? []) {
          if (c.type === "text") parts.push({ text: c.text ?? "" });
          else if (c.type === "toolCall") parts.push({ tool: c.name, id: c.id, input: c.arguments ?? {} });
        }
      } else return;
      messages.push({ line, role: m.role === "assistant" ? "assistant" : "user", parts });
    }
  });
  return { messages, lines: lines.length };
}

// The messages as short lines for the summarizer. Over budget: your first prompt, your latest ones (up to half), then the latest work.
function digest(messages) {
  const out = [], edits = new Set(), plans = new Set(), tools = new Map();
  for (const m of messages) {
    for (const p of m.parts) {
      if (p.text && m.role === "user" && !p.result) out.push({ person: true, s: `PERSON: ${p.text.slice(0, 1500)}` });
      else if (p.text && !p.result) out.push({ s: `AGENT: ${p.text.slice(0, 700)}` });
      else if (p.tool) {
        const name = p.tool.toLowerCase(), i = p.input;
        tools.set(p.id, name);
        const file = i.file_path ?? i.notebook_path ?? i.path;
        if (EDIT_TOOLS.has(name) && file) edits.add(file);
        if (/\/\.claude\/plans\/|\.agents\/tasks\/.*plan/i.test(file ?? "")) plans.add(file);
        if (p.tool === "ExitPlanMode" && i.plan) out.push({ s: `PLAN: ${String(i.plan).slice(0, 1500)}` });
        const what = i.command ?? file ?? i.pattern ?? i.description ?? "";
        out.push({ s: `TOOL ${p.tool}${what ? `: ${String(what).slice(0, 160)}` : ""}` });
      } else if (p.result) {
        // A command's outcome, so passing tests and checks count as verified; and answers you gave the agent.
        const name = tools.get(p.id);
        if (name === "bash") out.push({ s: `RESULT ${p.ok ? "(ok)" : "(failed)"}: ${p.text.slice(-240)}` });
        else if (ASK_TOOLS.has(name)) out.push({ person: true, s: `PERSON ANSWERED: ${p.text.slice(0, 600)}` });
      }
    }
  }
  const keep = out.map(() => false);
  let room = BUDGET;
  const take = (n) => { if (!keep[n] && room > 0) { keep[n] = true; room -= out[n].s.length; } };
  const first = out.findIndex((x) => x.person);
  if (first >= 0) take(first);
  for (let n = out.length - 1; n >= 0 && room > BUDGET / 2; n--) if (out[n].person) take(n);
  for (let n = out.length - 1; n >= 0 && room > 0; n--) take(n);
  const text = out.flatMap((x, n) => keep[n] ? [x.s] : n && keep[n - 1] ? ["(…)"] : []).join("\n");
  return { text, edits: [...edits], plans: [...plans] };
}

// One run, without tools, of the agent settings name for a job, answering in `schema`. ai: { agent: "claude" | "pi" |
// "opencode", model, effort }; nothing set is Claude Code with Haiku. Claude Code is held to the schema; pi and
// OpenCode are asked for JSON, and their answer is read for it. Returns { out } or { why, raw }.
function ask(ai, prompt, schema) {
  const agent = String(ai?.agent || "claude").toLowerCase().replace(/[^a-z]/g, ""), model = String(ai?.model ?? "").trim(), effort = String(ai?.effort ?? "").trim();
  const cwd = join(APP, "data", "cc-claude");
  mkdirSync(cwd, { recursive: true });
  const run = (cmd, args) => spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 180_000, env: process.env, maxBuffer: 16 << 20 });
  if (agent === "claude" || agent === "claudecode") {
    // A bigger model than the default costs more for the same job.
    const r = run(CLAUDE, ["-p", prompt, "--model", model || MODEL, ...(effort ? ["--effort", effort] : []), "--tools", "", "--output-format", "json",
      "--json-schema", schema, "--no-session-persistence", "--max-budget-usd", model && model !== MODEL ? "2" : "0.3"]);
    let reply = null;
    try { reply = JSON.parse(r.stdout); } catch { /* reported below */ }
    if (reply?.structured_output) return { out: reply.structured_output };
    return { why: (reply?.result || r.error?.message || r.stderr || "no answer").trim().split("\n")[0].slice(0, 200), raw: `${r.status}\n${r.stdout}\n${r.stderr}` };
  }
  const asked = `${prompt}\n\nAnswer with one JSON object and nothing else, matching this JSON schema:\n${schema}`;
  const args = agent === "pi" ? ["-p", "--no-session", "--no-tools", ...(model ? ["--model", model] : []), ...(effort ? ["--thinking", effort] : []), asked]
    : agent === "opencode" ? ["run", "--archived", ...(model ? ["--model", effort ? `${model}#${effort}` : model] : []), asked]
    : null;
  if (!args) return { why: `settings' ai names the agent "${ai.agent}": it can be claude, pi or opencode.`, raw: "" };
  const r = run(agent, args);
  const text = r.stdout ?? "", from = text.indexOf("{"), to = text.lastIndexOf("}");
  try { if (from >= 0 && to > from) return { out: JSON.parse(text.slice(from, to + 1)) }; } catch { /* reported below */ }
  return { why: (r.error?.message || r.stderr || text || "no answer").trim().split("\n")[0].slice(0, 200), raw: `${r.status}\n${r.stdout}\n${r.stderr}` };
}

const SCHEMA = JSON.stringify({
  type: "object", required: ["goal", "steps", "decisions", "notDone"],
  properties: {
    goal: { type: "string" }, planFile: { type: "string" },
    steps: { type: "array", items: { type: "object", required: ["state", "text"], properties: { state: { enum: ["done", "now", "todo"] }, text: { type: "string" } } } },
    decisions: { type: "array", items: { type: "object", required: ["kind", "text"], properties: { kind: { enum: ["decision", "assumption", "you_said"] }, text: { type: "string" } } } },
    notDone: { type: "array", items: { type: "string" } },
  },
});

function summarize(arg) {
  const t = JSON.parse(arg);
  const [name, find] = AGENTS[t.agent] ?? [];
  if (!find) throw new Error(`Summarize can't read ${t.agent ? `${t.agent}'s` : "this agent's"} transcript yet: Claude Code and pi only.`);
  const transcript = find(t.cwd, t.terminal);
  if (!transcript) throw new Error(`No ${name} transcript found for ${t.cwd}.`);

  const dir = join(t.root, ".agents", "tasks");
  mkdirSync(dir, { recursive: true });
  ensureIgnored(t.root);
  const out = join(dir, ".summary", `${t.key}.json`);
  const lock = `${out}.lock`;
  if (existsSync(lock) && Date.now() - mtime(lock) < 5 * 60_000) throw new Error("A summary of this task is already being written.");
  writeAtomic(lock, String(process.pid));
  try {
    const prev = readJson(out);
    const { messages, lines } = readTranscript(transcript);
    // Only what the agent did since the last summary of the same transcript; a new session starts from its beginning.
    const from = prev?.transcript === transcript && prev.cursor <= lines ? prev.cursor : 0;
    const work = digest(messages.filter((m) => m.line >= from));
    if (!work.text) {
      if (prev) { console.log("Nothing new since the last summary."); return; }
      throw new Error(`The ${name} transcript has nothing to summarize yet.`);
    }
    const notesFile = join(dir, t.file);
    let notes = existsSync(notesFile) ? readFileSync(notesFile, "utf8") : "";
    if (t.section) notes = notes.split(/\n(?=## )/).find((s) => s.startsWith(`## ${t.section}\n`)) ?? "";
    const prompt = [
      "You keep a short summary of an AI coding agent's task, for the developer who reviews its work.",
      prev ? "Update the previous summary with the agent's work since then. Return the whole summary:" : "Summarize the agent's work so far:",
      "- goal: one or two sentences.",
      "- steps: the plan, at most 7, each done, now or todo.",
      "- decisions: at most 8. kind decision = a choice the agent made; assumption = something it assumed without confirmation, worded so a reviewer knows what to check; you_said = the developer's own instruction or answer, briefly quoted.",
      "- notDone: at most 5: skipped tests, TODOs, open questions, risks.",
      "- planFile: the plan file's path if one was written, else empty.",
      "Plain words, each item under 140 characters. Where the developer's notes say what the task is, follow them. Never invent.",
      `\nTask: ${t.title}`,
      `\nPrevious summary:\n${prev ? JSON.stringify({ goal: prev.goal, planFile: prev.planFile, steps: prev.steps, decisions: prev.decisions, notDone: prev.notDone }) : "(none)"}`,
      `\nDeveloper's notes:\n${notes.slice(0, 4000) || "(none)"}`,
      `\nFiles edited: ${work.edits.slice(0, 30).join(", ") || "none"}`,
      `\nPlan files written: ${work.plans.join(", ") || "none"}`,
      `\n${name} transcript${from ? " since the last summary" : ""}:\n${work.text || "(nothing yet)"}`,
    ].join("\n");
    const { out: s, why, raw } = ask(t.ai, prompt, SCHEMA);
    if (!s?.goal) {
      writeAtomic(join(dir, ".summary", `${t.key}.error`), raw ?? "");
      throw new Error(`The summary run failed: ${why ?? "the answer had no goal"}`);
    }
    writeAtomic(out, JSON.stringify({ ...s, title: t.title, notes: notesFile, section: t.section, branch: t.branch,
      agent: name, transcript, cursor: lines, runs: (prev?.runs ?? 0) + 1, updatedAt: Date.now() }, null, 2));
  } finally {
    rmSync(lock, { force: true });
  }
}

const TICKET = JSON.stringify({
  type: "object", required: ["title", "description"],
  properties: { title: { type: "string" }, description: { type: "string" } },
});

// A ticket for work that has none, drafted from the agent's transcript (and the task's summary, when there is one).
// Nothing is written or sent anywhere: the Create ticket dialog shows the draft for you to change.
function draft(arg) {
  const t = JSON.parse(arg);
  const [name, find] = AGENTS[t.agent] ?? [];
  if (!find) throw new Error(`A draft can't be written from ${t.agent ? `${t.agent}'s` : "this agent's"} transcript yet: Claude Code and pi only.`);
  const transcript = find(t.cwd, t.terminal);
  if (!transcript) throw new Error(`No ${name} transcript found for ${t.cwd}.`);
  const work = digest(readTranscript(transcript).messages);
  if (!work.text) throw new Error(`The ${name} transcript has nothing to go by yet.`);
  const summary = t.root && t.key ? readJson(join(t.root, ".agents", "tasks", ".summary", `${t.key}.json`)) : null;
  const prompt = [
    "Write a ticket for work a developer is doing with an AI coding agent, from the agent's transcript. A product manager will read it.",
    "- title: one line of at most 80 characters that says the outcome. No ticket key, no trailing period.",
    "- description: Markdown with exactly these sections, each a '## ' heading:",
    "  '## Why it matters': who is affected and how, and why now. Two to four sentences.",
    "  '## What changes': the approach, as three to six bullets.",
    "  '## Done when': criteria someone can test, as bullets.",
    "Plain words, no jargon the transcript doesn't use. Say only what the transcript supports; leave out what it doesn't tell you rather than guess.",
    `\nWhat the session is called: ${t.title || "(nothing)"}`,
    `\nSummary kept of the work:\n${summary ? JSON.stringify({ goal: summary.goal, steps: summary.steps, decisions: summary.decisions, notDone: summary.notDone }) : "(none)"}`,
    `\nFiles edited: ${work.edits.slice(0, 30).join(", ") || "none"}`,
    `\n${name} transcript:\n${work.text}`,
  ].join("\n");
  const { out, why } = ask(t.ai, prompt, TICKET);
  if (!out?.title) throw new Error(`The draft run failed: ${why ?? "the answer had no title"}`);
  console.log(JSON.stringify({ title: String(out.title).trim(), description: String(out.description ?? "").trim() }));
}

// An agent's first message, written from the issue it is started on (its description and comments, as Start read
// them) rather than the issue pasted as it is.
function firstPrompt(arg) {
  const t = JSON.parse(arg);
  const prompt = [
    "Write the first message for an AI coding agent that is about to work on the issue below, in the developer's checkout of the code.",
    "Say what to achieve and why, what is already known or decided, the constraints, how to tell it is done, and anything it should ask or find out before changing code.",
    "Keep every fact the issue gives (names, numbers, links, quoted text); don't add any it doesn't. Plain Markdown, no greeting, at most 400 words.",
    `\nIssue: ${t.title}\n\n${String(t.issue ?? "").slice(0, 40_000)}`,
  ].join("\n");
  const { out, why } = ask(t.ai, prompt, JSON.stringify({ type: "object", required: ["prompt"], properties: { prompt: { type: "string" } } }));
  if (!out?.prompt) throw new Error(`The prompt run failed: ${why ?? "the answer had no prompt"}`);
  console.log(JSON.stringify({ prompt: String(out.prompt).trim() }));
}

function clear(arg) {
  const t = JSON.parse(arg);
  const dir = join(t.root, ".agents", "tasks", ".summary");
  for (const f of [`${t.key}.json`, `${t.key}.error`]) rmSync(join(dir, f), { force: true });
  console.log("Summary cleared.");
}

const [cmd, arg] = process.argv.slice(2);
try {
  if (cmd === "notes") console.log(ensureNotes(JSON.parse(arg)));
  else if (cmd === "summarize") summarize(arg);
  else if (cmd === "clear") clear(arg);
  else if (cmd === "draft") draft(arg);
  else if (cmd === "prompt") firstPrompt(arg);
  else console.log("usage: cc-task.mjs notes <json> | summarize <json> | clear <json> | draft <json> | prompt <json>");
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
