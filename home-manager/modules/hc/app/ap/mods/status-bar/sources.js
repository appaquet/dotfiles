// Payload parsing, window merging, and local Codex poll/schedule helpers for the status bar. No `herdr` import lives
// here, so the bun check can load this file; `data.js` imports the app API and cannot be imported by a test.

// The windows a payload may carry. `data.js` lists the same three and cannot be imported for the reason above.
export const WINDOW_KEYS = ["five_hour", "seven_day", "spend_limit"];
export const SEPARATOR = "@@@";

// What runs on another machine: prints every payload behind SEPARATOR, so one round trip carries them all and
// nothing beyond `sh` and `cat` is needed there. The app home follows the same variable the app does, so a machine
// that moves it keeps working. Payloads come oldest first (`ls -tr`), which `windowsOf` relies on to break ties.
// `-mtime -8` matches the local prune() horizon, so a machine whose app never runs
// cannot grow the transfer.
export const sourceCommand = `d=\${HERDR_APP_HOME:-$HOME/.config/herdr-app}/data/claude-usage/sessions
for f in $(find "$d" -name '*.json' -mtime -8 -exec ls -tr {} + 2>/dev/null); do printf '\\n@@@\\n'; cat "$f"; done`;

// The scope a payload is attributed to when it carries no marker: the dump is shared by personal and scoped
// instances, and an older payload predates the marker, so it is read as the personal account.
export const DEFAULT_SCOPE = "personal";

export function scopeOf(payload) {
  const scope = payload?.scope;
  return typeof scope === "string" && scope.trim() ? scope.trim() : DEFAULT_SCOPE;
}

// The payloads a dump holds, in order. A chunk that is blank or does not parse is dropped rather than failing the
// whole read, so one truncated write on the other machine costs nothing.
export function parseDump(text) {
  if (!text) return [];

  const payloads = [];
  for (const chunk of text.split(SEPARATOR)) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;

    try {
      payloads.push(JSON.parse(trimmed));
    } catch {}
  }
  return payloads;
}

// Per scope, per window, the freshest report those payloads hold; payloads are expected oldest first, so on an equal
// reset time the later one wins (a limit reset early keeps its reset time while usage drops). Personal and scoped instances share the dump
// but must never overwrite each other's windows.
export function windowsOf(payloads) {
  const windows = {};
  for (const payload of payloads) {
    const scope = scopeOf(payload);
    let bucket = null;
    for (const key of WINDOW_KEYS) {
      const window = payload?.rate_limits?.[key];
      if (!window || typeof window.used_percentage !== "number") continue;

      bucket ??= (windows[scope] ??= {});
      const entry = { used: window.used_percentage, resets: typeof window.resets_at === "number" ? window.resets_at : 0 };
      if (fresher(entry, bucket[key], true)) bucket[key] = entry;
    }
  }
  return windows;
}

// Every source's windows as one, per scope, i.e. the same rule applied across machines. A source may be empty
// or miss a window; nothing it lacks removes what another source reported. Scopes never merge into each other.
export function mergeWindows(...maps) {
  const merged = {};
  for (const map of maps) {
    for (const [scope, windows] of Object.entries(map ?? {})) {
      const bucket = (merged[scope] ??= {});
      for (const [key, entry] of Object.entries(windows)) {
        if (entry && fresher(entry, bucket[key])) bucket[key] = entry;
      }
    }
  }
  return merged;
}

// Codex scopes are keyed `codex-<account fingerprint>` by the local helper, so they never share Claude's
// `personal`/scoped names. Codex pills sort after Claude scopes and use Codex-specific tooltip titles.
export function isCodexScope(scope) {
  return typeof scope === "string" && scope.startsWith("codex-");
}

export function compareScopes(a, b) {
  const rank = (scope) => (scope === "personal" ? 0 : isCodexScope(scope) ? 2 : 1);
  return rank(a) - rank(b) || String(a).localeCompare(String(b));
}

export function windowTitle(scope, entry) {
  if (!isCodexScope(scope)) return entry.title;
  if (entry.key === "five_hour") return "Codex 5-hour limit";
  if (entry.key === "seven_day") return "Codex weekly limit";
  return entry.title;
}

// Local Codex polling cadence: at most one attempt per minute, with a capped exponential backoff after
// failures (1m, 2m, 4m, then 5m) that resets on success. State is plain data so the bun check can drive it.
export const CODEX_INTERVAL = 60000;
export const CODEX_BACKOFF_MAX = 300000;

export function codexDue(state, now) {
  const lastAttempt = Number(state?.lastAttempt) || 0;
  const nextAt = Number(state?.nextAt) || 0;
  return now >= Math.max(lastAttempt > 0 ? lastAttempt + CODEX_INTERVAL : 0, nextAt);
}

export function codexAttempt(state, now) {
  return {
    windows: state?.windows ?? {},
    failures: state?.failures ?? 0,
    nextAt: state?.nextAt ?? 0,
    lastAttempt: now,
  };
}

export function codexBackoff(failures) {
  if (!(failures > 0)) return 0;
  return Math.min(CODEX_INTERVAL * 2 ** (failures - 1), CODEX_BACKOFF_MAX);
}

export function codexSuccess(state, windows) {
  return {
    windows,
    failures: 0,
    nextAt: 0,
    lastAttempt: state?.lastAttempt ?? 0,
  };
}

export function codexFailure(state, now) {
  const failures = (state?.failures ?? 0) + 1;
  return {
    windows: state?.windows ?? {},
    failures,
    nextAt: now + codexBackoff(failures),
    lastAttempt: state?.lastAttempt ?? 0,
  };
}

// Whether `a` is the fresher report, `b` being the one it is compared against (absent means any entry wins). The
// latest window wins. On an equal reset time, `aIsLater` says `a` is known to be the newer report; otherwise the
// greater usage is assumed to be the later one.
function fresher(a, b, aIsLater = false) {
  return !b || a.resets > b.resets || (a.resets === b.resets && (aIsLater || a.used > b.used));
}
