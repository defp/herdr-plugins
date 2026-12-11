# git-wta

A vendored copy of [doitian/dotfiles-public](https://github.com/doitian/dotfiles-public)'s `src/git-wta.js` and
`src/lib/fs.js`, used by the worktree setup flow. It is not part of this project's MIT-licensed code: both files are
under the Mozilla Public License 2.0, see [LICENSE](LICENSE).

It needs [Bun](https://bun.sh). `git-wta` here is a small wrapper that runs the script with Bun.

## What it does

`git-wta` adds a worktree and then sets it up:

- copies untracked files matching `.worktreeinclude` (gitignore syntax) from the main checkout;
- runs `setup-worktree-unix` (or `setup-worktree`) from `.agents/worktrees.json` or
  `.cursor/worktrees.json` in the new checkout, with `ROOT_WORKTREE_PATH` set to the main checkout.

`--setup` does only those two steps for an existing worktree:

```sh
./vendor/git-wta/git-wta --setup "$ROOT_WORKTREE_PATH" .
```

To use it for new worktrees, put its absolute path in `~/.config/herdr-app/command-center.json`:

```json
"worktree": {
  "setup": "bun \"<path to this repo>/vendor/git-wta/git-wta.js\" --setup \"$ROOT_WORKTREE_PATH\" ."
}
```

Or add `vendor/git-wta` to `PATH` and keep the original `git-wta --setup "$ROOT_WORKTREE_PATH" .`.
