// Workspace spaces, drawn like the shipped sheet-side sidebar's list (sheet-side/spaces.js: marks per the
// layout's Space marks option, row and rail look): stable space colors, worktrees under their checkout,
// grouped by machine when more than one is known. At a row's end, a terminal icon with the count of the
// space's helper terminals (paneless `hc run` children, which Herdr's agents list only shows under a
// running agent; a click lists them in the space-helpers popup), the GitHub PR of
// the jj bookmark its first terminal is on (shape for its state, color for its CI;
// a click opens it) and the space's most urgent agent status. Click to switch,
// right-click for its menu, drag to reorder. Switches to a space `jjwh` asks to show.

import * as fs from "fs/promises";
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, machines, panes, terminals, run, nextCommand, openOverlay, exec, hc, theme, shared, setShared, watchFolder, window, layout, layoutOptions, home, appHome } from "herdr";
import { CAP, parseGh, prSummary, ciRollup, nextDue, prLook, prTip, hasCi } from "./prs.js";
import { groupRows } from "./rows.js";
import { groupFolders, folderOfSpace, foldKey, dropPlan } from "./folders.js";
import { repoName, spaceAvatar, EMOJI } from "./names.js";
import { readMachineOrder, resolveMachineOrder, moveMachine, trackMachinePress, releaseMachinePress } from "./machine-order.js";
import { visibleNavOrder, step } from "./nav.js";
import { spaceTerminals, spaceUrl, spaceTicket, spaceShowMe, showMeTip } from "./show-me.js";
import { spaceHelpers } from "./helpers.js";
import { FORWARDS_KEY, parseSpec, planForwards, forwardCommand, forwardTip } from "./forwards.js";
import { SHOW_LABEL, spacesToShow } from "./show.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const machineKey = m => m === null ? "local" : `remote:${m}`;
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// A space name keeps at least this width next to the row's trailing icons.
const SIDE_MIN = 48;
// This mod's folder, for its own icons (`svg()` paths start at the app's folder).
const SELF = "spaces-status";
const HOUR = 3600000;
// Without a working gh, how long until asking again whether there is one.
const GH_RECHECK = 30 * 60000;
const GH_LOG = () => `${appHome()}/data/${SELF}/github.log`;
// Prints each local port given as an argument that accepts a connection (forward icons).
const PROBE = 'for p; do nc -z -w 1 127.0.0.1 "$p" 2>/dev/null && echo "$p"; done';

