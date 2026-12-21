import { expect, mock, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Mode, OrchestratorPolicy } from "./mode-switch.ts";

mock.module("../lib/fuzzy-selector.ts", () => ({
  filterFuzzyItems: (
    items: Array<{ value: string; label?: string; description?: string }>,
    query: string,
  ) => {
    if (!query) return [...items];

    const normalized = query.toLowerCase();
    return items.filter((item) => {
      const text = [item.value, item.label ?? "", item.description ?? ""]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      let position = 0;

      for (const character of normalized) {
        position = text.indexOf(character, position);
        if (position < 0) return false;
        position += 1;
      }

      return true;
    });
  },
  selectFuzzyItem: async (
    ctx: HarnessCtx,
    title: string,
    items: Array<{ value: string }>,
    options: {
      initialSearchInput?: string;
      initialSelectedValue?: string;
    } = {},
  ) => {
    const selectorCalls = (ctx as any).__selectorCalls as Harness["selectorCalls"];
    selectorCalls.push({
      title,
      values: items.map((item) => item.value),
      initialSearchInput: options.initialSearchInput ?? "",
      initialSelectedValue: options.initialSelectedValue,
    });
    return ctx.ui.custom<string>(() => undefined);
  },
}));

const {
  MODES,
  MODE_HANDOFF_KEY: HANDOFF_SYMBOL,
  modeLabel,
  parseModeArg,
  readReminderInterval,
  readEditReminderInterval,
  readModeCommands,
  restoreMode,
  resolveMode,
  resolveModeFromInput,
  shouldBlock,
  resolveOrchestratorPolicy,
  shouldNudge,
  default: modeSwitch,
} = await import("./mode-switch.ts");

// ---------------------------------------------------------------------------
// Pure decision logic
// ---------------------------------------------------------------------------

test("restoreMode: returns undefined without mode-switch entries", () => {
  expect(restoreMode([])).toBeUndefined();
  expect(
    restoreMode([
      { type: "message", message: { role: "user" } },
      { type: "custom", customType: "preset-state", data: { name: "plan" } },
      { type: "compaction", summary: "old" },
    ]),
  ).toBeUndefined();
});

test("restoreMode: latest mode-switch entry wins regardless of interleaving", () => {
  const builder = {
    type: "custom",
    customType: "mode-switch",
    data: { mode: "builder" },
  };
  const orchestrator = {
    type: "custom",
    customType: "mode-switch",
    data: { mode: "orchestrator" },
  };

  expect(restoreMode([orchestrator])).toBe("orchestrator");
  expect(
    restoreMode([
      orchestrator,
      { type: "custom", customType: "plan-mode", data: { enabled: true } },
      builder,
    ]),
  ).toBe("builder");
  expect(restoreMode([builder, orchestrator])).toBe("orchestrator");
});

test("restoreMode: ignores non-custom entries and entries without usable data", () => {
  expect(
    restoreMode([
      {
        type: "message",
        customType: "mode-switch",
        data: { mode: "orchestrator" },
      },
    ]),
  ).toBeUndefined();
  expect(
    restoreMode([
      { type: "custom", customType: "mode-switch", data: undefined },
    ]),
  ).toBeUndefined();
  expect(
    restoreMode([
      {
        type: "custom",
        customType: "mode-switch",
        data: { mode: "orchestrator", stale: true },
      },
    ]),
  ).toBe("orchestrator");
});

test("restoreMode: tolerates malformed entries and keeps the latest valid one", () => {
  const malformed = [
    null,
    42,
    "text",
    { type: "custom" },
    { type: "custom", customType: "mode-switch" },
    { type: "custom", customType: "mode-switch", data: null },
    { type: "custom", customType: "mode-switch", data: {} },
    { type: "custom", customType: "mode-switch", data: { mode: "wizard" } },
    { type: "custom", customType: "mode-switch", data: { mode: 42 } },
    { type: "custom", customType: "mode-switch", data: { mode: null } },
  ];
  const valid = {
    type: "custom",
    customType: "mode-switch",
    data: { mode: "orchestrator" },
  };

  expect(restoreMode(malformed)).toBeUndefined();
  expect(
    restoreMode([
      ...malformed.slice(0, 5),
      valid,
      ...malformed.slice(5),
    ]),
  ).toBe("orchestrator");
  // A malformed latest entry does not shadow the earlier valid one.
  expect(
    restoreMode([
      valid,
      { type: "custom", customType: "mode-switch", data: { mode: "wizard" } },
    ]),
  ).toBe("orchestrator");
});

test("resolveMode: a transferred mode beats any persisted entry", () => {
  const persisted = (mode: Mode) => ({
    type: "custom",
    customType: "mode-switch",
    data: { mode },
  });

  expect(resolveMode([persisted("builder")], "orchestrator")).toBe("orchestrator");
  expect(resolveMode([persisted("orchestrator")], "builder")).toBe("builder");
});

test("resolveMode: a persisted entry wins over the builder default", () => {
  const builder = {
    type: "custom",
    customType: "mode-switch",
    data: { mode: "builder" },
  };
  const orchestrator = {
    type: "custom",
    customType: "mode-switch",
    data: { mode: "orchestrator" },
  };

  expect(resolveMode([builder])).toBe("builder");
  expect(resolveMode([orchestrator])).toBe("orchestrator");
});

test("resolveMode: without transferred or persisted state the mode is builder", () => {
  expect(resolveMode([])).toBe("builder");
  expect(resolveMode([], undefined)).toBe("builder");
});

test("resolveModeFromInput: maps only a leading mapped command token", () => {
  const commands = {
    implement: "builder",
    "implement-orchestrator": "orchestrator",
  };

  expect(resolveModeFromInput("/implement", commands)).toBe("builder");
  expect(resolveModeFromInput("/implement-orchestrator", commands)).toBe(
    "orchestrator",
  );
  expect(
    resolveModeFromInput("/implement-orchestrator do the thing", commands),
  ).toBe("orchestrator");
  expect(resolveModeFromInput("   /implement   ", commands)).toBe("builder");
  expect(resolveModeFromInput("/implement-other", commands)).toBeUndefined();
  expect(resolveModeFromInput("implement", commands)).toBeUndefined();
  expect(resolveModeFromInput("/", commands)).toBeUndefined();
  expect(resolveModeFromInput("", commands)).toBeUndefined();
  expect(resolveModeFromInput("/implement", {})).toBeUndefined();
});

// ---------------------------------------------------------------------------
// /mode argument parsing
// ---------------------------------------------------------------------------

test("parseModeArg: empty and whitespace-only arguments select with an empty query", () => {
  expect(parseModeArg("")).toEqual({ kind: "select", query: "" });
  expect(parseModeArg("   ")).toEqual({ kind: "select", query: "" });
});

test("parseModeArg: trims explicit mode names", () => {
  expect(parseModeArg("builder")).toEqual({ kind: "set", mode: "builder" });
  expect(parseModeArg("  orchestrator  ")).toEqual({
    kind: "set",
    mode: "orchestrator",
  });
});

test("parseModeArg: non-exact values select with the trimmed query", () => {
  expect(parseModeArg("wizard")).toEqual({ kind: "select", query: "wizard" });
  expect(parseModeArg("  BUILDER  ")).toEqual({
    kind: "select",
    query: "BUILDER",
  });
  expect(parseModeArg("builder extra")).toEqual({
    kind: "select",
    query: "builder extra",
  });
});

test("modeLabel: exact footer labels", () => {
  expect(modeLabel("builder")).toBe("🔨");
  expect(modeLabel("orchestrator")).toBe("👑");
});

// ---------------------------------------------------------------------------
// Factory behavior against a fake ExtensionAPI
// ---------------------------------------------------------------------------

const REMINDER_MESSAGE = {
  message: {
    customType: "orchestrator-guard-reminder",
    content:
      "You are running in 👑 orchestrator mode. Follow the orchestrator-mode rules in <sub-agents-workflows>.",
    display: true,
  },
};

