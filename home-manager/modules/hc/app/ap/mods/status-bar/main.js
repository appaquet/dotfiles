// Window status bar under the sheet: machine, branch, Claude plan usage and the palette hint. A clone of the
// shipped `workspace-status` without its agent count (the sidebar's Agents heading shows it) and with one
// added segment: one pill per Claude scope — personal and each scoped instance — with what remains of the 5-hour and weekly limits and the weekly spend budget per remaining
// working day. The windows are merged per scope, not across scopes: personal and scoped instances share the dump,
// and a scope's pill never shows another scope's numbers. A percentage turns amber at 25% of a window left and
// red at 10% (color.js). The percentages come from the statusline payloads `tap.sh` saves here and on every machine
// herdr-core reports connected (data.js, copied from PostHog's claude-usage mod, for this machine; sources.js and
// remote.js for the others), read at most once a minute and only while the window is active; the budget from
// pace.js. Being always on screen, it also records when each space was last shown, for the `goto` picker's ordering.
// Codex plan usage comes from the local `herdr-codex-usage` helper, polled at most once a minute while active
// with capped backoff and rendered as its own `OAI` pill.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, spaces, theme, run, window, keys, shared, setShared } from "herdr";
import { DAYS, resetText } from "./clock.js";
import { tierOf } from "./color.js";
import { WINDOWS, limits, ensureDataDir, prune } from "./data.js";
import { WORK, leftPercent, paceFor, showBudget } from "./pace.js";
import {
  codexAttempt,
  codexDue,
  codexFailure,
  codexSuccess,
  compareScopes,
  isCodexScope,
  mergeWindows,
  parseDump,
  windowTitle,
  windowsOf,
} from "./sources.js";
import { fetchMachine, pollableMachines } from "./remote.js";

const REFRESH_EVERY = 60000;
// How often the window's own active state is looked at, so a read starts when herdr comes back to the front
// instead of up to a minute later.
const WAKE_EVERY = 2000;
const PRUNE_EVERY = 3600000;

// The helper caps its own curl at 5 s; the exec timeout leaves it room to exit cleanly before the next refresh.
const CODEX_TIMEOUT = 8000;
const DIM_AFTER = 3600000;
const SEEN = "status-bar.usage-seen";
const SPACE_SEEN = "space.seen";
const SHOWN = ["five_hour", "seven_day"];
// Tooltip nouns for those two windows; `data.js` keeps the shorter labels the bar itself shows.
const NAMES = { five_hour: "5-hour", seven_day: "Weekly" };
// Only the weekly budget earns a place in the bar. The 5-hour one swings from 20%/h on a fresh window to
// 50%/h just before a reset, and there is little to decide with it, so it stays in the tooltip. Its end time does
// earn a place in the bar, since that is what tells how long the window still has to run.
const BAR_BUDGET = "seven_day";
// Size of the small parentheticals a window can carry: its spend budget, and the 5-hour window's end time.
const DETAIL_SIZE = 11.2;
// Theme tokens for the two low-usage tiers: amber and red, the ANSI pair the tab bar also uses for CI state. The
// healthy tier keeps the segment's own muted colour, so the bar only stands out once a window is nearly spent.
const TIER_TOKEN = { normal: "muted", warn: "ansi3", crit: "ansi1" };

// Provider chip colours: Claude personal orange, scoped Claude green, OpenAI black on white.
const CHIP = {
  claude: "#d97757",
  scoped: "#bce74a",
  openai: "#ffffff",
};
const CHIP_TEXT = {
  claude: "#0a0f0d",
  scoped: "#0a0f0d",
  openai: "#000000",
};

export default class WorkspaceStatus extends View {
  init(_props, cx) {
    this.usage = {};
    this.local = {}; // this machine's windows
    this.remote = {}; // machine -> the windows its last successful read reported
    this.codex = { windows: {}, failures: 0, nextAt: 0, lastAttempt: 0 }; // local Codex usage and poll backoff
    this.refreshedAt = 0;
    this.seenActive = false;
    this.refreshing = false;
    ensureDataDir().then(() => prune()).catch(() => null);
    cx.timer.every(PRUNE_EVERY, () => prune().catch(() => null));
    cx.timer.every(WAKE_EVERY, (cx) => this.wake(cx));
    this.wake(cx);
  }

