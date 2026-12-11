// Feishu tasks through `lark-cli`, which keeps its own login (`lark-cli auth login`): the incomplete tasks assigned to
// you. A task has no issue key; its GUID names it in the sidebar by its first 8 characters ("todo-39a00ff6").

import { exec } from "herdr";

const ATTEMPTS = 2;
const keyOf = (guid) => `todo-${String(guid).split("-")[0]}`;
const dateOf = (s) => String(s ?? "").slice(0, 10) || null;

export async function openTasks() {
  let r;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    r = await exec("lark-cli", ["task", "+get-my-tasks", "--complete=false", "--page-all", "--format", "json"], { timeout: 30_000 });
    if (r.code === 0) break;
  }
  if (r.code !== 0) throw new Error((r?.stderr || r?.stdout || "lark-cli task failed").trim().split("\n")[0]);
  let out;
  for (let attempt = 0; attempt < ATTEMPTS && !out; attempt++) {
    try { out = JSON.parse(r.stdout); } catch {}
  }
  if (!out) throw new Error("lark-cli returned no task list");
  if (out.ok === false) throw new Error(out.error?.message ?? out.message ?? "lark-cli task failed");
  return (out.data?.items ?? []).filter((t) => t?.guid && !t.completed).map((t) => ({
    provider: "feishu", identifier: keyOf(t.guid), title: String(t.summary ?? "").trim() || keyOf(t.guid),
    url: t.url, state: "Open", stateType: "unstarted", description: "", dueDate: dateOf(t.due_at), labels: [],
  }));
}