const BUILDER_REMINDER_MESSAGE = {
  message: {
    customType: "mode-switch-reminder",
    content:
      "You are running in 🔨 builder mode. Follow the builder-mode rules in <sub-agents-workflows>.",
    display: true,
  },
};

type StatusSet = { key: string; value: string };
type Notify = { message: string; type: string };
type UserMessage = { content: string; options?: Record<string, unknown> };
type EntryAppend = { customType: string; data?: unknown };
type ModeChange = { event: string; data: unknown };

type SessionStartReason = "startup" | "reload" | "new" | "resume" | "fork";

type HarnessCtx = {
  hasUI: boolean;
  ui: {
    theme: { fg: (color: string, text: string) => string };
    setStatus: (key: string, value: string | undefined) => void;
    notify: (message: string, type?: "info" | "warning" | "error") => void;
    custom: <T>(factory: (...args: any[]) => unknown) => Promise<T>;
  };
  isIdle: () => boolean;
  sessionManager: {
    getEntries: () => unknown[];
    getSessionFile: () => string | undefined;
  };
};

type Harness = {
  idle: boolean;
  sessionFile: string | undefined;
  entries: unknown[];
  ctx: HarnessCtx;
  statuses: StatusSet[];
  notifies: Notify[];
  sends: UserMessage[];
  appends: EntryAppend[];
  modeChanges: ModeChange[];
  shortcuts: Array<{
    key: string;
    description: string;
    handler: (ctx: HarnessCtx) => Promise<void>;
  }>;
  command: (args: string) => Promise<void>;
  completions: (prefix: string) => Array<{
    value: string;
    label: string;
    description?: string;
  }> | null;
  commandDescription: string;
  selectorCalls: Array<{
    title: string;
    values: string[];
    initialSearchInput: string;
    initialSelectedValue?: string;
  }>;
  selection?: Mode;
  startSession: (reason?: SessionStartReason, previousSessionFile?: string) => void;
  beforeSwitch: (reason: "new" | "resume") => void;
  compact: (reason?: "manual" | "threshold" | "overflow") => void;
  shortcut: (selection?: Mode) => Promise<void>;
  toolCall: (event: unknown) => unknown;
  toolResult: (event: unknown) => unknown;
  agentStart: () => unknown;
  agentEnd: () => void;
  input: (text: string) => unknown;
};

function createHarness(options: {
  entries?: unknown[];
  idle?: boolean;
  sessionFile?: string;
  resetHandoff?: boolean;
  agentDir?: string;
  policy?: OrchestratorPolicy;
} = {}): Harness {
  // The extension's /new handoff outlives a single factory instance; reset it
  // by default so each test starts from a clean handoff slot.
  if ((options.resetHandoff ?? true) && HANDOFF_SYMBOL !== undefined)
    (globalThis as Record<symbol, unknown>)[HANDOFF_SYMBOL] = undefined;
  const harness: Harness = {
    idle: options.idle ?? true,
    sessionFile: options.sessionFile,
    entries: options.entries ?? [],
    ctx: {
      hasUI: true,
      ui: {
        theme: { fg: (color, text) => `[${color}]${text}` },
        setStatus: (key, value) => {
          if (value !== undefined) harness.statuses.push({ key, value });
        },
        notify: (message, type = "info") =>
          harness.notifies.push({ message, type }),
        custom: async <T>() => harness.selection as T,
      },
      isIdle: () => harness.idle,
      sessionManager: {
        getEntries: () => harness.entries,
        getSessionFile: () => harness.sessionFile,
      },
    },
    statuses: [],
    notifies: [],
    sends: [],
    appends: [],
    modeChanges: [],
    shortcuts: [],
    command: async () => {
      throw new Error("mode command was not registered");
    },
    completions: () => {
      throw new Error("mode completions were not registered");
    },
    commandDescription: "",
    selectorCalls: [],
    startSession: () => {
      throw new Error("session_start handler was not registered");
    },
    compact: () => {
      throw new Error("session_compact handler was not registered");
    },
    shortcut: async () => {
      throw new Error("shortcut handler was not registered");
    },
    toolCall: () => {
      throw new Error("tool_call handler was not registered");
    },
    toolResult: () => {
      throw new Error("tool_result handler was not registered");
    },
    agentStart: () => {
      throw new Error("before_agent_start handler was not registered");
    },
    agentEnd: () => {},
    input: () => {
      throw new Error("input handler was not registered");
    },
  };
  const ctx = harness.ctx;
  (ctx as any).__selectorCalls = harness.selectorCalls;

  let sessionStart: ((event: unknown, ctx: unknown) => void) | undefined;
  let sessionBeforeSwitch: ((event: unknown, ctx: unknown) => unknown) | undefined;
  let sessionCompact: ((event: unknown, ctx: unknown) => void) | undefined;
  let toolCall: ((event: unknown, ctx: unknown) => unknown) | undefined;
  let toolResult: ((event: unknown, ctx: unknown) => unknown) | undefined;
  let beforeAgentStart: ((event: unknown, ctx: unknown) => unknown) | undefined;
  let agentEnd: ((event: unknown, ctx: unknown) => unknown) | undefined;
  let inputHandler: ((event: unknown, ctx: unknown) => unknown) | undefined;
  const pi = {
    on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      switch (event) {
        case "session_start":
          sessionStart = handler;
          break;
        case "session_before_switch":
          sessionBeforeSwitch = handler;
          break;
        case "session_compact":
          sessionCompact = handler;
          break;
        case "tool_call":
          toolCall = handler;
          break;
        case "tool_result":
          toolResult = handler;
          break;
        case "before_agent_start":
          beforeAgentStart = handler;
          break;
        case "agent_end":
          agentEnd = handler;
          break;
        case "input":
          inputHandler = handler;
          break;
        default:
          throw new Error(`unexpected event registration: ${event}`);
      }
    },
    events: {
      emit: (event: string, data: unknown) =>
        harness.modeChanges.push({ event, data }),
    },
    registerShortcut: (
      key: string,
      options: {
        description?: string;
        handler: (ctx: unknown) => Promise<void>;
      },
    ) => {
      harness.shortcuts.push({
        key,
        description: options.description ?? "",
        handler: options.handler as Harness["shortcuts"][number]["handler"],
      });
    },
    registerCommand: (
      name: string,
      options: {
        description?: string;
        handler: (args: string, ctx: unknown) => Promise<void>;
        getArgumentCompletions: Harness["completions"];
      },
    ) => {
      if (name !== "mode")
        throw new Error(`unexpected command registration: ${name}`);
      harness.commandDescription = options.description ?? "";
      harness.command = (args: string) => options.handler(args, ctx);
      harness.completions = options.getArgumentCompletions;
    },
    appendEntry: (customType: string, data?: unknown) =>
      harness.appends.push({ customType, data }),
    sendUserMessage: (content: string, options?: Record<string, unknown>) =>
      harness.sends.push({ content, options }),
  };

  // Point the extension's config and policy reads at the test inputs.
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousPolicy = process.env.PI_ORCHESTRATOR_POLICY;
  if (options.agentDir !== undefined)
    process.env.PI_CODING_AGENT_DIR = options.agentDir;
  if (options.policy !== undefined)
    process.env.PI_ORCHESTRATOR_POLICY = options.policy;
  modeSwitch(pi as never);
  if (previousAgentDir === undefined)
    delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (previousPolicy === undefined) delete process.env.PI_ORCHESTRATOR_POLICY;
  else process.env.PI_ORCHESTRATOR_POLICY = previousPolicy;
  harness.shortcut = async (selection) => {
    harness.selection = selection;
    await harness.shortcuts[0].handler(ctx);
  };
  harness.startSession = (reason = "startup", previousSessionFile) => {
    if (!sessionStart)
      throw new Error("session_start handler was not registered");
    const event: Record<string, unknown> = { type: "session_start", reason };
    if (previousSessionFile !== undefined)
      event.previousSessionFile = previousSessionFile;
    sessionStart(event, ctx);
  };
  harness.beforeSwitch = (reason) => {
    if (!sessionBeforeSwitch)
      throw new Error("session_before_switch handler was not registered");
    return sessionBeforeSwitch(
      { type: "session_before_switch", reason },
      ctx,
    );
  };
  harness.compact = (reason = "manual") => {
    if (!sessionCompact)
      throw new Error("session_compact handler was not registered");
    sessionCompact({ type: "session_compact", reason }, ctx);
  };
  harness.toolCall = (event: unknown) => {
    if (!toolCall) throw new Error("tool_call handler was not registered");
    return toolCall(event, ctx);
  };
  harness.toolResult = (event: unknown) => {
    if (!toolResult) throw new Error("tool_result handler was not registered");
    return toolResult(event, ctx);
  };
  harness.agentStart = () => {
    if (!beforeAgentStart)
      throw new Error("before_agent_start handler was not registered");
    return beforeAgentStart({}, ctx);
  };
  harness.agentEnd = () => {
    if (!agentEnd) throw new Error("agent_end handler was not registered");
    agentEnd({}, ctx);
  };
  harness.input = (text) => {
    if (!inputHandler) throw new Error("input handler was not registered");
    return inputHandler({ type: "input", text, source: "interactive" }, ctx);
  };
  return harness;
}

