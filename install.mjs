#!/usr/bin/env node
// Copies the Command Center layout, its cc-* mods and its themes into the Herdr app's folder.
//   node install.mjs              install or update, then check each mod
//   node install.mjs --switch     also switch the window to the layout
//   node install.mjs --uninstall  remove the layout, the mods, the themes and the key bindings

import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS } from "./mods/cc-status/settings.js";

const here = dirname(fileURLToPath(import.meta.url));
const app = process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
const LAYOUT = "command-center";
const MARKER = ".cc-managed";
const SETTINGS = join(app, "command-center.json");
const THEMES = join(app, "themes");
const KEYS = { "cmd-alt-i": "cc-tabs.inbox", "cmd-alt-l": "cc-tabs.linear", "cmd-alt-j": "cc-tabs.jira", "cmd-alt-t": "cc-tabs.tasks", "cmd-alt-1": "cc-tabs.terminals", "cmd-alt-2": "cc-tabs.board" };
const args = new Set(process.argv.slice(2));

const mods = readdirSync(join(here, "mods")).filter((m) => m.startsWith("cc-"));
const themes = readdirSync(join(here, "themes")).filter((f) => f.endsWith(".json"));
const herdr = (...a) => execFileSync("herdr-app", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function editKeys(add) {
  const file = join(app, "keys.json");
  const keys = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  keys.global ??= {};
  for (const [key, action] of Object.entries(KEYS)) {
    if (add) {
      if (keys.global[key] && keys.global[key] !== action) console.log(`  key ${key} is already bound to ${keys.global[key]}; left it`);
      else keys.global[key] = action;
    } else if (keys.global[key] === action) delete keys.global[key];
  }
  writeFileSync(file, JSON.stringify(keys, null, 2) + "\n");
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

// New settings start with the paid sweeps off; an existing file is never touched.
if (!existsSync(SETTINGS)) { writeFileSync(SETTINGS, JSON.stringify(DEFAULTS, null, 2) + "\n"); console.log(`  wrote default settings to ${SETTINGS}`); }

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
