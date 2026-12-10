// The apps in the new-tab menu, in the order they show, by the letter that starts them. `run` is the program the
// menu launches (with `exec`, so quitting it closes its tab); the rest is the program table entry install.mjs adds to
// programs.json, and only where the executable is installed. n, w and o are the menu's own keys.
export const RESERVED_KEYS = ["n", "w", "o"];

export const APPS = {
  fa: { letter: "a", name: "FZF Agent", icon: "icons/agent.svg", tint: true, tile: "#7c3aed", color: "#ffffff", run: ["fa"] },
  tuicr: { letter: "r", name: "Git Changes", icon: "mods/cc-new-menu/icons/tuicr.svg", tint: true, tile: "#5b6ee1", color: "#ffffff", run: ["tuicr"] },
  nvim: { letter: "e", run: ["nvim"] },
  lazygit: { letter: "g", name: "Lazygit", run: ["lazygit"] },
  yazi: { letter: "y", name: "Yazi", icon: "mods/cc-new-menu/icons/yazi.svg", tint: true, tile: "#d99a2b", color: "#ffffff", run: ["yazi"] },
};
// What a plain key does in the menu: an index into the apps shown, an agent's index (a digit), "terminal", "space",
// "worktree-new", "worktree-open", or null for a key the menu ignores.
export function menuAction(key, apps, agents) {
  const lower = key.length === 1 ? key.toLowerCase() : key;
  const app = apps.findIndex((a) => APPS[a.key]?.letter === lower);
  if (app >= 0) return { app };
  if (/^[1-9]$/.test(lower) && Number(lower) <= agents) return { agent: Number(lower) - 1 };
  if (lower === "enter" || lower === "return") return { terminal: true };
  if (lower === "n") return { space: true };
  if (lower === "w") return { worktree: "new" };
  if (lower === "o") return { worktree: "open" };
  return null;
}

// A letter starts one app; digits are the agents' and n, w, o are the menu's own, so none may repeat.
export function checkLetters(table = APPS) {
  const taken = new Set(RESERVED_KEYS);
  for (const [key, app] of Object.entries(table)) {
    if (!/^[a-z]$/.test(app.letter ?? "") || taken.has(app.letter))
      throw new Error(`mods/cc-new-menu/apps.js: ${key} needs a letter a-z that nothing else uses; ${[...taken].join(", ")} are taken`);
    taken.add(app.letter);
  }
}