test("factory: registers only session events, the shortcut and the /mode command", () => {
  const h = createHarness();

  expect(h.shortcuts).toHaveLength(1);
  expect(h.shortcuts[0].key).toBe("ctrl+shift+m");
  expect(h.shortcuts[0].description).toBe("Select mode");
  expect(typeof h.shortcuts[0].handler).toBe("function");
  expect(h.commandDescription).toBe(
    "Select the session mode, or set it with /mode <builder|orchestrator>",
  );
});

test("/mode completions preserve mode order and fuzzy-match values", () => {
  const h = createHarness();

  expect(h.completions("")).toEqual([
    { value: "builder", label: "builder" },
    { value: "orchestrator", label: "orchestrator" },
  ]);
  expect(h.completions("RCH")).toEqual([
    { value: "orchestrator", label: "orchestrator" },
  ]);
  expect(h.completions("zzz")).toBeNull();
});

test("session_start: fresh startup shows the builder label and arms the builder reminder", () => {
  const h = createHarness();
  h.startSession();

  expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(h.notifies).toEqual([]);
  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([]);
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
  expect(h.agentStart()).toBeUndefined();
});

test("session_start: restores the persisted mode, its label and its reminder", () => {
  const h = createHarness({
    entries: [
      { type: "custom", customType: "mode-switch", data: { mode: "builder" } },
      {
        type: "custom",
        customType: "mode-switch",
        data: { mode: "orchestrator" },
      },
    ],
  });
  h.startSession();

  expect(h.statuses).toEqual([{ key: "mode", value: "[accent]👑" }]);
  expect(h.notifies).toEqual([]);
  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([]);
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
  expect(h.agentStart()).toBeUndefined();
});

test("session_start: restore of a session with only malformed entries defaults to builder and arms its reminder", () => {
  const h = createHarness({
    entries: [
      { type: "custom", customType: "mode-switch", data: { mode: "wizard" } },
    ],
  });
  h.startSession();

  expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(h.appends).toEqual([]);
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
});

// ---------------------------------------------------------------------------
// PI_MODE (legacy, ignored)
// ---------------------------------------------------------------------------

function withPiMode(value: string | undefined, fn: () => void): void {
  const previous = process.env.PI_MODE;
  if (value === undefined) delete process.env.PI_MODE;
  else process.env.PI_MODE = value;
  try {
    fn();
  } finally {
    if (previous === undefined) delete process.env.PI_MODE;
    else process.env.PI_MODE = previous;
  }
}

test("session_start: PI_MODE is ignored and reported once", () => {
  const h = createHarness({ policy: "hard" });
  withPiMode("orchestrator", () => h.startSession());

  expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(h.notifies).toEqual([
    {
      message:
        'mode-switch: PI_MODE is no longer supported, ignoring "orchestrator". Select a mode with /mode, or start work with /implement or /implement-orchestrator',
      type: "warning",
    },
  ]);
  expect(h.appends).toEqual([]);
  expect(h.sends).toEqual([]);
  expect(h.modeChanges).toEqual([]);
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
  expect(h.toolCall({ toolName: "read", input: { path: "src/app.ts" } })).toBeUndefined();
});

test("session_start: PI_MODE=builder no longer persists the choice", () => {
  const h = createHarness();
  withPiMode("builder", () => h.startSession());

  expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(h.notifies.map((entry) => entry.type)).toEqual(["warning"]);
  expect(h.appends).toEqual([]);
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
});

test("session_start: a persisted entry wins and PI_MODE still warns", () => {
  const h = createHarness({
    policy: "hard",
    entries: [
      { type: "custom", customType: "mode-switch", data: { mode: "orchestrator" } },
    ],
  });
  withPiMode("builder", () => h.startSession());

  expect(h.statuses).toEqual([{ key: "mode", value: "[accent]👑" }]);
  expect(h.notifies.map((entry) => entry.type)).toEqual(["warning"]);
  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([]);
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
  expect(blocked(h.toolCall({ toolName: "read", input: { path: "src/app.ts" } }))).toBe(true);
});

test("mode shortcut opens the current-mode picker and cancellation changes no state", async () => {
  const h = createHarness();
  h.startSession();

  await h.shortcut();

  expect(h.selectorCalls).toEqual([
    {
      title: "Select mode:",
      values: ["builder", "orchestrator"],
      initialSearchInput: "",
      initialSelectedValue: "builder",
    },
  ]);
  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([]);
  expect(h.modeChanges).toEqual([]);
  expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(h.notifies).toEqual([]);
});

test("mode shortcut highlights a restored orchestrator mode", async () => {
  const h = createHarness({
    entries: [
      {
        type: "custom",
        customType: "mode-switch",
        data: { mode: "orchestrator" },
      },
    ],
  });
  h.startSession();

  await h.shortcut();

  expect(h.selectorCalls).toEqual([
    {
      title: "Select mode:",
      values: ["builder", "orchestrator"],
      initialSearchInput: "",
      initialSelectedValue: "orchestrator",
    },
  ]);
  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([]);
  expect(h.modeChanges).toEqual([]);
  expect(h.statuses).toEqual([{ key: "mode", value: "[accent]👑" }]);
  expect(h.notifies).toEqual([]);
});

test("mode shortcut selecting the current mode preserves no-op feedback", async () => {
  const h = createHarness();
  h.startSession();

  await h.shortcut("builder");

  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([]);
  expect(h.modeChanges).toEqual([]);
  expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(h.notifies).toEqual([
    { message: "mode-switch: already on builder", type: "info" },
  ]);
});

test("mode shortcut selects orchestrator: persists, relabels, notifies and arms the reminder", async () => {
  const h = createHarness({ idle: true });
  h.startSession();
  await h.shortcut("orchestrator");

  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
  ]);
  expect(h.statuses).toEqual([
    { key: "mode", value: "[muted]🔨" },
    { key: "mode", value: "[accent]👑" },
  ]);
  expect(h.notifies).toEqual([
    { message: "mode-switch: orchestrator", type: "info" },
  ]);
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
});

test("mode shortcut emits the selected mode", async () => {
  const h = createHarness();
  h.startSession();
  await h.shortcut("orchestrator");

  expect(h.modeChanges).toEqual([
    { event: "mode-switch:changed", data: { mode: "orchestrator" } },
  ]);
});

test("mode shortcut while streaming switches modes without submitting a prompt", async () => {
  const h = createHarness({ idle: false });
  h.startSession();
  await h.shortcut("orchestrator");

  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
  ]);
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
});

