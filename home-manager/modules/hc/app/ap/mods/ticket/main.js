// The dialog editing a space's ticket: one URL (a GitHub or Linear issue, any tracker). Enter saves it
// as a `space.ticket` hc label on every terminal of the space, where spaces-status and tab-actions show it
// as an icon and agents read it; an empty value removes it. Esc cancels. Opened from the space menu
// with `props: { space, ticket, terminals }` (the terminal addresses spaces-status resolved).

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, theme, hc, spaces } from "herdr";
import { TICKET_LABEL, validateTicket } from "./tickets.js";

export default class Ticket extends View {
  init(_props, cx) {
    const value = props()?.ticket ?? "";
    this.error = null;
    this.input = InputState.new({ value, placeholder: "https://…" });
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

  // Labels the space's terminals with a valid URL (an empty one removes the label), or shows why the
  // text isn't a link or the labels could not be set.
  submit(cx) {
    const { ticket, terminals = [], overlay } = props();
    const result = validateTicket(this.input.value());
    if (result.error) {
      this.error = result.error;
      cx.notify();
      return;
    }
    if (result.url === (ticket ?? "")) {
      closeOverlay(overlay);
      return;
    }
    if (!terminals.length) {
      this.error = "No terminal in this space to hold the ticket";
      cx.notify();
      return;
    }

    cx.spawn(async (cx) => {
      const label = `${TICKET_LABEL}=${result.url}`;
      const runs = await Promise.all(terminals.map((address) => hc(["label", address, label]).catch(() => null)));
      if (runs.every((r) => r?.code === 0)) {
        closeOverlay(overlay);
        return;
      }

      this.error = "Could not label every terminal of the space";
      cx.notify();
    });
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

    return v_flex().id("ticket").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center()
        .child(div().flex_1().truncate().text_size(15).font_semibold().child(`Ticket · ${space?.name ?? "space"}`))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().pt(16).pb(7).text_size(11.5).text_color(t.dim)
        .child("Link to an issue (GitHub, Linear, …). Empty removes it"))
      .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(this.error ? t.ansi1 : t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
      .when(Boolean(this.error), (el) => el.child(div().pt(6).text_size(11.5).text_color(t.ansi1).child(this.error)))
      .child(h_flex().pt(20).gap(8).justify_end()
        .child(button("ticket-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
        .child(button("ticket-save", "Save", true, (_e, cx) => this.submit(cx))));
  }
}