  // Payloads only move on a Claude reply, so one read a minute is enough; nothing is read at all while herdr is in
  // the background, and coming back to the front reads at once.
  wake(cx) {
    if (!window()?.active) {
      this.seenActive = false;
      return;
    }
    if (!this.seenActive || Date.now() - this.refreshedAt >= REFRESH_EVERY) this.refresh(cx);
    this.seenActive = true;
  }

  // This machine's Claude files and every connected machine's Claude dump run alongside the local Codex helper.
  // Each source keeps its own state and failures stay isolated; only one refresh runs at a time, so alt-tabbing
  // cannot stack polls.
  refresh(cx) {
    if (this.refreshing) return;
    this.refreshing = true;
    this.refreshedAt = Date.now();
    const now = this.refreshedAt;
    cx.spawn(async (cx) => {
      try {
        await Promise.allSettled([this.pollClaude(), this.pollCodex(now)]);
        this.usage = mergeWindows(this.local, ...Object.values(this.remote), this.codex.windows);
        this.remember();
        cx.notify();
      } finally {
        this.refreshing = false;
      }
    });
  }

  // This machine's Claude files plus one round trip per connected machine, rebuilt each time so a machine that is
  // gone, asleep or renamed stops contributing instead of pinning the bar at its last numbers.
  async pollClaude() {
    const mine = await limits().catch(() => null);
    if (mine) this.local = mine.windows;

    const machines = await pollableMachines();
    const reports = await Promise.all(machines.map((name) => fetchMachine(name)));
    const remote = {};
    machines.forEach((name, i) => {
      if (!reports[i].failed) remote[name] = reports[i].windows;
    });
    this.remote = remote;
  }

  // The local helper is polled at most once a minute while the window is active. A failed run keeps the last
  // good windows and backs off from the attempt start instead of clearing the pill.
  async pollCodex(now) {
    if (!window()?.active) return;
    if (!codexDue(this.codex, now)) return;
    this.codex = codexAttempt(this.codex, now);

    let result = null;
    try {
      result = await exec("herdr-codex-usage", [], { timeout: CODEX_TIMEOUT });
    } catch {
      // exec failures take the same backoff path as a non-zero helper exit.
    }

    const windows = result?.code === 0 ? windowsOf(parseDump(result.stdout)) : {};
    if (Object.keys(windows).length > 0) {
      this.codex = codexSuccess(this.codex, windows);
    } else {
      this.codex = codexFailure(this.codex, now);
    }
  }

  // Payloads only change on a Claude reply, so the last time the numbers moved tells how stale they are.
  // Kept in shared state so a restart doesn't make old numbers look fresh.
  remember() {
    const sig = JSON.stringify(this.usage);
    if (shared(SEEN)?.sig !== sig) setShared(SEEN, { sig, at: Date.now() });
  }

  // Shared "space.seen": space id -> when it was last shown, read by the `goto` picker. Render runs on every
  // live-data change, so writing only when the shown space changes keeps the write from re-rendering in a loop.
  recordShown(space) {
    if (!space || space.id === this.lastShown) return;
    this.lastShown = space.id;
    const ids = new Set(spaces().map((s) => s.id));
    const seen = Object.fromEntries(Object.entries(shared(SPACE_SEEN) ?? {}).filter(([id]) => ids.has(id)));
    setShared(SPACE_SEEN, { ...seen, [space.id]: Date.now() });
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const key = formatShortcut(b?.keys, window()?.platform === "macos");
    return key ? `${key}  commands` : "commands";
  }