test("mode shortcut selects builder from orchestrator", async () => {
  const h = createHarness();
  h.startSession();
  await h.shortcut("orchestrator");
  await h.shortcut("builder");

  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
    { customType: "mode-switch", data: { mode: "builder" } },
  ]);
  expect(h.statuses).toEqual([
    { key: "mode", value: "[muted]🔨" },
    { key: "mode", value: "[accent]👑" },
    { key: "mode", value: "[muted]🔨" },
  ]);
  expect(h.notifies).toEqual([
    { message: "mode-switch: orchestrator", type: "info" },
    { message: "mode-switch: builder", type: "info" },
  ]);
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
});

test("/mode with no argument opens the selector without toggling", async () => {
  const h = createHarness();
  h.startSession();

  await h.command(" ");

  expect(h.selectorCalls).toEqual([
    {
      title: "Select mode:",
      values: ["builder", "orchestrator"],
      initialSearchInput: "",
      initialSelectedValue: "builder",
    },
  ]);
  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([]);
  expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
});

test("/mode partial input opens a prefilled selector and confirms through setMode", async () => {
  const h = createHarness();
  h.selection = "orchestrator";
  h.startSession();

  await h.command("  rch  ");

  expect(h.selectorCalls).toEqual([
    {
      title: "Select mode:",
      values: ["builder", "orchestrator"],
      initialSearchInput: "rch",
      initialSelectedValue: "builder",
    },
  ]);
  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
  ]);
});

test("/mode orchestrator sets explicitly from builder", async () => {
  const h = createHarness();
  h.startSession();
  await h.command("orchestrator");

  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
  ]);
  expect(h.statuses).toEqual([
    { key: "mode", value: "[muted]🔨" },
    { key: "mode", value: "[accent]👑" },
  ]);
  expect(h.notifies).toEqual([
    { message: "mode-switch: orchestrator", type: "info" },
  ]);
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
});

test("/mode orchestrator while orchestrator: notify only, no message, entry or rearm", async () => {
  const h = createHarness();
  h.startSession();
  await h.command("orchestrator");
  await h.command("orchestrator");

  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
  ]);
  expect(h.statuses).toEqual([
    { key: "mode", value: "[muted]🔨" },
    { key: "mode", value: "[accent]👑" },
  ]);
  expect(h.notifies).toEqual([
    { message: "mode-switch: orchestrator", type: "info" },
    { message: "mode-switch: already on orchestrator", type: "info" },
  ]);
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE); // the switch one-shot, not a rearm
  expect(h.agentStart()).toBeUndefined();
});

test("/mode builder while builder: notify only, no message, entry or rearm", async () => {
  const h = createHarness();
  h.startSession();
  await h.command("builder");

  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([]);
  expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(h.notifies).toEqual([
    { message: "mode-switch: already on builder", type: "info" },
  ]);
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE); // the startup one-shot
  expect(h.agentStart()).toBeUndefined();
});

test("/mode builder from orchestrator: switches without submitting a prompt", async () => {
  const h = createHarness();
  h.startSession();
  await h.command("orchestrator");
  await h.command("builder");

  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
    { customType: "mode-switch", data: { mode: "builder" } },
  ]);
  expect(h.statuses).toEqual([
    { key: "mode", value: "[muted]🔨" },
    { key: "mode", value: "[accent]👑" },
    { key: "mode", value: "[muted]🔨" },
  ]);
  expect(h.notifies).toEqual([
    { message: "mode-switch: orchestrator", type: "info" },
    { message: "mode-switch: builder", type: "info" },
  ]);
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
});

test("/mode unmatched input opens a prefilled selector and cancellation is a no-op", async () => {
  const h = createHarness();
  h.startSession();

  await h.command("wizard");

  expect(h.selectorCalls).toEqual([
    {
      title: "Select mode:",
      values: ["builder", "orchestrator"],
      initialSearchInput: "wizard",
      initialSelectedValue: "builder",
    },
  ]);
  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([]);
  expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(h.notifies).toEqual([]);
});

test("non-UI /mode rejects selector input but accepts an exact mode", async () => {
  const h = createHarness();
  h.ctx.hasUI = false;
  h.startSession();

  await expect(h.command("")).rejects.toThrow(
    "/mode requires interactive UI when no exact mode is provided",
  );
  await expect(h.command("rch")).rejects.toThrow(
    "/mode requires interactive UI when no exact mode is provided",
  );
  expect(h.selectorCalls).toEqual([]);

  await h.command("orchestrator");

  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
  ]);
});

test("persisted switches restore in a fresh session over the same entries", async () => {
  const first = createHarness();
  first.startSession();
  await first.shortcut("orchestrator");

  const resumed = createHarness({
    entries: first.appends.map((a) => ({
      type: "custom",
      customType: a.customType,
      data: a.data,
    })),
  });
  resumed.startSession("resume");

  expect(resumed.statuses).toEqual([
    { key: "mode", value: "[accent]👑" },
  ]);
  expect(resumed.sends).toEqual([]);
  expect(resumed.agentStart()).toEqual(REMINDER_MESSAGE);
});

// ---------------------------------------------------------------------------
// Orchestrator guard
// ---------------------------------------------------------------------------

function blocked(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { block?: unknown }).block === true
  );
}

test("shouldBlock: gates non-md file tools only under orchestrator with the hard policy", () => {
  for (const toolName of ["read", "write", "edit"]) {
    expect(
      shouldBlock("orchestrator", "hard", { toolName, input: { path: "src/app.ts" } }),
    ).toBe(true);
  }
  expect(
    shouldBlock("orchestrator", "hard", { toolName: "read", input: { path: "docs/x/notes.md" } }),
  ).toBe(false);
  expect(
    shouldBlock("orchestrator", "soft", { toolName: "read", input: { path: "src/app.ts" } }),
  ).toBe(false);
  expect(
    shouldBlock("builder", "hard", { toolName: "read", input: { path: "src/app.ts" } }),
  ).toBe(false);
  expect(
    shouldBlock("builder", "hard", { toolName: "write", input: { path: "src/app.ts" } }),
  ).toBe(false);
  expect(
    shouldBlock("orchestrator", "hard", { toolName: "bash", input: { command: "cat src/app.ts" } }),
  ).toBe(false);
});

test("shouldBlock: passes unknown tools and malformed paths", () => {
  expect(shouldBlock("orchestrator", "hard", { toolName: "grep", input: {} })).toBe(false);
  expect(shouldBlock("orchestrator", "hard", { toolName: "read" })).toBe(false);
  expect(shouldBlock("orchestrator", "hard", { toolName: "read", input: { path: 42 } })).toBe(false);
  expect(shouldBlock("orchestrator", "hard", { toolName: "read", input: { path: "" } })).toBe(false);
});

test("factory: session_start restores the orchestrator gate over persisted entries", () => {
  const h = createHarness({
    policy: "hard",
    entries: [
      { type: "custom", customType: "mode-switch", data: { mode: "orchestrator" } },
    ],
  });
  h.startSession();

  const result = h.toolCall({ toolName: "read", input: { path: "src/app.ts" } });
  expect(blocked(result)).toBe(true);
  expect((result as { reason: string }).reason).toContain("Orchestrator mode");
  expect((result as { reason: string }).reason).toContain("sub-agent");
  expect(h.toolCall({ toolName: "write", input: { path: "docs/notes.md" } })).toBeUndefined();
});

test("factory: unknown tools and missing paths never block in orchestrator mode", () => {
  const h = createHarness({
    policy: "hard",
    entries: [
      { type: "custom", customType: "mode-switch", data: { mode: "orchestrator" } },
    ],
  });
  h.startSession();

  expect(h.toolCall({ toolName: "bash", input: { command: "ls" } })).toBeUndefined();
  expect(h.toolCall({ toolName: "read" })).toBeUndefined();
  expect(h.toolCall({ toolName: "read", input: {} })).toBeUndefined();
});

