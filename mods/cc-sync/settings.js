// Command Center settings: ~/.config/herdr-app/command-center.json, edited by hand (the Tasks header's gear opens it).
// cc-sync reads it again each minute and publishes it, without the tokens, as shared "cc.settings".
// install.mjs imports DEFAULTS to write a new file.

import * as fs from "fs/promises";

export const JIRA_JQL = "assignee = currentUser() AND sprint in openSprints() ORDER BY rank ASC";

export const DEFAULTS = {
  repoRoots: null, // folders Start lists repos from; null: the parent folders of the repos open in Herdr
  ignore: [], // tasks to leave out, by key as the sidebar shows it: "SC-1234", "fiber#931"
  notes: { editor: "nvim" }, // the command and arguments for Open notes and for this file; the file goes last
  // The models Start offers for an agent, by the agent's name as the dialog shows it ("Claude Code", "pi") or its
  // key in Herdr's programs table ("claude"); any other model can still be typed there.
  models: { claude: ["fable", "opus", "sonnet", "haiku"] },
  // Which agent writes each thing, with which model and effort: a task's summary, a new ticket's title and
  // description, and an agent's first message. agent: "claude", "pi" or "opencode"; model and effort as that agent
  // names them ("" for its own default). `prompt` has no agent at first: the issue is then sent as it is.
  ai: {
    summary: { agent: "claude", model: "haiku", effort: "" },
    ticket: { agent: "claude", model: "haiku", effort: "" },
    prompt: { agent: "", model: "", effort: "" },
  },
  // Where "Create ticket" starts from: a Linear team's key, a Jira project's key and issue type. "" asks each time.
  create: { linear: { team: "" }, jira: { project: "", type: "Task" } },
  // Run with sh in each new worktree; $ROOT_WORKTREE_PATH is the repo's main checkout. "" turns it off.
  worktree: { setup: 'git-wta --setup "$ROOT_WORKTREE_PATH" .' },
  github: { enabled: true, everyMin: 3, reviews: "direct" }, // reviews: "direct" (asked of you) or "all" (your teams too)
  linear: { enabled: true, everyMin: 15, apiKey: "" },
  jira: { enabled: true, everyMin: 15, site: "", email: "", apiToken: "", jql: JIRA_JQL },
  demo: false, // sample data and no fetching, for scripts/preview.mjs
};

const isObject = (v) => v && typeof v === "object" && !Array.isArray(v);

// Defaults under whatever the file sets, one level deep, so a new setting appears without editing the file. `models`
// is taken whole: a list you wrote for an agent is the list, not an addition to the default one.
export function withDefaults(s) {
  const out = {};
  for (const [k, v] of Object.entries(DEFAULTS)) {
    out[k] = isObject(v) && k !== "models" ? { ...v, ...(isObject(s?.[k]) ? s[k] : {}) } : s?.[k] !== undefined ? s[k] : v;
  }
  return out;
}

export async function loadSettings(path) {
  let text;
  try { text = await fs.readFile(path, "utf8"); } catch { return { settings: withDefaults({}), error: null }; }
  try { return { settings: withDefaults(JSON.parse(text)), error: null }; }
  catch (e) { return { settings: null, error: String(e?.message ?? e) }; }
}
