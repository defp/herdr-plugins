#!/usr/bin/env node
// Copies the Command Center layout, its cc-* mods and its themes into the Herdr app's folder.
//   node install.mjs              install or update, then check each mod
//   node install.mjs --switch     also switch the window to the layout
//   node install.mjs --uninstall  remove the layout, the mods, the themes, the key binding and the Cursor entry

import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS } from "./mods/cc-sync/settings.js";

const here = dirname(fileURLToPath(import.meta.url));
const app = process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
const LAYOUT = "command-center";
const MARKER = ".cc-managed";
const SETTINGS = join(app, "command-center.json");
const THEMES = join(app, "themes");
const KEY_SECTION = `layout:${LAYOUT}`;
const KEYS = { "cmd-alt-t": "layout.toggle:tasks" };
const args = new Set(process.argv.slice(2));

const mods = readdirSync(join(here, "mods")).filter((m) => m.startsWith("cc-"));
const themes = readdirSync(join(here, "themes")).filter((f) => f.endsWith(".json"));
const herdr = (...a) => execFileSync("herdr-app", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function editKeys(add) {
  const file = join(app, "keys.json");
  const keys = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  // Earlier versions bound their panels' keys globally, to a tab bar mod that is gone.
  for (const [key, action] of Object.entries(keys.global ?? {})) if (typeof action === "string" && action.startsWith("cc-tabs.")) delete keys.global[key];
  const section = keys[KEY_SECTION] ??= {};
  for (const [key, action] of Object.entries(KEYS)) {
    if (add) {
      if (section[key] && section[key] !== action) console.log(`  key ${key} is already bound to ${section[key]}; left it`);
      else section[key] = action;
    } else if (section[key] === action) delete section[key];
  }
  if (!Object.keys(section).length) delete keys[KEY_SECTION];
  writeFileSync(file, JSON.stringify(keys, null, 2) + "\n");
}

// The layout is Herdr's own with a column added, so it starts with the choices made for Herdr's (Settings > Look).
function copyLookChoices() {
  const file = join(app, "settings.json");
  if (!existsSync(file)) return;
  const settings = JSON.parse(readFileSync(file, "utf8"));
  if (!settings.layouts?.main || settings.layouts[LAYOUT]) return;
  settings.layouts[LAYOUT] = { ...settings.layouts.main };
  writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
}

// Herdr starts Cursor as `agent`. The grok-build cask installs that name too, as another name for Grok, and then
// Cursor shows as installed and starts Grok. Where `agent` is Grok, Cursor is pointed at its own `cursor-agent` in
// programs.json, so it counts as installed only when it is. An entry you wrote for Cursor yourself is left alone, as
// is a programs.json that doesn't parse; --uninstall takes the entry out again.
const CURSOR_RUN = ["cursor-agent"];
function fixCursor(add) {
  const file = join(app, "programs.json");
  let table = {};
  try { if (existsSync(file)) table = JSON.parse(readFileSync(file, "utf8")); } catch { return; }
  const run = table.programs?.cursor?.run;
  if (add) {
    const real = (name) => { try { return realpathSync(execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim()); } catch { return null; } };
    if (run || !real("agent") || real("agent") !== real("grok")) return;
    table.programs = { ...table.programs, cursor: { ...table.programs?.cursor, run: CURSOR_RUN } };
    console.log("  programs.json: Cursor runs cursor-agent, since `agent` here is Grok");
  } else {
    if (JSON.stringify(run) !== JSON.stringify(CURSOR_RUN)) return;
    delete table.programs.cursor.run;
    if (!Object.keys(table.programs.cursor).length) delete table.programs.cursor;
    if (!Object.keys(table.programs).length) delete table.programs;
    if (!Object.keys(table).length) return rmSync(file, { force: true });
  }
  writeFileSync(file, JSON.stringify(table, null, 2) + "\n");
}

if (args.has("--uninstall")) {
  for (const f of [`${LAYOUT}.json`, `${LAYOUT}.svg`]) rmSync(join(app, "layouts", f), { force: true });
  for (const m of mods) if (existsSync(join(app, "mods", m, MARKER))) rmSync(join(app, "mods", m), { recursive: true });
  // Only a theme file we copied, still byte-for-byte ours: yours, and any you edited, stay.
  for (const t of themes) {
    const target = join(THEMES, t);
    if (existsSync(target) && readFileSync(target, "utf8") === readFileSync(join(here, "themes", t), "utf8")) rmSync(target, { force: true });
  }
  editKeys(false);
  fixCursor(false);
  console.log(`Removed. Kept your settings (${SETTINGS}) and data (${join(app, "data")}); delete them by hand if you like.`);
  process.exit(0);
}

mkdirSync(join(app, "layouts"), { recursive: true });
for (const f of [`${LAYOUT}.json`, `${LAYOUT}.svg`]) cpSync(join(here, "layouts", f), join(app, "layouts", f));
mkdirSync(THEMES, { recursive: true });
for (const t of themes) {
  const target = join(THEMES, t), mine = readFileSync(join(here, "themes", t), "utf8");
  if (existsSync(target) && readFileSync(target, "utf8") !== mine) {
    copyFileSync(target, `${target}.before-command-center`);
    console.log(`  theme ${t}: replaced; yours kept as ${t}.before-command-center`);
  }
  cpSync(join(here, "themes", t), target);
}
console.log(`  ${themes.length} theme${themes.length === 1 ? "" : "s"}: ${themes.join(", ")}`);

// An existing settings file is never touched. It holds API tokens, so only you can read it.
if (!existsSync(SETTINGS)) { writeFileSync(SETTINGS, JSON.stringify(DEFAULTS, null, 2) + "\n", { mode: 0o600 }); console.log(`  wrote default settings to ${SETTINGS}`); }
copyLookChoices();
fixCursor(true);

let failed = false;
// A mod we used to ship stays behind after an update; its marker says it's ours to remove.
const appMods = join(app, "mods");
for (const m of existsSync(appMods) ? readdirSync(appMods) : []) {
  const target = join(appMods, m);
  if (m.startsWith("cc-") && !mods.includes(m) && existsSync(join(target, MARKER))) {
    rmSync(target, { recursive: true, force: true });
    console.log(`  ${m}: removed (no longer shipped)`);
  }
}
for (const m of mods) {
  const target = join(app, "mods", m);
  if (existsSync(target) && !existsSync(join(target, MARKER))) {
    console.log(`  ${m}: a folder of that name exists and isn't ours; skipped`);
    failed = true;
    continue;
  }
  rmSync(target, { recursive: true, force: true });
  cpSync(join(here, "mods", m), target, { recursive: true });
  writeFileSync(join(target, MARKER), "Installed from herdr-plugins; replaced on every install.\n");
}
editKeys(true);

for (const m of mods) {
  try {
    herdr("check", join(app, "mods", m));
    console.log(`  ${m}: ok`);
  } catch (e) {
    failed = true;
    console.log(`  ${m}: FAILED\n${(e.stderr || e.stdout || e.message).trim()}`);
  }
}

if (args.has("--switch") && !failed) herdr("do", "layout.switch", JSON.stringify({ name: LAYOUT }));
process.exit(failed ? 1 : 0);
