// The active space's quick links, at the right end of the window's tab row next to the shipped `sheet-tabs`:
// its GitHub PR (icon colored by CI, `#<number>`, read from the `space.prs` that `spaces-status` publishes),
// its workspace URL, its show-me servers, its ticket and its helper terminals (paneless `hc run` children,
// which Herdr's agents list only shows under a running agent; a click lists them in the `space-helpers`
// popup). A layout block cannot size itself to its content,
// so the mod resizes its own block to the buttons' width, down to 0 when the space has none. It never hides
// the block: a hidden block's mod does not start again after a restart, so it could not come back.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, terminals, run, openOverlay, theme, shared, settings, exec, hc, checking } from "herdr";
import { spaceTerminals, spaceUrl, spaceTicket, spaceShowMe, showMeTip } from "./show-me.js";
import { spaceHelpers } from "./helpers.js";

// The layout block this mod sizes, and the shipped tab row's height its buttons line up with.
const BLOCK = "tab-actions";
const TAB_HEIGHT = 35;
// Room after the last button, like the shipped tab row's right padding.
const END_PADDING = 12;
// How far the buttons row reaches back into the shipped tab row's 12px right padding, left of this block,
// so the first button sits about as close to Changes as Changes sits to Files. Herdr clips a block to its own
// bounds, so this is only the first button's own left padding (9): more would cut into its icon.
const PULL = 9;

// A PR's icon and tooltip, as the sidebar draws them (spaces-status/prs.js `prLook`, `prTip`; a mod can't import
// from another mod's folder): the file per state, open and draft PRs colored by CI.
const PR_ICONS = { open: "git-pull-request.svg", draft: "git-pull-request-draft.svg", merged: "git-merge.svg", closed: "git-pull-request-closed.svg" };
const CI_WORDS = { passing: "checks passing", failing: "checks failing", running: "checks running", none: "no checks" };

export default class TabActions extends View {
  init() {
    this.px = null;
  }

  // Sizes the block to the buttons' measured width. `on_size_change` reports window pixels, which grow with
  // zoom, while layout sizes are unzoomed px (the shipped tab row divides by zoom the same way).
  fit(width) {
    const px = width > 0 ? Math.ceil(width / settings().zoom) - PULL + END_PADDING : 0;
    if (px === this.px || checking()) return;
    this.px = px;
    run("layout.resize", { id: BLOCK, px });
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const stop = (_e, cx) => cx.stop_propagation();
    const action = (id) => h_flex().id(id).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
      .text_size(12.5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop);

    const pr = space && shared("space.prs")?.[space.id];
    const model = live();
    const terms = space ? spaceTerminals(space.id, model) : [];
    const helpers = spaceHelpers(terms, model.panes);
    const url = spaceUrl(terms);
    const showMe = spaceShowMe(terms);
    const ticket = spaceTicket(terms);

    const buttons = [];
    if (pr) {
      buttons.push(action("pr").tooltip(prTip(pr))
        .on_click(() => { exec("open", [pr.url]).catch(() => {}); })
        .child(svg(`mods/spaces-status/${PR_ICONS[pr.state] ?? PR_ICONS.open}`).size(14).text_color(prColor(t, pr)))
        .child(`#${pr.number}`));
    }
    if (url) {
      buttons.push(action("space-url").tooltip(url)
        .on_click(() => { exec("open", [url]).catch(() => {}); })
        .child(svg("mods/spaces-status/globe.svg").size(14).text_color(t.accent))
        .child("Open"));
    }
    if (showMe.length > 0) {
      buttons.push(action("show-me").tooltip(showMeTip(showMe))
        .on_click(() => { exec("open", [showMe[0].url]).catch(() => {}); })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); clearShowMe(showMe); })
        .child(svg("mods/workspace-chrome/monitor.svg").size(14).text_color(t.accent))
        .child(showMe.length > 1 ? `Show-me (${showMe.length})` : "Show-me"));
    }
    if (ticket) {
      buttons.push(action("ticket").tooltip(ticket)
        .on_click(() => { exec("open", [ticket]).catch(() => {}); })
        .child(svg("mods/spaces-status/ticket.svg").size(14).text_color(t.accent)));
    }
    if (helpers.length > 0) {
      const names = helpers.map((term) => term.name || term.template || term.program?.name || term.address);
      buttons.push(action("helpers").tooltip(`Helpers (${helpers.length})\n${names.join("\n")}`)
        // A popup opens at the pointer and is as tall as its rows; height is only the most.
        .on_click(() => openOverlay({ mod: "space-helpers", kind: "popup", width: 260, height: 360, props: { terminals: helpers.map((term) => term.address) } }))
        .child(svg("mods/workspace-chrome/terminal.svg").size(14).text_color(t.muted))
        .child(String(helpers.length)));
    }
    if (buttons.length === 0) this.fit(0);

    // The buttons row keeps its own width (flex_none) even while the block is narrower, so it can be measured.
    // items_start stops the column from stretching the row to the block's width: a stretched row measures the
    // block itself, which stays 0 when empty and otherwise grows by END_PADDING on every resize. items_start
    // keeps the slack after the last button.
    return div().size_full().flex().flex_col().justify_end().items_start()
      .child(h_flex().id("tab-actions-row").ml(-PULL).h(TAB_HEIGHT).flex_none().items_center()
        .on_size_change(({ width }) => this.fit(buttons.length > 0 ? width : 0))
        .children(buttons));
  }
}

function prColor(t, pr) {
  if (pr.state === "merged") return t.ansi5;
  if (pr.state !== "open" && pr.state !== "draft") return t.dim;
  return { passing: t.ansi2, failing: t.ansi1, running: t.ansi3 }[pr.ci] ?? t.dim;
}

// "#111 · Declared limits · checks passing · owner/repo · bookmark"
function prTip(pr) {
  const ci = pr.state === "open" || pr.state === "draft" ? CI_WORDS[pr.ci] ?? null : pr.state;
  return [`#${pr.number}`, pr.title, ci, pr.repo, pr.bookmark].filter(Boolean).join(" · ");
}

// The live model the show-me helpers read.
function live() {
  return { terminals: terminals(), panes: panes(), spaces: spaces() };
}

function clearShowMe(entries) {
  return Promise.all(entries.map(({ address, key }) => hc(["label", address, `${key}=`]).catch(() => {})));
}
