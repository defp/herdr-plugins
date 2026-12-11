// Repo facts and the worktree setup command, shared by the fetcher, Start's jobs and the New worktree watcher.

import { exec, appHome, home, readTextFile } from "herdr";

// In a checkout's git folder once its setup has been started, so no worktree is set up twice.
export const SETUP_DONE = "cc-setup-done";

export const ok = async (program, args, opts) => (await exec(program, args, opts).catch(() => null))?.code === 0;
export const quote = (s) => (/^[\w@%+=:,./~-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
export const tilde = (p) => p.replace(home(), "~");

// owner/name from a GitHub remote, in either spelling (git@github.com:o/n.git, https://github.com/o/n); another
// host's remote keeps it (gitlab.example.com/o/n), so a GitLab issue's project finds its checkout.
export const slugOf = (url) => {
  const m = (url ?? "").trim().replace(/\.git$/, "").replace(/\/+$/, "")
    .match(/(?:^|[@/])([a-z0-9-]+(?:\.[a-z0-9-]+)+)[:/]([^/:]+(?:\/[^/:]+)+)$/i);
  if (!m) return null;
  return m[1].toLowerCase() === "github.com" ? m[2] : `${m[1]}/${m[2]}`;
};

// `git remote -v` as [{ name, slug }], one per GitHub repo, origin first.
export function remotesOf(text) {
  const found = [];
  for (const [, name, url] of (text ?? "").matchAll(/(\S+)\s+(\S+)\s+\((?:fetch|push)\)/g)) {
    const slug = slugOf(url);
    if (slug && !found.some((f) => f.slug === slug)) found.push({ name, slug });
  }
  return found.sort((a, b) => Number(b.name === "origin") - Number(a.name === "origin"));
}

// A bare repo hidden beside its worktrees (<project>/.bare) is named after its project.
export const repoName = (main) => { const parts = main.split("/"); return parts.at(-1) === ".bare" ? parts.at(-2) : parts.at(-1); };

// The checkout a folder is in, its repo's main checkout (which a linked worktree's setup copies from) and its
// GitHub names: every remote's, since a fork's issues and PRs live in its upstream. null outside git.
export async function repoOf(cwd, on) {
  const r = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd, on });
  if (r.code !== 0) return null;
  const [root, common] = r.stdout.trim().split("\n");
  if (!root || !common) return null;
  const main = common.endsWith("/.git") ? common.slice(0, -5) : common;
  const remotes = await exec("git", ["remote", "-v"], { cwd, on }).catch(() => null);
  return { root, main, name: repoName(main), slugs: remotesOf(remotes?.code === 0 ? remotes.stdout : "").map((r) => r.slug) };
}

// Where Herdr's own New worktree puts checkouts: settings.json's worktrees.directory, default ~/.herdr/worktrees.
export async function worktreesRoot() {
  let directory = "~/.herdr/worktrees";
  try { directory = JSON.parse((await readTextFile(`${appHome()}/settings.json`)) ?? "{}")?.worktrees?.directory || directory; } catch {}
  return directory.trim().replace(/^~(?=\/|$)/, home()).replace(/\/+$/, "");
}

// The setup command as a program to run in the new worktree, with the main checkout in $ROOT_WORKTREE_PATH. With
// `then` (an agent and its first message), that starts in the same terminal once the setup succeeds; a failed
// setup stops there, its output on screen.
export function setupArgv(main, setup, then = []) {
  const script = then.length
    ? `${setup}\ncode=$?\nif [ $code -ne 0 ]; then echo; echo "Worktree setup failed (exit $code), so the agent wasn't started."; exit $code; fi\nexec "$@"`
    : setup;
  return ["env", `ROOT_WORKTREE_PATH=${main}`, "sh", "-c", script, "sh", ...then];
}
