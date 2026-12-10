// Jira Cloud's REST API with a site URL, email and API token from settings (id.atlassian.com → Security → API
// tokens). The list is the active sprint, grouped by status for a kanban; moveToStarted runs only from Start.

import { JIRA_JQL } from "./settings.js";

const CATEGORY = { new: "unstarted", indeterminate: "started", done: "completed" };
const PRIORITY = { highest: 1, urgent: 1, blocker: 1, critical: 1, high: 2, major: 2, medium: 3, low: 4, lowest: 4, minor: 4, trivial: 4 };
const FIELDS = ["summary", "status", "priority", "project", "description", "labels", "duedate", "parent", "issuetype"];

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
    // Jira's labels are bare words, with no colour of their own.
    labels: (Array.isArray(f.labels) ? f.labels : []).map((name) => ({ name, color: null })),
    parent: f.parent?.key ?? "",
    // Jira takes a parent only one level up: an Epic (1) for a Story or Task (0), one of those for a Sub-task (-1).
    level: f.issuetype?.hierarchyLevel ?? 0,
  };
}

// openSprints() errors on boards without sprints; that error is surfaced rather than hidden as an empty sprint.
// `linked` are keys agents are linked to by hand (a ticket made for one, say): they are read too, sprint or not. A
// key Jira doesn't know fails the whole search, so that one is tried again without them.
export async function sprintIssues(cfg, linked = []) {
  const base = (cfg?.jql ?? "").trim() || JIRA_JQL;
  if (!linked.length) return search(cfg, base);
  const [, filter, order = ""] = base.match(/^(.*?)(\s+order\s+by\s+.*)?$/is);
  try { return await search(cfg, `(${filter}) OR key in (${linked.join(", ")})${order}`); }
  catch (e) { if (e.notConfigured) throw e; return search(cfg, base); }
}

async function search(cfg, jql) {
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

// Markdown as far as a ticket needs it, in Jira's document format: headings, bullet and numbered lists, paragraphs.
// Emphasis and code marks are dropped, their text kept.
export function toAdf(markdown) {
  const text = (s) => [{ type: "text", text: s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1") }];
  const paragraph = (s) => ({ type: "paragraph", content: text(s) });
  const content = [];
  let list = null, para = [];
  const flush = () => { if (para.length) content.push(paragraph(para.join(" "))); para = []; list = null; };
  for (const raw of String(markdown ?? "").split("\n")) {
    const line = raw.trim();
    const heading = line.match(/^(#{1,6})\s+(.*)$/), bullet = line.match(/^[-*]\s+(.*)$/), numbered = line.match(/^\d+[.)]\s+(.*)$/);
    if (!line) flush();
    else if (heading) { flush(); content.push({ type: "heading", attrs: { level: heading[1].length }, content: text(heading[2]) }); }
    else if (bullet || numbered) {
      const type = bullet ? "bulletList" : "orderedList";
      if (para.length || list?.type !== type) { flush(); content.push(list = { type, content: [] }); }
      list.content.push({ type: "listItem", content: [paragraph((bullet ?? numbered)[1])] });
    } else { if (list) flush(); para.push(line); }
  }
  flush();
  return { type: "doc", version: 1, content };
}

// The issue types a project takes for a new issue (not sub-tasks), for the Create ticket dialog.
export async function issueTypes(cfg, project) {
  const data = await call(cfg, `/rest/api/3/issue/createmeta/${encodeURIComponent(project)}/issuetypes`);
  return (data.issueTypes ?? data.values ?? []).filter((t) => !t.subtask).map((t) => t.name);
}

// A new issue, assigned to you.
export async function createIssue(cfg, { project, type, title, description }) {
  const me = await call(cfg, "/rest/api/3/myself");
  const out = await call(cfg, "/rest/api/3/issue", { method: "POST", body: JSON.stringify({ fields: {
    project: { key: project }, issuetype: { name: type }, summary: title, description: toAdf(description), assignee: { accountId: me.accountId } } }) });
  if (!out.key) throw new Error("Jira didn't create the issue");
  return { identifier: out.key, url: `${siteUrl(cfg.site)}/browse/${out.key}` };
}

// Sets an issue's parent, or with none clears it. Jira refuses one that isn't a level above the issue.
export async function setParent(cfg, key, parent) {
  await call(cfg, `/rest/api/3/issue/${encodeURIComponent(key)}`, { method: "PUT", body: JSON.stringify({ fields: { parent: parent ? { key: parent } : null } }) });
}
