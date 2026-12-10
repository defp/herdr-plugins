// Jira Cloud's REST API with a site URL, email and API token from settings (id.atlassian.com → Security → API
// tokens). The list is the active sprint, grouped by status for a kanban; moveToStarted runs only from Start.

import { JIRA_JQL } from "./settings.js";

const CATEGORY = { new: "unstarted", indeterminate: "started", done: "completed" };
const PRIORITY = { highest: 1, urgent: 1, blocker: 1, critical: 1, high: 2, major: 2, medium: 3, low: 4, lowest: 4, minor: 4, trivial: 4 };
const FIELDS = ["summary", "status", "priority", "project", "description", "labels", "duedate"];

export function siteUrl(s) {
  let url = (s ?? "").trim().replace(/\/+$/, "");
  if (!url) return "";
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  return url;
}

// btoa isn't guaranteed in the mod runtime; Jira's email and token are ASCII, so a plain base64 does.
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(s) {
  let out = "";
  for (let i = 0; i < s.length; i += 3) {
    const a = s.charCodeAt(i) & 255;
    const b = i + 1 < s.length ? s.charCodeAt(i + 1) & 255 : NaN;
    const c = i + 2 < s.length ? s.charCodeAt(i + 2) & 255 : NaN;
    const n = (a << 16) | ((Number.isNaN(b) ? 0 : b) << 8) | (Number.isNaN(c) ? 0 : c);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63]
      + (Number.isNaN(b) ? "=" : B64[(n >> 6) & 63]) + (Number.isNaN(c) ? "=" : B64[n & 63]);
  }
  return out;
}

const configured = (cfg) => Boolean(siteUrl(cfg?.site) && cfg?.email && cfg?.apiToken);

// A read that never got an answer ("error sending request") is sent once more; an answer, even an error status, is
// not, and neither is a write, which may have landed.
async function send(url, init, retry) {
  try { return await fetch(url, init); }
  catch (error) { if (!retry) throw error; return fetch(url, init); }
}

async function call(cfg, path, init = {}) {
  if (!configured(cfg)) throw Object.assign(new Error("Jira isn't configured"), { notConfigured: true });
  const read = !init.method || path.startsWith("/rest/api/3/search");
  const res = await send(`${siteUrl(cfg.site)}${path}`, {
    ...init,
    headers: {
      Authorization: `Basic ${base64(`${cfg.email}:${cfg.apiToken}`)}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": "herdr-command-center",
      ...(init.headers ?? {}),
    },
  }, read);
  let body = null;
  try { body = await res.json(); } catch {}
  if (!res.ok) {
    const detail = body?.errorMessages?.join("; ") || body?.message
      || (Array.isArray(body?.errors) ? body.errors.map((e) => e.message ?? e).join("; ") : "");
    throw new Error(`Jira answered ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  return body ?? {};
}

export function adfText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(adfText).join("");
  const kids = (node.content ?? []).map(adfText);
  switch (node.type) {
    case "text": return node.text ?? "";
    case "hardBreak": return "\n";
    case "paragraph": case "heading": return `${kids.join("")}\n`;
    case "listItem": return `- ${kids.join("")}`;
    case "mention": return `@${node.attrs?.text ?? ""}`;
    case "emoji": return node.attrs?.text ?? "";
    case "inlineCard": case "blockCard": return node.attrs?.url ?? "";
    case "mediaSingle": case "media": return "[image]";
    default: return kids.join("");
  }
}

function shape(cfg, issue) {
  const f = issue.fields ?? {};
  const key = issue.key;
  const base = siteUrl(cfg.site);
  return {
    provider: "jira",
    identifier: key,
    title: f.summary ?? "",
    state: f.status?.name ?? "",
    stateType: CATEGORY[f.status?.statusCategory?.key] ?? "unstarted",
    priority: PRIORITY[String(f.priority?.name ?? "").toLowerCase()] ?? 0,
    url: `${base}/browse/${key}`,
    branchName: "",
    dueDate: String(f.duedate ?? "").slice(0, 10),
    description: adfText(f.description).slice(0, 600),
    cycle: "",
    project: f.project?.name ?? "",
    labels: Array.isArray(f.labels) ? f.labels : [],
  };
}

// openSprints() errors on boards without sprints; that error is surfaced rather than hidden as an empty sprint.
export async function sprintIssues(cfg) {
  const jql = (cfg?.jql ?? "").trim() || JIRA_JQL;
  const issues = [];
  let token = null;
  for (let page = 0; page < 5; page++) {
    let data;
    try {
      data = await call(cfg, "/rest/api/3/search/jql", {
        method: "POST",
        body: JSON.stringify({ jql, maxResults: 100, fields: FIELDS, ...(token ? { nextPageToken: token } : {}) }),
      });
    } catch (e) {
      // Jira Cloud moved search to /search/jql; a 404/405 means an older deployment, so try the old endpoint once.
      if (page === 0 && /answered (404|405)\b/.test(e.message)) {
        const q = `jql=${encodeURIComponent(jql)}&maxResults=100&fields=${encodeURIComponent(FIELDS.join(","))}`;
        const old = await call(cfg, `/rest/api/3/search?${q}`);
        issues.push(...(old.issues ?? []));
        break;
      }
      throw e;
    }
    issues.push(...(data.issues ?? []));
    if (data.isLast || !data.nextPageToken) break;
    token = data.nextPageToken;
  }
  return issues.map((i) => shape(cfg, i));
}

export async function fullIssue(cfg, key) {
  const id = encodeURIComponent(key);
  const data = await call(cfg, `/rest/api/3/issue/${id}?fields=description`);
  const comments = [];
  let partial = false;
  for (let start = 0; start < 5; start++) {
    const page = await call(cfg, `/rest/api/3/issue/${id}/comment?maxResults=100&startAt=${start * 100}&orderBy=created`);
    comments.push(...(page.comments ?? []));
    if (comments.length >= (page.total ?? comments.length)) break;
    if (start === 4) partial = true;
  }
  return {
    description: adfText(data.fields?.description),
    comments: comments.map((c) => ({ body: adfText(c.body), createdAt: c.created, author: { name: c.author?.displayName ?? "" } })),
    partial,
  };
}

export async function moveToStarted(cfg, key) {
  const id = encodeURIComponent(key);
  const data = await call(cfg, `/rest/api/3/issue/${id}/transitions`);
  const list = data.transitions ?? [];
  const target = list.find((t) => t.to?.statusCategory?.key === "indeterminate" && /progress/i.test(t.to?.name ?? t.name ?? ""))
    ?? list.find((t) => t.to?.statusCategory?.key === "indeterminate");
  if (!target) throw new Error("no transition to a started status");
  await call(cfg, `/rest/api/3/issue/${id}/transitions`, { method: "POST", body: JSON.stringify({ transition: { id: target.id } }) });
  return target.to?.name ?? target.name ?? "In Progress";
}