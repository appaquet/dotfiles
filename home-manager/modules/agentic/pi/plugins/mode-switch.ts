/**
 * Mode switch and orchestrator guard extension.
 *
 * The footer always shows the current session mode. `ctrl+shift+m` and `/mode`
 * open a fuzzy selector, and `/mode <builder|orchestrator>` sets it
 * explicitly. The mode of a session comes from the command that starts the work:
 * the implement commands are mapped to a mode in `mode-switch.json` under
 * `modeCommands`, and the `input` hook applies that mapping before the prompt
 * runs. A session that never runs a mapped command stays on builder. On
 * resume/fork the persisted entry wins; on `/new` the outgoing instance hands the
 * current mode to the replacement instance through Pi's session lifecycle events
 * and persists it in the new session. `PI_MODE` is no longer supported: a set
 * value is reported once per session and ignored.
 *
 * The model is reminded of the active mode by an injected reminder message on
 * the next agent start after every session start (startup, reload, resume,
 * fork, new), every successful compaction (manual, threshold, overflow), and
 * every actual mode switch. The full builder/orchestrator rules live in the
 * persistent context; the reminder only selects which rule set applies.
 * Orchestrator mode repeats the reminder every `reminderInterval` further
 * agent starts (default 10) from `mode-switch.json`.
 *
 * The mode is persisted per session in a `mode-switch` custom entry and
 * restored on `session_start` (default: builder).
 *
 * In orchestrator mode the default `soft` policy appends a handoff advisory
 * every `editReminderInterval` successful non-Markdown edits (default 3).
 * For nested edits the advisory goes on the visible parent result only.
 * The `hard` policy instead blocks `read`/`write`/`edit` on non-Markdown paths
 * and directs the model to delegate. `PI_ORCHESTRATOR_POLICY` overrides
 * `orchestratorPolicy` in `mode-switch.json`.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, normalize } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  filterFuzzyItems,
  selectFuzzyItem,
  type FuzzySelectorItem,
} from "../lib/fuzzy-selector.ts";

export type Mode = "builder" | "orchestrator";

export const MODES: readonly Mode[] = ["builder", "orchestrator"];

export type OrchestratorPolicy = "hard" | "soft";

export const ORCHESTRATOR_POLICIES: readonly OrchestratorPolicy[] = [
  "hard",
  "soft",
];

const DEFAULT_ORCHESTRATOR_POLICY: OrchestratorPolicy = "soft";

/**
 * Process-lifetime key of the `/new` handoff slot. The outgoing extension
 * instance is torn down before the replacement instance starts, so the mode
 * has to survive on a both-visible slot rather than module state.
 */
export const MODE_HANDOFF_KEY = Symbol("mode-switch-handoff");

type NewSessionHandoff = { mode: Mode; sourceSessionFile?: string };

const DEFAULT_EDIT_REMINDER_INTERVAL = 3;
const DEFAULT_REMINDER_INTERVAL = 10;
const ORCHESTRATOR_REMINDER =
  "You are running in 👑 orchestrator mode. Follow the orchestrator-mode rules in <sub-agents-workflows>.";
const EDIT_ADVISORY =
  "👑 Orchestrator mode: if you're iterating on implementation, hand it off to a sub-agent.";
const HARD_BLOCK_REASON =
  "Orchestrator mode: this operation on a non-Markdown file is blocked. Delegate it to a sub-agent.";
const BUILDER_REMINDER =
  "You are running in 🔨 builder mode. Follow the builder-mode rules in <sub-agents-workflows>.";
const GUARDED_TOOLS = new Set(["read", "write", "edit"]);
const HASHLINE_EDIT_TOOLS = new Set([
  "replace",
  "replace_match",
  "insert",
  "copy",
  "move",
  "undo_last_change",
]);

type ToolCallEvent = { toolName?: unknown; input?: unknown };
type ToolResultEvent = ToolCallEvent & {
  isError?: unknown;
  content?: unknown;
  details?: unknown;
  structuredContent?: unknown;
};

const MODE_LABELS: Record<Mode, string> = {
  builder: "🔨",
  orchestrator: "👑",
};

const MODE_COLORS: Record<Mode, "muted" | "accent"> = {
  builder: "muted",
  orchestrator: "accent",
};

/**
 * Restore the persisted mode from session entries: the latest custom
 * `mode-switch` entry with a valid mode wins; malformed entries are skipped.
 * Returns `undefined` when the session has no persisted mode.
 */