  // One pill per scope: `CLD [5h 82% · wk 2% (1%/d)] · vlx [5h 20% · wk 62% (21%/d)]`. Personal and scoped
  // Claude instances share one dump, so the windows are merged per scope and never overwrite each other. The
  // weekly spend budget is a smaller parenthetical; the 5-hour window's end time lives in the tooltip, not the bar.
  // Pills dim after a stale read. null when no payload has ever been tapped.
  usageSegment(t) {
    const scopes = Object.keys(this.usage ?? {}).sort(compareScopes);
    if (scopes.length === 0) return null;

    const now = Date.now();
    const at = shared(SEEN)?.at;
    const old = Boolean(at) && now - at > DIM_AFTER;
    const pills = [];
    for (const scope of scopes) {
      const bucket = this.usage[scope];
      const shown = WINDOWS.filter((w) => SHOWN.includes(w.key) && bucket[w.key]);
      if (shown.length === 0) continue;
      const codex = isCodexScope(scope);
      const kind = codex ? "openai" : scope === "personal" ? "claude" : "scoped";
      const tag = (codex ? "OAI" : scope === "personal" ? "CLD" : scope).toUpperCase();
      const chip = CHIP[kind];
      const ink = CHIP_TEXT[kind];
      const tip = [];
      const parts = [
        div().flex_none().px(4).py(1).rounded(3).bg(old ? t.dim : chip).font_semibold()
          .text_size(9.5).text_color(old ? t.dim : ink).child(tag),
      ];
      for (const w of shown) {
        const v = bucket[w.key];
        const p = paceFor(w.key, v, now);
        if (v.resets * 1000 <= now) {
          parts.push(`${w.label} --`);
          continue;
        }
        const pct = Math.round(p ? p.left : leftPercent(v.used));
        if (parts.length > 1) parts.push(" · ");
        parts.push(`${w.label} `);
        parts.push(div().flex_none().text_color(old ? t.dim : t[TIER_TOKEN[tierOf(pct)]]).child(`${pct}%`));
        if (w.key === BAR_BUDGET && showBudget(p)) {
          parts.push(div().flex_none().text_size(DETAIL_SIZE).child(` (${Math.round(p.perUnit)}%/${p.unit})`));
        }
        tip.push(`${tag}: ${windowTitle(scope, w)}: ${resetText(v.resets)}`);
        if (p) tip.push(`${tag}: ${NAMES[w.key] ?? w.label} left: ${Math.round(p.left)}% over ${spanText(p.span, p.unit)}`);
      }
      tip.push(workText());
      pills.push(
        h_flex().id(`usage-pill-${scope}`).px(6).py(1.5).rounded(4).border(1).border_color(t.border).bg(t.raised)
          .gap(5).items_center().text_color(old ? t.dim : t.muted).tooltip(tip.join("\n")).children(parts),
      );
    }
    if (pills.length === 0) return null;
    return h_flex().id("usage").gap(6).items_center().children(pills);
  }

  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    this.recordShown(space);
    const usage = this.usageSegment(t);
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .child(div().flex_1())
      .when(Boolean(usage), el => el.child(usage))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}

// `1h 40m` for an hour span, `2.7 working days` for a working-day span.
function spanText(span, unit) {
  if (unit === "d") {
    const days = span.toFixed(1);
    return `${days} working ${days === "1.0" ? "day" : "days"}`;
  }

  const minutes = Math.round(span * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

// `Working time: 08:00-20:00, Mon-Fri`, derived from WORK so the tooltip cannot drift from that constant.
function workText() {
  const hh = (h) => `${String(h).padStart(2, "0")}:00`;
  const contiguous = WORK.workdays.every((d, i) => i === 0 || d === WORK.workdays[i - 1] + 1);
  const days = contiguous
    ? `${DAYS[WORK.workdays[0]]}-${DAYS[WORK.workdays[WORK.workdays.length - 1]]}`
    : WORK.workdays.map((d) => DAYS[d]).join(", ");

  return `Working time: ${hh(WORK.startHour)}-${hh(WORK.endHour)}, ${days}`;
}

// A key binding as a readable label: "⌘⇧P" on macOS, "Ctrl ⇧ P" elsewhere. Same as the shipped mods.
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
