// Copies text to the system clipboard with the first tool that fits, in the order ctrlc (~/.dotfiles) tries them:
// wl-copy on Wayland (not WSL), pbcopy, xclip, then clip.exe (WSL). Needs sh, so not Herdr on Windows itself.

import { exec } from "herdr";

const COPY = `
if [ -n "$WAYLAND_DISPLAY" ] && [ -z "$WSL_DISTRO_NAME" ] && command -v wl-copy >/dev/null; then set -- wl-copy --type text/plain
elif command -v pbcopy >/dev/null; then set -- pbcopy
elif command -v xclip >/dev/null; then set -- xclip -in -selection clipboard
elif command -v clip.exe >/dev/null; then set -- clip.exe
else echo "no clipboard tool found (wl-copy, pbcopy, xclip or clip.exe)" >&2; exit 1
fi
printf %s "$TEXT" | "$@"`;

// Returns an error or "".
export async function copyText(text) {
  const r = await exec("sh", ["-c", `TEXT=$1; shift; ${COPY}`, "sh", text]).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
  return r.code === 0 ? "" : `Couldn't copy: ${(r.stderr || `exit code ${r.code}`).trim()}`;
}
