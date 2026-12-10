// Sets up the worktrees Herdr's own New worktree makes (sidebar, + menu, palette), which has no setup step of its own.
// When a local space opens on a linked checkout under worktrees.directory that git made in the last few minutes, a
// shell split below its first terminal runs settings' worktree.setup there, so the output and any error stay in
// view; the split closes itself when the setup succeeds. The cc-setup-done marker in the checkout's git folder makes
// it happen once; Start writes the marker for the checkouts it sets up itself.

import { spaces, panes, exec, hc, run } from "herdr";
import { SETUP_DONE, ok, quote, worktreesRoot, setupArgv } from "./git.js";

const FRESH_MS = 10 * 60_000;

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
  constructor() { this.checked = new Set(); }

  // Call often (every few seconds); each space is looked at once.
  check(cx, setup) {
    const fresh = spaces().filter((s) => !s.machine && !this.checked.has(s.id) && s.tabs?.length);
    if (!fresh.length || this.running) return;
    this.running = true;
    cx.spawn(async (cx) => {
      try {
        const root = await worktreesRoot();
        for (const s of fresh) {
          this.checked.add(s.id);
          if (setup) await this.consider(s, root, setup, cx).catch(() => {});
        }
      } finally { this.running = false; }
    });
  }

  async consider(s, root, setup, cx) {
    const tab = s.tabs[0].id;
    const first = panes().find((p) => p.tab === tab && p.terminal);
    const folder = first?.cwd || s.folder;
    if (!first || !folder || !(folder === root || folder.startsWith(`${root}/`))) return;
    const r = await exec("git", ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"], { cwd: folder });
    if (r.code !== 0) return;
    const [gitDir, common] = r.stdout.trim().split("\n");
    if (!gitDir || gitDir === common) return;
    const marker = `${gitDir}/${SETUP_DONE}`;
    if (await ok("test", ["-e", marker]) || Date.now() - (await madeAt(gitDir)) > FRESH_MS) return;
    if (!(await ok("touch", [marker]))) return;

    const before = new Set(panes().filter((p) => p.tab === tab).map((p) => p.pane));
    run("pane.split", { direction: "down", pane: first.pane });
    let split = null;
    for (let i = 0; i < 40 && !split; i++) {
      await cx.sleep(100);
      split = panes().find((p) => p.tab === tab && p.terminal && !before.has(p.pane));
    }
    const main = common.endsWith("/.git") ? common.slice(0, -5) : common;
    if (split) await hc(["send", split.terminal, `${setupArgv(main, setup).map(quote).join(" ")} && exit`]);
  }
}
