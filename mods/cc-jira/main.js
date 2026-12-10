// Your active sprint's Jira issues, grouped by status, each linked to the space and tab working on it (by branch
// name). Issues come from cc-status (shared "cc.jira"); this panel only asks for a refresh.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, panes, shared, setShared, theme, run, exec, openOverlay } from "herdr";

const TYPE_RANK = { started: 0, unstarted: 1, backlog: 2, triage: 3, completed: 4 };
const PRIORITY = { 1: ["Urgent", "blocked"], 2: ["High", "working"] };

function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60_000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// A due date is a plain day (YYYY-MM-DD), read against today's local day: "Due today", "Overdue 2d". Finished
// work has no due date to chase.
function due(issue) {
  if (!issue?.dueDate || issue.stateType === "completed" || issue.stateType === "canceled") return null;
  const [y, m, d] = String(issue.dueDate).slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((new Date(y, m - 1, d) - today) / 86_400_000);
  return {
    days,
    label: days === 0 ? "Due today" : days === 1 ? "Due tomorrow" : days < 0 ? `Overdue ${-days}d`
      : `Due ${MONTHS[m - 1]} ${d}${y === today.getFullYear() ? "" : ` ${y}`}`,
    tone: days < 0 ? "blocked" : days <= 1 ? "working" : "dim",
  };
}

// Any branch that carries the issue key (proj-412-…), for every tab working on it: two agents can work on one issue
// from different branches, or a sub-agent in a tab of its own, so there can be several.
export function linksOf(issue, allPanes, allSpaces) {
  const id = issue.identifier.toLowerCase();
  const links = new Map();
  for (const pane of allPanes) {
    if (!pane.branch || !pane.branch.toLowerCase().includes(id)) continue;
    const space = allSpaces.find((s) => s.tabs.some((t) => t.id === pane.tab));
    const tab = space?.tabs.find((t) => t.id === pane.tab);
    if (tab && !links.has(tab.id)) links.set(tab.id, { space, tab, branch: pane.branch });
  }
  return [...links.values()];
}

export default class Jira extends View {
  init(_props, cx) {
    this.showDone = localStorage.getItem("jiraDone") === "1";
    cx.timer.every(60_000, (cx) => cx.notify());
    const j = shared("cc.jira") ?? {};
    const cfg = shared("cc.settings")?.jira ?? {};
    const ready = Boolean(cfg.site && cfg.email && cfg.apiTokenSet);
    if (shared("cc.settings")?.jira?.enabled !== false && ready && (!j.at || j.error) && !j.running && Date.now() - (j.failedAt ?? 0) > 5 * 60_000)
      setShared("cc.jira.request", Date.now());
  }

  // Off in settings, or missing a site, email or token: what to do, instead of an empty list.
  notice(t) {
    const settings = shared("cc.settings");
    if (!settings) return null;
    const cfg = settings.jira ?? {};
    const patchSettings = (p) => setShared("cc.settings.update", { patch: p, at: Date.now() });
    const button = (id, label, primary, action) => div().id(id).px(12).py(5).rounded(6).text_size(12).font_medium().border_1()
      .border_color(primary ? t.solid : t.border).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .hover((s) => s.opacity(0.85)).on_click(() => action()).child(label);
    if (cfg.enabled === false) return v_flex().p(24).gap(10).items_center()
      .child(div().text_color(t.muted).child("Jira is off"))
      .child(button("jira-on", "Turn it on", true, () => patchSettings({ jira: { enabled: true } })));
    if (cfg.site && cfg.email && cfg.apiTokenSet) return null;
    if (settings.demo) return null;
    return v_flex().p(20).gap(10)
      .child(div().font_semibold().child("Connect Jira to see your sprint"))
      .child(div().text_size(12.5).text_color(t.muted).line_height(1.5).child(
        "Your active sprint is read from the Jira Cloud API. Add the site URL, the email of the account and an API token (id.atlassian.com → Security → API tokens) in Settings."))
      .child(h_flex().gap(8).pt(4)
        .child(button("jira-settings", "Open settings", true, () => openOverlay({ mod: "cc-settings", kind: "dialog", width: 640, height: 0.95 })))
        .child(button("jira-off", "I don't use Jira", false, () => patchSettings({ jira: { enabled: false } }))));
  }

