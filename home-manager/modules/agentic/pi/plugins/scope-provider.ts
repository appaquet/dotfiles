/**
 * Registers a `scoped` pseudo-provider whose ids resolve per active preset to
 * concrete models from the `scopeProvider` settings table. Extension
 * initialization registers stub entries in each model registry so
 * `scoped/<id>` resolves at startup; `session_start` refreshes them with
 * entries cloned from the live registry. Alias resolution happens at the
 * provider layer: the registered `streamSimple` hook delegates scoped work
 * completions to Pi's registry for the concrete model, so Pi prepares the
 * request and resolves the target's current credentials each time.
 *
 * An entry's `model` may be an ordered candidate list: registration refreshes
 * the model lists of the providers it names (bounded), then uses the first
 * candidate the registry holds, else any model of the first candidate's
 * provider with a warning. `/scope-model` pins the active preset's list
 * entries to any served model, per preset, persisted in the session.
 *
 * /tree branch summaries route to a dedicated per-preset target
 * (`scoped/summary`), independent of the active work model. Compaction uses
 * the same target only when enabled via PI_SCOPE_SUMMARY_COMPACTION; by
 * default it yields to the session's cached-compaction extension (or Pi's
 * native path), which summarizes warm sessions through the already-cached
 * work-model prompt.
 *
 *
 * The built-in `none` scope needs no scopeProvider config. In `none` scope
 * every alias resolves per request to the last concrete (non-scoped) model
 * selected in the top-level session, shared with its children on model_select;
 * the target's credentials are resolved per request. Compaction and /tree
 * branch summaries follow the same model.
 * Env:
 *  PI_SCOPE            active preset at launch (default "go"); the built-in
 *                      "none" scope needs no scopeProvider entry
 *  PI_SCOPE_LOG        path to append debug lines
 *  PI_SCOPE_REWRITE=0  kill switch: reject scoped work requests
 *  PI_SCOPE_SUMMARY_COMPACTION=1  enable dedicated-summary-model compaction
 *                      (off by default; cached-compaction covers warm sessions)
 */