test("factory: shortcut mode selection arms and disarms the gate", async () => {
  const h = createHarness({ policy: "hard" });
  h.startSession();
  expect(h.toolCall({ toolName: "edit", input: { path: "x.ts" } })).toBeUndefined();
  await h.shortcut("orchestrator");
  expect(blocked(h.toolCall({ toolName: "edit", input: { path: "x.ts" } }))).toBe(true);
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
  await h.shortcut("builder");
  expect(h.toolCall({ toolName: "edit", input: { path: "x.ts" } })).toBeUndefined();
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
});

test("factory: reminder fires on turn ten and never in builder mode", async () => {
  const h = createHarness();
  h.startSession();
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE); // startup one-shot
  await h.shortcut("orchestrator");
  // Entering orchestrator consumes its one-shot reminder before the interval counts.
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
  for (let i = 0; i < 9; i++) expect(h.agentStart()).toBeUndefined();
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
  expect(h.agentStart()).toBeUndefined();
  await h.shortcut("builder");
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
});

test("factory: reminder is immediate when switching into orchestrator", async () => {
  const h = createHarness();
  h.startSession();
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE); // startup one-shot
  await h.shortcut("orchestrator");

  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
  expect(h.agentStart()).toBeUndefined();
});

// ---------------------------------------------------------------------------
// Session reminders and /new lifecycle handoff
// ---------------------------------------------------------------------------

test("session_start: every start reason restores the mode and arms exactly one reminder", () => {
  for (const reason of ["startup", "reload", "resume", "fork"] as const) {
    const h = createHarness({
      entries: [
        { type: "custom", customType: "mode-switch", data: { mode: "orchestrator" } },
      ],
    });
    h.startSession(reason);

    expect(h.statuses).toEqual([{ key: "mode", value: "[accent]👑" }]);
    expect(h.appends).toEqual([]);
    expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
    expect(h.agentStart()).toBeUndefined();
  }
});

test("session_start: fresh builder starts arm the builder one-shot reminder", () => {
  for (const reason of ["startup", "reload"] as const) {
    const h = createHarness();
    h.startSession(reason);

    expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
    expect(h.appends).toEqual([]);
    expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
    expect(h.agentStart()).toBeUndefined();
  }
});

test("builder: the one-shot reminder fires once and never periodically", () => {
  const h = createHarness();
  h.startSession();
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
  for (let i = 0; i < 30; i++) expect(h.agentStart()).toBeUndefined();
});

test("orchestrator: the periodic interval resumes after the one-shot reminder", () => {
  const h = createHarness({
    entries: [
      { type: "custom", customType: "mode-switch", data: { mode: "orchestrator" } },
    ],
  });
  h.startSession();
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE); // one-shot consumed
  for (let i = 0; i < 9; i++) expect(h.agentStart()).toBeUndefined();
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE); // default interval of 10
});

test("live switch: each change arms exactly one matching one-shot reminder", async () => {
  const h = createHarness();
  h.startSession();
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);

  await h.shortcut("orchestrator");
  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
  ]);
  expect(h.modeChanges).toEqual([
    { event: "mode-switch:changed", data: { mode: "orchestrator" } },
  ]);
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);

  await h.shortcut("builder");
  expect(h.sends).toEqual([]);
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
    { customType: "mode-switch", data: { mode: "builder" } },
  ]);
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
});

test("live switch: selecting the current mode does not rearm the reminder", async () => {
  const h = createHarness();
  h.startSession();
  await h.shortcut("builder");

  expect(h.appends).toEqual([]);
  expect(h.modeChanges).toEqual([]);
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE); // still the startup one-shot
  expect(h.agentStart()).toBeUndefined();
});

test("session_compact: every reason preserves the mode and arms the one-shot reminder", () => {
  for (const reason of ["manual", "threshold", "overflow"] as const) {
    for (const mode of MODES) {
      const h = createHarness({
        entries: [
          { type: "custom", customType: "mode-switch", data: { mode } },
        ],
      });
      h.startSession();
      const expected =
        mode === "orchestrator" ? REMINDER_MESSAGE : BUILDER_REMINDER_MESSAGE;
      expect(h.agentStart()).toEqual(expected); // startup one-shot consumed

      h.compact(reason);

      expect(h.statuses).toEqual([
        {
          key: "mode",
          value: mode === "orchestrator" ? "[accent]👑" : "[muted]🔨",
        },
      ]);
      expect(h.appends).toEqual([]);
      expect(h.modeChanges).toEqual([]);
      expect(h.agentStart()).toEqual(expected);
      expect(h.agentStart()).toBeUndefined();
    }
  }
});

test("/new: the outgoing orchestrator mode transfers into the replacement session", async () => {
  const outgoing = createHarness({ sessionFile: "/tmp/old.jsonl" });
  outgoing.startSession("startup");
  await outgoing.shortcut("orchestrator");
  outgoing.beforeSwitch("new");

  const replacement = createHarness({
    sessionFile: "/tmp/new.jsonl",
    resetHandoff: false,
  });
  replacement.startSession("new", "/tmp/old.jsonl");

  expect(replacement.statuses).toEqual([{ key: "mode", value: "[accent]👑" }]);
  expect(replacement.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
  ]);
  expect(replacement.agentStart()).toEqual(REMINDER_MESSAGE);
});

