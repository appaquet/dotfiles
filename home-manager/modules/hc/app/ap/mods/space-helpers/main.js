// A space's helper terminals (background `hc run` terminals without a pane), as a popup opened by the
// helpers button of the top bar (`tab-actions`) with props { terminals: [addresses] }. Rows look like the
// helper rows of Herdr's agents list. Clicking one, or Enter, closes the popup and peeks at the helper;
// the peek's Keep button gives it a tab. ↑/↓ move, Esc closes. Rows are read live from `terminals()`,
// so names and statuses stay current and helpers that end drop out.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, closeOverlay, props, run, terminals, theme } from "herdr";

export default class SpaceHelpers extends View {
  init(_props, cx) {
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  peek(term) {
    closeOverlay(props()?.overlay);
    run("terminal.peek", { terminal: term.address });
  }

  render(cx) {
    const t = theme();
    const list = helpers(props()?.terminals ?? []);
    this.at = Math.min(this.at, Math.max(list.length - 1, 0));
    return v_flex()
      .id("space-helpers")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if ((e.key === "down" || e.key === "up") && list.length) {
          this.at = (this.at + (e.key === "down" ? 1 : list.length - 1)) % list.length;
        } else if (e.key === "enter" && list[this.at]) {
          this.peek(list[this.at].term);
        } else if (e.key === "escape") {
          closeOverlay(props()?.overlay);
        } else return;
        cx.notify();
      })
      .child(div().h(24).px(8).flex_none().text_size(11.5).font_medium().text_color(t.dim).child("Helpers"))
      .when(list.length === 0, (el) => el.child(div().h(28).px(8).text_color(t.muted).child("No helpers")))
      .children(list.map(({ term, status }, i) => helperRow(t, term, status, i === this.at, () => this.peek(term))));
  }
}

// The still-live terminals among `addresses`, in that order, with the status their row shows. An agent's
// own status wins, as in the agents list; a plain terminal's error shows as needing you.
function helpers(addresses) {
  const live = new Map(terminals().filter((k) => k.state === "live").map((k) => [k.address, k]));
  const listed = new Map(agents().map((a) => [a.address, a.status]));
  return addresses
    .map((address) => live.get(address))
    .filter(Boolean)
    .map((term) => ({ term, status: listed.get(term.address) ?? (term.status === "error" ? "blocked" : term.status === "done" ? "idle" : term.status) }));
}

// One helper: program icon, name and status mark, like the agents list's helper rows.
function helperRow(t, term, status, selected, onClick) {
  const pic = appIcon(term.program, 14, t) ?? svg("mods/workspace-chrome/terminal.svg").size(14).flex_none().text_color(t.muted);
  return h_flex()
    .id(`helper-${term.address}`)
    .h(28)
    .px(8)
    .gap(8)
    .rounded(7)
    .flex_none()
    .items_center()
    .cursor_pointer()
    .when(selected, (el) => el.bg(t.selected))
    .hover((s) => s.bg(t.hover))
    .tooltip(term.cwd ? `${term.address} · ${term.cwd}` : term.address)
    .on_click(onClick)
    .child(pic)
    .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(term.name || term.template || term.program?.name || term.address))
    .child(mark(t, status));
}

// A program's icon, as the agents list draws it: tinted SVGs follow the theme, others are images.
function appIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint ? svg(program.icon).size(size).flex_none().text_color(t.foreground) : image(program.icon).size(size).flex_none();
}

// A status mark, as the agents list draws it (compact): "!" badge, spinner, or dot.
function mark(t, status) {
  if (status === "blocked") {
    return h_flex().h(18).px(4).flex_none().items_center().justify_center().rounded(5)
      .bg(t.blocked + "26").text_color(t.blocked).text_size(10.5).font_semibold().child("!");
  }
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  const dot = div().size(7).rounded_full();
  if (status === "idle") return slot.child(dot.border(1.5).border_color(t.idle ?? t.dim));
  return status === "done" ? slot.child(dot.bg(t.done)) : slot;
}
