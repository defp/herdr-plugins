// Starts from issue in the background: the cc-start dialog posts a job in shared "cc.start.jobs" and closes, and this
// mod (mounted in the status bar, unlike the dialog) makes the checkout, sets it up and opens the space. Nothing here
// belongs to a dialog, so closing it, or walking away, doesn't stop the work.

import { exec, run, spaces, shared, setShared, appHome, home, notify } from "herdr";
import * as fs from "fs/promises";
import { SETUP_DONE, START_PENDING } from "./setup.js";

const JOBS = "cc.start.jobs";
const FAILED = "cc.start.failed";
// A job left in shared state this long waited for cc-status to be mounted (another layout): the person has moved on.
const JOB_TTL = 60 * 60_000;
const tilde = (p) => p.replace(home(), "~");

const ok = async (program, args, opts) => (await exec(program, args, opts).catch(() => null))?.code === 0;

// Is a `git-wta --setup` for this checkout still running, from a copy whose task died with it? Two setups in one
// checkout would fight over the same node_modules.
const setupRunning = async (path) =>
  (await exec("sh", ["-c", 'ps -ww -eo args | grep -F -e "git-wta --setup $1" | grep -v grep', "sh", path]).catch(() => null))?.code === 0;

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

// The branch's checkout: the one it already has anywhere, else a new one at path. A new branch starts from repoRoot's
// HEAD. Returns { path, created } or { error }.
async function checkout(repoRoot, branch, path) {
  const git = (args) => exec("git", args, { cwd: repoRoot, timeout: 600_000 });
  try {
    // A checkout whose folder was deleted still holds its branch until pruned.
    await git(["worktree", "prune"]);
    const list = await git(["worktree", "list", "--porcelain"]);
    const held = list.stdout.split(/\n\n+/).map((b) => b.split("\n")).find((lines) => lines.includes(`branch refs/heads/${branch}`));
    if (held) return { path: held[0].slice("worktree ".length), created: false };
    const exists = (await git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
    const r = await git(exists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, "HEAD"]);
    if (r.code === 0) return { path, created: true };
    // Another copy may have made the same checkout between the list and the add.
    const again = await git(["worktree", "list", "--porcelain"]).catch(() => null);
    const theirs = (again?.stdout ?? "").split(/\n\n+/).map((b) => b.split("\n")).find((lines) => lines.includes(`branch refs/heads/${branch}`));
    return theirs ? { path: theirs[0].slice("worktree ".length), created: false }
      : { error: (r.stderr || r.stdout || "").trim() || "git worktree add failed." };
  } catch (error) { return { error: String(error) }; }
}

// git-wta --setup copies .worktreeinclude files and runs .agents/worktrees.json's setup commands. It finds the main
// checkout from its working folder, so it runs inside the new one. Not --quiet: that drops the failing command's
// stdout, where pnpm writes its errors. Returns an error (the full output in data/cc-start) or "".
async function setup(wta, path) {
  let r;
  try { r = await exec(wta, ["--setup", path], { cwd: path, timeout: 600_000 }); }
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

const jobs = () => shared(JOBS) ?? [];

// One job at a time: each takes minutes, and the person sees the space when it opens, not before.
export class StartJobs {
  constructor() { this.running = false; this.wta = undefined; }

  // Call often (every few seconds). A job left in shared state by a copy that went away is taken again here.
  check(cx) {
    if (this.running) return;
    const stale = jobs().filter((j) => Date.now() - (j.at ?? 0) > JOB_TTL);
    if (stale.length) {
      const ids = new Set(stale.map((j) => j.id));
      setShared(JOBS, jobs().filter((j) => !ids.has(j.id)));
      for (const j of stale) notify({ title: `${j.identifier} wasn't started`, body: "It waited too long; Start it again", level: "error", timeout: 20_000 });
      return;
    }
    const job = jobs()[0];
    if (!job) return;
    this.running = true;
    cx.spawn(async (cx) => {
      try { await this.run(job, cx); }
      catch (error) { this.fail(job, String(error?.message ?? error), false); }
      finally {
        this.running = false;
        const left = jobs().filter((j) => j.id !== job.id);
        setShared(JOBS, left);
        cx.notify();
      }
    });
  }

  async run(job, cx) {
    if (this.wta === undefined) {
      const r = await exec("sh", ["-c", "command -v git-wta"]).catch(() => null);
      this.wta = r?.code === 0 ? r.stdout.trim() : null;
    }
    const co = await checkout(job.repoRoot, job.branch, job.path);
    if (co.error) return this.fail(job, co.error, false);
    // A checkout keeps a marker in its git folder until it is set up or started without setup, so a Start after a
    // setup that failed or was cut short sets it up again, and the setup Herdr's own New worktree gets leaves it be.
    const gitDir = (await exec("git", ["rev-parse", "--absolute-git-dir"], { cwd: co.path }).catch(() => null))?.stdout.trim();
    const pending = gitDir ? `${gitDir}/${START_PENDING}` : null;
    if (co.created && pending) await ok("touch", [pending]);
    const needed = co.created || (Boolean(pending) && await ok("test", ["-e", pending]));
    if (this.wta && needed && !job.skipSetup) {
      // Wait for a setup another copy left running (its task died with that copy), rather than run beside it.
      for (let i = 0; i < 300 && await setupRunning(co.path); i++) await cx.sleep(2000);
      const error = await setup(this.wta, co.path);
      if (error) return this.fail(job, error, true);
    }
    if (pending) await ok("rm", ["-f", pending]);
    if (gitDir) await ok("touch", [`${gitDir}/${SETUP_DONE}`]);
    // focus false: the person may be typing somewhere else by the time this is ready, so the space is added without
    // taking the keyboard. The toast goes there.
    const before = new Set(spaces().map((s) => s.id));
    run("space.new", { folder: co.path, tab: job.name, argv: job.argv ? [...job.argv, ...(job.msg ? [job.msg] : [])] : undefined, focus: false });
    if (job.move) setShared(job.move === "jira" ? "cc.jira.move" : "cc.linear.move", { identifier: job.identifier, provider: job.move, at: Date.now() });
    setShared(FAILED, { at: 0 });
    // The new space reaches spaces() a moment later; the toast clicks through to it.
    let made = null;
    for (let i = 0; i < 20 && !made; i++) {
      await cx.sleep(50);
      made = spaces().find((s) => s.folder === co.path && !before.has(s.id));
    }
    notify({ title: `${job.identifier} is ready`, body: `${tilde(co.path)}${job.argv ? "" : ", the prompt is on the clipboard"}`,
      level: "success", timeout: 10_000, action: made ? { name: "space.select", args: { id: made.id } } : undefined });
    cx.notify();
  }

  // What went wrong stays in shared state too: Start for that issue shows it again, with "Start without setup".
  fail(job, error, setupFailed) {
    setShared(FAILED, { id: job.identifier, at: Date.now(), error, setup: Boolean(setupFailed) });
    notify({ title: `${job.identifier} didn't start`, body: error.split("\n").filter(Boolean).slice(0, 2).join(" "),
      level: "error", timeout: 20_000 });
  }
}