test("/new: the outgoing builder mode transfers and persists into the replacement session", async () => {
  const outgoing = createHarness({ sessionFile: "/tmp/old.jsonl" });
  outgoing.startSession("startup");
  outgoing.beforeSwitch("new");

  const replacement = createHarness({
    sessionFile: "/tmp/new.jsonl",
    resetHandoff: false,
  });
  replacement.startSession("new", "/tmp/old.jsonl");

  expect(replacement.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(replacement.appends).toEqual([
    { customType: "mode-switch", data: { mode: "builder" } },
  ]);
  expect(replacement.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
});

test("/new: the transferred mode beats a conflicting PI_MODE", async () => {
  const outgoing = createHarness({ sessionFile: "/tmp/old.jsonl" });
  outgoing.startSession("startup");
  outgoing.beforeSwitch("new");

  const replacement = createHarness({
    sessionFile: "/tmp/new.jsonl",
    resetHandoff: false,
  });
  withPiMode("orchestrator", () =>
    replacement.startSession("new", "/tmp/old.jsonl"),
  );

  expect(replacement.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(replacement.appends).toEqual([
    { customType: "mode-switch", data: { mode: "builder" } },
  ]);
});

test("/new: in-memory sessions transfer without session files", async () => {
  const outgoing = createHarness();
  outgoing.startSession("startup");
  await outgoing.shortcut("orchestrator");
  outgoing.beforeSwitch("new");

  const replacement = createHarness({ resetHandoff: false });
  replacement.startSession("new");

  expect(replacement.statuses).toEqual([{ key: "mode", value: "[accent]👑" }]);
  expect(replacement.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
  ]);
});

test("/new: a later capture supersedes a stale handoff", async () => {
  const first = createHarness({
    sessionFile: "/tmp/first.jsonl",
    resetHandoff: false,
  });
  first.startSession("startup");
  first.beforeSwitch("new");

  const second = createHarness({
    sessionFile: "/tmp/second.jsonl",
    resetHandoff: false,
  });
  second.startSession("startup");
  await second.shortcut("orchestrator");
  second.beforeSwitch("new");

  const replacement = createHarness({
    sessionFile: "/tmp/new.jsonl",
    resetHandoff: false,
  });
  replacement.startSession("new", "/tmp/second.jsonl");

  expect(replacement.statuses).toEqual([{ key: "mode", value: "[accent]👑" }]);
});

test("/new: a non-new start clears a stale handoff", async () => {
  const outgoing = createHarness({ sessionFile: "/tmp/old.jsonl" });
  outgoing.startSession("startup");
  await outgoing.shortcut("orchestrator");
  outgoing.beforeSwitch("new");

  const next = createHarness({ sessionFile: "/tmp/new.jsonl", resetHandoff: false });
  next.startSession("resume");

  expect(next.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(next.appends).toEqual([]);
});

test("/new: a mismatched previous session file discards the handoff", async () => {
  const outgoing = createHarness({ sessionFile: "/tmp/old.jsonl" });
  outgoing.startSession("startup");
  await outgoing.shortcut("orchestrator");
  outgoing.beforeSwitch("new");

  const replacement = createHarness({
    sessionFile: "/tmp/other.jsonl",
    resetHandoff: false,
  });
  replacement.startSession("new", "/tmp/other.jsonl");

  expect(replacement.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(replacement.appends).toEqual([]);
});

test("/new: a resume switch never captures a handoff", async () => {
  const outgoing = createHarness({ sessionFile: "/tmp/old.jsonl" });
  outgoing.startSession("startup");
  await outgoing.shortcut("orchestrator");
  outgoing.beforeSwitch("resume");

  const replacement = createHarness({
    sessionFile: "/tmp/new.jsonl",
    resetHandoff: false,
  });
  replacement.startSession("new");

  expect(replacement.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
  expect(replacement.appends).toEqual([]);
  expect(replacement.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
});

test("factory: session_compact preserves the mode and arms the one-shot reminder", () => {
  const h = createHarness({
    entries: [
      { type: "custom", customType: "mode-switch", data: { mode: "orchestrator" } },
    ],
  });
  h.startSession();
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE); // startup one-shot consumed
  h.compact("manual");
  // Compaction appends no state; it only resets the interval and re-arms the reminder.
  expect(h.appends).toEqual([]);
  expect(h.modeChanges).toEqual([]);
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
  expect(h.agentStart()).toBeUndefined();
});

test("readReminderInterval: honors mode-switch.json and falls back on malformed config", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mode-switch-config-"));
  await writeFile(join(dir, "mode-switch.json"), JSON.stringify({ reminderInterval: 2 }));
  expect(readReminderInterval(dir)).toBe(2);

  const h = createHarness({ agentDir: dir });
  h.startSession();
  await h.shortcut("orchestrator");
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE); // immediate on switch
  expect(h.agentStart()).toBeUndefined();
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE); // custom interval of 2

  await writeFile(join(dir, "mode-switch.json"), "not json");
  expect(readReminderInterval(dir)).toBe(10);
});

test("reminder intervals: defaults and invalid values are independent", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mode-switch-intervals-"));
  const path = join(dir, "mode-switch.json");
  const intervals = () => [readReminderInterval(dir), readEditReminderInterval(dir)];

  expect(intervals()).toEqual([10, 3]);
  // A directory at the config path produces a read error without relying on permissions.
  const unreadable = await mkdtemp(join(tmpdir(), "mode-switch-unreadable-"));
  await mkdir(join(unreadable, "mode-switch.json"));
  expect([readReminderInterval(unreadable), readEditReminderInterval(unreadable)]).toEqual([10, 3]);

  await writeFile(path, "not json");
  expect(intervals()).toEqual([10, 3]);
  await writeFile(path, JSON.stringify({ reminderInterval: 2 }));
  expect(intervals()).toEqual([2, 3]);
  const h = createHarness({ agentDir: dir });
  h.startSession();
  await h.shortcut("orchestrator");
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
  expect(h.agentStart()).toBeUndefined();
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);

  for (const invalid of [0, -1, 1.5, "2", null, true, [], {}]) {
    await writeFile(path, JSON.stringify({ reminderInterval: invalid, editReminderInterval: 1 }));
    expect(intervals()).toEqual([10, 1]);
    await writeFile(path, JSON.stringify({ reminderInterval: 1, editReminderInterval: invalid }));
    expect(intervals()).toEqual([1, 3]);
  }
  await writeFile(path, JSON.stringify({ reminderInterval: 1, editReminderInterval: 1 }));
  expect(intervals()).toEqual([1, 1]);
});

// ---------------------------------------------------------------------------
// Orchestrator enforcement policy
// ---------------------------------------------------------------------------

const EDIT_ADVISORY = {
  type: "text",
  text: "👑 Orchestrator mode: if you're iterating on implementation, hand it off to a sub-agent.",
};

const NATIVE_WRITE = {
  toolName: "write",
  toolCallId: "write",
  input: { path: "src/app.ts" },
  content: [{ type: "text", text: "Wrote src/app.ts" }],
  isError: false,
};

const WRITE_WITH_ADVISORY = { content: [...NATIVE_WRITE.content, EDIT_ADVISORY] };

function hashlineEdit(toolName: string, path = "src/app.ts") {
  return {
    toolName,
    toolCallId: toolName,
    input: {},
    content: [{ type: "text", text: "Applied edit" }],
    structuredContent: { ok: true, kind: "edit", classification: "applied", path },
    isError: false,
  };
}

function scriptResult(toolCallId: string) {
  return { toolName: "codemode", toolCallId, content: [], isError: false };
}

async function softOrchestrator(config?: Record<string, unknown>): Promise<Harness> {
  const agentDir = await mkdtemp(join(tmpdir(), "mode-switch-edits-"));
  if (config) await writeFile(join(agentDir, "mode-switch.json"), JSON.stringify(config));
  const h = createHarness({ agentDir, policy: "soft" });
  h.startSession();
  await h.shortcut("orchestrator");
  return h;
}

test("resolveOrchestratorPolicy: env wins over config, config over the soft default", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mode-switch-policy-"));
  const writeConfig = (value: unknown) =>
    writeFile(join(dir, "mode-switch.json"), JSON.stringify({ orchestratorPolicy: value }));

  await writeConfig("hard");
  expect(resolveOrchestratorPolicy(dir, "")).toEqual({ policy: "hard", invalid: false });
  expect(resolveOrchestratorPolicy(dir, "soft")).toEqual({ policy: "soft", invalid: false });
  expect(resolveOrchestratorPolicy(dir, "  ")).toEqual({ policy: "hard", invalid: false });
  expect(resolveOrchestratorPolicy(dir, " wizard ")).toEqual({ policy: "hard", invalid: true });

  await writeFile(join(dir, "mode-switch.json"), "not json");
  expect(resolveOrchestratorPolicy(dir, "")).toEqual({ policy: "soft", invalid: false });

  await writeConfig("wizard");
  expect(resolveOrchestratorPolicy(dir, "")).toEqual({ policy: "soft", invalid: false });
});

test("resolveOrchestratorPolicy: a missing config file falls back to soft", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mode-switch-policy-"));

  expect(resolveOrchestratorPolicy(dir, "")).toEqual({ policy: "soft", invalid: false });
  expect(resolveOrchestratorPolicy(dir, "hard")).toEqual({ policy: "hard", invalid: false });
  expect(resolveOrchestratorPolicy(dir, "nonsense")).toEqual({ policy: "soft", invalid: true });
});

test("shouldNudge: only successful code edits qualify in soft orchestrator mode", () => {
  expect(shouldNudge("orchestrator", "soft", NATIVE_WRITE)).toBe(true);
  expect(shouldNudge("orchestrator", "soft", { ...NATIVE_WRITE, toolName: "edit" })).toBe(true);
  expect(shouldNudge("orchestrator", "soft", { ...NATIVE_WRITE, toolName: "read" })).toBe(false);
  expect(shouldNudge("orchestrator", "hard", NATIVE_WRITE)).toBe(false);
  expect(shouldNudge("builder", "soft", NATIVE_WRITE)).toBe(false);
});

test("factory: soft policy appends the advisory only on edits 3 and 6", async () => {
  const h = await softOrchestrator();
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);

  const nativeEdit = { ...NATIVE_WRITE, toolName: "edit", input: { path: " docs/Notes.MD " } };
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult(nativeEdit)).toBeUndefined();
  expect(h.toolResult(NATIVE_WRITE)).toEqual(WRITE_WITH_ADVISORY);
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult(nativeEdit)).toBeUndefined();
  expect(h.toolResult(NATIVE_WRITE)).toEqual(WRITE_WITH_ADVISORY);
});

