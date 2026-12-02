// Pi integration for herdr-core agent status.
//
// herdr-core reads a terminal's agent status only from the Program Status
// Protocol (OSC 7501) the program writes to its own stdout. Pi already writes
// that (pi-tui's reporter), including the native blocked report a questionnaire
// requests (rpiv-ask-user-question >= 2.16.0), but the reporter tracks only the
// root turn: an in-process sub-agent (pi-subagents) keeps working after the root
// settles. This extension rewrites Pi's own status reports while a sub-agent
// runs, and passes everything else — including the native questionnaire blocked
// report — through unchanged. The transport is terminal bytes, and the
// process-global stdout wrapper should exist only where it is needed.
const ESC = "\x1b";

// A complete OSC 7501 status report: ESC ]7501; then key=value pairs joined by
// ":", terminated by ESC \, with no other escape inside. This is exactly what
// pi-tui writes for a single report (see its formatProgramStatus).
const STATUS_REPORT_RE = new RegExp(`^${ESC}\\]7501;([^${ESC}]*)${ESC}\\\\$`);

// `app` value characters, mirroring pi-tui's APP_PATTERN.
const APP_RE = /^[A-Za-z0-9_.+-]{1,32}$/;

type StatusRecord = {
  state: string;
  app?: string;
  kind?: string;
  message?: string;
};

type SubagentLifecycle = "live" | "terminal";

export default function registerHcAgentState(pi: any): void {
  // All mutable state lives in this closure so each install is independent.
  let rootSession = false;
  let gateOpen = false;
  let piReported = false;
  let lastPiChunk: string | null = null;
  let lastEmitted: string | null = null;
  let originalWrite: ((...args: unknown[]) => boolean) | undefined;
  const activeSubagentIds = new Set<string>();
  let blockedCount = 0;

  // The override the terminal should show on top of Pi's own report. A live
  // sub-agent forces working. Nothing — including an open questionnaire, whose
  // blocked report Pi writes natively — means "show exactly what Pi reported".
  function activeOverride(): StatusRecord | null {
    if (blockedCount > 0) {
      return null;
    }
    if (activeSubagentIds.size > 0) {
      return { state: "working" };
    }
    return null;
  }

  // Write the effective record, skipping a repeat of the last bytes written so a
  // held "working" does not re-report on every Pi frame. herdr-core stores the
  // latest record, so writing only on change keeps its turn counter stable.
  function emit(override: StatusRecord | null): void {
    const output = override
      ? encodeStatus(override.state, { app: "pi" })
      : lastPiChunk;
    if (output === null || output === lastEmitted) {
      return;
    }
    lastEmitted = output;
    originalWrite?.(output);
  }

  // Emit the effective record after an activity transition. While a questionnaire
  // is open, hold quietly: the native blocked report Pi is about to write must
  // reach the terminal unmodified, so neither a stale cached record nor a
  // working override is written from here.
  function flush(): void {
    if (!gateOpen || !piReported) {
      return;
    }
    if (blockedCount > 0) {
      return;
    }
    emit(activeOverride());
  }

  // The installed stdout writer. A chunk that is exactly one status report is
  // decoded and cached, then emitted through the same effective-record path.
  // Every other byte and every non-report chunk (TUI frames, coalesced output)
  // passes through.
  function wrapperWrite(chunk: unknown, ...rest: unknown[]): boolean {
    const text = toUtf8String(chunk);
    if (text !== undefined && isStatusReport(text)) {
      lastPiChunk = text;
      piReported = true;
      emit(activeOverride());
      const callback = rest.find((arg) => typeof arg === "function");
      if (typeof callback === "function") {
        (callback as () => void)();
      }
      return true;
    }
    return originalWrite ? originalWrite(chunk, ...rest) : true;
  }

  function installWrapper(): void {
    if (originalWrite) {
      return;
    }
    originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk: unknown, ...rest: unknown[]) =>
      wrapperWrite(chunk, ...rest);
  }

  function restoreWrapper(): void {
    if (originalWrite) {
      process.stdout.write = originalWrite;
      originalWrite = undefined;
    }
  }

  function updateSubagentActivity(event: unknown, lifecycle: SubagentLifecycle): void {
    if (!gateOpen || typeof event !== "object" || event === null) {
      return;
    }
    const id = (event as { id?: unknown }).id;
    if (typeof id !== "string" || id.length === 0) {
      return;
    }
    if (lifecycle === "terminal") {
      activeSubagentIds.delete(id);
    } else {
      activeSubagentIds.add(id);
    }
    flush();
  }

  pi.on("session_start", (_event: unknown, ctx: any) => {
    // TUI only: print/JSON/RPC modes are headless and must emit no status bytes.
    if (ctx?.mode !== "tui") {
      return;
    }
    // A real TTY in a herdr-core terminal. HC_TERMINAL_ID is the cheap early-out
    // that keeps this herdr-core-specific work out of every other terminal.
    if (!process.stdout.isTTY || !process.env.HC_TERMINAL_ID) {
      return;
    }
    rootSession = true;
    gateOpen = true;
    piReported = false;
    lastPiChunk = null;
    lastEmitted = null;
    installWrapper();
  });

  pi.on("session_shutdown", () => {
    if (gateOpen) {
      restoreWrapper();
    }
    gateOpen = false;
    rootSession = false;
    piReported = false;
    lastPiChunk = null;
    lastEmitted = null;
    activeSubagentIds.clear();
    blockedCount = 0;
  });

  for (const lifecycle of ["subagents:created", "subagents:started"] as const) {
    pi.events.on(lifecycle, (event: unknown) => updateSubagentActivity(event, "live"));
  }
  for (const lifecycle of ["subagents:completed", "subagents:failed"] as const) {
    pi.events.on(lifecycle, (event: unknown) => updateSubagentActivity(event, "terminal"));
  }

  pi.events.on("rpiv:ask-user:blocked", (data: unknown) => {
    if (!rootSession || !isBlockedEvent(data)) {
      return;
    }
    // Track open questionnaires only to hold the sub-agent override while one
    // is open. Pi's own reporter writes the blocked record natively; the
    // extension neither writes nor rewrites it.
    if (!data.active) {
      blockedCount = Math.max(0, blockedCount - 1);
    } else {
      blockedCount += 1;
    }
    flush();
  });
}

