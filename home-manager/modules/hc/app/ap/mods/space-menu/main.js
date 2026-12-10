// Context menus (Herdr's items). Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "global", target }.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead.
// AP's copy of Herdr's `menu`, opened by spaces-status: a space on a machine reached over ssh also
// gets "Forward ports…" (command "forwards"), which opens the port-forward dialog. Every space gets
// "Add ticket…" / "Edit ticket…" (command "ticket"), which opens the ticket dialog with the space's
// ticket and terminals that spaces-status passes in the target. "Color" (command "color") unfolds the
// swatches spaces-status passes (←/→ pick, Enter sets, Esc folds) and saves the pick in shared
// "space.colors", as Herdr's sheet-side menu does.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, window, terminals, spaces, panes, exec, hc, shared, setShared } from "herdr";

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

function items(p, git, ssh) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      // A terminal shown outside a tab (a layout terminal block, a window) has
      // no pane to split, zoom or close: its pane is the block's id.
      const inTab = panes().some((pane) => pane.pane === tg.pane);
      return [
        ...(inTab
          ? [
              ["Rename", "pane.rename", { pane: tg.pane }],
              ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
              ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
              ["Zoom", "pane.zoom", { pane: tg.pane }],
            ]
          : []),
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    case "tab":
      return [
        ["Rename", "tab.rename", { id: tg.id }],
        ["New tab", "tab.new", { space: tg.space }],
        ["Close", "tab.close", { id: tg.id }],
      ];
    case "space":
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ...(git === "linked" ? [["Remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
        ...(ssh ? [["Forward ports…", "forwards", { space: tg.id }]] : []),
        [tg.ticket ? "Edit ticket…" : "Add ticket…", "ticket", { space: tg.id, ticket: tg.ticket, terminals: tg.terminals ?? [] }],
        ...(tg.swatches?.length ? [["Color", "color", { space: tg.id }]] : []),
        ["Close", "space.close", { id: tg.id }],
      ];
    default:
      return [
        ["New space", "space.new", {}],
        ["Keybinds", "app.help", {}],
        ["Theme: graphite", "app.theme", { name: "graphite" }],
        ["Theme: ink", "app.theme", { name: "ink" }],
        ["Theme: moss", "app.theme", { name: "moss" }],
        ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
      ];
  }
}

function menuIcon(command, args) {
  if (command === "forwards") return "mods/spaces-status/arrow-left-right.svg";
  if (command === "ticket") return "mods/spaces-status/ticket.svg";
  if (command === "color") return "mods/workspace-chrome/circle-check.svg";
  const name = command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? (args?.direction === "down" ? "panel-bottom" : "panel-right") : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

// The key bound to a command, for the hint on the right.
function shortcut(name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return formatShortcut(k?.keys, window()?.platform === "macos");
}

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.ssh = false; // the space's machine is reached over ssh (forwards possible)
    this.colors = false; // the Color swatch row is unfolded
    this.colorAt = -1; // keyboard-picked swatch, -1 for none
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
    if (space?.machine)
      cx.spawn(async (cx) => {
        this.ssh = await sshMachine(space.machine).catch(() => false);
        cx.notify();
      });
  }

  choose(i, cx) {
    const it = items(props(), this.git, this.ssh)[i];
    if (!it) return;
    if (it[1] === "color") {
      this.colors = !this.colors;
      this.colorAt = -1;
      return;
    }
    closeOverlay(props()?.overlay);
    if (it[1] === "forwards") openOverlay({ mod: "port-forward", kind: "dialog", modal: true, width: 380, height: 190, props: it[2] });
    else if (it[1] === "ticket") openOverlay({ mod: "ticket", kind: "dialog", modal: true, width: 380, height: 190, props: it[2] });
    else if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
    else run(it[1], it[2]);
  }

  chooseColor(token) {
    const id = props()?.target?.id;
    if (spaces().some((s) => s.id === id)) setShared("space.colors", { ...(shared("space.colors") ?? {}), [id]: token });
    closeOverlay(props()?.overlay);
  }

  render(cx) {
    const t = theme();
    const list = items(props(), this.git, this.ssh);
    const { swatches = [], color } = props()?.target ?? {};
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down" || e.key === "up") {
          this.colorAt = -1;
          this.at = (this.at + (e.key === "down" ? 1 : list.length - 1)) % list.length;
        } else if (this.colors && (e.key === "left" || e.key === "right")) {
          const n = swatches.length;
          this.colorAt = this.colorAt < 0 ? (e.key === "right" ? 0 : n - 1) : (this.colorAt + (e.key === "right" ? 1 : n - 1)) % n;
        } else if (e.key === "enter") {
          if (this.colors && this.colorAt >= 0) this.chooseColor(swatches[this.colorAt].token);
          else this.choose(this.at, cx);
        } else if (e.key === "escape") {
          if (this.colors) {
            this.colors = false;
            this.colorAt = -1;
          } else closeOverlay(props().overlay);
        } else return;
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex()
            .when(i > 0 && (it[1].endsWith(".close") || it[1] === "app.help" || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(h_flex()
            .id(`mi-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => {
              this.choose(i, cx);
              cx.notify();
            })
            .child(svg(menuIcon(it[1], it[2])).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().child(it[0]))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(it[1], it[2])))
            .when(it[1] === "color", (el) => el.child(svg(`mods/workspace-chrome/chevron-${this.colors ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim))))
            .when(it[1] === "color" && this.colors, (el) => el.child(swatchRow(t, swatches, color, this.colorAt, (token) => this.chooseColor(token)))),
        ),
      );
  }
}

// The unfolded Color row: one swatch per color, the space's current one checked.
function swatchRow(t, swatches, current, at, pick) {
  return h_flex().h(33).px(6).gap(3).items_center().children(swatches.map(({ token, name, fill }, j) =>
    h_flex().id(`swatch-${token}`).size(28).items_center().justify_center().rounded(5)
      .tooltip(name).cursor_pointer().hover((s) => s.bg(t.hover))
      .when(j === at, (el) => el.bg(t.selected))
      .on_click(() => pick(token))
      .child(h_flex().size(16).items_center().justify_center().rounded(4).bg(fill)
        .when(token === current, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(11).flex_none().text_color(t.chrome))))));
}

// Whether a machine is reached over plain ssh: added by host name, not through a custom command.
async function sshMachine(name) {
  const r = await hc(["machine", "ls", "--json"]);
  const machine = (JSON.parse(r.stdout).machines ?? []).find((m) => m.name === name);
  return Boolean(machine?.target) && !machine.via && !machine.temporary;
}