test("factory: reads, Markdown edits and malformed results do not advance edit cadence", async () => {
  const h = await softOrchestrator();
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();

  for (let i = 0; i < 36; i++) {
    expect(h.toolResult({ ...NATIVE_WRITE, toolName: "read" })).toBeUndefined();
  }
  for (const overrides of [
    { input: { path: " docs/draft.ts/../notes.md/. " } },
    { input: undefined },
    { input: { path: 42 } },
    { input: { path: " " } },
    { isError: true },
    { isError: undefined },
    { content: "not an array" },
    { toolName: "bash", input: { path: "src/app.ts", command: "write src/app.ts" } },
    { toolName: "codemode", input: { path: "src/app.ts", code: "write it" } },
    { toolName: "grep" },
  ]) {
    expect(h.toolResult({ ...NATIVE_WRITE, ...overrides })).toBeUndefined();
  }
  expect(h.toolResult(NATIVE_WRITE)).toEqual(WRITE_WITH_ADVISORY);
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
});

test("factory: all six applied Hashline verbs count by the structured destination", async () => {
  const h = await softOrchestrator();
  const cases = [
    { ...hashlineEdit("replace"), input: { path: "notes.md" } },
    hashlineEdit("replace_match"),
    hashlineEdit("insert"),
    hashlineEdit("copy"),
    hashlineEdit("move"),
    { ...hashlineEdit("undo_last_change"), input: { path: "src/app.ts" } },
  ];

  for (const [i, event] of cases.entries()) {
    expect(h.toolResult(event)).toEqual(
      i === 2 || i === 5
        ? { content: [...event.content, EDIT_ADVISORY], structuredContent: event.structuredContent }
        : undefined,
    );
  }
});

test("factory: only the applied final member of a Hashline batch counts", async () => {
  const h = await softOrchestrator();
  const event = hashlineEdit("replace");
  const resultForBatch = (id: number, last: boolean) => ({
    ...event,
    details: { batch: { id, last } },
  });

  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult(resultForBatch(1, false))).toBeUndefined();
  expect(h.toolResult(resultForBatch(1, false))).toBeUndefined();
  expect(h.toolResult(resultForBatch(1, true))).toBeUndefined();
  expect(h.toolResult(resultForBatch(2, false))).toBeUndefined();
  expect(h.toolResult(resultForBatch(2, true))).toEqual({
    content: [...event.content, EDIT_ADVISORY],
    structuredContent: event.structuredContent,
  });
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
});

test("factory: Hashline no-ops, failures, aborted batches and unknown destinations do not count", async () => {
  const h = await softOrchestrator();
  const event = hashlineEdit("replace");
  const { structuredContent } = event;
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();

  for (const payload of [
    { ...structuredContent, ok: false },
    { ...structuredContent, classification: "noop" },
    { ...structuredContent, kind: "read" },
    { ...structuredContent, path: undefined },
    { ...structuredContent, path: 42 },
    { ...structuredContent, path: "  " },
    undefined,
    null,
    "applied edit",
  ]) {
    expect(h.toolResult({ ...event, input: NATIVE_WRITE.input, structuredContent: payload })).toBeUndefined();
  }
  expect(h.toolResult({ ...event, isError: true })).toBeUndefined();
  expect(h.toolResult({ ...event, details: { batch: { id: 1, last: false, aborted: true } } })).toBeUndefined();
  expect(h.toolResult({
    ...event,
    details: { batch: { id: 1, last: true } },
    structuredContent: { ok: false, kind: "error", error: { code: "E_OP_ABORTED" } },
    isError: true,
  })).toBeUndefined();
  for (const toolName of ["copy", "move"]) {
    expect(h.toolResult({
      ...hashlineEdit(toolName, " docs/draft.ts/../notes.md/. "),
      input: { source_from: "bbbbb", source_to: "bbbbb", anchor: "aaaaa", direction: "after" },
    })).toBeUndefined();
  }
  expect(h.toolResult(NATIVE_WRITE)).toEqual(WRITE_WITH_ADVISORY);
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
});

test.each([[2, 3], [3, 2], [2, 1]])(
  "factory: start interval %i and edit interval %i run independently",
  async (reminderInterval, editReminderInterval) => {
    const h = await softOrchestrator({ reminderInterval, editReminderInterval });
    expect(h.agentStart()).toEqual(REMINDER_MESSAGE);

    for (let i = 1; i <= 6; i++) {
      expect(h.toolResult(NATIVE_WRITE)).toEqual(
        i % editReminderInterval === 0 ? WRITE_WITH_ADVISORY : undefined,
      );
      expect(h.agentStart()).toEqual(i % reminderInterval === 0 ? REMINDER_MESSAGE : undefined);
    }
  },
);

test("factory: nested sibling reminders coalesce even when the visible script fails", async () => {
  const h = await softOrchestrator();
  for (let i = 1; i <= 7; i++) {
    const child = { ...hashlineEdit("replace"), toolCallId: `child-${i}`, parentToolCallId: "parent" };
    const before = structuredClone(child);
    expect(h.toolResult(child)).toBeUndefined();
    expect(child).toEqual(before);
  }

  const parent = {
    ...scriptResult("parent"),
    content: [
      { type: "text", text: "script stopped after writing" },
      { type: "image", mimeType: "image/png", data: "AA==" },
    ],
    structuredContent: { partial: [1, 2] },
    details: { error: "script failed" },
    usage: { input: 2, output: 1 },
    isError: true,
  };
  const before = structuredClone(parent);
  const patch = h.toolResult(parent);
  expect(patch).toEqual({
    content: [...before.content, EDIT_ADVISORY],
    structuredContent: before.structuredContent,
  });
  expect(parent).toEqual(before);
  expect(h.toolResult(parent)).toBeUndefined();
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult(NATIVE_WRITE)).toEqual(WRITE_WITH_ADVISORY);
});

test("factory: completed nested edits queue reminders for their own interleaved parents", async () => {
  const h = await softOrchestrator();
  for (const [i, parentToolCallId] of ["left", "right", "left", "right", "left", "right"].entries()) {
    expect(h.toolResult({ ...NATIVE_WRITE, toolCallId: `child-${i}`, parentToolCallId })).toBeUndefined();
  }
  expect(h.toolResult(scriptResult("unrelated"))).toBeUndefined();
  for (const parent of ["right", "left"]) {
    expect(h.toolResult(scriptResult(parent))).toEqual({ content: [EDIT_ADVISORY] });
    expect(h.toolResult(scriptResult(parent))).toBeUndefined();
  }
});

test("factory: pending reminders follow explicit parents through multiple levels", async () => {
  const h = await softOrchestrator();
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult({ ...NATIVE_WRITE, toolCallId: "leaf", parentToolCallId: "middle" })).toBeUndefined();
  expect(h.toolResult({ ...scriptResult("middle"), parentToolCallId: "root" })).toBeUndefined();
  expect(h.toolResult({ ...scriptResult("root"), content: null })).toBeUndefined();
  expect(h.toolResult(scriptResult("root"))).toBeUndefined();

  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult({ ...NATIVE_WRITE, toolCallId: "other-leaf", parentToolCallId: "other-middle" })).toBeUndefined();
  expect(h.toolResult({ ...scriptResult("other-middle"), parentToolCallId: "other-root" })).toBeUndefined();
  expect(h.toolResult(scriptResult("other-root"))).toEqual({ content: [EDIT_ADVISORY] });
});

