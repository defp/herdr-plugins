// Start from issue reads the whole issue straight from Linear's GraphQL API or Jira's REST API, with the tokens in
// command-center.json. cc-status owns that file; this only reads it, so tokens never go into shared state.

import * as fs from "fs/promises";
import { appHome, shared } from "herdr";

async function settings() {
  const file = shared("cc.settings")?.file ?? `${appHome()}/command-center.json`;
  try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return {}; }
}

export const providerName = (issue) => (issue.provider === "jira" ? "Jira" : "Linear");

async function gql(key, query, variables = {}) {
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: { Authorization: key, "Content-Type": "application/json", "User-Agent": "herdr-command-center" },
    body: JSON.stringify({ query, variables }),
  });
  let body = null;
  try { body = await res.json(); } catch {}
  if (!res.ok) throw new Error(`Linear answered ${res.status}${body?.errors?.[0]?.message ? `: ${body.errors[0].message}` : ""}`);
  if (body?.errors?.length) throw new Error(body.errors[0].message);
  return body?.data ?? {};
}

async function linearIssue(key, id) {
  const data = await gql(key, `query($id: String!) {
    issue(id: $id) {
      description
      comments(first: 100) { nodes { body createdAt user { name } } pageInfo { hasNextPage } }
    }
  }`, { id });
  const issue = data.issue;
  if (!issue) throw new Error("Linear didn't return the issue");
  return {
    description: issue.description ?? "",
    comments: (issue.comments?.nodes ?? []).map((c) => ({ body: c.body ?? "", createdAt: c.createdAt, author: { name: c.user?.name ?? "" } })),
    partial: Boolean(issue.comments?.pageInfo?.hasNextPage),
  };
}

const siteUrl = (s) => {
  let url = (s ?? "").trim().replace(/\/+$/, "");
  if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
  return url;
};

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

function adfText(node) {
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

// A request that never got an answer ("error sending request") is sent once more; an answer, even an error status, is
// not. These come and go with the network.
async function send(url, init) {
  try { return await fetch(url, init); }
  catch { return fetch(url, init); }
}

async function jiraJson(cfg, path) {
  const res = await send(`${siteUrl(cfg.site)}${path}`, {
    headers: {
      Authorization: `Basic ${base64(`${cfg.email}:${cfg.apiToken}`)}`,
      Accept: "application/json",
      "User-Agent": "herdr-command-center",
    },
  });
  let body = null;
  try { body = await res.json(); } catch {}
  if (!res.ok) {
    const detail = body?.errorMessages?.join("; ") || body?.message || "";
    throw new Error(`Jira answered ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  return body ?? {};
}

// The issue carries its comments when there are few; with more, they're read again oldest first from the comment
// endpoint, up to 500. A failed page keeps the embedded ones and marks them partial rather than losing the description.
async function jiraIssue(cfg, key) {
  const id = encodeURIComponent(key);
  const data = await jiraJson(cfg, `/rest/api/3/issue/${id}?fields=description,comment`);
  const embedded = data.fields?.comment ?? {};
  let comments = embedded.comments ?? [];
  const total = embedded.total ?? comments.length;
  let partial = false;
  if (comments.length < total) {
    const all = [];
    try {
      while (all.length < total && all.length < 500) {
        const page = await jiraJson(cfg, `/rest/api/3/issue/${id}/comment?maxResults=100&startAt=${all.length}&orderBy=created`);
        if (!page.comments?.length) break;
        all.push(...page.comments);
      }
    } catch {}
    if (all.length > comments.length) comments = all;
    partial = comments.length < total;
  }
  return {
    description: adfText(data.fields?.description),
    comments: comments.map((c) => ({ body: adfText(c.body), createdAt: c.created, author: { name: c.author?.displayName ?? "" } })),
    partial,
  };
}

export async function fetchIssue(issue) {
  const cfg = await settings();
  if (issue.provider === "jira") {
    const j = cfg.jira ?? {};
    if (!j.site || !j.email || !j.apiToken) throw new Error("Add the Jira site URL, email and API token in Settings.");
    return jiraIssue(j, issue.identifier);
  }
  const key = cfg.linear?.apiKey;
  if (!key) throw new Error("Add your Linear API token in Settings.");
  return linearIssue(key, issue.identifier);
}