// Build an OSC 7501 report. Pair order mirrors pi-tui: state, app, kind
// (blocked only), msg (only when present). Reports replace the record
// wholesale, so every report repeats app=pi.
export function encodeStatus(
  state: string,
  opts: { app?: string; kind?: string; message?: string } = {},
): string {
  const pairs = [`state=${state}`];
  if (opts.app !== undefined && APP_RE.test(opts.app)) {
    pairs.push(`app=${opts.app}`);
  }
  if (state === "blocked" && opts.kind) {
    pairs.push(`kind=${opts.kind}`);
  }
  if (opts.message) {
    pairs.push(`msg=${Buffer.from(opts.message, "utf8").toString("base64")}`);
  }
  return `${ESC}]7501;${pairs.join(":")}${ESC}\\`;
}

// Parse a single OSC 7501 report into a record, or null when the input is not
// exactly one complete report (e.g. a TUI frame that merely contains one).
export function decodeStatus(chunk: string): StatusRecord | null {
  const match = String(chunk).match(STATUS_REPORT_RE);
  if (!match) {
    return null;
  }
  const record: StatusRecord = { state: "" };
  for (const pair of match[1].split(":")) {
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    const key = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (key === "state") record.state = value;
    else if (key === "app") record.app = value;
    else if (key === "kind") record.kind = value;
    else if (key === "msg") record.message = Buffer.from(value, "base64").toString("utf8");
  }
  return record.state ? record : null;
}

// True when the input is exactly one complete OSC 7501 status report.
export function isStatusReport(chunk: unknown): boolean {
  return decodeStatus(toUtf8String(chunk)) !== null;
}

function isBlockedEvent(event: unknown): event is { active: boolean } {
  if (typeof event !== "object" || event === null || Array.isArray(event)) return false;

  return (
    Object.prototype.hasOwnProperty.call(event, "active") &&
    typeof (event as { active?: unknown }).active === "boolean"
  );
}

function toUtf8String(chunk: unknown): string | undefined {
  if (typeof chunk === "string") return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk).toString("utf8");
  return undefined;
}