export function restoreMode(entries: unknown[]): Mode | undefined {
  let restored: Mode | undefined;
  for (const entry of entries) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      (entry as Record<string, unknown>).type !== "custom" ||
      (entry as Record<string, unknown>).customType !== "mode-switch"
    )
      continue;
    const data = (entry as { data?: unknown }).data;
    const mode =
      typeof data === "object" && data !== null
        ? (data as { mode?: unknown }).mode
        : undefined;
    if (isMode(mode)) restored = mode;
  }
  return restored;
}

/**
 * Decide the startup mode: a mode transferred across `/new` wins, then the
 * latest persisted mode-switch entry, then builder.
 */
export function resolveMode(entries: unknown[], transferred?: Mode): Mode {
  return transferred ?? restoreMode(entries) ?? "builder";
}

/**
 * Resolve the mode selected by a submitted prompt: the leading command token
 * (`/implement`, `/implement-orchestrator`) is looked up in the command map.
 * Returns `undefined` for any other input.
 */
export function resolveModeFromInput(
  text: string,
  commands: Record<string, Mode>,
): Mode | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return undefined;

  const token = trimmed.slice(1).split(/\s+/, 1)[0] ?? "";
  return token === "" ? undefined : commands[token];
}

export type ModeArg =
  | { kind: "set"; mode: Mode }
  | { kind: "select"; query: string };

/** Parse a `/mode` argument into an exact set or a selector search query. */
export function parseModeArg(arg: string): ModeArg {
  const name = arg.trim();
  if (isMode(name)) return { kind: "set", mode: name };
  return { kind: "select", query: name };
}

export function modeLabel(mode: Mode): string {
  return MODE_LABELS[mode];
}

/** Extracts a path only from the supported file tools and string inputs. */
export function extractFilePath(event: ToolCallEvent): string | undefined {
  if (!GUARDED_TOOLS.has(event.toolName as string)) return undefined;
  if (typeof event.input !== "object" || event.input === null) return undefined;
  const path = (event.input as { path?: unknown }).path;
  if (typeof path !== "string" || path.trim() === "") return undefined;
  return path;
}

/** Returns whether a tool call violates the orchestrator file policy. */
export function shouldBlock(
  mode: Mode,
  policy: OrchestratorPolicy,
  event: ToolCallEvent,
): boolean {
  if (mode !== "orchestrator" || policy !== "hard") return false;
  const path = extractFilePath(event);
  if (path === undefined) return false;
  return !normalize(path.trim()).endsWith(".md");
}

/** Returns whether a completed non-Markdown edit advances the soft-policy cadence. */
export function shouldNudge(
  mode: Mode,
  policy: OrchestratorPolicy,
  event: ToolResultEvent,
): boolean {
  if (mode !== "orchestrator" || policy !== "soft") return false;
  if (event.isError !== false || !Array.isArray(event.content)) return false;

  const path = completedEditPath(event);
  if (typeof path !== "string" || path.trim() === "") return false;
  return !normalize(path.trim()).endsWith(".md");
}

/** Reads and parses mode-switch.json, returning undefined on any failure. */
function readModeSwitchConfig(
  agentDir: string,
): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(join(agentDir, "mode-switch.json"), "utf8"),
    );
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Reads a positive integer reminder interval, falling back on malformed config. */
export function readReminderInterval(agentDir = defaultAgentDir()): number {
  const interval = readModeSwitchConfig(agentDir)?.reminderInterval;
  return typeof interval === "number" && Number.isInteger(interval) && interval > 0
    ? interval
    : DEFAULT_REMINDER_INTERVAL;
}

/** Reads the positive integer edit interval, falling back on malformed config. */
export function readEditReminderInterval(agentDir = defaultAgentDir()): number {
  const interval = readModeSwitchConfig(agentDir)?.editReminderInterval;
  return typeof interval === "number" && Number.isInteger(interval) && interval > 0
    ? interval
    : DEFAULT_EDIT_REMINDER_INTERVAL;
}

/** Reads the command-to-mode map, dropping names or modes that are unusable. */
export function readModeCommands(
  agentDir = defaultAgentDir(),
): Record<string, Mode> {
  const configured = readModeSwitchConfig(agentDir)?.modeCommands;
  if (typeof configured !== "object" || configured === null) return {};

  const commands: Record<string, Mode> = {};
  for (const [name, mode] of Object.entries(
    configured as Record<string, unknown>,
  )) {
    const command = name.trim();
    if (command !== "" && isMode(mode)) commands[command] = mode;
  }
  return commands;
}

export type ResolvedPolicy = {
  policy: OrchestratorPolicy;
  invalid: boolean;
};

/**
 * Decide the orchestrator enforcement policy: the trimmed PI_ORCHESTRATOR_POLICY
 * env value wins, then `orchestratorPolicy` in mode-switch.json, then soft.
 * `invalid` flags an unusable env value.
 */
