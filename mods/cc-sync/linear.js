// Linear through its GraphQL API, with a personal API key from Settings → Security & access → Personal API keys.
// Reads are scheduled by cc-sync; moveToStarted runs only when Start ticks "Move to In Progress".

const ENDPOINT = "https://api.linear.app/graphql";
const OPEN = new Set(["triage", "backlog", "unstarted", "started"]);
const FIELDS = "identifier title url description priority branchName dueDate state { name type } project { name } cycle { name } parent { identifier } labels { nodes { name color } }";

async function gql(key, query, variables = {}) {
  if (!key) throw Object.assign(new Error("No Linear API key"), { notConfigured: true });
  const init = {
    method: "POST",
    headers: { Authorization: key, "Content-Type": "application/json", "User-Agent": "herdr-command-center" },
    body: JSON.stringify({ query, variables }),
  };
  // A read that never got an answer ("error sending request") is sent again, twice at most; a write may have landed.
  let res;
  for (let attempt = 0; !res; attempt++) {
    try { res = await fetch(ENDPOINT, init); }
    catch (error) { if (attempt === 2 || query.trimStart().startsWith("mutation")) throw error; }
  }
  let body = null;
  try { body = await res.json(); } catch {}
  if (!res.ok) throw new Error(`Linear answered ${res.status}${body?.errors?.[0]?.message ? `: ${body.errors[0].message}` : ""}`);
  if (body?.errors?.length) throw new Error(body.errors[0].message);
  if (!body?.data) throw new Error("Linear returned no data");
  return body.data;
}

function shape(n) {
  return {
    provider: "linear",
    identifier: n.identifier,
    title: n.title,
    state: n.state?.name ?? "",
    stateType: n.state?.type ?? "unstarted",
    priority: n.priority ?? 0,
    url: n.url,
    branchName: n.branchName ?? "",
    parent: n.parent?.identifier ?? "",
    labels: (n.labels?.nodes ?? []).map((l) => ({ name: l.name, color: l.color ?? null })),
    dueDate: n.dueDate ?? "",
    description: (n.description ?? "").slice(0, 600),
    cycle: n.cycle?.name ?? "",
    project: n.project?.name ?? "",
  };
}

// Every issue assigned to me that isn't completed or canceled. completed/canceled are filtered here, not in the
// query, so a Linear schema change in the filter can't empty the list.
export async function openIssues(key) {
  const nodes = [];
  let after = null;
  for (let page = 0; page < 3; page++) {
    const data = await gql(key, `query($after: String) {
      viewer { assignedIssues(first: 100, after: $after) {
        nodes { ${FIELDS} }
        pageInfo { hasNextPage endCursor }
      } }
    }`, { after });
    const list = data.viewer?.assignedIssues;
    nodes.push(...(list?.nodes ?? []));
    if (!list?.pageInfo?.hasNextPage) break;
    after = list.pageInfo.endCursor;
  }
  return nodes.filter((n) => OPEN.has(n.state?.type)).map(shape);
}

export async function fullIssue(key, id) {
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

export async function moveToStarted(key, id) {
  const data = await gql(key, `query($id: String!) {
    issue(id: $id) { id team { states(first: 50) { nodes { id name type position } } } }
  }`, { id });
  const issue = data.issue;
  if (!issue) throw new Error("Linear didn't return the issue");
  const target = (issue.team?.states?.nodes ?? []).filter((s) => s.type === "started").sort((a, b) => (a.position ?? 0) - (b.position ?? 0))[0];
  if (!target) throw new Error("no started state on its team");
  const out = await gql(key, `mutation($id: String!, $input: IssueUpdateInput!) {
    issueUpdate(id: $id, input: $input) { success }
  }`, { id: issue.id, input: { stateId: target.id } });
  if (!out.issueUpdate?.success) throw new Error("Linear didn't apply the change");
  return target.name;
}

// The teams a new issue can go to, for the Create ticket dialog.
export async function teams(key) {
  const data = await gql(key, "query { teams { nodes { key name } } }");
  return (data.teams?.nodes ?? []).map((t) => ({ key: t.key, name: t.name }));
}

// A new issue in that team (by its key, as in ENG-12), assigned to you so it shows among your issues.
export async function createIssue(key, { team, title, description }) {
  const data = await gql(key, `query($team: String!) { viewer { id } teams(filter: { key: { eq: $team } }) { nodes { id } } }`, { team });
  const teamId = data.teams?.nodes?.[0]?.id;
  if (!teamId) throw new Error(`Linear has no team with the key ${team}`);
  const out = await gql(key, `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier url } } }`,
    { input: { teamId, title, description, assigneeId: data.viewer?.id } });
  if (!out.issueCreate?.success || !out.issueCreate.issue) throw new Error("Linear didn't create the issue");
  return out.issueCreate.issue;
}

// Makes one issue the sub-issue of another, or with no parent takes it out from under the one it has.
export async function setParent(key, id, parent) {
  const data = await gql(key, `query($id: String!${parent ? ", $parent: String!" : ""}) { issue(id: $id) { id }${parent ? " parent: issue(id: $parent) { id }" : ""} }`, parent ? { id, parent } : { id });
  if (!data.issue || (parent && !data.parent)) throw new Error("Linear didn't return the issue");
  const out = await gql(key, `mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`,
    { id: data.issue.id, input: { parentId: parent ? data.parent.id : null } });
  if (!out.issueUpdate?.success) throw new Error("Linear didn't apply the change");
}
