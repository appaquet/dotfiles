// The dialog editing a remote space's forwarded ports (`8080, 3000:4000`: local or local:remote).
// Enter saves the list into shared state, where spaces-status starts, restarts or stops the space's
// ssh forward; an empty list removes it. Esc cancels. Opened with `props: { space }`.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, theme, shared, setShared, spaces } from "herdr";
import { FORWARDS_KEY, validateSpec } from "./forwards.js";

export default class PortForward extends View {
  init(_props, cx) {
    const value = (shared(FORWARDS_KEY) ?? {})[props()?.space] ?? "";
    this.error = null;
    this.input = InputState.new({ value, placeholder: "8080, 3000:4000" });
    if (value) this.input.set_selected_range({ start: 0, end: value.length });
    this.input.on("change", (_e, cx) => {
      this.error = null;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.submit(cx));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.handle = cx.focus_handle();
  }

  // Saves a valid list (normalized), or shows why it isn't.
  submit(cx) {
    const space = props().space;
    const saved = shared(FORWARDS_KEY) ?? {};
    const result = validateSpec(this.input.value(), space, saved, spaceName);
    if (result.error) {
      this.error = result.error;
      cx.notify();
      return;
    }

    const next = { ...saved };
    if (result.spec) next[space] = result.spec;
    else delete next[space];
    if (saved[space] !== next[space]) setShared(FORWARDS_KEY, next);
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    if (e.key === "escape") {
      closeOverlay(props().overlay);
      cx.stop_propagation();
    }
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const space = spaces().find((s) => s.id === p.space);
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);

    return v_flex().id("port-forward").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center()
        .child(div().flex_1().truncate().text_size(15).font_semibold().child(`Forward ports · ${space?.name ?? "space"}`))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().pt(16).pb(7).text_size(11.5).text_color(t.dim)
        .child(`Local ports, or local:remote, to ${space?.machine ?? "the remote"}'s localhost`))
      .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(this.error ? t.ansi1 : t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
      .when(Boolean(this.error), (el) => el.child(div().pt(6).text_size(11.5).text_color(t.ansi1).child(this.error)))
      .child(h_flex().pt(20).gap(8).justify_end()
        .child(button("pf-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
        .child(button("pf-save", "Save", true, (_e, cx) => this.submit(cx))));
  }
}

// A space's name for validation messages.
function spaceName(id) {
  return spaces().find((s) => s.id === id)?.name ?? id;
}