import * as fs from "node:fs";
import * as path from "node:path";
import {
  compact,
  generateBranchSummary,
  getAgentDir,
  SettingsManager,
  type ModelRegistry,
} from "@earendil-works/pi-coding-agent";
import type {
  Api,
  AssistantMessageEventStream,
  Context,
  Model,
  ModelsSimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import {
  filterFuzzyItems,
  selectFuzzyItem,
  type FuzzySelectorItem,
} from "../lib/fuzzy-selector.ts";

type SummaryThinkingLevel = NonNullable<Parameters<typeof compact>[6]>;
type ModelRef = { provider: string; id: string };
/**
 * One alias mapping: a `provider/id` model, or an ordered candidate list whose
 * first model present in the registry wins at registration time.
 */
type ScopeEntry = { model: string | string[]; thinking?: SummaryThinkingLevel };
/** Optional instruction prompt pair injected into the model context for a preset. */
type ScopePrompt = { enable?: string; disable?: string };
type ScopePreset = {
  main: ScopeEntry;
  remap: Record<string, ScopeEntry>;
  prompt?: ScopePrompt;
};
type ScopeMapping = {
  preset: string;
  entries: Record<string, ScopeEntry>;
  // Configured target per alias; for a candidate-list entry, its first candidate.
  targets: Record<string, ModelRef>;
  // Ordered candidates of the aliases configured with a model list.
  candidates: Record<string, ModelRef[]>;
};
type ScopeRegistration = {
  count: number;
  mainAvailable: boolean;
  summaryAvailable: boolean;
  failure?: string;
  // Targets after candidate-list, pin and fallback resolution.
  targets?: Record<string, ModelRef>;
  // One-line notices to publish once the registration is committed.
  warnings?: string[];
  concreteModels?: Record<string, Model<Api>>;
  providerConfig?: any;
};
type ScopedSummaryTarget = {
  alias: string;
  entry: ScopeEntry;
  target: { provider: string; id: string };
  model: any;
  thinkingLevel: SummaryThinkingLevel;
};
type ScopeSnapshot = {
  preset: string;
  entries: Record<string, ScopeEntry>;
  targets: Record<string, ModelRef>;
  candidates: Record<string, ModelRef[]>;
  concreteModels: Record<string, Model<Api>>;
  activePreset: string;
  upgradedPreset?: string;
  rewriteDisabled: boolean;
  providerConfig?: any;
  followModel?: ModelRef;
  selectedModel?: { provider: string; id: string };
  thinkingLevel?: string;
};

const SCOPE_IDS = ["main", "junior", "mid", "senior", "staff", "principal", "reviewer"];

// Reserved internal alias for /tree branch summaries and opt-in context compaction.
// It is resolved and validated per preset like a work alias, but it is never
// added to the selectable work-model list, so it stays hidden from normal
// model selection. Summary events resolve this alias instead of the active
// work alias, so summarization is independent of the selected scoped model.
const SUMMARY_ALIAS = "summary";

// Built-in scope that resolves every alias to the user's manually selected
// model; available with or without any scopeProvider configuration.
const NONE_SCOPE = "none";
const SCOPE_STATE_ENTRY = "scope-provider-state";
const SCOPE_PROMPT_ENTRY = "scope-prompt";
const SCOPE_MODEL_PINS_ENTRY = "scope-model-pins";

// /scope-model value that clears the active preset's pin.
const AUTO_MODEL = "auto";

// Bound on the candidate-provider model list refresh: an unreachable local
// server must not stall session start or a scope switch.
const CANDIDATE_REFRESH_TIMEOUT_MS = 5_000;

// Stub entries so `scoped/<id>` resolves before session_start upgrades them
// from the live registry; upgrade failure fails loud (see session_start).
// Placeholder endpoint for scoped provider configs that have no static
// targets: the streamSimple hook intercepts every request before any HTTP
// happens, and the real registry requires a baseUrl on custom providers.
const STUB_BASE_URL = "http://deskapp.n3x.net:15000/v1";
// Pi prepares the synthetic request before invoking the hook. This non-secret
// value satisfies that check and must never be sent to a concrete provider.
const SCOPED_HOOK_KEY = "local";
const STUB_MODEL = {
  reasoning: true,
  input: ["text"],
  contextWindow: 185000,
  maxTokens: 15000,
  samplingParams: {
    temperature: 1.0,
    top_p: 0.95,
    top_k: 20,
    presence_penalty: 0.0,
    repetition_penalty: 1.0,
  },
  thinkingLevelMap: {
    minimal: "low",
    low: "low",
    medium: "medium",
    high: "xhigh",
    xhigh: "xhigh",
    max: "xhigh",
  },
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

type ScopeChoices = {
  activePreset: string;
  upgradedPreset?: string;
  rewriteDisabled: boolean;
  followModel?: ModelRef;
  modelPins?: Record<string, ModelRef>;
};

// Pi may reuse a factory or load a fresh module for a child. Only the
// owner's committed choices cross that boundary, never a registry or hook.
const shared = globalThis as typeof globalThis & {
  __PI_SCOPE_OWNER__?: ScopeChoices;
  __PI_SCOPE_SEQ__?: number;
};

export default function scopeProvider(pi: any): void {
  shared.__PI_SCOPE_SEQ__ = (shared.__PI_SCOPE_SEQ__ ?? 0) + 1;
  const source = `s${shared.__PI_SCOPE_SEQ__}`;
  const choices: ScopeChoices = {
    activePreset: process.env.PI_SCOPE ?? "go",
    rewriteDisabled: false,
  };
  let parent: ScopeChoices | undefined;
  let closed = false;

  // Per-session model registry used by the streamSimple hook: set on
  // session_start so the hook resolves live target lookups against the registry
  // its own session serves.
  let scopeRegistry: ModelRegistry | undefined;

  // Per-session manager used by the provider hook, which receives no
  // ExtensionContext. session_start binds each extension runtime to its session.
  let scopeSessionManager: any = undefined;

  const state: ScopeMapping & {
    concreteModels: Record<string, Model<Api>>;
  } = {
    preset: choices.activePreset,
    entries: {},
    targets: {},
    candidates: {},
    concreteModels: {},
  };

  // Prompt injection state for this session: the preset whose enable text the
  // transcript holds, and the prompt armed for the next agent turn.
  let activeEnablePreset: string | undefined;
  let pendingScopePrompt:
    | { kind: "transition"; leaving: string; entering: string }
    | { kind: "active" }
    | undefined;

  // Scope notices are custom entries: they render in the transcript but never
  // enter LLM context, so the remap table is never sent to the model.
  pi.registerEntryRenderer("scoped", (entry: any, _options: any, theme: any) => {
    const data = entry.data as { text: string; error?: boolean };
    const styled = data.error
      ? theme.fg("error", data.text)
      : theme.fg("customMessageText", data.text);
    return new Text(styled);
  });
  pi.registerEntryRenderer(SCOPE_STATE_ENTRY, () => new Text(""));
  pi.registerEntryRenderer(SCOPE_MODEL_PINS_ENTRY, () => new Text(""));

  registerScopeStubs(pi);

  pi.on("session_shutdown", () => {
    closed = true;
    if (shared.__PI_SCOPE_OWNER__ === choices) delete shared.__PI_SCOPE_OWNER__;
  });

  pi.on("session_start", async (event: any, ctx: any) => {
    const registry: ModelRegistry = ctx.modelRegistry;
    scopeRegistry = registry;
    scopeSessionManager = ctx.sessionManager;

    // On Pi or pi-subagents bumps, recheck session ownership (Pi 1.10.0,
    // pi-subagents 0.27.0): Pi shuts down the owner before replacing it;
    // agent-runner.ts binds children as headless print startups alongside it.
    // Verify both interactive forks and in-memory children: parentSession can
    // be present on the former and absent on the latter.
    if (ctx.mode === "print" && !ctx.hasUI && event.reason === "startup") {
      parent = shared.__PI_SCOPE_OWNER__;
    }
    const topLevel = !parent;
    const entries = ctx.sessionManager.getEntries();
    const presets = readScopeConfig();
    const restoredPreset = topLevel ? findSavedScopePreset(entries, presets) : undefined;
    const explicitLaunchPreset = process.env.PI_SCOPE;
    const persistLaunchPreset =
      topLevel && !restoredPreset && explicitLaunchPreset &&
      (explicitLaunchPreset === NONE_SCOPE || Boolean(presets[explicitLaunchPreset]));
    const restoreSource = parent ? "parent" : restoredPreset ? "session-state" : "launch";
    choices.activePreset = parent?.activePreset ?? restoredPreset ?? choices.activePreset;
    choices.modelPins = parent ? parent.modelPins : findSavedModelPins(entries);
    if (topLevel) {
      shared.__PI_SCOPE_OWNER__ = choices;
      choices.followModel = latestConcreteModelChange(entries);
    }
    if (parent?.rewriteDisabled) {
      disableScopeRewrites();
      return;
    }
    applyPreset(choices.activePreset);

    const registration =
      state.preset === NONE_SCOPE
        ? prepareNoneRegistration()
        : await prepareScopeRegistration(ctx, state, topLevel);
    if (closed) return;
    const mainTarget =
      state.preset === NONE_SCOPE
        ? followedModel()
        : registration.concreteModels?.main;
    debug(
      `session_start: restore source=${restoreSource} preset="${state.preset}" scoped/main -> ${mainTarget ? `${mainTarget.provider}/${mainTarget.id}` : "<unresolved>"}`,
    );

    if (
      registration.count === 0 ||
      !registration.mainAvailable ||
      !registration.summaryAvailable
    ) {
      const available = availablePresets().join(", ");
      const msg = registration.failure
        ? `scope: ERROR — preset "${state.preset}" ${registration.failure}; scoped provider registration was not changed. Check the provider credentials and reselect the preset with /scope.`
        : !registration.mainAvailable
          ? `scope: ERROR — preset "${state.preset}" has no resolvable scoped/main target; scoped/main requests will fail. Check the scopeProvider settings and models.`
          : !registration.summaryAvailable
            ? `scope: ERROR — preset "${state.preset}" has no resolvable scoped/${SUMMARY_ALIAS} target; compaction and /tree branch summaries would be cancelled. Check the scopeProvider settings and models.`
            : `scope: ERROR — preset "${state.preset}" has no resolvable targets in the model registry (available presets: ${available}); scoped/* model requests will fail. Check the scopeProvider settings and models.`;
      debug(`session_start: ${msg}`);
      publishScopeNote(pi, msg, true);

      return;
    }

    commitScopeRegistration(pi, state, registration);
    if (topLevel) publishScopeWarnings(pi, registration);
    if (!refreshScopedSessionModel(pi, ctx, "session_start")) return;
    if (topLevel) armScopePromptReinject();
    if (state.preset === NONE_SCOPE) {
      const follow = followedModel();
      if (!follow) {
        publishScopeNote(
          pi,
          "scope none: no model selected yet; pick a model with the model picker and sub-agents and summaries will follow it",
        );
      } else if (!registry.find(follow.provider, follow.id)) {
        publishScopeNote(
          pi,
          `scope: ERROR — selected model ${follow.provider}/${follow.id} is not available; pick another model with the model picker`,
          true,
        );
      }
    }
    if (persistLaunchPreset) persistScopePreset(pi, state.preset);
    // Stubs resolve by name too; only a successful upgrade makes reselection a no-op.
    choices.upgradedPreset = state.preset;
    publishScopeStatus(ctx);
  });

  pi.on("session_compact", () => {
    if (!parent) armScopePromptReinject();
  });

  // Manual choices belong to the owner. Children in none scope follow that
  // choice at request time, and scoped selections must not create a cycle.
  pi.on("model_select", (event: any) => {
    if (choices.rewriteDisabled) return;
    if (parent || closed) return;
    const model = event?.model;
    if (
      !model ||
      typeof model.provider !== "string" ||
      typeof model.id !== "string" ||
      model.provider === "scoped"
    )
      return;
    choices.followModel = { provider: model.provider, id: model.id };
    debug(`model_select: scope none follows ${model.provider}/${model.id}`);
  });

  // The prompt is injected through the hook rather than sendMessage so it lands
  // ahead of the next user turn instead of as an eager LLM message.
  pi.on("before_agent_start", () => {
    if (parent || closed) return;
    const content = takeScopePrompt();
    if (!content) return undefined;
    return {
      message: { customType: SCOPE_PROMPT_ENTRY, content, display: true },
    };
  });

  pi.on("session_before_compact", async (event: any, ctx: any) => {
    // Off by default: warm sessions are summarized by the cached-compaction
    // extension through the session's own cached prompt, which a dedicated
    // summary call here would duplicate and then discard.
    if (process.env.PI_SCOPE_SUMMARY_COMPACTION !== "1") return;
    let target: ScopedSummaryTarget | undefined;
    try {
      target = snapshotSummaryTarget(ctx);
      if (!target) return;

      const settings = SettingsManager.create(ctx.cwd, getAgentDir());
      const result = await compact(
        event.preparation,
        target.model,
        undefined,
        undefined,
        event.customInstructions,
        event.signal,
        target.thinkingLevel,
        ctx.modelRegistry.streamSimple.bind(ctx.modelRegistry),
        undefined,
        settings.getRetrySettings(),
      );
      if (event.signal.aborted) return { cancel: true };
      return { compaction: result };
    } catch (error) {
      reportSummaryFailure(pi, "compaction", target, error);
      return { cancel: true };
    }
  });

  pi.on("session_before_tree", async (event: any, ctx: any) => {
    if (
      !event.preparation.userWantsSummary ||
      event.preparation.entriesToSummarize.length === 0
    )
      return;

    let target: ScopedSummaryTarget | undefined;
    try {
      target = snapshotSummaryTarget(ctx);
      if (!target) return;

      const settings = SettingsManager.create(ctx.cwd, getAgentDir());
      const result = await generateBranchSummary(
        event.preparation.entriesToSummarize,
        {
          model: target.model,
          thinkingLevel: target.thinkingLevel,
          streamFn: ctx.modelRegistry.streamSimple.bind(ctx.modelRegistry),
          signal: event.signal,
          customInstructions: event.preparation.customInstructions,
          replaceInstructions: event.preparation.replaceInstructions,
          reserveTokens: settings.getBranchSummarySettings().reserveTokens,
          retry: settings.getRetrySettings(),
        },
      );
      if (event.signal.aborted || result.aborted) return { cancel: true };
      if (result.error) throw new Error(result.error);
      if (result.summary === undefined)
        throw new Error("the concrete target returned no branch summary");

      return {
        summary: {
          summary: result.summary,
          usage: result.usage,
          details: {
            readFiles: result.readFiles ?? [],
            modifiedFiles: result.modifiedFiles ?? [],
          },
        },
      };
    } catch (error) {
      reportSummaryFailure(pi, "branch summary", target, error);
      return { cancel: true };
    }
  });

  /**
   * Resolve, validate and commit a preset's scoped provider, then refresh
   * scoped/main. Throws a user-facing message on failure; the caller rolls
   * back from its snapshot.
   */
  const registerPreset = async (
    name: string,
    next: ScopeMapping,
    ctx: any,
    label: string,
    refresh = true,
    pins = choices.modelPins,
  ): Promise<void> => {
    const registration =
      name === NONE_SCOPE
        ? prepareNoneRegistration()
        : await prepareScopeRegistration(ctx, next, refresh, pins);
    if (closed) return;

    if (
      name !== NONE_SCOPE &&
      (registration.count === 0 ||
        !registration.mainAvailable ||
        !registration.summaryAvailable)
    ) {
      const available = availablePresets().join(", ");
      const msg = registration.failure
        ? `scope: ERROR — preset "${name}" ${registration.failure}; scoped provider registration was not changed. Check the provider credentials.`
        : !registration.mainAvailable
          ? `scope: ERROR — preset "${name}" has no resolvable scoped/main target; scoped/main requests will fail. Check the scopeProvider settings and models.`
          : !registration.summaryAvailable
            ? `scope: ERROR — preset "${name}" has no resolvable scoped/${SUMMARY_ALIAS} target; compaction and /tree branch summaries would be cancelled. Check the scopeProvider settings and models.`
            : `scope: ERROR — preset "${name}" has no resolvable targets in the model registry (available presets: ${available}); scoped/* model requests will fail. Check the scopeProvider settings and models.`;
      throw new Error(msg);
    }

    commitScopeRegistration(pi, next, registration);
    if (!refreshScopedSessionModel(pi, ctx, label, false)) {
      throw new Error(
        `scope: ERROR — preset "${name}" could not refresh the selected scoped alias entry; scoped requests will fail. Check the scopeProvider settings and models.`,
      );
    }
    publishScopeWarnings(pi, registration);
  };

  const reportRewriteDisabled = (): void => {
    publishScopeNote(
      pi,
      "scope: ERROR — scoped alias resolution is disabled because provider rollback failed. Restart the session before switching presets.",
      true,
    );
  };

  // Serialize mutations, not model requests or time spent in a picker.
  let pendingChange = Promise.resolve();
  function enqueueChange(change: () => Promise<void>): Promise<void> {
    const result = pendingChange.then(() => {
      if (closed) return;
      if (choices.rewriteDisabled) return reportRewriteDisabled();
      return change();
    });
    // A failed command still reports its error to its caller.
    pendingChange = result.catch(() => {});
    return result;
  }

  const switchScope = async (name: string, ctx: any): Promise<void> => {
    if (name === state.preset && choices.upgradedPreset === name) {
      publishScopeNote(pi, `already on preset "${name}"`);

      return;
    }

    const previous = snapshotScope(ctx);
    const next = buildPreset(name);
    if (!next) {
      publishScopeNote(
        pi,
        `unknown preset "${name}" (available: ${availablePresets().join(", ")})`,
        true,
      );
      return;
    }

    let publishedStatus = false;
    try {
      await registerPreset(name, next, ctx, `/scope ${name}`);

      if (closed) return;
      if (name === NONE_SCOPE)
        await establishFollowModel(pi, ctx, previous.concreteModels?.main);

      if (closed) return;
      publishScopeStatus(ctx);
      publishedStatus = true;
      persistScopePreset(pi, name);
      choices.activePreset = name;
      choices.upgradedPreset = state.preset;
      armScopePromptTransition(previous.preset, name);
    } catch (error) {
      if (closed) return;
      const failure = error instanceof Error ? error.message : String(error);
      const rollbackFailure = restoreScope(pi, ctx, previous);
      if (publishedStatus) {
        ctx.ui.setStatus("scope", previous.upgradedPreset ? `scope:${previous.preset}` : undefined);
      }
      const content = rollbackFailure
        ? `scope: ERROR — switching to preset "${name}" failed: ${failure}; rollback failed: ${rollbackFailure}. Check the scopeProvider settings and restart the session.`
        : previous.upgradedPreset
          ? `${failure}\nscope: previous preset "${previous.preset}" restored; alias resolution remains on its targets.`
          : failure;
      debug(`/scope ${name}: ${content}`);
      publishScopeNote(pi, content, true);
      return;
    }

    publishScopeNote(pi, `scope preset: ${name}`);
  };

  const scopeSelectorItems = (): FuzzySelectorItem[] =>
    availablePresets().map((value) => ({ value, label: value }));

  const selectScope = async (
    ctx: any,
    initialSearchInput = "",
  ): Promise<void> => {
    const items = scopeSelectorItems();

    const selected = await selectFuzzyItem(ctx, "Select scope:", items, {
      initialSearchInput,
      initialSelectedValue: state.preset,
    });
    if (selected === undefined) return;

    await enqueueChange(() => switchScope(selected, ctx));
  };

  pi.registerShortcut("ctrl+shift+z", {
    description: "Select scope",
    handler: selectScope,
  });

  pi.registerCommand("scope", {
    description:
      "Select a preset with /scope, or switch directly with /scope <preset>",
    getArgumentCompletions: (prefix: string) => {
      const matches = filterFuzzyItems(scopeSelectorItems(), prefix);
      if (matches.length === 0) return null;

      return matches.map(({ value, label, description }) => ({
        value,
        label: label ?? value,
        description,
      }));
    },
    handler: async (args: string, ctx: any) => {
      const name = args.trim();
      const items = scopeSelectorItems();

      if (items.some((item) => item.value === name)) {
        await enqueueChange(() => switchScope(name, ctx));
        return;
      }

      if (!ctx.hasUI) {
        throw new Error(
          "/scope requires interactive UI when no exact preset is provided",
        );
      }

      await selectScope(ctx, name);
    },
  });

  /** Pinnable choices: "auto", then every model served by the candidate providers. */
  const modelSelectorItems = (registry: any): FuzzySelectorItem[] => {
    const providers = new Set(candidateProviders(state));
    const served = registry
      ? registry.getAll().filter((model: any) => providers.has(model.provider))
      : [];

    return [
      { value: AUTO_MODEL, label: AUTO_MODEL, description: "use the preset's model list" },
      ...served.map((model: any) => ({
        value: `${model.provider}/${model.id}`,
        label: `${model.provider}/${model.id}`,
        description: model.name,
      })),
    ];
  };

  /** Pin (or with "auto", unpin) the active preset's list entries to a served model. */
  const pinModel = async (value: string, ctx: any): Promise<void> => {
    const preset = state.preset;
    const next = buildPreset(preset);
    const ref = value === AUTO_MODEL ? undefined : parseModelRef(value);
    if (!next || (value !== AUTO_MODEL && !ref)) {
      publishScopeNote(pi, `scope model: cannot pin "${value}" on preset "${preset}"`, true);
      return;
    }

    const previous = snapshotScope(ctx);
    const pins = { ...choices.modelPins };
    if (ref) pins[preset] = ref;
    else delete pins[preset];

    try {
      // The command handler refreshed the candidate providers already.
      await registerPreset(preset, next, ctx, `/scope-model ${value}`, false, pins);
      if (closed) return;
      persistModelPins(pi, pins);
      choices.modelPins = pins;
    } catch (error) {
      if (closed) return;
      const failure = error instanceof Error ? error.message : String(error);
      const rollbackFailure = restoreScope(pi, ctx, previous);
      const content = rollbackFailure
        ? `scope: ERROR — pinning ${value} on preset "${preset}" failed: ${failure}; rollback failed: ${rollbackFailure}. Restart the session.`
        : `${failure}\nscope: previous model selection of preset "${preset}" restored.`;
      debug(`/scope-model ${value}: ${content}`);
      publishScopeNote(pi, content, true);
      return;
    }

    const main = state.targets.main;
    publishScopeNote(
      pi,
      ref
        ? `scope model: ${value} pinned for preset "${preset}"`
        : `scope model: automatic for preset "${preset}" (scoped/main -> ${main.provider}/${main.id})`,
    );
  };

  pi.registerCommand("scope-model", {
    description:
      "Pin the active preset's model lists to a served model with /scope-model, or /scope-model auto to unpin",
    getArgumentCompletions: (prefix: string) => {
      const matches = filterFuzzyItems(modelSelectorItems(scopeRegistry), prefix);
      if (matches.length === 0) return null;

      return matches.map(({ value, label, description }) => ({
        value,
        label: label ?? value,
        description,
      }));
    },
    handler: async (args: string, ctx: any) => {
      const name = args.trim();
      let picker: { preset: string; items: FuzzySelectorItem[] } | undefined;
      await enqueueChange(async () => {
        if (state.preset === NONE_SCOPE || Object.keys(state.candidates).length === 0) {
          publishScopeNote(pi, `scope model: preset "${state.preset}" has no model list to pick from`);
          return;
        }
        await refreshCandidateProviders(ctx, state);
        if (closed) return;
        const items = modelSelectorItems(ctx.modelRegistry);
        if (items.some((item) => item.value === name)) {
          await pinModel(name, ctx);
        } else if (ctx.hasUI) {
          picker = { preset: state.preset, items };
        } else {
          throw new Error(
            `/scope-model requires interactive UI when no served model or "${AUTO_MODEL}" is provided`,
          );
        }
      });
      if (!picker || closed) return;

      const { preset, items } = picker;
      const pin = choices.modelPins?.[preset];
      const selected = await selectFuzzyItem(ctx, "Select scope model:", items, {
        initialSearchInput: name,
        initialSelectedValue: pin ? `${pin.provider}/${pin.id}` : AUTO_MODEL,
      });
      if (selected === undefined) return;

      await enqueueChange(async () => {
        if (state.preset === preset) await pinModel(selected, ctx);
      });
    },
  });

  function followedModel(): ModelRef | undefined {
    return parent ? parent.followModel : choices.followModel;
  }

  /** The live conversation's session id, or undefined before session startup. */
  function conversationSessionId(): string | undefined {
    return scopeSessionManager?.getSessionId?.() ?? undefined;
  }

  /**
   * Add semantic session identity to a delegated scoped request.
   *
   * Provider adapters own any wire representation. Caller identity remains
   * authoritative, and request options are copied only when an id is added.
   */
  function withConversationSessionId(
    options: ModelsSimpleStreamOptions,
  ): ModelsSimpleStreamOptions {
    if (options.sessionId !== undefined) return options;
    const sessionId = conversationSessionId();
    return sessionId ? { ...options, sessionId } : options;
  }

  /** Load the requested preset before upgrading the startup stubs. */
  function applyPreset(name: string): boolean {
    const mapping = buildPreset(name);
    if (!mapping) return false;
    state.preset = mapping.preset;
    state.entries = mapping.entries;
    state.targets = mapping.targets;
    state.candidates = mapping.candidates;
    return true;
  }

  /** Resolve the scoped alias and return Pi's native stream for the concrete model. */
  function streamScopedModel(
    model: Model<Api>,
    context: Context,
    options?: ModelsSimpleStreamOptions,
  ): AssistantMessageEventStream {
    const alias = model.id;
    if (choices.rewriteDisabled || parent?.rewriteDisabled) {
      throw new Error(`scoped/${alias}: provider rollback failed; restart the session`);
    }
    if (process.env.PI_SCOPE_REWRITE === "0") {
      throw new Error(`scoped/${alias}: alias resolution is disabled by PI_SCOPE_REWRITE=0; choose a concrete model`);
    }

    const target = state.targets[alias];
    if (target?.provider === "scoped") {
      throw new Error(
        `scoped/${alias} targets scoped/${target.id}: a scoped alias cannot resolve to another scoped alias`,
      );
    }

    const registry = scopeRegistry;
    const concrete = state.preset === NONE_SCOPE
      ? resolveFollowedModel(alias, registry)
      : state.concreteModels[alias];
    if (!registry || !concrete) {
      throw new Error(`scoped/${alias}: no resolved target; check the scopeProvider settings and models`);
    }

    debug(
      `streamSimple[${source}]: scoped/${alias} -> ${concrete.provider}/${concrete.id} (preset=${state.preset})`,
    );
    // The outer scoped request has already been prepared. Its auth fields may
    // include injected credentials, so resolve all three afresh for the target.
    const {
      apiKey: _apiKey,
      headers: _headers,
      env: _env,
      ...requestOptions
    } = options ?? {};
    return registry.streamSimple(
      concrete,
      context,
      withConversationSessionId(requestOptions),
    );
  }

  /** Look up the current manual selection for a request in the none scope. */
  function resolveFollowedModel(alias: string, registry?: ModelRegistry): Model<Api> {
    const follow = followedModel();
    if (!follow) {
      throw new Error(
        `scoped/${alias}: scope none has no selected model yet; pick a model with the model picker and sub-agents and summaries will follow it`,
      );
    }
    if (!registry) {
      throw new Error(
        `scoped/${alias}: scope none cannot resolve the selected model before session start`,
      );
    }
    const concrete = registry.find(follow.provider, follow.id);
    if (!concrete) {
      throw new Error(
        `scoped/${alias}: selected model ${follow.provider}/${follow.id} is not available; pick another model with the model picker`,
      );
    }
    return concrete;
  }

  /** Stub-shaped scoped provider config: present and dispatching to the hook, with no targets. */
  function stubProviderConfig(name: string, modelNames: (id: string) => string): any {
    return {
      name,
      baseUrl: STUB_BASE_URL,
      api: "openai-completions",
      apiKey: SCOPED_HOOK_KEY,
      streamSimple: streamScopedModel,
      models: SCOPE_IDS.map((id) => ({ id, name: modelNames(id), ...STUB_MODEL })),
    };
  }

  /** Register the stub entries so `scoped/<id>` resolves at startup. */
  function registerScopeStubs(pi: any): void {
    // Stubs have no resolved targets: reject requests until session_start
    // commits the target snapshot.
    pi.registerProvider(
      "scoped",
      stubProviderConfig(
        "Scoped",
        (id) => scopedModelName(id, `scoped/${id} (preset stub, upgraded at session start)`),
      ),
    );
    debug("factory: registered scoped stubs");
  }

  /**
   * Prepare a provider replacement without changing committed scope state.
   * With `refresh`, the model lists of the providers the candidate lists name
   * are re-fetched first, so newly served models are seen without a restart.
   */
  async function prepareScopeRegistration(
    ctx: any,
    mapping: ScopeMapping,
    refresh: boolean,
    pins = choices.modelPins,
  ): Promise<ScopeRegistration> {
    if (refresh) await refreshCandidateProviders(ctx, mapping);
    const resolution = resolveTargets(ctx.modelRegistry, mapping, pins);
    const targets = resolution.targets;

    const concreteModels: Record<string, Model<Api>> = {};
    const models: any[] = [];
    let mainAvailable = false;
    for (const id of SCOPE_IDS) {
      const entry = mapping.entries[id];
      const target = targets[id];
      if (!entry || !target) continue;
      const m = ctx.modelRegistry.find(target.provider, target.id);
      if (!m) {
        debug(
          `prepareScopeRegistration: target ${target.provider}/${target.id} not found in registry (skipping scoped/${id})`,
        );
        continue;
      }
      if (id === "main") mainAvailable = true;
      concreteModels[id] = m;
      debug(
        `prepareScopeRegistration: scoped/${id} <- ${m.provider}/${m.id} api=${m.api}`,
      );

      // No per-model api: the alias inherits the provider-level api so the
      // composed provider dispatches every alias to the streamSimple hook,
      // regardless of the target's own api. The concrete snapshot (m) keeps
      // its real api for the delegated target provider.
      models.push({
        id,
        name: scopedModelName(id, m.name),
        baseUrl: m.baseUrl,
        reasoning: m.reasoning,
        thinkingLevelMap: m.thinkingLevelMap,
        input: m.input,
        cost: m.cost,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        samplingParams: m.samplingParams,
        compat: m.compat,
      });
    }
    // The internal summary target is validated alongside the work aliases so a
    // misconfigured preset fails registration clearly instead of silently
    // routing compaction or branch summaries at summary time. It is never added
    // to `models`, so scoped/summary stays out of normal model selection.
    const summaryEntry = mapping.entries[SUMMARY_ALIAS];
    const summaryTarget = targets[SUMMARY_ALIAS];
    let summaryAvailable = false;
    if (summaryEntry && summaryTarget) {
      const summaryModel = ctx.modelRegistry.find(
        summaryTarget.provider,
        summaryTarget.id,
      );
      if (summaryModel) {
        summaryAvailable = true;
        debug(
          `prepareScopeRegistration: scoped/${SUMMARY_ALIAS} <- ${summaryModel.provider}/${summaryModel.id} api=${summaryModel.api}`,
        );
      } else {
        debug(
          `prepareScopeRegistration: scoped/${SUMMARY_ALIAS} target ${summaryTarget.provider}/${summaryTarget.id} not found in registry`,
        );
      }
    } else {
      debug(
        `prepareScopeRegistration: preset has no scoped/${SUMMARY_ALIAS} entry`,
      );
    }

    if (models.length === 0) {
      debug("prepareScopeRegistration: no resolvable targets");
      return { count: 0, mainAvailable, summaryAvailable };
    }
    if (!mainAvailable) {
      debug("prepareScopeRegistration: scoped/main target is not resolvable");
      return { count: 0, mainAvailable, summaryAvailable };
    }

    const failure = await validateTargetCredentials(
      ctx.modelRegistry,
      targets.main,
      concreteModels,
    );
    if (failure) {
      return { count: 0, mainAvailable, summaryAvailable, failure };
    }

    debug(
      `prepareScopeRegistration: preset="${mapping.preset}" models=[${models.map((x) => x.id).join(",")}] summary=${summaryAvailable}`,
    );
    return {
      count: models.length,
      mainAvailable,
      summaryAvailable,
      targets,
      warnings: resolution.warnings,
      concreteModels,
      providerConfig: {
        name: "Scoped",
        // The composed scoped provider only dispatches to the hook while the
        // model's api matches the provider-level api.
        api: "openai-completions",
        apiKey: SCOPED_HOOK_KEY,
        streamSimple: streamScopedModel,
        models,
      },
    };
  }

  /**
   * Resolve each alias of a mapping to a concrete target. Fixed entries keep
   * their configured model. Candidate-list entries use the preset's
   * /scope-model pin when it is available, else their first candidate present
   * in the registry, else any model of their first candidate's provider.
   */
  function resolveTargets(
    registry: any,
    mapping: ScopeMapping,
    pins: ScopeChoices["modelPins"],
  ): { targets: Record<string, ModelRef>; warnings: string[] } {
    const isServed = (ref: ModelRef) => Boolean(registry.find(ref.provider, ref.id));
    const pin = pins?.[mapping.preset];
    const pinned = pin && isServed(pin) ? pin : undefined;

    const targets: Record<string, ModelRef> = {};
    const fallbacks = new Map<string, string[]>();
    for (const [alias, configured] of Object.entries(mapping.targets)) {
      const candidates = mapping.candidates[alias];
      if (!candidates) {
        targets[alias] = configured;
        continue;
      }
      if (pinned) {
        targets[alias] = pinned;
        continue;
      }

      const listed = candidates.find(isServed);
      if (listed) {
        targets[alias] = listed;
        continue;
      }

      // Unresolvable when the provider serves nothing: the first candidate
      // stays as the target so the registration reports it as missing.
      const fallback = registry
        .getAll()
        .find((model: any) => model.provider === candidates[0].provider);
      if (!fallback) {
        targets[alias] = candidates[0];
        continue;
      }
      targets[alias] = { provider: fallback.provider, id: fallback.id };
      const key = `${fallback.provider}/${fallback.id}`;
      fallbacks.set(key, [...(fallbacks.get(key) ?? []), alias]);
    }

    const warnings: string[] = [];
    const hasCandidates = Object.keys(mapping.candidates).length > 0;
    if (pin && !pinned && hasCandidates) {
      warnings.push(
        `scope: pinned model ${pin.provider}/${pin.id} is not available; preset "${mapping.preset}" uses its model list (/scope-model to pick another)`,
      );
    }
    if (fallbacks.size > 0) {
      const used = [...fallbacks]
        .map(([model, aliases]) => `${model} for ${aliases.join(", ")}`)
        .join("; ");
      warnings.push(
        `scope: preset "${mapping.preset}" has none of its listed models available; using ${used}`,
      );
    }
    for (const warning of warnings) debug(`resolveTargets: ${warning}`);

    return { targets, warnings };
  }

  /**
   * Register the none scope: the aliases exist without static targets, and the
   * stream hook resolves each request to the selected model.
   */
  function prepareNoneRegistration(): ScopeRegistration {
    debug(`prepareNoneRegistration: models=[${SCOPE_IDS.join(",")}] (follows the selected model)`);
    return {
      count: SCOPE_IDS.length,
      mainAvailable: true,
      summaryAvailable: true,
      concreteModels: {},
      providerConfig: stubProviderConfig(
        "Scoped (none)",
        (id) => scopedModelName(id, "Selected model (none scope)"),
      ),
    };
  }

  /** Atomically publish a prepared provider and its matching scope mapping. */
  function commitScopeRegistration(
    pi: any,
    mapping: ScopeMapping,
    registration: ScopeRegistration,
  ): void {
    if (!registration.providerConfig)
      throw new Error("scope registration was not prepared for commit");
    pi.registerProvider("scoped", registration.providerConfig);
    state.preset = mapping.preset;
    state.entries = mapping.entries;
    state.targets = registration.targets ?? mapping.targets;
    state.candidates = mapping.candidates;
    state.concreteModels = registration.concreteModels ?? {};
  }

  /** Snapshot the preset's dedicated summary target before asynchronous resolution begins. */
  function snapshotSummaryTarget(ctx: any): ScopedSummaryTarget | undefined {
    const aliasModel = ctx.model;
    // The none scope has no static summary target: summaries follow the
    // selected model at the session's current thinking level. In none scope
    // the session model is usually concrete (entry unscopes it), so this check
    // runs before the scoped-session gate.
    if (state.preset === NONE_SCOPE) {
      const follow = followedModel();
      if (!follow) {
        throw new Error(
          `scope none has no selected model for ${SUMMARY_ALIAS}; pick a model with the model picker`,
        );
      }
      const followed = ctx.modelRegistry.find(follow.provider, follow.id);
      if (!followed) {
        throw new Error(
          `selected model ${follow.provider}/${follow.id} is unavailable for ${SUMMARY_ALIAS}`,
        );
      }
      return {
        alias: SUMMARY_ALIAS,
        entry: { model: `${follow.provider}/${follow.id}` },
        target: { provider: follow.provider, id: follow.id },
        model: { ...followed },
        thinkingLevel: ctx.thinkingLevel as SummaryThinkingLevel,
      };
    }

    // Direct non-scoped sessions keep Pi's native summary behavior.
    if (!aliasModel || aliasModel.provider !== "scoped") return undefined;

    // Scope-provider's compaction path is opt-in (PI_SCOPE_SUMMARY_COMPACTION);
    // when enabled, scoped sessions summarize through the preset's dedicated
    // target, independent of the active work alias. A missing or unavailable
    // target fails the summary rather than falling back to the work model.
    const alias = SUMMARY_ALIAS;
    const entry = state.entries[alias];
    const target = state.targets[alias];
    if (!entry || !target) {
      throw new Error(
        `preset "${state.preset}" has no scoped/${alias} target; check the scopeProvider settings`,
      );
    }

    if (target.provider === "scoped") {
      throw new Error("scoped/summary must target a concrete model");
    }
    const model = ctx.modelRegistry.find(target.provider, target.id);
    if (!model) {
      throw new Error(
        `concrete target ${target.provider}/${target.id} is unavailable`,
      );
    }

    return {
      alias,
      entry: { ...entry },
      target: { ...target },
      model: { ...model },
      thinkingLevel: (entry.thinking ??
        ctx.thinkingLevel) as SummaryThinkingLevel,
    };
  }

  function reportSummaryFailure(
    pi: any,
    operation: string,
    target: ScopedSummaryTarget | undefined,
    error: unknown,
  ): void {
    const concrete =
      state.preset === NONE_SCOPE
        ? "the followed model (scope none)"
        : target
          ? `${target.target.provider}/${target.target.id}`
          : "the configured scoped target";
    const detail = error instanceof Error ? error.message : String(error);
    try {
      publishScopeNote(
        pi,
        `scope: ERROR — ${operation} with ${concrete} failed: ${detail}. Check the target model and credentials, then retry.`,
        true,
      );
    } catch (reportError) {
      const reportDetail =
        reportError instanceof Error ? reportError.message : String(reportError);
      debug(
        `${operation}: could not report failure for ${concrete}: ${reportDetail}; original failure: ${detail}`,
      );
    }
  }

  /** Capture all mutable scope state before a provider replacement. */
  function snapshotScope(ctx: any): ScopeSnapshot {
    const model = ctx.model;

    return {
      preset: state.preset,
      entries: { ...state.entries },
      targets: { ...state.targets },
      candidates: { ...state.candidates },
      concreteModels: { ...state.concreteModels },
      activePreset: choices.activePreset,
      upgradedPreset: choices.upgradedPreset,
      rewriteDisabled: choices.rewriteDisabled,
      providerConfig: ctx.modelRegistry.getRegisteredProviderConfig("scoped"),
      followModel: choices.followModel,
      selectedModel:
        model &&
        typeof model.provider === "string" &&
        typeof model.id === "string"
          ? { provider: model.provider, id: model.id }
          : undefined,
      thinkingLevel:
        typeof ctx.thinkingLevel === "string" ? ctx.thinkingLevel : undefined,
    };
  }

  /**
   * Disable scoped requests when the provider registry cannot be restored safely.
   */
  function disableScopeRewrites(): void {
    state.entries = {};
    state.targets = {};
    state.candidates = {};
    state.concreteModels = {};
    choices.rewriteDisabled = true;
  }

  /** Restore this runner and registry to the previous scope. */
  function restoreScope(
    pi: any,
    ctx: any,
    snapshot: ScopeSnapshot,
  ): string | undefined {
    try {
      if (snapshot.providerConfig) {
        pi.registerProvider("scoped", snapshot.providerConfig);
      } else {
        ctx.modelRegistry.unregisterProvider("scoped");
      }

      const restoredMain = ctx.modelRegistry.find("scoped", "main");
      if (snapshot.providerConfig ? !restoredMain : restoredMain) {
        throw new Error(
          "the previous scoped provider did not restore its expected scoped/main entry",
        );
      }
      if (snapshot.selectedModel?.provider === "scoped") {
        const current = ctx.model;
        if (
          !current ||
          current.provider !== snapshot.selectedModel.provider ||
          current.id !== snapshot.selectedModel.id
        ) {
          throw new Error(
            `the previous selected model ${snapshot.selectedModel.provider}/${snapshot.selectedModel.id} could not be restored`,
          );
        }
      }
      if (snapshot.thinkingLevel !== undefined)
        pi.setThinkingLevel(snapshot.thinkingLevel);
    } catch (error) {
      disableScopeRewrites();
      const detail = error instanceof Error ? error.message : String(error);
      return `provider registry restoration failed: ${detail}; scoped alias resolution was disabled and the session must be restarted`;
    }

    state.preset = snapshot.preset;
    state.entries = snapshot.entries;
    state.targets = snapshot.targets;
    state.candidates = snapshot.candidates;
    state.concreteModels = snapshot.concreteModels;
    choices.followModel = snapshot.followModel;
    choices.activePreset = snapshot.activePreset;
    choices.upgradedPreset = snapshot.upgradedPreset;
    choices.rewriteDisabled = snapshot.rewriteDisabled;
    return undefined;
  }

  /**
   * Verify that provider re-registration refreshed the session's scoped alias
   * entry, then apply that alias's configured thinking level. Concrete models
   * are intentionally not changed.
   */
  function refreshScopedSessionModel(
    pi: any,
    ctx: any,
    label: string,
    report = true,
  ): boolean {
    const cur = ctx.model;
    if (!cur || cur.provider !== "scoped") {
      debug(
        `${label}: session model ${cur ? cur.provider + "/" + cur.id : "none"} is not scoped, left untouched`,
      );
      return true;
    }

    const alias = cur.id as string;
    const entry = state.entries[alias];
    const target = state.targets[alias];
    // registerProvider refreshes the session's current model by its stable
    // provider/id identity; changing it to the concrete target would disable
    // future preset refreshes.
    const refreshed = ctx.modelRegistry.find("scoped", alias);
    if (!refreshed) {
      const msg = `scope: ERROR — session is on scoped/${alias} but the refreshed scoped/${alias} entry is unavailable (target ${target ? `${target.provider}/${target.id}` : "<unset>"}); scoped/${alias} requests will fail. Check the scopeProvider settings.`;
      debug(`${label}: ${msg}`);
      if (report) publishScopeNote(pi, msg, true);
      return false;
    }

    if (entry?.thinking) pi.setThinkingLevel(entry.thinking);
    debug(
      `${label}: refreshed scoped/${alias} -> ${target ? `${target.provider}/${target.id}` : "<unset>"} thinking=${entry?.thinking ?? "unchanged"}`,
    );
    return true;
  }

  /** Publish the compact Powerline status for the active preset. */
  function publishScopeStatus(ctx: any): void {
    ctx.ui.setStatus("scope", `scope:${state.preset}`);
  }

  /** Arm the leaving/entering prompt pair for the next agent turn after a switch. */
  function armScopePromptTransition(previous: string, entering: string): void {
    pendingScopePrompt = {
      kind: "transition",
      leaving: activeEnablePreset ?? previous,
      entering,
    };
  }

  /** Arm a re-inject of the active preset's enable prompt for the next agent turn. */
  function armScopePromptReinject(): void {
    if (pendingScopePrompt?.kind === "transition") return;
    pendingScopePrompt = { kind: "active" };
  }

  /**
   * Consume the armed prompt and return the text to inject, or undefined when the
   * armed transition has nothing to say. Records the preset whose enable text the
   * transcript now holds so a later switch to another preset emits its disable text.
   */
  function takeScopePrompt(): string | undefined {
    const pending = pendingScopePrompt;
    pendingScopePrompt = undefined;
    if (!pending) return undefined;

    const active = pending.kind === "transition" ? pending.entering : state.preset;
    const parts: string[] = [];
    if (pending.kind === "transition" && pending.leaving !== pending.entering) {
      const disable = scopePromptText(pending.leaving, "disable");
      if (disable) parts.push(disable);
    }
    const enable = scopePromptText(active, "enable");
    if (enable) parts.push(enable);
    activeEnablePreset = enable ? active : undefined;

    return parts.length > 0 ? parts.join("\n\n") : undefined;
  }

  /**
   * Enter the none scope from the session's current model: a session still on
   * scoped/main is unscoped to the concrete model its preset resolved it to,
   * and an already-concrete session keeps its model; both become the followed
   * model so the manual selection starts where the session stands.
   */
  async function establishFollowModel(
    pi: any,
    ctx: any,
    previousMain: { provider: string; id: string } | undefined,
  ): Promise<void> {
    const current = ctx.model;
    if (
      current &&
      typeof current.provider === "string" &&
      current.provider !== "scoped" &&
      typeof current.id === "string"
    ) {
      choices.followModel = { provider: current.provider, id: current.id };
      debug(
        `entering none: following the session's selected model ${current.provider}/${current.id}`,
      );
      return;
    }
    if (current?.provider === "scoped" && current?.id === "main" && previousMain) {
      const concrete = ctx.modelRegistry.find(
        previousMain.provider,
        previousMain.id,
      );
      if (!concrete) {
        publishScopeNote(
          pi,
          `scope: ERROR — scope none could not unscope scoped/main: ${previousMain.provider}/${previousMain.id} is no longer available${followedModelNote()}`,
          true,
        );
        return;
      }
      let switched = false;
      try {
        switched = await pi.setModel(concrete);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        debug(`entering none: setModel failed: ${detail}`);
      }
      if (switched) {
        choices.followModel = {
          provider: concrete.provider,
          id: concrete.id,
        };
        debug(
          `entering none: unscoped scoped/main -> ${concrete.provider}/${concrete.id}`,
        );
        return;
      }
      publishScopeNote(
        pi,
        `scope: ERROR — scope none could not switch the session to ${concrete.provider}/${concrete.id}${followedModelNote()}`,
        true,
      );
      return;
    }

    // The session is on another scoped alias (or no model): the followed model
    // stays as is and scoped requests fail with a clear pick-a-model error.
  }

  /** The entry-failure advice: keep following an available picked model, else ask for a pick. */
  function followedModelNote(): string {
    const follow = followedModel();
    if (follow && scopeRegistry?.find(follow.provider, follow.id)) {
      return `; scoped requests keep following ${follow.provider}/${follow.id} until you pick a model`;
    }
    return "; pick a model with the model picker";
  }
}

function debug(msg: string): void {
  const file = process.env.PI_SCOPE_LOG;
  if (!file) return;
  try {
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {
    // Optional diagnostics must never prevent routing or mask provider errors.
  }
}

function readScopeConfig(): Record<string, ScopePreset> {
  const file = path.join(getAgentDir(), "settings.json");
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as {
    scopeProvider?: Record<string, ScopePreset>;
  };
  return raw.scopeProvider ?? {};
}

/** Trimmed prompt text configured for a preset, or undefined when unusable. */
function scopePromptText(
  preset: string,
  kind: keyof ScopePrompt,
): string | undefined {
  // The built-in none scope shadows any user preset of the same name.
  if (preset === NONE_SCOPE) return undefined;
  const value = readScopeConfig()[preset]?.prompt?.[kind];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Find the newest persisted scope preset that remains configured. */
export function findSavedScopePreset(
  entries: readonly unknown[],
  presets: Record<string, ScopePreset>,
): string | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index] as any;
    if (
      entry?.type === "custom" &&
      entry.customType === SCOPE_STATE_ENTRY &&
      typeof entry.data?.preset === "string" &&
      (entry.data.preset === NONE_SCOPE || presets[entry.data.preset])
    )
      return entry.data.preset;
  }
  return undefined;
}

/** Build a preset mapping without publishing it as committed scope state. */
function buildPreset(name: string): ScopeMapping | undefined {
  if (name === NONE_SCOPE) {
    // Built-in scope: no config entry, no static targets.
    return { preset: NONE_SCOPE, entries: {}, targets: {}, candidates: {} };
  }
  const cfg = readScopeConfig();
  const preset = cfg[name];
  if (!preset) {
    debug(
      `buildPreset: preset "${name}" not found in scopeProvider (available: ${Object.keys(cfg).join(", ")})`,
    );
    return undefined;
  }

  const mapping: ScopeMapping = {
    preset: name,
    entries: {},
    targets: {},
    candidates: {},
  };
  const table: Array<[string, ScopeEntry]> = [
    ["scoped/main", preset.main],
    ...Object.entries(preset.remap),
  ];
  for (const [key, entry] of table) {
    const bare = key.split("/").pop() as string;
    const refs = parseModelRefs(entry?.model);
    if (!bare || refs.length === 0) {
      debug(`buildPreset: bad entry "${key}" -> ${JSON.stringify(entry?.model)}`);
      continue;
    }

    mapping.entries[bare] = entry;
    mapping.targets[bare] = refs[0];
    if (Array.isArray(entry.model)) mapping.candidates[bare] = refs;
  }
  debug(
    `buildPreset: resolved preset "${name}" (main -> ${JSON.stringify(preset.main?.model)})`,
  );
  return mapping;
}

/** Parse a `provider/id` string or candidate list, dropping malformed items. */
function parseModelRefs(model: unknown): ModelRef[] {
  const items = Array.isArray(model) ? model : [model];
  const refs: ModelRef[] = [];
  for (const item of items) {
    const ref = typeof item === "string" ? parseModelRef(item) : undefined;
    if (ref) refs.push(ref);
    else debug(`parseModelRefs: ignoring malformed model ${JSON.stringify(item)}`);
  }
  return refs;
}

/** Parse one `provider/id` reference; the id may itself contain slashes. */
function parseModelRef(value: string): ModelRef | undefined {
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1) return undefined;
  return { provider: value.slice(0, slash), id: value.slice(slash + 1) };
}

