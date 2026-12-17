// Unit suite for the multi-machine usage sources: parsing a machine's separator dump and merging sources. The
// percentages and reset instants are the ones two live payloads carried on 2026/11/18, so a rule change that
// prefers the wrong report shows up as a wrong number here.

import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CODEX_BACKOFF_MAX,
  CODEX_INTERVAL,
  SEPARATOR,
  codexAttempt,
  codexDue,
  codexFailure,
  codexSuccess,
  compareScopes,
  isCodexScope,
  mergeWindows,
  parseDump,
  sourceCommand,
  windowTitle,
  windowsOf,
} from "./sources.js";

const RESET_5H = 1795027200;
const RESET_WEEK = 1795176000;
const NEXT_5H = RESET_5H + 18000;

const window = (used, resets) => ({ used_percentage: used, resets_at: resets });
const payload = (five, week, resets5h = RESET_5H, resetsWeek = RESET_WEEK, scope = "personal") => ({
  session_id: `session-${five}-${week}`,
  scope,
  rate_limits: { five_hour: window(five, resets5h), seven_day: window(week, resetsWeek) },
});

// Runs the command the app would send to another machine, so the shell script itself is covered, not just its text.
const shell = (command, env) => {
  const result = Bun.spawnSync(["sh", "-c", command], { env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
  return { exitCode: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
};

describe("parseDump", () => {
  test("keeps every payload and drops a junk chunk", () => {
    const text = [JSON.stringify(payload(9, 46)), "{ truncated", JSON.stringify(payload(15, 47)), ""].join(
      `\n${SEPARATOR}\n`,
    );

    const parsed = parseDump(text);

    expect(parsed.map((p) => p.session_id)).toEqual([payload(9, 46).session_id, payload(15, 47).session_id]);
  });

  test("reads an empty or absent dump as no payloads", () => {
    expect(parseDump("")).toEqual([]);
    expect(parseDump(null)).toEqual([]);
    expect(parseDump(`\n${SEPARATOR}\n`)).toEqual([]);
  });
});

describe("windowsOf", () => {
  test("takes the latest window, then the later payload inside it", () => {
    const windows = windowsOf([payload(9, 46), payload(15, 47), payload(12, 47, NEXT_5H)]);

    expect(windows.personal.five_hour).toEqual({ used: 12, resets: NEXT_5H });
    expect(windows.personal.seven_day).toEqual({ used: 47, resets: RESET_WEEK });
  });

  test("prefers the later payload over a greater value after an early reset", () => {
    const windows = windowsOf([payload(15, 87), payload(12, 3)]);

    expect(windows.personal.seven_day).toEqual({ used: 3, resets: RESET_WEEK });
  });

  test("attributes each payload to its scope instead of merging scopes", () => {
    const windows = windowsOf([payload(9, 46, RESET_5H, RESET_WEEK, "vlx"), payload(15, 47)]);

    expect(windows.vlx.five_hour).toEqual({ used: 9, resets: RESET_5H });
    expect(windows.vlx.seven_day).toEqual({ used: 46, resets: RESET_WEEK });
    expect(windows.personal.five_hour).toEqual({ used: 15, resets: RESET_5H });
    expect(windows.personal.seven_day).toEqual({ used: 47, resets: RESET_WEEK });
  });

  test("reads a markerless payload as personal", () => {
    const legacy = { session_id: "legacy-1", rate_limits: { five_hour: { used_percentage: 9, resets_at: RESET_5H } } };

    expect(windowsOf([legacy])).toEqual({ personal: { five_hour: { used: 9, resets: RESET_5H } } });
  });

  test("ignores payloads without usable rates", () => {
    expect(windowsOf([{ session_id: "x" }, { rate_limits: { five_hour: { used_percentage: "15" } } }])).toEqual({});
  });

  test("falls back to zero when a payload carries no reset instant", () => {
    const windows = windowsOf([{ rate_limits: { spend_limit: { used_percentage: 40 } } }]);

    expect(windows).toEqual({ personal: { spend_limit: { used: 40, resets: 0 } } });
  });
});

describe("mergeWindows", () => {
  test("prefers the machine that reported the greater value in the same window", () => {
    const here = windowsOf([payload(9, 46)]);
    const deskapp = windowsOf([payload(15, 47)]);

    expect(mergeWindows(here, deskapp)).toEqual({
      personal: {
        five_hour: { used: 15, resets: RESET_5H },
        seven_day: { used: 47, resets: RESET_WEEK },
      },
    });
  });

  test("keeps a newer window over an older, busier one", () => {
    const stale = windowsOf([payload(90, 90, RESET_5H - 18000, RESET_WEEK - 600000)]);
    const fresh = windowsOf([payload(20, 10)]);

    expect(mergeWindows(stale, fresh).personal.five_hour).toEqual({ used: 20, resets: RESET_5H });
  });

  test("merges each scope separately across machines without bleeding into the other", () => {
    const here = windowsOf([payload(9, 46, RESET_5H, RESET_WEEK, "vlx"), payload(15, 47)]);
    const deskapp = windowsOf([payload(95, 96, RESET_5H, RESET_WEEK, "vlx"), payload(50, 11)]);

    expect(mergeWindows(here, deskapp)).toEqual({
      vlx: {
        five_hour: { used: 95, resets: RESET_5H },
        seven_day: { used: 96, resets: RESET_WEEK },
      },
      personal: {
        five_hour: { used: 50, resets: RESET_5H },
        seven_day: { used: 47, resets: RESET_WEEK },
      },
    });
  });

  test("merges empty and partial sources without erasing what another one reported", () => {
    const here = windowsOf([payload(9, 46)]);
    const spendOnly = { personal: { spend_limit: { used: 55, resets: RESET_WEEK } } };

    expect(mergeWindows({}, here, undefined, spendOnly)).toEqual({
      personal: {
        five_hour: { used: 9, resets: RESET_5H },
        seven_day: { used: 46, resets: RESET_WEEK },
        spend_limit: { used: 55, resets: RESET_WEEK },
      },
    });
    expect(mergeWindows({}, {})).toEqual({});
  });
});

describe("sourceCommand", () => {
  test("reads the tapped sessions of another machine with no tool beyond sh and cat", () => {
    expect(sourceCommand).toContain("/data/claude-usage/sessions");
    expect(sourceCommand).toContain("-mtime -8");
    expect(sourceCommand).toContain(`printf`);
    expect(sourceCommand).toContain(SEPARATOR);
    expect(sourceCommand).toContain(`cat "$f"`);
    expect(sourceCommand).not.toContain("jq");
  });

  test("prints the recent payloads of the app home it is given", () => {
    const home = mkdtempSync(join(tmpdir(), "sources-home-"));
    const sessions = join(home, ".config/herdr-app/data/claude-usage/sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "fresh.json"), JSON.stringify(payload(9, 46)));
    writeFileSync(join(sessions, "stale.json"), JSON.stringify(payload(99, 99)));
    const tenDaysAgo = (Date.now() - 10 * 86400000) / 1000;
    utimesSync(join(sessions, "stale.json"), tenDaysAgo, tenDaysAgo);

    const dump = shell(sourceCommand, { HOME: home, HERDR_APP_HOME: "" });

    expect(dump.exitCode).toBe(0);
    expect(parseDump(dump.out).map((p) => p.session_id)).toEqual([payload(9, 46).session_id]);
  });

  test("prints payloads oldest first", () => {
    const home = mkdtempSync(join(tmpdir(), "sources-home-"));
    const sessions = join(home, ".config/herdr-app/data/claude-usage/sessions");
    mkdirSync(sessions, { recursive: true });
    const now = Date.now() / 1000;
    for (const [name, p, age] of [["a.json", payload(3, 3), 10], ["b.json", payload(87, 87), 100], ["c.json", payload(50, 50), 50]]) {
      writeFileSync(join(sessions, name), JSON.stringify(p));
      utimesSync(join(sessions, name), now - age, now - age);
    }

    const dump = shell(sourceCommand, { HOME: home, HERDR_APP_HOME: "" });

    expect(parseDump(dump.out).map((p) => p.session_id)).toEqual(
      [payload(87, 87), payload(50, 50), payload(3, 3)].map((p) => p.session_id),
    );
  });

  test("follows HERDR_APP_HOME when the machine sets it", () => {
    const home = mkdtempSync(join(tmpdir(), "sources-home-"));
    const moved = mkdtempSync(join(tmpdir(), "sources-moved-"));
    const sessions = join(moved, "data/claude-usage/sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "moved.json"), JSON.stringify(payload(15, 47)));

    const dump = shell(sourceCommand, { HOME: home, HERDR_APP_HOME: moved });

    expect(parseDump(dump.out).map((p) => p.session_id)).toEqual([payload(15, 47).session_id]);
  });

  test("prints nothing when the machine has no payloads", () => {
    const home = mkdtempSync(join(tmpdir(), "sources-home-"));

    const dump = shell(sourceCommand, { HOME: home, HERDR_APP_HOME: "" });

    expect(dump.exitCode).toBe(0);
    expect(parseDump(dump.out)).toEqual([]);
  });
});

describe("codex scopes", () => {
  test("separates Codex scopes from Claude scopes and sorts them after Claude", () => {
    expect(isCodexScope("codex-1a2b3c4d")).toBe(true);
    expect(isCodexScope("personal")).toBe(false);
    expect(isCodexScope("vlx")).toBe(false);

    expect(["codex-2", "vlx", "personal", "codex-1"].sort(compareScopes)).toEqual([
      "personal",
      "vlx",
      "codex-1",
      "codex-2",
    ]);
  });

  test("uses Codex window titles only for Codex scopes", () => {
    const five = { key: "five_hour", label: "5h", title: "5-hour Claude limit" };
    const week = { key: "seven_day", label: "wk", title: "Weekly Claude limit" };

    expect(windowTitle("personal", five)).toBe("5-hour Claude limit");
    expect(windowTitle("vlx", week)).toBe("Weekly Claude limit");
    expect(windowTitle("codex-1a2b3c4d", five)).toBe("Codex 5-hour limit");
    expect(windowTitle("codex-1a2b3c4d", week)).toBe("Codex weekly limit");
  });

  test("merges Codex windows under their own scope without touching Claude's", () => {
    const claude = windowsOf([payload(9, 46)]);
    const codex = windowsOf([
      {
        scope: "codex-1a2b3c4d",
        rate_limits: {
          five_hour: window(12, RESET_5H),
          seven_day: window(3, RESET_WEEK),
        },
      },
    ]);

    expect(mergeWindows(claude, codex)).toEqual({
      personal: {
        five_hour: { used: 9, resets: RESET_5H },
        seven_day: { used: 46, resets: RESET_WEEK },
      },
      "codex-1a2b3c4d": {
        five_hour: { used: 12, resets: RESET_5H },
        seven_day: { used: 3, resets: RESET_WEEK },
      },
    });
  });
});

describe("codex polling state", () => {
  test("polls once per minute and keeps the previous windows on failure", () => {
    const windows = { "codex-1a2b3c4d": { five_hour: { used: 12, resets: RESET_5H } } };
    let state = { windows: {}, failures: 0, nextAt: 0, lastAttempt: 0 };

    expect(codexDue(state, 0)).toBe(true);
    state = codexAttempt(state, 1000);
    expect(codexDue(state, 1000 + CODEX_INTERVAL - 1)).toBe(false);
    expect(codexDue(state, 1000 + CODEX_INTERVAL)).toBe(true);

    state = codexSuccess(state, windows);
    expect(state).toEqual({ windows, failures: 0, nextAt: 0, lastAttempt: 1000 });
    expect(codexDue(state, 1000 + CODEX_INTERVAL - 1)).toBe(false);
    expect(codexDue(state, 1000 + CODEX_INTERVAL)).toBe(true);

    state = codexFailure(codexAttempt(state, 1000 + CODEX_INTERVAL), 1000 + CODEX_INTERVAL);
    expect(state.windows).toEqual(windows);
    expect(state.failures).toBe(1);
    expect(state.nextAt).toBe(1000 + 2 * CODEX_INTERVAL);
  });

  test("backs off 1, 2, 4, then 5 minutes and resets after success", () => {
    let state = { windows: {}, failures: 0, nextAt: 0, lastAttempt: 0 };
    const delays = [];
    let now = 1000000;
    for (let i = 0; i < 5; i++) {
      state = codexAttempt(state, now);
      state = codexFailure(state, now);
      delays.push(state.nextAt - now);
      now = state.nextAt;
    }

    expect(delays).toEqual([60000, 120000, 240000, 300000, 300000]);
    expect(CODEX_BACKOFF_MAX).toBe(300000);

    state = codexSuccess(codexAttempt(state, now), {
      "codex-1a2b3c4d": { five_hour: { used: 1, resets: RESET_5H } },
    });
    expect(state.failures).toBe(0);
    expect(state.nextAt).toBe(0);
    expect(codexDue(state, now + CODEX_INTERVAL - 1)).toBe(false);
    expect(codexDue(state, now + CODEX_INTERVAL)).toBe(true);
  });

  test("measures backoff from the attempt start so retries line up with the refresh grid", () => {
    const started = 1000000;
    let state = codexAttempt({ windows: {}, failures: 0, nextAt: 0, lastAttempt: 0 }, started);
    state = codexFailure(state, started);
    expect(state.nextAt).toBe(started + CODEX_INTERVAL);
    expect(codexDue(state, started + CODEX_INTERVAL - 1)).toBe(false);
    expect(codexDue(state, started + CODEX_INTERVAL)).toBe(true);

    const second = started + CODEX_INTERVAL;
    state = codexFailure(codexAttempt(state, second), second);
    expect(state.nextAt).toBe(second + 2 * CODEX_INTERVAL);
    expect(codexDue(state, second + 2 * CODEX_INTERVAL - 1)).toBe(false);
    expect(codexDue(state, second + 2 * CODEX_INTERVAL)).toBe(true);
  });

  test("never attempts more than once per minute across successes and failures on a refresh grid", () => {
    const REFRESH = 60000;
    let state = { windows: {}, failures: 0, nextAt: 0, lastAttempt: 0 };
    const outcomes = [false, false, true, false, true];
    const attempts = [];

    for (let now = 0; now <= 12 * REFRESH; now += REFRESH) {
      if (!codexDue(state, now)) continue;
      attempts.push(now);
      state = codexAttempt(state, now);
      const ok = outcomes.shift() ?? true;
      state = ok
        ? codexSuccess(state, { "codex-1a2b3c4d": { five_hour: { used: 1, resets: RESET_5H } } })
        : codexFailure(state, now);
    }

    expect(attempts).toEqual([
      0, 60000, 180000, 240000, 300000, 360000, 420000, 480000, 540000, 600000, 660000, 720000,
    ]);
    for (let i = 1; i < attempts.length; i++) {
      expect(attempts[i] - attempts[i - 1]).toBeGreaterThanOrEqual(CODEX_INTERVAL);
    }
  });
});