// A space's mark, as the shipped sheet-side sidebar draws it (Settings › Look › Space marks): a color dot, or
// its leading emoji (Color); a colored square with its first letter or emoji (Letter). Theme colors can be too
// pale under a white letter, so letters use one strong color per hue.
// Space colors in pick order: new spaces take the least used, the space menu offers them all.
const PALETTE = [["ansi6", "Cyan"], ["ansi3", "Yellow"], ["ansi4", "Blue"], ["ansi5", "Magenta"], ["ansi2", "Green"], ["ansi1", "Red"]];
const STRONG = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
const RAIL_CELL = 32;
const lettersOn = () => layoutOptions().space_marks === "letter";
const markFill = (t, color) => color.startsWith("#") ? color : (lettersOn() && STRONG[color]) || t[color] || t.ansi6;
const letterMark = (name, fill, size, text) => h_flex().size(size).flex_none().rounded(5).bg(fill)
  .items_center().justify_center().text_size(text).font_bold().text_color("#ffffff").child(spaceAvatar(name));

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    this.git = {}; // where() -> { name, branch, repo, linked }, null: not a repo
    this.jj = {}; // repo -> its bookmark, null: not a jj repo, never asked again
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repo -> its pending (cancellable) folder watch
    // GitHub PRs (see prs.js). gh runs here only, also for other machines' spaces:
    // a PR depends on the repo and bookmark, not on where the checkout is.
    this.gh = undefined; // gh's command once found, null: none or not logged in
    this.ghAt = 0; // when gh was last looked for
    this.slugs = {}; // repo -> "owner/name" on github.com, null: not GitHub
    this.trunk = {}; // repo -> its trunk's bookmark names
    this.prOf = {}; // where() -> "owner/name#bookmark", null: no PR possible there
    this.prs = {}; // "owner/name#bookmark" -> what GitHub said and when to ask again
    this.calls = []; // when each rate-limited GitHub call was made, the last hour's
    this.tally = { counted: 0, free: 0, since: Date.now() }; // for the hourly log line
    this.remaining = null; // GitHub's last x-ratelimit-remaining
    this.asking = false;
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null; // id of the space row a drag started on
    this.over = null; // id of the row it would drop on, null: nowhere it can drop
    this.sectionItems = new Map(); // machine -> its display items at the last draw, for drag drops
    this.scroll = ScrollHandle.new(); // the list's position: the active space is brought into view through it
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    this.machinesLoaded = false;
    this.folded = new Set(savedList("machines.folded"));
    this.machineOrder = readMachineOrder(localStorage.getItem("machines.order"));
    this.machinePress = null;
    this.repoFolded = new Set(savedList("spaces.folded")); // repos whose worktree rows are hidden, keyed like g.repo (machine-scoped)
    this.foldedFolders = new Set(savedList("spaces.folders").flatMap((entry) => {
      if (typeof entry !== "string") return [];
      // Legacy bare folder names folded the folder on every machine; re-encode them per machine.
      const i = entry.indexOf(":");
      if (i < 0) {
        const machines = [...new Set(spaces().map((s) => s.machine ?? null))];
        return machines.map((m) => foldKey(m, entry));
      }
      return [entry];
    })); // foldKey-scoped folder entries whose member rows are hidden
    // The active space at the last look: a folded group (repo or folder) opens on a change into it, never while it already holds the active space.
    this.lastActive = spaces().find((s) => s.active)?.id ?? null;
    this.navOrder = []; // ids of the rows the sidebar draws, in draw order
    this.parents = {}; // worktree space id -> main space id
    this.forwarding = false; // a forwards pass is running
    this.probing = false; // a forward port probe is running
    this.upPorts = new Set(); // local forward ports that accepted a connection at the last probe
    this.shownAsks = new Set(); // addresses whose show ask was handled, until their label is gone
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    cx.timer.every(3000, (cx) => this.syncForwards(cx));
    cx.timer.every(1000, () => this.showAsked());
    cx.timer.every(5000, (cx) => this.probeForwards(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
    cx.timer.every(5000, (cx) => this.pollPrs(cx));
    this.startNav(cx);
  }

  // Step through the sidebar's visible rows on "next" / "prev" key commands.
  startNav(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const cmd = String(c).split(/[.:]/).pop();
        if (cmd === "next") this.stepInto(1);
        else if (cmd === "prev") this.stepInto(-1);
        cx.notify();
      }
    });
  }

  // Cycle from the active space into the next visible row. Hidden spaces anchor
  // on their group's main row (or no-op) since they are not in the order.
  stepInto(direction) {
    const active = spaces().find((space) => space.active);
    if (!active) return;
    const target = step(this.navOrder, active.id, direction, this.parents?.[active.id]);
    if (target) run("space.select", { id: target });
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id))) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    // Pruned on its own: `track` may write a place's PR after `git` dropped it.
    for (const k of Object.keys(this.prOf)) if (!keys.has(k)) delete this.prOf[k];
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there can retarget their branch).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) {
          this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary);
          this.machinesLoaded = true;
        }
      } catch {}
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        for (const key of keys) await this.check(key, cx);
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: its branch and repo. A jj repo's branch is its bookmark.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch. One at a time, like places.
      // Two reads: a folder name may itself contain a newline.
      const r = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on });
      const common = r.code === 0 ? await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }) : r;
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const head = await exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on });
      // Exit 1 is a detached HEAD; anything else couldn't ask, and must not cache "not jj" in `bookmark`.
      if (head.code !== 0 && head.code !== 1) {
        this.unsure.add(key);
        this.git[key] ??= null;
        return;
      }
      const branch = head.code === 0 ? head.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)";
      const info = { name: repoName(repo), branch, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      // A colocated jj repo leaves git on a detached HEAD: its bookmark names the work.
      if (info.branch === "(detached)") info.branch = await this.bookmark(cwd, on, repo);
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
      await this.track(key, info, cwd, on, repo);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  // The jj bookmark at the working-copy commit, or "" when it has none. Asked per
  // place, cached per repo: null marks a repo that isn't jj, asked once and no more.
  async bookmark(cwd, on, repo) {
    if (this.jj[repo] === null) return null;
    // Not snapshotting: that writes the working copy and would wake watch().
    const r = await exec("jj", ["--ignore-working-copy", "log", "--no-graph", "-r", "closest_bookmark(@)",
      "-T", 'local_bookmarks.map(|b| b.name()).join(",")'], { cwd, on });
    this.jj[repo] = r.code === 0 ? r.stdout.trim() : null;
    return this.jj[repo];
  }

  // Which PR a place's bookmark could have ("owner/name#bookmark"), and its pushed
  // commit: a new one (or a new bookmark) is when GitHub is asked first. No PR is
  // possible off jj, off GitHub, or on trunk's own bookmark.
  async track(key, info, cwd, on, repo) {
    const name = this.jj[repo] ? (info.branch ?? "").split(",")[0] : "";
    const slug = name ? await this.slug(info.repo, cwd, on) : null;
    if (!slug || (await this.trunkNames(info.repo, cwd, on)).includes(name)) {
      this.prOf[key] = null;
      return;
    }

    const r = await exec("jj", ["--ignore-working-copy", "log", "--no-graph", "-r",
      `remote_bookmarks(exact:${JSON.stringify(name)}, exact:"origin")`, "-T", 'commit_id ++ "\\n"'], { cwd, on });
    if (r.code !== 0) return;
    const pushed = r.stdout.trim().split("\n")[0] || null;

    const k = `${slug}#${name}`;
    this.prOf[key] = k;
    const e = (this.prs[k] ??= { slug, bookmark: name, at: 0, errors: 0, pr: null, ci: "none", etags: {} });
    // Seen first, or pushed anew: ask now (an unpushed bookmark once, for a PR whose
    // branch GitHub deleted after the merge).
    if (!("pushed" in e) || e.pushed !== pushed) Object.assign(e, { since: Date.now(), due: Date.now(), urgent: true, errors: 0 });
    e.pushed = pushed;
  }

  // The repo's GitHub "owner/name" from its origin remote, asked once per repo.
  async slug(repo, cwd, on) {
    if (repo in this.slugs) return this.slugs[repo];
    const r = await exec("git", ["remote", "get-url", "origin"], { cwd, on });
    const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(r.stdout.trim());
    this.slugs[repo] = r.code === 0 && m ? `${m[1]}/${m[2]}` : null;
    return this.slugs[repo];
  }

  // The bookmarks on the repo's trunk (master, main): a workspace with no bookmark of
  // its own resolves to them, and their PRs aren't the space's.
  async trunkNames(repo, cwd, on) {
    if (this.trunk[repo]) return this.trunk[repo];
    const r = await exec("jj", ["--ignore-working-copy", "log", "--no-graph", "-r", "trunk()",
      "-T", 'bookmarks.map(|b| b.name()).join(",")'], { cwd, on });
    if (r.code !== 0) return [];
    this.trunk[repo] = [...new Set(r.stdout.trim().split(",").filter(Boolean))];
    return this.trunk[repo];
  }

  // Wakes the repo's places when its folder changes. Each watch is cancelled by `due` once no shown
  // place uses the repo, and a stale wake (cancelled or replaced meanwhile) ends its loop.
  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  // GitHub, one question at a time: the most overdue PR, a fresh push first. Timed
  // checks only while the window is in front, all of them within the hourly cap.
  pollPrs(cx) {
    if (this.asking) return;
    const now = Date.now();
    if (this.gh === undefined || (this.gh === null && now - this.ghAt > GH_RECHECK)) return this.findGh(cx);
    if (!this.gh) return;

    this.logTally(now);
    this.calls = this.calls.filter((c) => now - c < HOUR);
    if (this.calls.length >= CAP) return;

    const active = window().active;
    const next = [...new Set(Object.values(this.prOf).filter(Boolean))]
      .map((k) => this.prs[k])
      .filter((e) => e?.due && e.due <= now && (e.urgent || active))
      .sort((a, b) => b.urgent - a.urgent || a.due - b.due)[0];
    if (!next) return;

    this.asking = true;
    cx.spawn(async (cx) => {
      try {
        await this.ask(next);
      } finally {
        this.asking = false;
      }
      cx.notify();
    });
  }

  // gh on PATH, else the user's nix profile; logged in to github.com or it doesn't count.
  findGh(cx) {
    this.asking = true;
    cx.spawn(async (cx) => {
      const had = this.gh;
      this.gh = null;
      for (const cmd of ["gh", `${home()}/.nix-profile/bin/gh`]) {
        try {
          if ((await exec(cmd, ["auth", "status", "--hostname", "github.com"])).code === 0) {
            this.gh = cmd;
            break;
          }
        } catch {}
      }
      this.ghAt = Date.now();
      if (!this.gh && had !== null) await this.note("gh missing or not logged in to github.com: no PR icons; looking again every 30 min");
      this.asking = false;
      cx.notify();
    });
  }

  // One repo + bookmark: its newest PR, then the CI of that PR's head commit while it's
  // open. Each request carries the last answer's ETag, so an unchanged one is free.
  async ask(e) {
    const now = Date.now();
    e.urgent = false;
    const owner = e.slug.split("/")[0];
    const pulls = await this.api(`repos/${e.slug}/pulls?head=${owner}:${encodeURIComponent(e.bookmark)}&state=all&per_page=1`, e, "pulls");
    let ok = pulls.status === 200 || pulls.status === 304;
    if (pulls.status === 200) e.pr = prSummary(pulls.body);

    if (ok && hasCi(e.pr)) {
      // A new head commit has new checks: the old ETag would answer for the old one.
      if (e.etags.checksFor !== e.pr.headSha) {
        delete e.etags.checks;
        e.etags.checksFor = e.pr.headSha;
      }
      const checks = await this.api(`repos/${e.slug}/commits/${e.pr.headSha}/check-runs?per_page=100`, e, "checks");
      if (checks.status === 200) e.ci = ciRollup(checks.body);
      ok = checks.status === 200 || checks.status === 304;
    }

    e.errors = ok ? 0 : e.errors + 1;
    e.at = now;
    e.remaining = this.remaining;
    e.due = nextDue(e);
  }

  // `gh api -i`, conditional when an ETag is known; counts what the rate limit counts.
  async api(path, e, slot) {
    const args = ["api", "-i", path];
    if (e.etags[slot]) args.push("-H", `If-None-Match: ${e.etags[slot]}`);
    let r;
    try {
      r = parseGh(await exec(this.gh, args, { timeout: 20000 }));
    } catch {
      r = parseGh(null);
    }

    if (r.status === 304) this.tally.free++;
    else if (r.status !== "error") {
      this.calls.push(Date.now());
      this.tally.counted++;
    }
    if (r.status === 200 && r.etag) e.etags[slot] = r.etag;
    if (r.remaining !== null) this.remaining = r.remaining;
    e.pollInterval = r.pollInterval;
    return r;
  }

  // Once an hour with any GitHub traffic: how much of it the rate limit counted.
  logTally(now) {
    const { counted, free, since } = this.tally;
    if (now - since < HOUR) return;
    this.tally = { counted: 0, free: 0, since: now };
    if (counted || free) this.note(`GitHub calls in the last hour: ${counted} counted, ${free} unchanged (304, free); ${this.remaining ?? "?"} left`);
  }

  // A line for the person, in data/spaces-status/github.log (its last 200 lines kept).
  async note(line) {
    console.log(`${SELF}: ${line}`);
    try {
      const path = GH_LOG();
      await fs.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
      let old = "";
      try {
        old = await fs.readFile(path, "utf8");
      } catch {}
      const lines = [...old.split("\n").filter(Boolean), `${new Date().toISOString()} ${line}`].slice(-200);
      await fs.writeFile(path, `${lines.join("\n")}\n`);
    } catch {}
  }

  // The space's right-click menu: AP's copy of Herdr's, with "Forward ports…" (space-menu mod). The
  // menu and its ticket dialog get the space's ticket and terminals, which only this mod resolves; its
  // Color picker gets the swatches as this mod draws them and the space's current color.
  menu(w, terms, ticket) {
    const t = theme();
    const target = {
      id: w.id, ticket, terminals: terms.map((term) => term.address),
      color: (shared("space.colors") ?? {})[w.id] ?? PALETTE[0][0],
      swatches: PALETTE.map(([token, name]) => ({ token, name, fill: markFill(t, token) })),
    };
    // A popup is as tall as its items; height is only the most (room for the unfolded swatch row).
    openOverlay({ mod: "space-menu", kind: "popup", width: 216, height: 340, props: { tab: "space", target } });
  }

  // Brings the hidden forward terminals in line with the saved port lists (see forwards.js): one
  // pass at a time, never while checked (no window).
  syncForwards(cx) {
    if (this.forwarding || !window()) return;
    const plan = planForwards({ saved: shared(FORWARDS_KEY), spaces: spaces(), layouts: machines(), machines: this.machines, terminals: terminals() });
    if (!plan.start.length && !plan.kill.length && !plan.forget.length) return;

    this.forwarding = true;
    cx.spawn(async () => {
      try {
        for (const address of plan.kill) await forwardHc(["kill", "--json", address]);
        for (const start of plan.start) await forwardHc(forwardCommand(home(), start));

        if (plan.forget.length) {
          const saved = { ...(shared(FORWARDS_KEY) ?? {}) };
          for (const space of plan.forget) delete saved[space];
          setShared(FORWARDS_KEY, saved);
        }
      } finally {
        this.forwarding = false;
      }
    });
  }

  // Switches to the space `jjwh` asked to show (see show.js), then removes the ask so it happens
  // once. A handled ask is skipped until its label is gone, so a later ask on the same terminal
  // still works; never while checked (no window).
  showAsked() {
    if (!window()) return;

    const asks = spacesToShow({ terminals: terminals(), spaces: spaces() });
    const pending = new Set(asks.map((ask) => ask.address));
    for (const address of this.shownAsks) if (!pending.has(address)) this.shownAsks.delete(address);

    const fresh = asks.filter((ask) => !this.shownAsks.has(ask.address));
    if (!fresh.length) return;

    run("space.select", { id: fresh[fresh.length - 1].space });
    for (const { address } of fresh) {
      this.shownAsks.add(address);
      hc(["label", address, `${SHOW_LABEL}=`]);
    }
  }

  // Which saved local ports accept a connection, for the forward icons: one `nc` loop per look.
  probeForwards(cx) {
    const ports = Object.values(shared(FORWARDS_KEY) ?? {}).flatMap((spec) => parseSpec(spec).forwards?.map((f) => String(f.local)) ?? []);
    if (this.probing || !ports.length || !window()) return;

    this.probing = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", PROBE, "sh", ...ports], { timeout: 10000 });
        const up = new Set(r.stdout.split("\n").filter(Boolean).map(Number));
        if (up.size !== this.upPorts.size || [...up].some((p) => !this.upPorts.has(p))) {
          this.upPorts = up;
          cx.notify();
        }
      } catch {
      } finally {
        this.probing = false;
      }
    });
  }

  // Edit a remote space's forwarded ports (the port-forward mod's dialog).
  editForwards(w) {
    openOverlay({ mod: "port-forward", kind: "dialog", modal: true, width: 380, height: 190, props: { space: w.id } });
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null })).filter((r) => this.shown.has(r.w.id));
    // A jump into a worktree of a folded repo opens it, but only on a change of
    // active space: folding the group you're in sticks while you remain there.
    // The same rule opens a folder the active space lands in.
    const active = sp.find((s) => s.active);
    if (active && active.id !== this.lastActive) {
      const g = this.git[where(active, ps)];
      if (g?.linked && this.repoFolded.has(g.repo)) {
        this.repoFolded.delete(g.repo);
        localStorage.setItem("spaces.folded", JSON.stringify([...this.repoFolded]));
      }
      const folder = folderOfSpace(list, active);
      const key = folder ? foldKey(active.machine ?? null, folder) : null;
      if (key && this.foldedFolders.has(key)) {
        this.foldedFolders.delete(key);
        localStorage.setItem("spaces.folders", JSON.stringify([...this.foldedFolders]));
      }
    }
    this.lastActive = active?.id ?? null;
    const { rows, parents } = groupRows(list, this.repoFolded);
    this.parents = parents;
    this.publishParents(parents);
    this.publishPrs(sp, ps);
    return rows;
  }

  // Shared "space.parents", read by the `goto` picker to show and match each worktree's parent. Called from
  // render, so it writes only when the nesting changed, keeping the write from re-rendering in a loop.
  publishParents(parents) {
    if (JSON.stringify(shared("space.parents") ?? {}) !== JSON.stringify(parents)) setShared("space.parents", parents);
  }

  // Shared "space.prs" (space id -> its PR), drawn by this list and the `goto` picker. Until GitHub has answered
  // for a place, its last published PR stays, so icons show right after a restart. Written only on change.
  publishPrs(sp, ps) {
    const prev = shared("space.prs") ?? {};
    const next = {};
    if (this.gh !== null) {
      for (const s of sp) {
        const k = this.prOf[where(s, ps)];
        const e = k ? this.prs[k] : null;
        const old = prev[s.id];
        if (e?.at && e.pr) next[s.id] = summary(e);
        else if (old && (k === undefined || (e && !e.at && `${old.repo}#${old.bookmark}` === k))) next[s.id] = old;
      }
    }
    if (JSON.stringify(prev) !== JSON.stringify(next)) setShared("space.prs", next);
  }

  // The rows, under a header per machine once one isn't this computer. Hyphenated names group under
  // a folder header inside their machine section, collapsible with a click like machine headers.
  grouped(t, collapsed) {
    // One model snapshot for every row: each read copies whole lists.
    const model = live();
    const rows = this.ordered();
    const remote = [...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name)];
    const order = resolveMachineOrder(this.machineOrder, remote);
    if (collapsed || !remote.length || (this.machinePress && !order.visible.includes(this.machinePress.source))) {
      this.cancelMachinePress();
    }

    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => div().id(`machine-loading-${machineKey(m)}`).h(28).flex_none().px(8).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");

    const sections = order.visible.map((m) => ({
      machine: m,
      items: groupFolders(rows.filter((r) => (r.w.machine ?? null) === m)),
    }));
    this.navOrder = visibleNavOrder(sections, this.folded, this.foldedFolders);
    this.sectionItems = new Map(sections.map((section) => [section.machine, section.items]));

    // Where the active row lands among the children this returns: the list scrolls by child index.
    this.activeAt = -1;
    let before = 0;
    return sections.flatMap((section) => {
      const { items, at = -1 } = this.section(section, remote, order, t, collapsed, model, loading, loadingRow);
      if (at >= 0) this.activeAt = before + at;
      before += items.length;
      return items;
    });
  }

  // One machine section's children, with the active row's index among them (-1 when it isn't drawn).
  section(section, remote, order, t, collapsed, model, loading, loadingRow) {
    const m = section.machine;
    const headRow = remote.length ? this.machineHeader(m, order, t, collapsed, section.items.filter((it) => it.kind === "row").length) : null;
    if (remote.length && this.folded.has(m)) return { items: headRow ? [headRow] : [] };
    const { out: body, active } = this.renderItems(section.items, section.machine, t, collapsed, model);
    if (!body.length) {
      if (loading(m)) return { items: headRow ? [headRow, loadingRow(m)] : [loadingRow(m)] };
      if (remote.length) {
        const empty = h_flex().id(`machine-new-${machineKey(m)}`).h(28).flex_none().px(8).gap(7).items_center().rounded(7)
          .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new", { machine: m ?? "" }))
          .child(svg("mods/workspace-chrome/plus.svg").size(12)).when(!collapsed, el => el.child("New space there"));
        return { items: [headRow, empty] };
      }
      return { items: [] };
    }
    return { items: headRow ? [headRow, ...body] : body, at: active < 0 ? -1 : active + (headRow ? 1 : 0) };
  }

  // The rows of one machine section, in draw order: folder headers (always shown, so a collapsed
  // folder can be reopened) followed by the rows that are not hidden and not inside a collapsed folder.
  // Also returns the active row's index in `out`, -1 when it is hidden.
  renderItems(items, machine, t, collapsed, model) {
    const out = [];
    let active = -1;
    for (const it of items) {
      if (it.kind === "folder") {
        out.push(this.folderHeader(it, machine, t, collapsed));
        continue;
      }
      if (it.row.hidden) continue;
      if (it.folder && this.foldedFolders.has(foldKey(machine, it.folder))) continue;
      if (it.row.w.active) active = out.length;
      out.push(collapsed ? this.compact(it.row, t) : this.row({ ...it.row, displayName: it.displayName, folder: it.folder }, t, model));
    }
    return { out, active };
  }

  // A folder header, like a machine header but without drag or machine state: it toggles its
  // members. Its count rides along while folded, mirroring the machine header.
  folderHeader(it, machine, t, collapsed) {
    const folded = this.foldedFolders.has(foldKey(machine, it.name));
    // Ids are element identity in the tree: the same folder name on two machines would be the
    // same element and the click would land on the wrong one. Scope the id to the machine.
    return h_flex().id(`folder-${machineKey(machine)}-${it.name}`).h(30).flex_none().px(collapsed ? 2 : 8).gap(9).items_center().text_size(13).text_color(t.dim)
      .cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.toggleFolderFold(it.name, machine, cx))
      .child(svg("mods/workspace-chrome/folder.svg").size(18).flex_none().text_color(t.dim))
      .when(!collapsed, el => el.child(h_flex().flex_1().items_center().gap(9)
        .child(div().max_w(150).truncate().child(it.name))
        .when(folded && it.count > 0, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(String(it.count))))))
      .when(!collapsed, el => el.child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none().text_color(t.dim)));
  }

  toggleFolderFold(name, machine, cx) {
    const key = foldKey(machine, name);
    this.foldedFolders.has(key) ? this.foldedFolders.delete(key) : this.foldedFolders.add(key);
    localStorage.setItem("spaces.folders", JSON.stringify([...this.foldedFolders]));
    cx.notify();
  }

  machineHeader(m, order, t, collapsed, count = 0) {
    const machine = this.machines.find(k => k.name === m);
    const connected = m === null || machine?.state === "connected";
    const folded = this.folded.has(m);
    const key = machineKey(m);
    const press = this.machinePress;
    const over = press?.over === m;
    const before = over && order.visible.indexOf(press.source) > order.visible.indexOf(m);

    return h_flex().id(`machine-${key}`).relative().h(26).flex_none().px(collapsed ? 2 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
      .cursor_pointer().hover(s => s.bg(t.hover))
      .when(collapsed, el => el.on_click((_e, cx) => this.toggleMachineFold(m, cx)))
      .when(!collapsed, el => el
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.cancelMachinePress(cx);
          this.machinePress = { source: m, y: e.position.y, dragging: false, over: undefined };
        })
        // The viewport treats moves that reach it as being outside a machine header.
        .on_mouse_move((e, cx) => {
          if (!this.machinePress) return;
          cx.stop_propagation();
          this.previewMachinePress(m, e.position.y, cx);
        })
        .on_mouse_up("left", (e, cx) => this.finishMachinePress(m, order, e.position.y, cx)))
      .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${key}`).flex_none().text_color(t.blocked)
        .tooltip("Agents stop when you disconnect. Click for the fix.")
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.cancelMachinePress(cx); })
        .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
      .child(svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none())
      .when(!collapsed, el => el.child(h_flex().flex_1().items_center().gap(7)
          .child(div().max_w(150).truncate().child(m ?? "This computer"))
          .when(folded && count > 0, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(String(count)))))
        .when(!connected, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
        .when(connected, el => el.child(div().id(`machine-add-${key}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.cancelMachinePress(cx); })
          .on_mouse_move((e, cx) => {
            if (!this.machinePress) return;
            cx.stop_propagation();
            this.previewMachinePress(undefined, e.position.y, cx);
          })
          .on_mouse_up("left", (_e, cx) => this.cancelMachinePress(cx))
          .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
        .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()))
      .when(over, el => el.child(div().absolute().left(0).right(0).h(2).bg(t.accent)
        .when(before, line => line.top(0))
        .when(!before, line => line.bottom(0))));
  }

  toggleMachineFold(m, cx) {
    this.folded.has(m) ? this.folded.delete(m) : this.folded.add(m);
    localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
    cx.notify();
  }

  previewMachinePress(target, y, cx) {
    const press = this.machinePress;
    if (!press) return;
    this.machinePress = trackMachinePress(press, target, y);
    if (this.machinePress !== press) cx.notify();
  }

  finishMachinePress(target, order, y, cx) {
    const press = this.machinePress;
    if (!press) return;
    this.machinePress = null;

    const action = releaseMachinePress(press, target, y);
    if (action === "fold") return this.toggleMachineFold(target, cx);
    if (action === "move") {
      const next = moveMachine(order, press.source, target);
      if (next) {
        this.machineOrder = next;
        localStorage.setItem("machines.order", JSON.stringify(next));
      }
    }
    cx.notify();
  }

  cancelMachinePress(cx) {
    if (!this.machinePress) return;
    this.machinePress = null;
    cx?.notify();
  }

  // The PR of the space's bookmark: shape for its state, color for its CI. A click opens it in the
  // browser; the press stops here, so the row neither switches space nor starts a drag.
  prIcon(w, pr, t) {
    const { icon, color } = prLook(pr, t);
    return div()
      .id(`pr-${w.id}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(prTip(pr))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        exec("open", [pr.url]).catch(() => {});
      })
      .child(svg(`mods/${SELF}/${icon}`).size(12).text_color(color));
  }

  // Fold/unfold a repo's worktree rows. Its own press target, like the PR and URL icons: the row
  // keeps switching spaces on a click everywhere else. Toggle on release, not on click: release
  // is the last event the chevron sees, so nothing about the container's redraw can lose it.
  foldChevron(w, g, t) {
    const repo = g.repo;
    const folded = this.repoFolded.has(repo);
    return div()
      .id(`fold-${w.id}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => {
        cx.stop_propagation();
        folded ? this.repoFolded.delete(repo) : this.repoFolded.add(repo);
        localStorage.setItem("spaces.folded", JSON.stringify([...this.repoFolded]));
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none().text_color(t.dim));
  }

  // The space's helper terminals (background terminals without a pane) and how many. A click lists them
  // in the space-helpers popup, where one click peeks at a helper; the press stops here, like the PR icon.
  helpersIcon(w, helpers, t) {
    const names = helpers.map((term) => term.name || term.template || term.program?.name || term.address);
    return h_flex()
      .id(`helpers-${w.id}`)
      .flex_none()
      .gap(2)
      .px(2)
      .py(2)
      .rounded(4)
      .items_center()
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(`Helpers (${helpers.length})\n${names.join("\n")}`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        // A popup is as tall as its rows; height is only the most.
        openOverlay({ mod: "space-helpers", kind: "popup", width: 260, height: 360, props: { terminals: helpers.map((term) => term.address) } });
      })
      .child(svg("mods/workspace-chrome/terminal.svg").size(12).text_color(t.muted))
      .child(div().text_size(10.5).text_color(t.muted).child(String(helpers.length)));
  }

  // Click opens the space's workspace URL in the browser.
  urlIcon(w, url, t) {
    return div()
      .id(`url-${w.id}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(url)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        exec("open", [url]).catch(() => {});
      })
      .child(svg(`mods/${SELF}/globe.svg`).size(12).text_color(t.accent));
  }

  // Click opens the space's ticket in the browser.
  ticketIcon(w, ticket, t) {
    return div()
      .id(`ticket-${w.id}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(ticket)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        exec("open", [ticket]).catch(() => {});
      })
      .child(svg(`mods/${SELF}/ticket.svg`).size(12).text_color(t.accent));
  }

  // Click opens the space's show-me server in the browser; right-click clears stale labels.
  showMeIcon(w, entries, t) {
    return div()
      .id(`show-me-${w.id}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(showMeTip(entries))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        exec("open", [entries[0].url]).catch(() => {});
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        clearShowMe(entries);
      })
      .child(svg("mods/workspace-chrome/monitor.svg").size(12).text_color(t.accent));
  }

  // The space's forwarded ports: green while every local port listens, red otherwise. A click edits them.
  forwardIcon(w, spec, t) {
    const target = this.machines.find((m) => m.name === w.machine)?.target ?? w.machine;
    const up = (parseSpec(spec).forwards ?? []).every((f) => this.upPorts.has(f.local));
    return div()
      .id(`forward-${w.id}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(forwardTip(spec, this.upPorts, target))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.editForwards(w);
      })
      .child(svg(`mods/${SELF}/arrow-left-right.svg`).size(12).text_color(up ? t.ansi2 : t.ansi1));
  }

  // The space's most urgent agent status, in the agents list's shapes: a spinner
  // while it works, filled for blocked and done, a hollow ring for idle.
  statusDot(status, t) {
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(tone(t, "working")).spin(900);
    if (status === "idle") return div().size(7).mx(2).flex_none().rounded(4).border(1.5).border_color(tone(t, "idle"));
    return div().size(7).mx(2).flex_none().rounded(4).bg(tone(t, status));
  }

  // Where the pressed space would drop onto `w`'s row (see `dropPlan`), null when it can't: rows
  // only reorder within their machine section and their block (top-level or one folder).
  dropOn(w) {
    if (this.pressed === null) return null;
    return dropPlan(this.sectionItems.get(w.machine ?? null) ?? [], this.pressed, w.id);
  }

  row({ w, g, tree, kids, displayName, folder }, t, model) {
    const on = w.active;
    const drop = this.over === w.id ? this.dropOn(w) : null;
    const pr = (shared("space.prs") ?? {})[w.id];
    const terms = spaceTerminals(w.id, model);
    const helpers = spaceHelpers(terms, model.panes);
    const showMe = spaceShowMe(terms);
    const url = spaceUrl(terms);
    const forwards = (shared(FORWARDS_KEY) ?? {})[w.id];
    const ticket = spaceTicket(terms);
    const fill = markFill(t, (shared("space.colors") ?? {})[w.id] ?? "ansi6");
    const letters = lettersOn();
    const emoji = EMOJI.exec(w.name)?.[0];
    const shown = displayName ?? w.name;
    const label = emoji && !letters && !tree && shown.startsWith(emoji) ? shown.slice(emoji.length).trimStart() : shown;
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(7)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(Boolean(drop), (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(drop.side === "bottom", line => line.bottom(0))
          .when(drop.side === "top", line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        if (this.pressed === null) return;
        const over = this.pressed === w.id || this.dropOn(w) ? w.id : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const plan = this.over === w.id ? this.dropOn(w) : null;
        this.pressed = null;
        this.over = null;
        if (plan) run("space.move", { id: from, index: plan.index });
        else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w, terms, ticket))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .pl((tree ? 22 : 0) + (folder ? 14 : 0))
          .when(Boolean(tree), el => el.child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree && letters, el => el.child(letterMark(w.name, fill, 18, 10.5)))
          .when(!tree && !letters, el => el.child(h_flex().w(15).flex_none().items_center().justify_center()
            .child(emoji ? div().text_size(13).child(emoji) : div().size(9).rounded(3).bg(fill))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(on ? t.foreground : t.muted).child(label))
          .when(kids > 0 && this.repoFolded.has(g.repo), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(String(kids))))
          .child(div().flex_1())
          .when(helpers.length > 0, (el) => el.child(this.helpersIcon(w, helpers, t)))
          .when(Boolean(url), (el) => el.child(this.urlIcon(w, url, t)))
          .when(showMe.length > 0, (el) => el.child(this.showMeIcon(w, showMe, t)))
          .when(Boolean(ticket), (el) => el.child(this.ticketIcon(w, ticket, t)))
          .when(Boolean(forwards), (el) => el.child(this.forwardIcon(w, forwards, t)))
          .when(Boolean(pr), (el) => el.child(this.prIcon(w, pr, t)))
          .when(Boolean(w.status), (el) => el.child(this.statusDot(w.status, t)))
          .when(kids > 0, (el) => el.child(this.foldChevron(w, g, t))),
      );
  }

  // The folded sidebar's cell: the same mark as the open list, a size up, with the status glyph in its corner.
  compact({ w }, t) {
    const fill = markFill(t, (shared("space.colors") ?? {})[w.id] ?? "ansi6");
    const emoji = EMOJI.exec(w.name)?.[0];
    return h_flex().flex_none().justify_center().child(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .tooltip(w.name)
      .child(lettersOn() ? letterMark(w.name, fill, 18, 10.5)
        : emoji ? div().text_size(14).child(emoji)
        : div().size(12).rounded(4).bg(fill).opacity(w.active ? 1 : 0.75))
      .child(div().absolute().right(2).text_size(10).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const sp = spaces();
    const ms = machines();
    // Absent spaces can be on a machine whose layout has not loaded yet: forget their colors only once every
    // known machine is connected and loaded, so colors don't reshuffle while a remote connects.
    const settled = sp.length && this.machinesLoaded && ms.length && ms.every(m => m.layout === "ready")
      && this.machines.every(m => m.state === "connected" && ms.some(slot => slot.name === m.name));
    const ids = new Set(sp.map(p => p.id));
    const saved = shared("space.colors") ?? {};
    const kept = settled ? Object.fromEntries(Object.entries(saved).filter(([id]) => ids.has(id))) : { ...saved };
    let changed = Object.keys(kept).length !== Object.keys(saved).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = PALETTE.map(([c]) => c).reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    const list = this.grouped(t, collapsed);
    const active = sp.find((p) => p.active)?.id;
    if (active !== this.revealed || this.activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }
    return v_flex().size_full().min_h(0).text_size(13)
      .child(h_flex().h(30).flex_none().mt(1).px(8).mx(collapsed ? 0 : 8).items_center().text_size(11.5).font_medium().text_color(t.dim)
        .when(collapsed, el => el.justify_center().px(0))
        .when(!collapsed, el => el.justify_between().child("Spaces"))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(7).text_color(t.dim)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("New space")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(15))))
      .child(v_flex().id("spaces-scroll").flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (this.activeAt >= 0) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
        .when(!collapsed, el => el
          .on_hover((hovered, cx) => { if (!hovered) this.cancelMachinePress(cx); })
          .on_mouse_down("left", (_e, cx) => this.cancelMachinePress(cx))
          .on_mouse_down_out((_e, cx) => this.cancelMachinePress(cx))
          .on_mouse_move((e, cx) => this.previewMachinePress(undefined, e.position.y, cx)))
        .on_mouse_up("left", (_e, cx) => {
          this.cancelMachinePress();
          this.pressed = null;
          cx.notify();
        })
        .children(list));
  }
}

// A `space.prs` entry: what the icon and its tooltip need. CI only counts on open and draft PRs.
function summary(e) {
  const { number, title, url, state } = e.pr;
  return { number, title, url, state, ci: hasCi(e.pr) ? e.ci : "none", repo: e.slug, bookmark: e.bookmark };
}

// The live model the show-me helpers read.
function live() {
  return { terminals: terminals(), panes: panes(), spaces: spaces() };
}

function clearShowMe(entries) {
  return Promise.all(entries.map(({ address, key }) => hc(["label", address, `${key}=`]).catch(() => {})));
}

// One hc call of a forwards pass. A failure is only logged: the next pass tries again.
async function forwardHc(args) {
  try {
    const r = await hc(args);
    if (r.code !== 0) console.log(`${SELF}: hc ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
  } catch (e) {
    console.log(`${SELF}: hc ${args[0]} failed: ${e}`);
  }
}

// A saved list from localStorage, or [] when it is missing or unreadable (a bad saved value must not break the sidebar).
function savedList(key) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