/** Validate the main provider key and one work model per distinct provider.
 * Discard successful auth results so Pi prepares credentials again at dispatch.
 */
async function validateTargetCredentials(
  registry: ModelRegistry,
  main: ModelRef,
  concreteModels: Record<string, Model<Api>>,
): Promise<string | undefined> {
  try {
    if (!(await registry.getApiKeyForProvider(main.provider))) {
      return `no credentials resolved for ${main.provider}/${main.id}`;
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return `could not resolve credentials for ${main.provider}/${main.id}: ${detail}`;
  }

  const checked = new Set<string>();
  const failures: string[] = [];
  for (const model of Object.values(concreteModels)) {
    if (checked.has(model.provider)) continue;
    checked.add(model.provider);

    try {
      // Pi's compatibility lookup can succeed with headers alone even when
      // prepareRequest would reject the provider. Main was checked above.
      if (model.provider !== main.provider && !(await registry.getProviderAuth(model.provider))) {
        failures.push(`${model.provider} (not configured)`);
        continue;
      }
      const auth = await registry.getApiKeyAndHeaders(model);
      if (!auth.ok) failures.push(`${model.provider} (${auth.error})`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      failures.push(`${model.provider} (${detail})`);
    }
  }
  if (failures.length > 0) {
    return `could not resolve target credentials: ${failures.join(", ")}`;
  }
}

/**
 * Re-fetch the model lists of the providers named by a mapping's candidate
 * lists, bounded by a timeout. Failures keep the current registry contents.
 */
async function refreshCandidateProviders(
  ctx: any,
  mapping: ScopeMapping,
): Promise<void> {
  const providers = candidateProviders(mapping);
  if (providers.length === 0) return;

  const signal = AbortSignal.timeout(CANDIDATE_REFRESH_TIMEOUT_MS);
  // The race bounds the wait even if a provider ignores the abort signal.
  const timeout = new Promise<"timeout">((resolve) =>
    signal.addEventListener("abort", () => resolve("timeout"), { once: true }),
  );
  try {
    const result = await Promise.race([
      ctx.modelRegistry.refresh({ providers, allowNetwork: true, force: true, signal }),
      timeout,
    ]);
    if (result === "timeout") {
      debug(`refreshCandidateProviders: ${providers.join(",")} timed out`);
      return;
    }
    for (const [provider, error] of result?.errors ?? []) {
      debug(`refreshCandidateProviders: ${provider} failed: ${error?.message ?? error}`);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    debug(`refreshCandidateProviders: ${providers.join(",")} failed: ${detail}`);
  }
}

/** Distinct providers named by a mapping's candidate lists, in config order. */
function candidateProviders(mapping: ScopeMapping): string[] {
  return [
    ...new Set(
      Object.values(mapping.candidates)
        .flat()
        .map((ref) => ref.provider),
    ),
  ];
}

/** Publish a one-line scope notice as a TUI-only session entry. */
function publishScopeNote(pi: any, text: string, error = false): void {
  pi.appendEntry("scoped", { text, error });
}

/** Publish a committed registration's resolution warnings as one-line notices. */
function publishScopeWarnings(pi: any, registration: ScopeRegistration): void {
  for (const warning of registration.warnings ?? []) publishScopeNote(pi, warning);
}

/** Store the selected preset without adding a visible transcript notice. */
function persistScopePreset(pi: any, preset: string): void {
  pi.appendEntry(SCOPE_STATE_ENTRY, { preset });
}

/** Store every preset's /scope-model pin without a visible transcript notice. */
function persistModelPins(pi: any, pins: Record<string, ModelRef>): void {
  const serialized = Object.fromEntries(
    Object.entries(pins).map(([preset, ref]) => [preset, `${ref.provider}/${ref.id}`]),
  );
  pi.appendEntry(SCOPE_MODEL_PINS_ENTRY, { pins: serialized });
}

/** The newest persisted /scope-model pins of a session, malformed pins dropped. */
export function findSavedModelPins(
  entries: readonly unknown[],
): Record<string, ModelRef> | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index] as any;
    const pins = entry?.data?.pins;
    if (
      entry?.type !== "custom" ||
      entry.customType !== SCOPE_MODEL_PINS_ENTRY ||
      !pins ||
      typeof pins !== "object"
    )
      continue;

    const restored: Record<string, ModelRef> = {};
    for (const [preset, value] of Object.entries(pins)) {
      const ref = typeof value === "string" ? parseModelRef(value) : undefined;
      if (ref) restored[preset] = ref;
    }
    return restored;
  }
  return undefined;
}

function scopedModelName(id: string, name: string): string {
  return id === "main" ? `${name} [S]` : name;
}

/** The scope names the selector offers: configured presets plus built-in none. */
function availablePresets(): string[] {
  return [
    ...Object.keys(readScopeConfig()).filter((name) => name !== NONE_SCOPE),
    NONE_SCOPE,
  ];
}


/** The newest non-scoped model selection persisted on a session. */
function latestConcreteModelChange(
  entries: readonly unknown[],
): { provider: string; id: string } | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index] as any;
    if (
      entry?.type === "model_change" &&
      typeof entry.provider === "string" &&
      typeof entry.modelId === "string" &&
      entry.provider !== "scoped"
    ) {
      return { provider: entry.provider, id: entry.modelId };
    }
  }
  return undefined;
}
