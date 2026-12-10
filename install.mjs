#!/usr/bin/env node
// Copies the Command Center layout, its cc-* mods and its themes into the Herdr app's folder.
//   node install.mjs              install or update, then check each mod
//   node install.mjs --switch     also switch the window to the layout
//   node install.mjs --uninstall  remove the layout, the mods, the themes, the keys and the program entries

import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS } from "./mods/cc-sync/settings.js";
import { APPS, checkLetters } from "./mods/cc-new-menu/apps.js";

const here = dirname(fileURLToPath(import.meta.url));
const app = process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
const LAYOUT = "command-center";
const MARKER = ".cc-managed";
const SETTINGS = join(app, "command-center.json");
const THEMES = join(app, "themes");
const PROGRAMS_STATE = join(app, "command-center-programs.json");
const KEY_SECTION = `layout:${LAYOUT}`;
const KEYS = { "cmd-alt-t": "layout.toggle:tasks" };
const GLOBAL_KEYS = { "cmd-shift-t": "mod.open:cc-new-menu" };
const args = new Set(process.argv.slice(2));

const mods = readdirSync(join(here, "mods")).filter((m) => m.startsWith("cc-"));
const themes = readdirSync(join(here, "themes")).filter((f) => f.endsWith(".json"));
const herdr = (...a) => execFileSync("herdr-app", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function editKeys(add) {
  const file = join(app, "keys.json");
  const keys = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  // Earlier versions bound their panels' keys globally, to a tab bar mod that is gone.
  for (const [key, action] of Object.entries(keys.global ?? {})) if (typeof action === "string" && action.startsWith("cc-tabs.")) delete keys.global[key];
  bindKeys(keys, KEY_SECTION, KEYS, add);
  bindKeys(keys, "global", GLOBAL_KEYS, add);
  writeFileSync(file, JSON.stringify(keys, null, 2) + "\n");
}

function bindKeys(keys, section, wanted, add) {
  const bound = section === "global" ? (keys.global ??= {}) : (keys[section] ??= {});
  for (const [key, action] of Object.entries(wanted)) {
    if (add) {
      if (bound[key] && bound[key] !== action) console.log(`  key ${key} is already bound to ${bound[key]}; left it, so ${action} has no key`);
      else bound[key] = action;
    } else if (bound[key] === action) delete bound[key];
  }
  if (!Object.keys(bound).length) delete keys[section];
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

// Herdr's new-tab menu and this layout's own list every programs.json entry with a `run`. The apps in apps.js get
// one where the executable is installed (`command -v` in the login shell programs start in), so neither menu offers
// what isn't there. What we wrote is kept in PROGRAMS_STATE: a later install can update it, and --uninstall take it
// back, while an entry you wrote yourself is never touched.
function editPrograms(add) {
  const file = join(app, "programs.json");
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  let table;
  try { table = before === null ? {} : JSON.parse(before); } catch { return; }
  let state = { apps: [], programs: {} };
  try { state = { apps: [], programs: {}, ...JSON.parse(readFileSync(PROGRAMS_STATE, "utf8")) }; } catch {}
  const wrote = state.programs ?? {}, programs = { ...table.programs }, kept = { ...wrote };
  const installed = add ? executables(Object.values(APPS).map((a) => a.run[0])) : new Set();
  // What an earlier version wrote for an app we no longer list goes too.
  for (const key of new Set([...Object.keys(APPS), ...Object.keys(wrote)])) {
    const app = APPS[key], current = programs[key], ours = key in wrote && same(current, wrote[key]);
    if (app && installed.has(app.run[0])) {
      if (current && !ours) { delete kept[key]; continue; }
      const entry = programEntry(app);
      if (!same(current, entry)) { programs[key] = entry; console.log(`  programs.json: ${entry.name ?? key}, in the new tab menu`); }
      kept[key] = entry;
    } else if (ours) {
      delete programs[key];
      delete kept[key];
      if (add) console.log(`  programs.json: ${key} removed, ${app ? "not installed" : "no longer an app"}`);
    } else {
      delete kept[key];
    }
  }
  table.programs = programs;
  if (!Object.keys(programs).length) delete table.programs;
  const text = Object.keys(table).length ? JSON.stringify(table, null, 2) + "\n" : null;
  if (text === null) { if (before !== null) rmSync(file, { force: true }); }
  else if (text !== before) writeFileSync(file, text);
  // cc-start reads `apps` to keep what starts work on a task off its agent list; `programs` is what we may remove.
  if (add) writeFileSync(PROGRAMS_STATE, JSON.stringify({ apps: Object.keys(APPS), programs: kept }, null, 2) + "\n");
  else rmSync(PROGRAMS_STATE, { force: true });
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const programEntry = (app) => Object.assign({}, ...["name", "icon", "tint", "tile", "color"].filter((k) => app[k] !== undefined).map((k) => ({ [k]: app[k] })), { run: app.run });

// Programs start in your login shell, so its PATH is the one to ask. Only an absolute path counts: aliases and
// functions don't survive the launcher, which runs the program itself.
function executables(names) {
  const script = names.map((n) => `printf '%s=%s\\n' '${n}' "$(command -v ${n} 2>/dev/null)"`).join("; ");
  let out = "";
  try { out = execFileSync(process.env.SHELL || "/bin/sh", ["-ilc", script], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); } catch { return new Set(); }
  const found = new Set();
  for (const line of out.split("\n")) {
    const at = line.indexOf("=");
    if (at < 0) continue;
    const name = line.slice(0, at).trim(), path = line.slice(at + 1).trim();
    if (names.includes(name) && path.startsWith("/")) found.add(name);
  }
  return found;
}

checkLetters();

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
  editPrograms(false);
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
editPrograms(true);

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
