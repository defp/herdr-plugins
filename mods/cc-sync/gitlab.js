// GitLab through `glab`, for a self-hosted instance: the issues assigned to you, and new issues assigned to you. It
// uses glab's login for settings' gitlab.host (`glab auth login --hostname gitlab.example.com`).

import { exec } from "herdr";

const ATTEMPTS = 2;
const hostOf = (s) => String(s?.host ?? "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
const projectOf = (item) => String(item.identifier ?? "").replace(/#\d+$/, "");
const q = (s) => encodeURIComponent(s);

async function api(s, path, args = []) {
  let r;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    r = await exec("glab", ["api", "--hostname", hostOf(s), ...args, path], { timeout: 30_000 });
    if (r.code === 0) return r.stdout;
  }
  throw new Error((r?.stderr || r?.stdout || "glab api failed").trim().split("\n")[0]);
}

const get = async (s, path) => JSON.parse((await api(s, path)) || "null");

// The issues assigned to you and still open, oldest page first. references.full is "group/project#12"; its project
// with the host names the checkout to start from.
export async function openIssues(s) {
  const issues = [];
  for (let page = 1; page <= 10; page++) {
    const batch = await get(s, `/issues?scope=assigned_to_me&state=opened&per_page=100&page=${page}`) ?? [];
    issues.push(...batch);
    if (batch.length < 100) break;
  }
  return issues.filter((i) => i?.iid).map((i) => {
    const path = (i.references?.full ?? `#${i.iid}`).replace(/#\d+$/, "");
    return {
      provider: "gitlab", identifier: `${path}#${i.iid}`, number: i.iid, repo: `${hostOf(s)}/${path}`,
      title: i.title, url: i.web_url, state: "Open", stateType: "unstarted",
      description: (i.description ?? "").slice(0, 600), dueDate: i.due_date || null,
      labels: (i.labels ?? []).map((name) => ({ name, color: null })),
    };
  });
}

// A new issue in job.project, assigned to you. glab's --field parses the bracketed array.
export async function createIssue(s, job) {
  const project = String(job.project ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!project) throw new Error("No project: type one in the dialog, or set create.gitlab.project in settings");
  const me = (await get(s, "/user"))?.id;
  const made = await get(s, `/projects/${q(project)}/issues`, ["--method", "POST",
    "-F", `title=${job.title}`, "-F", `description=${job.description ?? ""}`, ...(me ? ["-F", `assignee_ids=[${me}]`] : [])]);
  return { identifier: `${project}#${made.iid}`, number: made.iid, url: made.web_url };
}

// The whole issue for Start's first message, in the shape github.js returns.
export async function fullIssue(s, item) {
  const path = `/projects/${q(projectOf(item))}/issues/${item.number}`;
  const [issue, notes] = await Promise.all([get(s, path), get(s, `${path}/notes?sort=asc&per_page=100`)]);
  const list = (notes ?? []).filter((n) => n && !n.system);
  return {
    description: issue?.description ?? "",
    comments: list.map((n) => ({ body: n.body ?? "", createdAt: n.created_at, author: { name: n.author?.name ?? n.author?.username ?? "" } })),
    partial: list.length >= 100,
  };
}
