// GitHub through `gh`, in one GraphQL request: the issues assigned to you, the PRs that ask for your review, your own
// recent PRs, and the newest PR of every branch checked out in a terminal (someone else's, or an old one of yours).

import { exec } from "herdr";

const LABELS = "labels(first: 10) { nodes { name color } }";
const PR = `number title url isDraft state reviewDecision headRefName repository { nameWithOwner } author { login } ${LABELS}
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;
// GitHub gives a label's colour as six hex digits.
const labels = (n) => (n.labels?.nodes ?? []).map((l) => ({ name: l.name, color: l.color ? `#${l.color}` : null }));
// A request that got no answer (a dropped connection) is sent again.
const ATTEMPTS = 3;
const CI = { SUCCESS: "pass", FAILURE: "fail", ERROR: "fail", PENDING: "pending", EXPECTED: "pending" };
const REVIEW = { APPROVED: "approved", CHANGES_REQUESTED: "changes", REVIEW_REQUIRED: "required" };

const pr = (n) => ({
  number: n.number, title: n.title, url: n.url, repo: n.repository?.nameWithOwner ?? "", branch: n.headRefName ?? "",
  author: n.author?.login ?? "", labels: labels(n),
  state: n.state === "OPEN" ? (n.isDraft ? "draft" : "open") : String(n.state ?? "").toLowerCase(),
  review: REVIEW[n.reviewDecision] ?? null,
  ci: CI[n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state] ?? "none",
});

// reviews "direct": PRs that ask for you by name; "all" adds your teams' requests, which can be dozens.
// branches: [{ repo: "owner/name", branch }].
export async function github(reviews, branches = []) {
  const asked = reviews === "all" ? "review-requested:@me" : "user-review-requested:@me";
  const query = `query {
    reviews: search(query: "is:open is:pr ${asked} archived:false", type: ISSUE, first: 30) { nodes { ... on PullRequest { ${PR} } } }
    issues: search(query: "is:open is:issue assignee:@me archived:false", type: ISSUE, first: 50) {
      nodes { ... on Issue { number title url body repository { nameWithOwner } ${LABELS} } } }
    prs: search(query: "is:pr author:@me archived:false sort:updated-desc", type: ISSUE, first: 50) { nodes { ... on PullRequest { ${PR} } } }
    ${branches.map(({ repo, branch }, i) => {
      const [owner, name] = repo.split("/");
      return `b${i}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
        pullRequests(headRefName: ${JSON.stringify(branch)}, first: 1, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${PR} } } }`;
    }).join("\n")}
  }`;
  // A repo you can't see makes gh exit 1 with the rest of the answer intact, so the answer counts, not the exit code.
  let r, data = null;
  for (let attempt = 0; attempt < ATTEMPTS && !data; attempt++) {
    r = await exec("gh", ["api", "graphql", "-f", `query=${query}`], { timeout: 30_000 });
    try { data = JSON.parse(r.stdout).data; } catch {}
  }
  if (!data) throw new Error((r.stderr || r.stdout || "gh api graphql failed").trim().split("\n")[0]);
  const nodes = (key) => (data[key]?.nodes ?? []).filter((n) => n?.number);
  const prs = nodes("prs").map(pr);
  for (const n of branches.flatMap((_, i) => data[`b${i}`]?.pullRequests?.nodes ?? [])) if (n?.number && !prs.some((p) => p.url === n.url)) prs.push(pr(n));
  return {
    issues: nodes("issues").map((n) => {
      const repo = n.repository?.nameWithOwner ?? "";
      return { provider: "github", identifier: `${repo}#${n.number}`, number: n.number, repo, title: n.title, url: n.url,
        state: "Open", stateType: "unstarted", description: (n.body ?? "").slice(0, 600), labels: labels(n) };
    }),
    reviews: nodes("reviews").map((n) => {
      const p = pr(n);
      return { provider: "review", identifier: `${p.repo}#${p.number}`, number: p.number, repo: p.repo, title: p.title, url: p.url,
        branch: p.branch, author: p.author, labels: p.labels, pr: p };
    }),
    prs,
  };
}

// The whole issue for Start's first message, in the shape linear.js and jira.js return.
export async function fullIssue(item) {
  let r;
  for (let attempt = 0; attempt < ATTEMPTS && r?.code !== 0; attempt++)
    r = await exec("gh", ["issue", "view", String(item.number), "-R", item.repo, "--json", "body,comments"], { timeout: 30_000 });
  if (r.code !== 0) throw new Error((r.stderr || "gh issue view failed").trim().split("\n")[0]);
  const data = JSON.parse(r.stdout);
  return {
    description: data.body ?? "",
    comments: (data.comments ?? []).map((c) => ({ body: c.body ?? "", createdAt: c.createdAt, author: { name: c.author?.login ?? "" } })),
    partial: false,
  };
}
