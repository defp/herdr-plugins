// The new-tab menu: the apps in apps.js by their letter, the agents installed here by number, then a new space or
// worktree. Opens as an overlay when keys.json runs `mod.open:cc-new-menu` (install.mjs binds cmd-shift-t to it).
// Apps start with `exec`, so quitting one closes its tab instead of leaving a shell behind.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, spaces, panes, knownAgents, run, openOverlay, closeOverlay, props, shared, setShared } from "herdr";
import { APPS, menuAction } from "./apps.js";

// The last programs each machine reported, shown at once while knownAgents() checks again.
const KNOWN = "cc-new-menu.known";

export default class NewMenu extends View {
  init(_props, cx) {
    const machine = spaces().find((s) => s.active)?.machine;
    const where = machine ?? "";
    this.known = shared(KNOWN)?.[where] ?? [];
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.spawn(async (cx) => {
      try {
        this.known = await knownAgents({ on: machine });
        setShared(KNOWN, { ...shared(KNOWN), [where]: this.known });
      } catch { this.failed = true; }
      cx.notify();
    });
  }

  row(id, glyph, name, hint, action) {
    const t = theme();
    return h_flex().id(id).h(31).px(9).gap(10).rounded(7).items_center().flex_none()
      .hover((s) => s.bg(t.selected)).on_click(() => action())
      .child(glyph).child(div().flex_1().child(name)).child(div().text_size(11).text_color(t.dim).child(hint));
  }

  render() {
    const t = theme();
    const space = spaces().find((s) => s.active);
    const installed = this.known.filter((a) => a.installed);
    const apps = installed.filter((a) => APPS[a.key]).sort((a, b) => APPS[a.key].letter.localeCompare(APPS[b.key].letter));
    const agents = installed.filter((a) => !APPS[a.key]);
    const glyph = (a) => !a.icon ? div().w(14) : a.tint ? svg(a.icon).size(14).text_color(t.foreground) : image(a.icon).size(14);
    const start = (argv) => {
      closeOverlay(props().overlay);
      run("tab.new", { space: space?.id, argv: ["exec", ...argv] });
    };
    const terminal = () => { closeOverlay(props().overlay); run("tab.new", { space: space?.id }); };
    const worktree = (action) => {
      closeOverlay(props().overlay);
      openOverlay({ mod: "worktree", kind: "dialog", width: action === "new" ? 460 : 560, height: action === "new" ? 280 : 480,
        props: { space: space?.id, folder: panes().find((p) => p.focused)?.cwd, action } });
    };
    const heading = (text) => div().px(9).pt(8).pb(4).text_size(11).text_color(t.dim).child(text);

    return v_flex().id("cc-new-menu").size_full().min_h(0).bg(t.popover).p(5).text_size(12.8)
      .track_focus(this.handle)
      .on_key_down((e) => {
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        const action = menuAction(e.key, apps, agents.length);
        if (!action) return;
        if (action.app !== undefined) return start(apps[action.app].run);
        if (action.agent !== undefined) return start(agents[action.agent].run);
        if (action.worktree) return worktree(action.worktree);
        if (action.space) { closeOverlay(props().overlay); return run("space.new"); }
        return terminal();
      })
      .child(this.row("terminal", svg("icons/shell.svg").size(14), "Terminal", "\u21b5", terminal))
      .when(apps.length > 0, (el) => el
        .child(heading("APPS"))
        .children(apps.map((a) => this.row(a.key, glyph(a), a.name, APPS[a.key].letter, () => start(a.run)))))
      .when(agents.length > 0, (el) => el
        .child(heading("START AN AGENT"))
        .children(agents.map((a, i) => this.row(a.key, glyph(a), a.name, i < 9 ? String(i + 1) : "", () => start(a.run)))))
      .when(this.failed || this.known.length === 0, (el) => el.child(div().px(9).py(6).text_color(t.dim)
        .child(this.failed ? "Could not check installed programs" : "Checking installed programs\u2026")))
      .child(div().flex_1())
      .child(div().h(1).mx(4).my(5).bg(t.border))
      .child(this.row("space", div().w(14).child("+"), "New space", "n", () => { closeOverlay(props().overlay); run("space.new"); }))
      .child(this.row("worktree", svg("mods/workspace-chrome/branch.svg").size(14), "New worktree\u2026", "w", () => worktree("new")))
      .child(this.row("worktree-open", svg("mods/workspace-chrome/branch.svg").size(14), "Open worktree\u2026", "o", () => worktree("open")));
  }
}