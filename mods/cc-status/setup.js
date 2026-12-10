// Sets up the worktrees Herdr's own New worktree makes (sidebar, + menu, palette), which has no setup step of its own.
// When a local space opens on a linked checkout under worktrees.directory that git made in the last few minutes, a
// shell split below its first terminal runs `git-wta --setup <checkout>`, so the output and any error stay in view.
// The cc-setup-done marker in the checkout's git folder makes it happen once; Start from issue sets up its own
// checkouts and writes the marker too.

import { spaces, panes, exec, hc, run, appHome, readTextFile, home } from "herdr";

export const SETUP_DONE = "cc-setup-done";
export const START_PENDING = "cc-start-setup-pending";
const FRESH_MS = 10 * 60_000;
const SETUP_FILES = [".worktreeinclude", ".agents/worktrees.json", ".cursor/worktrees.json"];

// The shipped worktree mod's setting: settings.json's worktrees.directory, default ~/.herdr/worktrees.
async function worktreesRoot() {
  let directory = "~/.herdr/worktrees";
  try { directory = JSON.parse((await readTextFile(`${appHome()}/settings.json`)) ?? "{}")?.worktrees?.directory || directory; } catch {}
  return directory.trim().replace(/^~(?=\/|$)/, home()).replace(/\/+$/, "");
}

const ok = async (program, args, opts) => (await exec(program, args, opts).catch(() => null))?.code === 0;
const quote = (s) => (/^[\w@%+=:,./~-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

// When git made the checkout: its git folder's birth time (macOS), else its change time (Linux).
async function madeAt(dir) {
  for (const args of [["-f", "%B", dir], ["-c", "%W", dir], ["-c", "%Z", dir]]) {
    const r = await exec("stat", args).catch(() => null);
    const s = Number(r?.code === 0 ? r.stdout.trim() : NaN);
    if (s > 0) return s * 1000;
  }
  return 0;
}

export class WorktreeSetup {
  constructor() {
    this.checked = new Set();
    this.wta = undefined;
  }

  // Call often (every few seconds); each space is looked at once.
  check(cx) {
    const fresh = spaces().filter((s) => !s.machine && !this.checked.has(s.id) && s.tabs?.length);
    if (!fresh.length || this.running) return;
    this.running = true;
    cx.spawn(async (cx) => {
      try {
        if (this.wta === undefined) {
          const r = await exec("sh", ["-c", "command -v git-wta"]).catch(() => null);
          this.wta = r?.code === 0 ? r.stdout.trim() : null;
        }
        const root = await worktreesRoot();
        for (const s of fresh) {
          this.checked.add(s.id);
          if (this.wta) await this.consider(s, root, cx).catch(() => {});
        }
      } finally { this.running = false; }
    });
  }

  async consider(s, root, cx) {
    const tab = s.tabs[0].id;
    const first = panes().find((p) => p.tab === tab && p.terminal);
    const folder = first?.cwd || s.folder;
    if (!first || !folder || !(folder === root || folder.startsWith(`${root}/`))) return;
    const r = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir"], { cwd: folder });
    if (r.code !== 0) return;
    const [top, gitDir, common] = r.stdout.trim().split("\n");
    if (!top || !gitDir || gitDir === common) return;
    const marker = `${gitDir}/${SETUP_DONE}`;
    // Start from issue's own setup is under way (or failed, and its next Start retries it).
    if (await ok("test", ["-e", marker]) || await ok("test", ["-e", `${gitDir}/${START_PENDING}`])) return;
    if (Date.now() - (await madeAt(gitDir)) > FRESH_MS) return;
    const main = common.replace(/\/\.git$/, "");
    let wanted = false;
    for (const f of SETUP_FILES) if (await ok("test", ["-e", `${main}/${f}`])) { wanted = true; break; }
    if (!(await ok("touch", [marker])) || !wanted) return;

    const before = new Set(panes().filter((p) => p.tab === tab).map((p) => p.pane));
    run("pane.split", { direction: "down", pane: first.pane });
    let split = null;
    for (let i = 0; i < 40 && !split; i++) {
      await cx.sleep(100);
      split = panes().find((p) => p.tab === tab && p.terminal && !before.has(p.pane));
    }
    const program = this.wta.endsWith("/git-wta") ? "git-wta" : quote(this.wta);
    const short = top.replace(home(), "~");
    const where = quote(short) === short ? short : quote(top);
    if (split) await hc(["send", split.terminal, `${program} --setup ${where}`]);
  }
}