  render() {
    const t = theme();
    const data = shared("cc.jira") ?? {};
    const prs = shared("cc.github")?.prs ?? [];
    const allPanes = panes(), allSpaces = spaces();
    const issues = [...(data.issues ?? [])].sort((a, b) =>
      (TYPE_RANK[a.stateType] ?? 9) - (TYPE_RANK[b.stateType] ?? 9)
      || String(a.state).localeCompare(String(b.state)) || (a.priority || 9) - (b.priority || 9));
    const groups = [];
    for (const i of issues) {
      const g = groups.find((x) => x.name === i.state);
      if (g) g.items.push(i); else groups.push({ name: i.state, type: i.stateType, items: [i] });
    }
    const stop = (_e, cx) => cx.stop_propagation();

    const dot = (status) => status === "working"
      ? div().size(9).rounded(5).border_2().border_color(t.working)
      : div().size(8).rounded(4).bg(status ? t[status] : t.dim);

    const button = (id, label, primary, action) => div().id(id).flex_none().px(9).py(3).rounded(5).text_size(11.5).font_medium().border_1()
      .border_color(primary ? t.solid : t.border).bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .hover((s) => s.opacity(0.85)).on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); action(); }).child(label);

    const row = (i) => {
      const links = linksOf(i, allPanes, allSpaces);
      const pri = PRIORITY[i.priority];
      const when = due(i);
      const go = (link) => { run("space.select", { id: link.space.id }); run("tab.select", { id: link.tab.id }); };
      const open = () => links.length ? go(links[0]) : exec("open", [i.url]);
      return v_flex().id(`ji-${i.identifier}`).w_full().px(14).py(8).gap(5).hover((s) => s.bg(t.hover)).on_click(() => open())
        .child(h_flex().gap(8).items_center()
          .child(div().flex_none().text_size(11).text_color(t.dim).child(i.identifier))
          .child(div().flex_1().min_w(0).truncate().font_medium().child(i.title))
          .when(Boolean(pri), (el) => el.child(div().flex_none().text_size(11).text_color(t[pri[1]]).child(pri[0])))
          .when(Boolean(when), (el) => el.child(div().flex_none().text_size(11).text_color(t[when.tone]).child(when.label)))
          .when(!links.length && i.stateType !== "completed", (el) => el.child(button(`start-${i.identifier}`, "Start", true,
            () => openOverlay({ mod: "cc-start", kind: "dialog", width: 640, props: { issue: i } }))))
          .when(links.length > 0, (el) => el.child(button(`open-${i.identifier}`, "Jira", false, () => exec("open", [i.url])))))
        .children(links.map((link) => {
          const pr = prs.find((p) => p.branch === link.branch);
          return h_flex().id(`jk-${i.identifier}-${link.tab.id}`).gap(8).items_center().text_size(11.5).text_color(t.muted).cursor_pointer()
            .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { cx.stop_propagation(); go(link); })
            .child(dot(link.tab.status))
            .child(div().flex_1().min_w(0).truncate().child(`${link.space.name} › ${link.tab.name}${link.tab.status ? ` · ${link.tab.status === "blocked" ? "needs you" : link.tab.status}` : ""}`))
            .when(Boolean(pr), (el) => el.child(div().flex_none().text_color(pr.ci === "fail" ? t.blocked : pr.ci === "pass" ? t.done : t.muted)
              .child(`#${pr.number} ${pr.ci === "fail" ? "✗" : pr.ci === "pass" ? "✓" : "⋯"}`)));
        }));
    };

    const section = (g) => {
      const folded = g.type === "completed" && !this.showDone;
      return [
        h_flex().id(`jg-${g.name}`).px(14).pt(10).pb(4).gap(8).items_center().text_size(11.5)
          .when(g.type === "completed", (el) => el.on_click((_e, cx) => { this.showDone = !this.showDone; localStorage.setItem("jiraDone", this.showDone ? "1" : "0"); cx.notify(); }))
          .child(div().font_semibold().text_color(t.foreground).child(g.name))
          .child(div().text_color(t.dim).child(String(g.items.length)))
          .when(g.type === "completed", (el) => el.child(div().text_color(t.dim).child(folded ? "show" : "hide"))),
        ...(folded ? [] : g.items.map(row)),
      ];
    };

    const sync = data.running ? "checking…" : data.at ? ago(data.at) : "";
    const notice = this.notice(t);
    const refresh = () => setShared("cc.jira.request", Date.now());

    return v_flex().id("cc-jira").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().child("Active sprint"))
        .child(div().text_size(11).text_color(t.dim).child(issues.length ? String(issues.length) : ""))
        .child(div().flex_1())
        .child(div().id("cc-jira-refresh").text_size(11).text_color(t.dim).hover((s) => s.text_color(t.foreground))
          .on_click(() => refresh()).child(sync ? `${sync} · refresh` : "refresh")))
      .when(Boolean(notice), (el) => el.child(notice))
      .when(!notice && Boolean(data.error), (el) => el.child(v_flex().flex_none().px(14).py(8).gap(2).bg(t.raised).border_b(1).border_color(t.border)
        .child(div().text_size(12).text_color(t.blocked).child(`Couldn't read Jira: ${data.error}`))
        .child(div().text_size(11.5).text_color(t.dim).child("Click refresh to try again."))))
      .when(!notice, (el) => el.child(v_flex().id("cc-jira-list").flex_1().min_h(0).overflow_y_scrollbar()
        .children(groups.flatMap(section))
        .when(groups.length === 0, (el) => el.child(div().p(24).text_center().text_color(t.dim)
          .child(data.running ? "Loading the active sprint…" : data.at ? "No issues in the active sprint" : "Not loaded yet")))));
  }
}