test.each(["mode", "resume", "new", "compact", "agent-end", "same-mode"] as const)(
  "factory: %s keeps or resets reminder progress at the right boundary",
  async (boundary) => {
    const h = await softOrchestrator();
    expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
    for (let i = 0; i < 9; i++) expect(h.agentStart()).toBeUndefined();
    for (let i = 1; i <= 5; i++) {
      expect(h.toolResult({ ...NATIVE_WRITE, toolCallId: `child-${i}`, parentToolCallId: "parent" })).toBeUndefined();
    }

    if (boundary === "mode") {
      await h.shortcut("builder");
      await h.shortcut("orchestrator");
    } else if (boundary === "new") {
      h.beforeSwitch("new");
      h.startSession("new");
    } else if (boundary === "resume") {
      h.entries = [{ type: "custom", customType: "mode-switch", data: { mode: "orchestrator" } }];
      h.startSession("resume");
    } else if (boundary === "compact") h.compact();
    else if (boundary === "agent-end") h.agentEnd();
    else await h.shortcut("orchestrator");

    expect(h.toolResult(scriptResult("parent"))).toEqual(
      boundary === "same-mode" ? { content: [EDIT_ADVISORY] } : undefined,
    );
    expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
    expect(h.agentStart()).toBeUndefined();
    if (boundary === "agent-end" || boundary === "same-mode") {
      expect(h.toolResult(NATIVE_WRITE)).toEqual(WRITE_WITH_ADVISORY);
    } else {
      expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
      expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
      expect(h.toolResult(NATIVE_WRITE)).toEqual(WRITE_WITH_ADVISORY);
    }
  },
);

test("factory: hard policy still blocks nested file calls", async () => {
  const h = createHarness({ policy: "hard" });
  h.startSession();
  await h.shortcut("orchestrator");
  for (const toolName of ["read", "write", "edit"]) {
    expect(
      h.toolCall({
        toolName,
        input: { path: "src/app.ts" },
        toolCallId: "child",
        parentToolCallId: "parent",
      }),
    ).toEqual({ block: true, reason: expect.stringContaining("non-Markdown") });
    expect(
      h.toolCall({
        toolName,
        input: { path: "notes.md" },
        toolCallId: "child",
        parentToolCallId: "parent",
      }),
    ).toBeUndefined();
  }
  expect(h.toolCall({ toolName: "replace", input: { path: "src/app.ts" } })).toBeUndefined();
});

test("factory: builder edits stay quiet and do not advance the orchestrator cadence", async () => {
  const h = await softOrchestrator();
  await h.shortcut("builder");
  expect(h.agentStart()).toEqual(BUILDER_REMINDER_MESSAGE);
  for (let i = 0; i < 3; i++) expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  await h.shortcut("orchestrator");
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(h.toolResult(NATIVE_WRITE)).toEqual(WRITE_WITH_ADVISORY);
});

test("factory: the hard policy blocks instead of nudging", async () => {
  const h = createHarness({ policy: "hard" });
  h.startSession();
  await h.shortcut("orchestrator");
  h.agentStart(); // consume the switch one-shot

  for (let i = 0; i < 3; i++) expect(h.toolResult(NATIVE_WRITE)).toBeUndefined();
  expect(blocked(h.toolCall({ toolName: "read", input: { path: "src/app.ts" } }))).toBe(true);
});

test("factory: the soft policy passes the orchestrator gate", async () => {
  const h = createHarness({ policy: "soft" });
  h.startSession();
  await h.shortcut("orchestrator");

  expect(h.toolCall({ toolName: "read", input: { path: "src/app.ts" } })).toBeUndefined();
  expect(blocked(h.toolCall({ toolName: "write", input: { path: "src/app.ts" } }))).toBe(false);
});

test("factory: an invalid PI_ORCHESTRATOR_POLICY warns and keeps the configured policy", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mode-switch-policy-"));
  await writeFile(join(dir, "mode-switch.json"), JSON.stringify({ orchestratorPolicy: "hard" }));
  const h = createHarness({ agentDir: dir, policy: "wizard" as OrchestratorPolicy });
  h.startSession();

  expect(h.notifies).toEqual([
    {
      message:
        'mode-switch: invalid PI_ORCHESTRATOR_POLICY "wizard" (available: hard | soft); using hard',
      type: "warning",
    },
  ]);
  expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);

  await h.shortcut("orchestrator");
  expect(blocked(h.toolCall({ toolName: "read", input: { path: "src/app.ts" } }))).toBe(true);
});

// ---------------------------------------------------------------------------
// Command-driven mode selection
// ---------------------------------------------------------------------------

test("readModeCommands: maps configured commands and drops unusable entries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mode-switch-commands-"));
  await writeFile(
    join(dir, "mode-switch.json"),
    JSON.stringify({
      modeCommands: {
        implement: "builder",
        "implement-orchestrator": "orchestrator",
        "  spaced  ": "orchestrator",
        unknown: "wizard",
        "": "builder",
      },
    }),
  );

  expect(readModeCommands(dir)).toEqual({
    implement: "builder",
    "implement-orchestrator": "orchestrator",
    spaced: "orchestrator",
  });

  await writeFile(join(dir, "mode-switch.json"), JSON.stringify({ modeCommands: [] }));
  expect(readModeCommands(dir)).toEqual({});

  await writeFile(join(dir, "mode-switch.json"), "not json");
  expect(readModeCommands(dir)).toEqual({});
});

test("input: a mapped command switches mode, persists it and keeps the prompt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mode-switch-input-"));
  await writeFile(
    join(dir, "mode-switch.json"),
    JSON.stringify({
      modeCommands: {
        implement: "builder",
        "implement-orchestrator": "orchestrator",
      },
    }),
  );
  const h = createHarness({ agentDir: dir, policy: "hard" });
  h.startSession();
  h.agentStart(); // consume the startup one-shot

  expect(h.input("/implement-orchestrator build the thing")).toEqual({ action: "continue" });
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
  ]);
  expect(h.statuses).toEqual([
    { key: "mode", value: "[muted]🔨" },
    { key: "mode", value: "[accent]👑" },
  ]);
  expect(h.notifies).toEqual([
    { message: "mode-switch: orchestrator", type: "info" },
  ]);
  expect(h.modeChanges).toEqual([
    { event: "mode-switch:changed", data: { mode: "orchestrator" } },
  ]);
  expect(h.agentStart()).toEqual(REMINDER_MESSAGE);
  expect(blocked(h.toolCall({ toolName: "read", input: { path: "src/app.ts" } }))).toBe(true);

  expect(h.input("/implement")).toEqual({ action: "continue" });
  expect(h.appends).toEqual([
    { customType: "mode-switch", data: { mode: "orchestrator" } },
    { customType: "mode-switch", data: { mode: "builder" } },
  ]);
  expect(h.toolCall({ toolName: "read", input: { path: "src/app.ts" } })).toBeUndefined();
});

test("input: an unmapped prompt, a repeated mode and an empty map change nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mode-switch-input-noise-"));
  await writeFile(
    join(dir, "mode-switch.json"),
    JSON.stringify({ modeCommands: { implement: "builder" } }),
  );
  const h = createHarness({ agentDir: dir });
  h.startSession();
  h.agentStart();

  expect(h.input("/review-plan")).toEqual({ action: "continue" });
  expect(h.input("plain question")).toEqual({ action: "continue" });
  expect(h.input("/implement")).toEqual({ action: "continue" }); // already builder
  expect(h.appends).toEqual([]);
  expect(h.notifies).toEqual([]);
  expect(h.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);

  const emptyDir = await mkdtemp(join(tmpdir(), "mode-switch-input-empty-"));
  await writeFile(
    join(emptyDir, "mode-switch.json"),
    JSON.stringify({ reminderInterval: 10 }),
  );
  const empty = createHarness({ agentDir: emptyDir });
  empty.startSession();

  expect(empty.input("/implement-orchestrator")).toEqual({ action: "continue" });
  expect(empty.appends).toEqual([]);
  expect(empty.statuses).toEqual([{ key: "mode", value: "[muted]🔨" }]);
});