export function resolveOrchestratorPolicy(
  agentDir = defaultAgentDir(),
  env = process.env.PI_ORCHESTRATOR_POLICY,
): ResolvedPolicy {
  const configured = readModeSwitchConfig(agentDir)?.orchestratorPolicy;
  const fallback = isOrchestratorPolicy(configured)
    ? configured
    : DEFAULT_ORCHESTRATOR_POLICY;
  const value = typeof env === "string" ? env.trim() : "";

  if (value === "") return { policy: fallback, invalid: false };
  if (isOrchestratorPolicy(value)) return { policy: value, invalid: false };
  return { policy: fallback, invalid: true };
}

function defaultAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
}

function isMode(value: unknown): value is Mode {
  return value === "builder" || value === "orchestrator";
}

function isOrchestratorPolicy(value: unknown): value is OrchestratorPolicy {
  return value === "hard" || value === "soft";
}

export default function modeSwitch(pi: ExtensionAPI): void {
  let mode: Mode = "builder";
  let agentStarts = 0;
  let completedEdits = 0;
  const pendingEditReminders = new Set<string>();
  let remindOnNextStart = false;
  const reminderInterval = readReminderInterval();
  const editReminderInterval = readEditReminderInterval();
  const modeCommands = readModeCommands();
  const policyEnv = process.env.PI_ORCHESTRATOR_POLICY;
  const { policy: orchestratorPolicy, invalid: invalidPolicy } =
    resolveOrchestratorPolicy();

  function publishLabel(ctx: ExtensionContext): void {
    ctx.ui.setStatus(
      "mode",
      ctx.ui.theme.fg(MODE_COLORS[mode], modeLabel(mode)),
    );
  }

  function reminderMessage(target: Mode) {
    return target === "orchestrator"
      ? {
          message: {
            customType: "orchestrator-guard-reminder",
            content: ORCHESTRATOR_REMINDER,
            display: true,
          },
        }
      : {
          message: {
            customType: "mode-switch-reminder",
            content: BUILDER_REMINDER,
            display: true,
          },
        };
  }

  function resetReminders(): void {
    agentStarts = 0;
    completedEdits = 0;
    pendingEditReminders.clear();
    remindOnNextStart = true;
  }

  function setMode(ctx: ExtensionContext, target: Mode): void {
    if (target === mode) {
      ctx.ui.notify(`mode-switch: already on ${mode}`, "info");
      return;
    }

    mode = target;
    resetReminders();
    pi.appendEntry("mode-switch", { mode });
    pi.events.emit("mode-switch:changed", { mode });
    publishLabel(ctx);
    ctx.ui.notify(`mode-switch: ${mode}`, "info");
  }

  function restore(
    ctx: ExtensionContext,
    event: { reason?: unknown; previousSessionFile?: unknown } = {},
  ): void {
    // Consume the handoff slot unconditionally: it only applies to a `new`
    // start whose previous session file matches the one the outgoing
    // instance reported (both absent for in-memory sessions); any other
    // start drops a stale slot.
    const slot = (
      globalThis as Record<symbol, NewSessionHandoff | undefined>
    )[MODE_HANDOFF_KEY];
    (globalThis as Record<symbol, NewSessionHandoff | undefined>)[
      MODE_HANDOFF_KEY
    ] = undefined;
    const handoff =
      event.reason === "new" &&
      slot !== undefined &&
      slot.sourceSessionFile === event.previousSessionFile
        ? slot
        : undefined;

    const entries = ctx.sessionManager.getEntries();
    const legacyEnv = process.env.PI_MODE;
    const resolved = resolveMode(entries, handoff?.mode);

    if (typeof legacyEnv === "string" && legacyEnv.trim() !== "") {
      ctx.ui.notify(
        `mode-switch: PI_MODE is no longer supported, ignoring "${legacyEnv.trim()}". ` +
          "Select a mode with /mode, or start work with /implement or " +
          "/implement-orchestrator",
        "warning",
      );
    }

    if (invalidPolicy) {
      const available = ORCHESTRATOR_POLICIES.join(" | ");
      ctx.ui.notify(
        `mode-switch: invalid PI_ORCHESTRATOR_POLICY "${policyEnv}" ` +
          `(available: ${available}); using ${orchestratorPolicy}`,
        "warning",
      );
    }

    // Persist only choices that came from outside this session's entries:
    // Persist only a `/new` transfer, which comes from outside this session's
    // entries.
    if (handoff) pi.appendEntry("mode-switch", { mode: resolved });

    mode = resolved;
    resetReminders();
    publishLabel(ctx);
  }

  const modeSelectorItems: readonly FuzzySelectorItem[] = MODES.map(
    (value) => ({ value, label: value }),
  );

  async function selectMode(
    ctx: ExtensionContext,
    initialSearchInput = "",
  ): Promise<void> {
    const selected = await selectFuzzyItem(
      ctx,
      "Select mode:",
      modeSelectorItems,
      { initialSearchInput, initialSelectedValue: mode },
    );
    if (selected === undefined) return;

    setMode(ctx, selected as Mode);
  }

  pi.on("session_start", (event: any, ctx: any) =>
    restore(ctx, { reason: event?.reason, previousSessionFile: event?.previousSessionFile }),
  );

  pi.on("session_before_switch", (event: any, ctx: any) => {
    if (event?.reason !== "new") return;
    (globalThis as Record<symbol, NewSessionHandoff | undefined>)[
      MODE_HANDOFF_KEY
    ] = {
      mode,
      sourceSessionFile: ctx?.sessionManager?.getSessionFile?.() ?? undefined,
    };
  });

  // Compaction invalidates reminder progress without changing the mode.
  pi.on("session_compact", resetReminders);

  pi.on("agent_end", () => pendingEditReminders.clear());

  pi.on("input", (event: any, ctx: any) => {
    const target = resolveModeFromInput(event?.text ?? "", modeCommands);
    // setMode notifies, so act only on an actual change.
    if (target !== undefined && target !== mode) setMode(ctx, target);

    return { action: "continue" };
  });

  pi.on("tool_call", (event) => {
    try {
      if (shouldBlock(mode, orchestratorPolicy, event as ToolCallEvent))
        return { block: true, reason: HARD_BLOCK_REASON };
    } catch {
      // A policy-check failure must not accidentally block normal work.
    }
    return undefined;
  });

  pi.on("tool_result", (event) => {
    try {
      let due = pendingEditReminders.delete(event.toolCallId);
      if (shouldNudge(mode, orchestratorPolicy, event)) {
        completedEdits += 1;
        due = completedEdits % editReminderInterval === 0 || due;
      }
      if (!due) return undefined;

      // Leave nested results intact and coalesce advisories on the visible ancestor.
      if (event.parentToolCallId) {
        pendingEditReminders.add(event.parentToolCallId);
        return undefined;
      }
      if (!Array.isArray(event.content)) return undefined;

      const { structuredContent } = event;
      return {
        content: [...event.content, { type: "text", text: EDIT_ADVISORY }],
        // Pi drops structured output on content changes unless explicitly retained.
        ...(structuredContent !== undefined ? { structuredContent } : {}),
      };
    } catch {
      // A policy-check failure must not alter a tool result.
      return undefined;
    }
  });

  pi.on("before_agent_start", () => {
    if (remindOnNextStart) {
      remindOnNextStart = false;
      return reminderMessage(mode);
    }
    if (mode !== "orchestrator") return undefined;
    agentStarts += 1;
    if (agentStarts % reminderInterval === 0) return reminderMessage("orchestrator");
    return undefined;
  });

  pi.registerShortcut("ctrl+shift+m", {
    description: "Select mode",
    handler: selectMode,
  });

  pi.registerCommand("mode", {
    description:
      "Select the session mode, or set it with /mode <builder|orchestrator>",
    getArgumentCompletions: (prefix) => {
      const matches = filterFuzzyItems(modeSelectorItems, prefix);
      if (matches.length === 0) return null;

      return matches.map(({ value, label, description }) => ({
        value,
        label: label ?? value,
        description,
      }));
    },
    handler: async (args, ctx) => {
      const parsed = parseModeArg(args);

      if (parsed.kind === "set") {
        setMode(ctx, parsed.mode);
        return;
      }

      if (!ctx.hasUI) {
        throw new Error(
          "/mode requires interactive UI when no exact mode is provided",
        );
      }

      await selectMode(ctx, parsed.query);
    },
  });
}

function completedEditPath(event: ToolResultEvent): unknown {
  const { toolName } = event;
  if (toolName === "write" || toolName === "edit") return extractFilePath(event);
  if (typeof toolName !== "string" || !HASHLINE_EDIT_TOOLS.has(toolName)) return undefined;

  // Queued pieces can look applied before the batch has committed.
  const details = event.details as { batch?: { last?: unknown } } | undefined;
  if (details?.batch?.last === false) return undefined;

  const result = event.structuredContent as {
    ok?: unknown;
    kind?: unknown;
    classification?: unknown;
    path?: unknown;
  } | undefined;
  if (result?.ok !== true || result.kind !== "edit" || result.classification !== "applied") {
    return undefined;
  }

  // For anchor-only and cross-file edits, Hashline reports the resolved destination here.
  return result.path;
}
