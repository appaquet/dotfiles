// Unit tests for the scope-provider extension's routing, selection, rollback,
// and summary logic, run against a fake Pi registry and settings (mock.module).
// End-to-end behavior inside a real Pi runtime — real-agent request dispatch
// and cross-session preset inheritance — is out of scope for this suite.

import {
  afterEach,
  beforeEach,
  expect,
  mock,
  test,
} from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type ProviderConfig = {
  apiKey?: string;
  models?: Model[];
  streamSimple?: (model: Model, context: TestContext, options: TestStreamOptions) => TestStream;
  [key: string]: unknown;
};
type RequestAuth =
  | {
      ok: true;
      apiKey?: string;
      headers?: Record<string, string>;
      baseUrl?: string;
      env?: Record<string, string>;
    }
  | { ok: false; error: string };
type TestStreamOptions = Record<string, unknown> & {
  apiKey?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  signal?: AbortSignal;
};
type TestStreamError = { stopReason: "error" | "aborted"; errorMessage: string };
type TestStreamResult = string | TestStreamError;
type TestStreamEvent =
  | { type: "done"; message: string }
  | { type: "error"; reason: TestStreamError["stopReason"]; error: TestStreamError };
type TestStream = AsyncIterable<TestStreamEvent> & { result: () => Promise<TestStreamResult> };
type SummaryHandler = (event: any, ctx: TestContext) => Promise<any>;
type Model = {
  provider: string;
  id: string;
  name: string;
  api: string;
  baseUrl: string;
  reasoning: boolean;
  input: string[];
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  contextWindow: number;
  maxTokens: number;
  samplingParams?: Record<string, number>;
  compat?: { thinkingFormat?: string };
  thinkingLevelMap?: Record<string, string | null>;
};
type ScopeEntry = { model: string | string[]; thinking?: string };
type ScopePrompt = { enable?: string; disable?: string };
type ScopePreset = {
  main: ScopeEntry;
  remap: Record<string, ScopeEntry>;
  prompt?: ScopePrompt;
};
type ScopeConfig = Record<string, ScopePreset>;
type ScopeCommand = (args: string, ctx: TestContext) => Promise<void>;
type ScopeCompletion = (prefix: string) => Array<{
  value: string;
  label: string;
  description?: string;
}> | null;
type ScopeShortcut = (ctx: TestContext) => Promise<void>;
type SessionStartHandler = (
  event: unknown,
  ctx: TestContext,
) => Promise<void>;
type StatusEvent = { key: string; value: string };
type TargetStreamCall = {
  provider: string;
  model: Model;
  context: unknown;
  options: unknown;
};

type SessionEntry = {
  type?: string;
  customType?: string;
  data?: unknown;
  [key: string]: unknown;
};

type TestContext = {
  model: { provider: string; id: string };
  thinkingLevel: string;
  mode: "tui" | "print" | "rpc" | "json";
  hasUI: boolean;
  cwd: string;
  modelRegistry: TestRegistry;
  sessionManager: {
    getEntries: () => SessionEntry[];
    getSessionId: () => string | undefined;
    getHeader: () => { parentSession?: string };
  };
  ui: {
    setStatus: (key: string, value: string) => void;
    custom: <T>(factory: (...args: any[]) => unknown) => Promise<T>;
  };
};

class TestRegistry {
  readonly configs = new Map<string, ProviderConfig>();
  readonly models = new Map<string, Model>();
  readonly apiKeys = new Map<string, string | undefined | (() => Promise<string | undefined>)>();
  readonly requestAuth = new Map<string, () => Promise<RequestAuth>>();
  readonly providerStreamCalls: TargetStreamCall[] = [];
  readonly registryStreamCalls: Array<{
    model: Model;
    context: unknown;
    options: TestStreamOptions;
  }> = [];
  lastRegistryStream?: TestStream;

  readonly refreshCalls: Array<{
    providers?: readonly string[];
    allowNetwork?: boolean;
    signal?: AbortSignal;
  }> = [];
  // Models a refresh adds, standing in for a server that now serves them;
  // "throw" and "hang" simulate an unreachable server.
  refreshAdds: Model[] = [];
  refreshBehavior: "ok" | "throw" | "hang" = "ok";

  find(provider: string, id: string): Model | undefined {
    return this.models.get(`${provider}/${id}`);
  }

  getAll(): Model[] {
    return [...this.models.values()];
  }

  async refresh(options: {
    providers?: readonly string[];
    allowNetwork?: boolean;
    signal?: AbortSignal;
  }): Promise<{ aborted: boolean; errors: Map<string, Error> }> {
    this.refreshCalls.push(options);
    if (this.refreshBehavior === "throw") throw new Error("server unreachable");
    if (this.refreshBehavior === "hang") return new Promise(() => {});
    for (const model of this.refreshAdds)
      this.models.set(`${model.provider}/${model.id}`, model);
    return { aborted: false, errors: new Map() };
  }

  // Stand in for Pi's native request preparation at the registry boundary.
  streamSimple(model: Model, context: unknown, options: TestStreamOptions = {}): TestStream {
    this.registryStreamCalls.push({ model, context, options });
    const result = this.finishRequest(model, context, options);
    const stream: TestStream = {
      result: () => result,
      async *[Symbol.asyncIterator]() {
        const message = await result;
        if (typeof message === "string") yield { type: "done", message };
        else yield { type: "error", reason: message.stopReason, error: message };
      },
    };
    this.lastRegistryStream = stream;
    return stream;
  }

  async getProviderAuth(provider: string): Promise<{ auth: { apiKey?: string } } | undefined> {
    const apiKey = await this.getApiKeyForProvider(provider);
    return apiKey === undefined ? undefined : { auth: { apiKey } };
  }

  async getApiKeyForProvider(provider: string): Promise<string | undefined> {
    if (!this.apiKeys.has(provider)) return `${provider}-test-key`;
    const value = this.apiKeys.get(provider);
    return typeof value === "function" ? value() : value;
  }
  async getApiKeyAndHeaders(model: Model): Promise<RequestAuth> {
    const resolve = this.requestAuth.get(`${model.provider}/${model.id}`);
    if (!resolve) return { ok: true, apiKey: `${model.provider}-summary-key` };
    return resolve();
  }

  getRegisteredProviderConfig(provider: string): ProviderConfig | undefined {
    return this.configs.get(provider);
  }

  setScoped(config: ProviderConfig): void {
    const previous = this.configs.get("scoped") ?? {};
    const effective = { ...previous } as ProviderConfig;
    for (const [key, value] of Object.entries(config)) {
      if (value !== undefined) effective[key] = value;
    }
    this.configs.set("scoped", effective);
    for (const key of [...this.models.keys()]) {
      if (key.startsWith("scoped/")) this.models.delete(key);
    }
    for (const model of effective.models ?? []) {
      this.models.set(`scoped/${model.id}`, { ...model, provider: "scoped" });
    }
  }

  unregisterProvider(provider: string): void {
    if (provider !== "scoped")
      throw new Error(`unexpected provider ${provider}`);
    this.configs.delete(provider);
    for (const key of [...this.models.keys()]) {
      if (key.startsWith(`${provider}/`)) this.models.delete(key);
    }
  }

  private async finishRequest(
    model: Model,
    context: unknown,
    options: TestStreamOptions,
  ): Promise<TestStreamResult> {
    try {
      options.signal?.throwIfAborted();
      const auth = await this.getApiKeyAndHeaders(model);
      options.signal?.throwIfAborted();
      if (!auth.ok) throw new Error(auth.error);

      const requestOptions = { ...options };
      if (requestOptions.apiKey === undefined && auth.apiKey !== undefined) {
        requestOptions.apiKey = auth.apiKey;
      }
      if (auth.headers) requestOptions.headers = { ...auth.headers, ...options.headers };
      if (auth.env) requestOptions.env = { ...auth.env, ...options.env };
      this.providerStreamCalls.push({
        provider: model.provider,
        model: auth.baseUrl ? { ...model, baseUrl: auth.baseUrl } : model,
        context,
        options: requestOptions,
      });
      return `${model.provider}-stream`;
    } catch (error) {
      return {
        stopReason: options.signal?.aborted ? "aborted" : "error",
        errorMessage: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

type ScopeEntryNotice = {
  type: "custom";
  customType: string;
  data: { text: string; error?: boolean };
};

type Harness = {
  registry: TestRegistry;
  factoryConfig?: ProviderConfig;
  factory: (pi: unknown) => void;
  shutdown: () => void;
  sessionStart: SessionStartHandler;
  startSession: () => Promise<void>;
  ctx: TestContext;
  command: ScopeCommand;
  completions: ScopeCompletion;
  modelCommand: ScopeCommand;
  modelCompletions: ScopeCompletion;
  modelSelect: (event: any, ctx: TestContext) => void;
  setModelCalls: any[];
  setModelResult: boolean;
  registeredEvents: string[];
  commandDescription: string;
  shortcuts: Array<{
    key: string;
    description: string;
    handler: ScopeShortcut;
  }>;
  summaryHandlers: Record<string, SummaryHandler[]>;
  messages: string[];
  entries: ScopeEntryNotice[];
  sessionEntries: SessionEntry[];
  entryRenderers: Record<
    string,
    (entry: { data: { text: string; error?: boolean } }, options: any, theme: any) => any
  >;
  statuses: StatusEvent[];
  selectorCalls: Array<{
    title: string;
    values: string[];
    initialSearchInput: string;
    initialSelectedValue?: string;
  }>;
  selection?: string;
  appendEntryFailure?: Error;
  setStatusFailure?: Error;
  providerConfigToReject?: ProviderConfig;
  beforeAgentStart: () => any;
  compact: () => void;
};

let agentDir = "";
let testDir = "";
let compactCalls: any[] = [];
let treeCalls: any[] = [];
let compactResult: any;
let treeResult: any;
let compactFailure: Error | undefined;
let treeFailure: Error | undefined;
let retrySettings = { enabled: true, maxRetries: 3, baseDelayMs: 2000 };

// Record raw adapter calls so fail-closed cases can rule out a fallback.
let apiStreamCalls: Array<[any, unknown, unknown]> = [];
const fakeApiProvider = {
  streamSimple: (...args: Array<any>) => {
    apiStreamCalls.push(args as [any, unknown, unknown]);
    return Promise.resolve("native-stream");
  },
};

mock.module("@earendil-works/pi-ai/compat", () => ({
  getApiProvider: () => fakeApiProvider,
}));

// Capture entry-rendered output so the scoped entry renderer can be asserted
// with deterministic styling instead of the real terminal theme.
class FakeText {
  constructor(public readonly rendered: string) {}
}

mock.module("@earendil-works/pi-tui", () => ({
  Text: FakeText,
}));

const nodePath = process.env.NODE_PATH?.split(":")[0];
if (!nodePath) throw new Error("NODE_PATH is required to load Pi's TUI package");
const { fuzzyFilter: nativeFuzzyFilter } = await import(
  join(nodePath, "@earendil-works/pi-tui/dist/fuzzy.js"),
);

mock.module("../lib/fuzzy-selector.ts", () => ({
  filterFuzzyItems: (
    items: Array<{ value: string; label?: string; description?: string }>,
    query: string,
  ) =>
    query
      ? nativeFuzzyFilter(items, query, (item: (typeof items)[number]) =>
          [item.value, item.label ?? "", item.description ?? ""]
            .filter(Boolean)
            .join(" "),
        )
      : [...items],
  selectFuzzyItem: async (
    ctx: TestContext,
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

// Native helpers call streamFn for each attempt with their own routing ID.
async function summaryAttempt(model: Model, streamFn: ProviderConfig["streamSimple"], signal: AbortSignal) {
  if (!streamFn) return;
  const response = await streamFn(model, {} as TestContext, {
    signal, sessionId: "summary-route", cacheRetention: "none",
  }).result();
  if (typeof response !== "string") throw new Error(response.errorMessage);
}

mock.module("@earendil-works/pi-coding-agent", () => ({
  getAgentDir: () => agentDir,
  SettingsManager: {
    create: () => ({
      getRetrySettings: () => ({ ...retrySettings }),
      getBranchSummarySettings: () => ({
        reserveTokens: 4321,
        skipPrompt: false,
      }),
    }),
  },
  compact: async (...args: any[]) => {
    compactCalls.push(args);
    if (compactFailure) throw compactFailure;
    await summaryAttempt(args[1], args[7], args[5]);
    return compactResult;
  },
  generateBranchSummary: async (...args: any[]) => {
    treeCalls.push(args);
    if (treeFailure) throw treeFailure;
    await summaryAttempt(args[1].model, args[1].streamFn, args[1].signal);
    return treeResult;
  },
}));

beforeEach(() => {
  testDir = mkdtempSync(join(tmpdir(), "scope-provider-test-"));
  agentDir = testDir;
  process.env.PI_SCOPE = "codex";
  delete process.env.PI_SCOPE_REWRITE;
  delete process.env.PI_SCOPE_LOG;
  delete process.env.PI_SCOPE_SUMMARY_COMPACTION;
  delete (globalThis as Record<string, unknown>).__PI_SCOPE_SEQ__;
  delete (globalThis as any).__PI_SCOPE_OWNER__;
  compactCalls = [];
  treeCalls = [];
  apiStreamCalls = [];
  compactResult = {
    summary: "compacted summary",
    firstKeptEntryId: "kept-1",
    tokensBefore: 9876,
    estimatedTokensAfter: 1234,
    usage: {
      input: 10,
      output: 20,
      cacheRead: 3,
      cacheWrite: 4,
      totalTokens: 37,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    details: { readFiles: ["read.ts"], modifiedFiles: ["changed.ts"] },
  };
  treeResult = {
    summary: "branch summary",
    usage: {
      input: 7,
      output: 8,
      cacheRead: 1,
      cacheWrite: 2,
      totalTokens: 18,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    readFiles: ["branch-read.ts"],
    modifiedFiles: ["branch-write.ts"],
  };
  compactFailure = undefined;
  treeFailure = undefined;
  retrySettings = { enabled: true, maxRetries: 3, baseDelayMs: 2000 };
});

afterEach(() => {
  rmSync(testDir, { recursive: true, force: true });
});

async function createHarness(
  config: ScopeConfig,
  options: {
    models?: Model[];
    apiKeys?: Record<string, string | undefined | (() => Promise<string | undefined>)>;
    requestAuth?: Record<string, RequestAuth | (() => Promise<RequestAuth>)>;
    sessionEntries?: SessionEntry[];
    deferSessionStart?: boolean;
    parentSession?: string;
    mode?: TestContext["mode"];
    factory?: Harness["factory"];
    reason?: string;
  } = {},
): Promise<Harness> {
  writeFileSync(
    join(testDir, "settings.json"),
    JSON.stringify({ scopeProvider: config }),
  );

  const registry = new TestRegistry();
  for (const model of options.models ?? [])
    registry.models.set(`${model.provider}/${model.id}`, model);
  for (const [provider, apiKey] of Object.entries(options.apiKeys ?? {}))
    registry.apiKeys.set(provider, apiKey);
  for (const [key, auth] of Object.entries(options.requestAuth ?? {})) {
    registry.requestAuth.set(
      key,
      typeof auth === "function" ? auth : async () => auth,
    );
  }

  const messages: string[] = [];
  const entries: ScopeEntryNotice[] = [];
  const sessionEntries = [...(options.sessionEntries ?? [])];
  const entryRenderers: Harness["entryRenderers"] = {};
  const statuses: StatusEvent[] = [];
  const selectorCalls: Harness["selectorCalls"] = [];
  let command: ScopeCommand | undefined;
  let completions: ScopeCompletion | undefined;
  let sessionStart: SessionStartHandler | undefined;
  let beforeAgentStart:
    | ((event: unknown, ctx: TestContext) => any)
    | undefined;
  let compact: (() => void) | undefined;
  let modelSelect:
    | ((event: any, ctx: TestContext) => void)
    | undefined;
  const shortcuts: Array<{
    key: string;
    description: string;
    handler: ScopeShortcut;
  }> = [];
  const summaryHandlers: Record<string, SummaryHandler[]> = {};
  const mode = options.mode ?? (options.parentSession ? "print" : "tui");
  const factory = options.factory ??
    (await import(`./scope-provider.ts?${crypto.randomUUID()}`)).default;
  const harness: Harness = {
    factory,
    shutdown: () => {},
    registry,
    sessionStart: async () => {
      throw new Error("scope session_start handler was not registered");
    },
    beforeAgentStart: () => {
      throw new Error("scope before_agent_start handler was not registered");
    },
    compact: () => {
      throw new Error("scope session_compact handler was not registered");
    },
    startSession: async () => {
      throw new Error("scope session_start handler was not registered");
    },
    ctx: {
      model: { provider: "scoped", id: "main" },
      thinkingLevel: "medium",
      mode,
      hasUI: mode === "tui" || mode === "rpc",
      cwd: testDir,
      modelRegistry: registry,
      sessionManager: {
        getEntries: () => [...sessionEntries],
        getSessionId: () => "session-abc",
        getHeader: () => ({ parentSession: options.parentSession }),
      },
      ui: {
        custom: async <T>() => harness.selection as T,
        setStatus: (key, value) => {
          if (harness.setStatusFailure) throw harness.setStatusFailure;
          statuses.push({ key, value });
        },
      },
    },
    command: async () => {
      throw new Error("scope command was not registered");
    },
    completions: () => {
      throw new Error("scope completions were not registered");
    },
    modelCommand: async () => {
      throw new Error("scope-model command was not registered");
    },
    modelCompletions: () => {
      throw new Error("scope-model completions were not registered");
    },
    modelSelect: () => {
      throw new Error("model_select handler was not registered");
    },
    setModelCalls: [],
    setModelResult: true,
    registeredEvents: [],
    commandDescription: "",
    shortcuts,
    summaryHandlers,
    messages,
    entries,
    sessionEntries,
    entryRenderers,
    statuses,
    selectorCalls,
  };
  const pi = {
    registerProvider: (provider: string, registration: ProviderConfig) => {
      if (provider !== "scoped")
        throw new Error(`unexpected provider ${provider}`);
      if (
        registration.models?.length &&
        !registration.baseUrl &&
        !registration.models.every((model: any) => model.baseUrl)
      )
        throw new Error(
          'Provider scoped: "baseUrl" is required when defining custom models.',
        );
      if (registration === harness.providerConfigToReject)
        throw new Error("restore unavailable");
      registry.setScoped(registration);
    },
    unregisterProvider: (provider: string) =>
      registry.unregisterProvider(provider),
    on: (
      event: string,
      handler:
        | ((event: unknown, ctx: TestContext) => Promise<void>)
        | ((event: { payload: Record<string, unknown> }) => void),
    ) => {
      harness.registeredEvents.push(event);
      if (event === "session_shutdown") harness.shutdown = handler as () => void;
      if (event === "session_start")
        sessionStart = handler as SessionStartHandler;
      if (event === "before_agent_start")
        beforeAgentStart = handler as (event: unknown, ctx: TestContext) => any;
      if (event === "session_compact") compact = handler as () => void;
      if (event === "model_select")
        modelSelect = handler as (event: any, ctx: TestContext) => void;
      if (
        event === "session_before_compact" ||
        event === "session_before_tree"
      ) {
        (summaryHandlers[event] ??= []).push(handler as SummaryHandler);
      }
    },
    registerCommand: (
      name: string,
      registration: {
        description: string;
        handler: ScopeCommand;
        getArgumentCompletions: ScopeCompletion;
      },
    ) => {
      if (name === "scope-model") {
        harness.modelCommand = registration.handler;
        harness.modelCompletions = registration.getArgumentCompletions;
        return;
      }
      command = registration.handler;
      completions = registration.getArgumentCompletions;
      harness.commandDescription = registration.description;
    },
    registerShortcut: (
      key: string,
      registration: { description: string; handler: ScopeShortcut },
    ) => {
      shortcuts.push({ key, ...registration });
    },
    // Kept so tests can assert R1: scope must not send LLM-context messages.
    sendMessage: ({ content }: { content: string }) => {
      messages.push(content);
    },
    appendEntry: (customType: string, data: unknown) => {
      if (harness.appendEntryFailure) throw harness.appendEntryFailure;
      const entry = { type: "custom", customType, data };
      sessionEntries.push(entry);
      if (customType === "scoped") entries.push(entry as ScopeEntryNotice);
    },
    registerEntryRenderer: (
      customType: string,
      renderer: Harness["entryRenderers"][string],
    ) => {
      entryRenderers[customType] = renderer;
    },
    setThinkingLevel: (level: string) => {
      harness.ctx.thinkingLevel = level;
    },
    setModel: async (model: any) => {
      if (!harness.setModelResult) return false;
      harness.setModelCalls.push(model);
      harness.ctx.model = model;
      return true;
    },
  };

  (harness.ctx as any).__selectorCalls = selectorCalls;

  factory(pi);
  harness.factoryConfig = cloneProviderConfig(
    registry.getRegisteredProviderConfig("scoped"),
  );
  if (!sessionStart || !beforeAgentStart || !compact || !command || !completions)
    throw new Error("scope extension did not register its handlers");
  harness.sessionStart = sessionStart;
  harness.modelSelect = (event: any, ctx: TestContext) => {
    if (!modelSelect)
      throw new Error("model_select handler was not registered");
    modelSelect(event, ctx);
  };
  harness.startSession = () => harness.sessionStart({ reason: options.reason ?? "startup" }, harness.ctx);
  harness.beforeAgentStart = () => beforeAgentStart?.(undefined, harness.ctx);
  harness.compact = compact;
  harness.command = command;
  harness.completions = completions;
  if (!options.deferSessionStart) await harness.startSession();
  return harness;
}

// Config snapshots keep function-valued registration hooks (streamSimple)
// by reference: toEqual compares them by identity, so a rollback assertion
// needs the same hook reference on both sides of the comparison.
function cloneProviderConfig(
  config: ProviderConfig | undefined,
): ProviderConfig | undefined {
  if (!config) return undefined;
  const clone: ProviderConfig = {};
  for (const [key, value] of Object.entries(config)) {
    clone[key] = value;
  }
  return clone;
}

// Invoke the registered hook with the scoped model and the caller's options.
function scopedStreamHook(harness: Harness, alias: string, options: TestStreamOptions) {
  const config = harness.registry.getRegisteredProviderConfig("scoped");
  if (!config?.streamSimple)
    throw new Error("scoped provider registration has no streamSimple");
  const model = harness.registry.find("scoped", alias);
  if (!model) throw new Error(`scoped/${alias} is not registered`);
  return config.streamSimple(model, harness.ctx, options);
}

async function scopedStream(
  harness: Harness,
  alias = "main",
  options: TestStreamOptions = {},
): Promise<TestStreamResult> {
  return scopedStreamHook(harness, alias, options).result();
}

function lastTargetCall(harness: Harness): TargetStreamCall | undefined {
  return harness.registry.providerStreamCalls.at(-1);
}

function target(provider: string, id: string, name: string): Model {
  return {
    provider,
    id,
    name,
    api: "openai-completions",
    baseUrl: `https://${provider}.test/v1`,
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128000,
    maxTokens: 8192,
  };
}

const presets: ScopeConfig = {
  codex: {
    main: { model: "old/old-main" },
    remap: { "scoped/summary": { model: "old/old-main", thinking: "low" } },
  },
  noauth: {
    main: { model: "noauth/noauth-main" },
    remap: { "scoped/summary": { model: "noauth/noauth-main", thinking: "low" } },
  },
  unavailable: {
    main: { model: "missing/missing-main" },
    remap: {
      "scoped/summary": { model: "missing/missing-main", thinking: "low" },
    },
  },
  local: {
    main: { model: "next/next-main" },
    remap: { "scoped/summary": { model: "next/next-main", thinking: "low" } },
  },
};

// `presets` plus the implicit fallback preset, so tests that launch without
// PI_SCOPE resolve the same default production sessions do.
const defaultPresets: ScopeConfig = {
  ...presets,
  go: {
    main: { model: "golang/go-main" },
    remap: { "scoped/summary": { model: "golang/go-main", thinking: "low" } },
  },
};

const selectorPresets: ScopeConfig = {
  ...presets,
  local: {
    main: { model: "next/next-main", thinking: "high" },
    remap: { "scoped/summary": { model: "next/next-main", thinking: "low" } },
  },
};

const shortcutPresets: ScopeConfig = {
  codex: {
    main: { model: "old/old-main", thinking: "medium" },
    remap: { "scoped/summary": { model: "old/old-main", thinking: "low" } },
  },
  local: {
    main: { model: "next/next-main", thinking: "high" },
    remap: { "scoped/summary": { model: "next/next-main", thinking: "low" } },
  },
};

const markerPresets: ScopeConfig = {
  codex: {
    main: { model: "old/old-main" },
    remap: {
      "scoped/junior": { model: "old/old-junior", thinking: "high" },
      "scoped/mid": { model: "old/old-main" },
      "scoped/summary": { model: "old/old-junior", thinking: "low" },
    },
  },
  local: {
    main: { model: "next/next-main" },
    remap: {
      "scoped/junior": { model: "next/next-junior", thinking: "low" },
      "scoped/mid": { model: "next/next-main" },
      "scoped/summary": { model: "next/next-junior", thinking: "low" },
    },
  },
};

// Mirrors production presets where role aliases declare thinking levels that
// differ from the main session's level.
const aliasPresets: ScopeConfig = {
  codex: {
    main: { model: "old/old-main", thinking: "high" },
    remap: {
      "scoped/principal": { model: "old/old-main", thinking: "medium" },
      "scoped/summary": { model: "old/old-main", thinking: "low" },
    },
  },
  local: {
    main: { model: "next/next-main", thinking: "medium" },
    remap: {
      "scoped/principal": { model: "next/next-main", thinking: "xhigh" },
      "scoped/junior": { model: "next/next-junior" },
      "scoped/summary": { model: "next/next-main", thinking: "low" },
    },
  },
};

function markerModels(): Model[] {
  return [
    target("old", "old-main", "Cloud main model"),
    target("old", "old-junior", "Cloud junior model"),
    target("next", "next-main", "Local main model"),
    target("next", "next-junior", "Local junior model"),
  ];
}

function scopedNames(harness: Harness): Record<string, string> {
  return Object.fromEntries(
    (harness.registry.getRegisteredProviderConfig("scoped")?.models ?? []).map(
      (model) => [model.id, model.name],
    ),
  );
}

function ownerChoices(): Record<string, unknown> {
  return (globalThis as any).__PI_SCOPE_OWNER__;
}

function processState(): Record<string, unknown> {
  const globals = ownerChoices();
  return {
    activePreset: globals.activePreset,
    upgradedPreset: globals.upgradedPreset,
    rewriteDisabled: globals.rewriteDisabled,
  };
}

function modelIdentity(model: Model | undefined):
  | { provider: string; id: string; name: string }
  | undefined {
  return model && {
    provider: model.provider,
    id: model.id,
    name: model.name,
  };
}

test("diagnostic log failures never interrupt setup, switching or dispatch", async () => {
  process.env.PI_SCOPE_LOG = testDir; // A directory cannot be appended to.
  const h = await createHarness(shortcutPresets, { models: markerModels() });
  await h.command("local", h.ctx);
  expect(await resolvedTarget(h, "main")).toBe("next/next-main");
  h.registry.apiKeys.set("old", undefined);
  await h.command("codex", h.ctx);
  expect(h.entries.at(-1)?.data.text).toContain("no credentials resolved for old/old-main");

  const log = join(testDir, "debug.log");
  process.env.PI_SCOPE_LOG = log;
  expect(await resolvedTarget(h, "main")).toBe("next/next-main");
  expect(readFileSync(log, "utf8")).toContain("scoped/main -> next/next-main");
});

test("registers the fixed scope selection shortcut", async () => {
  const harness = await createHarness(shortcutPresets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });

  expect(harness.shortcuts).toHaveLength(1);
  expect(harness.shortcuts[0]).toMatchObject({
    key: "ctrl+shift+z",
    description: "Select scope",
  });
});

test("scope shortcut cancellation keeps the current scope unchanged", async () => {
  const harness = await createHarness(shortcutPresets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });
  const previous = cloneProviderConfig(
    harness.registry.getRegisteredProviderConfig("scoped"),
  );

  await harness.shortcuts[0].handler(harness.ctx);

  expect(harness.selectorCalls).toEqual([
    {
      title: "Select scope:",
      values: ["codex", "local", "none"],
      initialSearchInput: "",
      initialSelectedValue: "codex",
    },
  ]);
  expect(harness.registry.getRegisteredProviderConfig("scoped")).toEqual(
    previous,
  );
  expect(harness.ctx.model).toEqual({ provider: "scoped", id: "main" });
  expect(harness.ctx.thinkingLevel).toBe("medium");
  expect(harness.statuses).toEqual([{ key: "scope", value: "scope:codex" }]);
  expect(harness.entries).toEqual([]);
  expect(harness.messages).toEqual([]);
  expect(ownerChoices().activePreset).toBe("codex");
});

test("scope shortcut selecting the current preset preserves no-op feedback", async () => {
  const harness = await createHarness(shortcutPresets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });
  harness.selection = "codex";
  const previous = cloneProviderConfig(
    harness.registry.getRegisteredProviderConfig("scoped"),
  );

  await harness.shortcuts[0].handler(harness.ctx);

  expect(harness.registry.getRegisteredProviderConfig("scoped")).toEqual(
    previous,
  );
  expect(harness.statuses).toEqual([{ key: "scope", value: "scope:codex" }]);
  expect(harness.entries).toEqual([
    {
      type: "custom",
      customType: "scoped",
      data: { text: 'already on preset "codex"', error: false },
    },
  ]);
  expect(harness.messages).toEqual([]);
});

test("empty scope configuration offers the built-in none scope", async () => {
  const harness = await createHarness({});
  harness.selection = "none";

  await harness.shortcuts[0].handler(harness.ctx);
  await harness.command("", harness.ctx);

  expect(harness.selectorCalls).toEqual([
    {
      title: "Select scope:",
      values: ["none"],
      initialSearchInput: "",
      initialSelectedValue: "codex",
    },
    {
      title: "Select scope:",
      values: ["none"],
      initialSearchInput: "",
      initialSelectedValue: "none",
    },
  ]);
  expect(harness.registry.getRegisteredProviderConfig("scoped")?.name).toBe(
    "Scoped (none)",
  );
  expect(harness.statuses).toEqual([{ key: "scope", value: "scope:none" }]);
  expect(harness.entries.map((entry) => entry.data.text).slice(-2)).toEqual([
    "scope preset: none",
    'already on preset "none"',
  ]);
  expect(harness.messages).toEqual([]);
});

test("scope shortcut opens configured order and switches only after selection", async () => {
  const harness = await createHarness(shortcutPresets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });
  const selectScope = harness.shortcuts[0].handler;
  harness.selection = "local";

  await selectScope(harness.ctx);

  expect(harness.selectorCalls).toEqual([
    {
      title: "Select scope:",
      values: ["codex", "local", "none"],
      initialSearchInput: "",
      initialSelectedValue: "codex",
    },
  ]);

  expect(harness.registry.find("scoped", "main")?.name).toBe(
    "Local main model [S]",
  );
  expect(harness.ctx.model).toEqual({ provider: "scoped", id: "main" });
  expect(harness.ctx.thinkingLevel).toBe("high");
  expect(ownerChoices().activePreset).toBe("local");
  expect(ownerChoices().upgradedPreset).toBe("local");
  expect(harness.statuses).toEqual([
    { key: "scope", value: "scope:codex" },
    { key: "scope", value: "scope:local" },
  ]);
  expect(harness.entries).toEqual([
    { type: "custom", customType: "scoped", data: { text: "scope preset: local", error: false } },
  ]);
  expect(harness.messages).toEqual([]);
  await expect(scopedStream(harness)).resolves.toBe("next-stream");
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "next",
    model: { provider: "next", id: "next-main" },
  });

  harness.selection = "codex";
  await selectScope(harness.ctx);

  expect(harness.selectorCalls.at(-1)).toEqual({
    title: "Select scope:",
    values: ["codex", "local", "none"],
    initialSearchInput: "",
    initialSelectedValue: "local",
  });
  expect(harness.registry.find("scoped", "main")?.name).toBe(
    "Cloud main model [S]",
  );
  expect(harness.ctx.model).toEqual({ provider: "scoped", id: "main" });
  expect(harness.ctx.thinkingLevel).toBe("medium");
  expect(ownerChoices().activePreset).toBe("codex");
  expect(ownerChoices().upgradedPreset).toBe("codex");
  expect(harness.statuses).toEqual([
    { key: "scope", value: "scope:codex" },
    { key: "scope", value: "scope:local" },
    { key: "scope", value: "scope:codex" },
  ]);
  expect(harness.entries).toEqual([
    { type: "custom", customType: "scoped", data: { text: "scope preset: local", error: false } },
    { type: "custom", customType: "scoped", data: { text: "scope preset: codex", error: false } },
  ]);
  expect(harness.messages).toEqual([]);
  await expect(scopedStream(harness)).resolves.toBe("old-stream");
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "old",
    model: { provider: "old", id: "old-main" },
  });
});

test("a failed shortcut scope selection keeps the existing transaction rollback", async () => {
  const harness = await createHarness(presets, {
    apiKeys: { old: "old-key", noauth: undefined },
    models: [
      target("old", "old-main", "Cloud main model"),
      target("noauth", "noauth-main", "Unauthenticated main model"),
    ],
  });
  const selectScope = harness.shortcuts[0].handler;
  harness.selection = "noauth";
  const previous = cloneProviderConfig(
    harness.registry.getRegisteredProviderConfig("scoped"),
  );

  await selectScope(harness.ctx);

  expect(harness.selectorCalls).toEqual([
    {
      title: "Select scope:",
      values: ["codex", "noauth", "unavailable", "local", "none"],
      initialSearchInput: "",
      initialSelectedValue: "codex",
    },
  ]);
  expect(harness.registry.getRegisteredProviderConfig("scoped")).toEqual(
    previous,
  );
  expect(harness.registry.find("scoped", "main")?.name).toBe(
    "Cloud main model [S]",
  );
  expect(harness.ctx.model).toEqual({ provider: "scoped", id: "main" });
  expect(harness.ctx.thinkingLevel).toBe("medium");
  expect(ownerChoices().activePreset).toBe("codex");
  expect(ownerChoices().upgradedPreset).toBe("codex");
  expect(harness.statuses).toEqual([{ key: "scope", value: "scope:codex" }]);
  await expect(scopedStream(harness)).resolves.toBe("old-stream");
  expect(harness.entries).toEqual([
    {
      type: "custom",
      customType: "scoped",
      data: {
        text: 'scope: ERROR — preset "noauth" no credentials resolved for noauth/noauth-main; scoped provider registration was not changed. Check the provider credentials.\nscope: previous preset "codex" restored; alias resolution remains on its targets.',
        error: true,
      },
    },
  ]);
  expect(harness.messages).toEqual([]);
});

test("a successful scope switch persists its structured preset state", async () => {
  delete process.env.PI_SCOPE;
  const harness = await createHarness(defaultPresets, {
    apiKeys: {
      old: "old-key",
      next: "next-key",
      noauth: undefined,
      golang: "go-key",
    },
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
      target("noauth", "noauth-main", "Unauthenticated main model"),
      target("golang", "go-main", "Go main model"),
    ],
  });

  await harness.command("local", harness.ctx);
  await harness.command("noauth", harness.ctx);

  expect(harness.sessionEntries.filter((entry) => entry.customType === "scope-provider-state")).toEqual([
    { type: "custom", customType: "scope-provider-state", data: { preset: "local" } },
  ]);
});

test("persists an explicit launch scope and restores its concrete mappings", async () => {
  const config: ScopeConfig = {
    codex: {
      main: { model: "old/old-main" },
      remap: {
        "scoped/mid": { model: "old/old-main" },
        "scoped/summary": { model: "old/old-main", thinking: "low" },
      },
    },
    go: {
      main: { model: "golang/go-main" },
      remap: {
        "scoped/mid": { model: "golang/go-mid" },
        "scoped/summary": { model: "golang/go-main", thinking: "low" },
      },
    },
  };
  process.env.PI_SCOPE = "go";
  const launched = await createHarness(config, {
    models: [
      target("old", "old-main", "Codex model"),
      target("golang", "go-main", "Go main model"),
      target("golang", "go-mid", "Go mid model"),
    ],
  });
  const savedEntries = [...launched.sessionEntries];

  expect(savedEntries).toEqual([
    { type: "custom", customType: "scope-provider-state", data: { preset: "go" } },
  ]);

  delete process.env.PI_SCOPE;
  const restored = await createHarness(config, {
    models: [
      target("old", "old-main", "Codex model"),
      target("golang", "go-main", "Go main model"),
      target("golang", "go-mid", "Go mid model"),
    ],
    sessionEntries: savedEntries,
  });

  expect(restored.registry.find("scoped", "main")?.name).toBe(
    "Go main model [S]",
  );
  expect(restored.registry.find("scoped", "mid")?.name).toBe("Go mid model");
  expect(restored.sessionEntries).toEqual(savedEntries);
});

test("resolves the implicit no-env Go default without persisting it", async () => {
  delete process.env.PI_SCOPE;
  const harness = await createHarness(defaultPresets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("golang", "go-main", "Go main model"),
    ],
  });

  expect(harness.registry.find("scoped", "main")?.name).toBe(
    "Go main model [S]",
  );
  expect(harness.sessionEntries).toEqual([]);
});

test("restores the latest valid persisted preset into concrete main and mid targets", async () => {
  const config: ScopeConfig = {
    codex: {
      main: { model: "old/old-main" },
      remap: {
        "scoped/mid": { model: "old/old-main" },
        "scoped/summary": { model: "old/old-main", thinking: "low" },
      },
    },
    local: {
      main: { model: "deskapp/qwen3.8-27b" },
      remap: {
        "scoped/mid": { model: "deskapp/qwen3.8-27b" },
        "scoped/summary": { model: "deskapp/qwen3.8-27b", thinking: "low" },
      },
    },
  };
  const logFile = join(testDir, "scope.log");
  process.env.PI_SCOPE_LOG = logFile;
  const harness = await createHarness(config, {
    models: [
      target("old", "old-main", "Codex model"),
      target("deskapp", "qwen3.8-27b", "qwen3.8-27b (deskapp)"),
    ],
    sessionEntries: [
      { type: "custom", customType: "scoped", data: { text: "scope preset: codex" } },
      { type: "custom", customType: "scope-provider-state", data: { preset: "codex" } },
      { type: "custom", customType: "scope-provider-state", data: { preset: 42 } },
      { type: "custom", customType: "scope-provider-state", data: { preset: "removed" } },
      { type: "custom", customType: "scope-provider-state", data: { preset: "local" } },
    ],
  });

  expect(harness.registry.find("scoped", "main")).toMatchObject({
    provider: "scoped",
    id: "main",
    name: "qwen3.8-27b (deskapp) [S]",
  });
  await expect(scopedStream(harness, "main")).resolves.toBe("deskapp-stream");
  await expect(scopedStream(harness, "mid")).resolves.toBe("deskapp-stream");
  expect(harness.registry.providerStreamCalls).toEqual([
    expect.objectContaining({
      provider: "deskapp",
      model: expect.objectContaining({ provider: "deskapp", id: "qwen3.8-27b" }),
    }),
    expect.objectContaining({
      provider: "deskapp",
      model: expect.objectContaining({ provider: "deskapp", id: "qwen3.8-27b" }),
    }),
  ]);
  expect(readFileSync(logFile, "utf8")).toContain(
    'session_start: restore source=session-state preset="local" scoped/main -> deskapp/qwen3.8-27b',
  );
});

test("ignores malformed, unknown, and untyped persisted scope state and uses the launch preset", async () => {
  const harness = await createHarness(presets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
    sessionEntries: [
      { type: "custom", customType: "scope-provider-state", data: undefined },
      { type: "custom", customType: "scope-provider-state", data: { preset: 42 } },
      { type: "custom", customType: "scope-provider-state", data: { preset: "removed" } },
      { type: "custom", customType: "other-state", data: { preset: "local" } },
      { customType: "scope-provider-state", data: { preset: "local" } },
    ],
  });

  expect(harness.registry.find("scoped", "main")?.name).toBe("Cloud main model [S]");
  await expect(scopedStream(harness)).resolves.toBe("old-stream");
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "old",
    model: { provider: "old", id: "old-main" },
  });
});

test("factory stubs mark only the scoped/main alias", async () => {
  const harness = await createHarness(markerPresets, {
    models: markerModels(),
  });

  const names = Object.fromEntries(
    (harness.factoryConfig?.models ?? []).map(({ id, name }) => [id, name]),
  );

  expect(names).toEqual({
    main: "scoped/main (preset stub, upgraded at session start) [S]",
    junior: "scoped/junior (preset stub, upgraded at session start)",
    mid: "scoped/mid (preset stub, upgraded at session start)",
    senior: "scoped/senior (preset stub, upgraded at session start)",
    staff: "scoped/staff (preset stub, upgraded at session start)",
    principal: "scoped/principal (preset stub, upgraded at session start)",
    reviewer: "scoped/reviewer (preset stub, upgraded at session start)",
  });
});

test("resolves scoped/main in each fresh registry before session_start", async () => {
  // These IDs, keys, and names are synthetic full-thinking fixtures. Production
  // codex maps to openai-codex/gpt-5.6-sol (catalog name "GPT-5.6 Sol [S]")
  // with medium effort; local maps to deskapp/qwen3.8-27b (catalog name
  // "qwen3.8-27b (deskapp) [S]") with medium effort.
  const cases = [
    {
      preset: "codex",
      expected: {
        name: "Cloud main model [S]",
        stream: "old-stream",
        targetModel: { provider: "old", id: "old-main" },
        thinking: "medium",
      },
    },
    {
      preset: "local",
      expected: {
        name: "Local main model [S]",
        stream: "next-stream",
        targetModel: { provider: "next", id: "next-main" },
        thinking: "high",
      },
    },
  ] as const;

  for (const scenario of cases) {

    const first = await createHarness(shortcutPresets, {
      models: [
        target("old", "old-main", "Cloud main model"),
        target("next", "next-main", "Local main model"),
      ],
    });
    await first.command(scenario.preset, first.ctx);

    expect(processState()).toEqual({
      activePreset: scenario.preset,
      upgradedPreset: scenario.preset,
      rewriteDisabled: false,
    });
    expect(modelIdentity(first.registry.find("scoped", "main"))).toEqual({
      provider: "scoped",
      id: "main",
      name: scenario.expected.name,
    });

    const second = await createHarness(shortcutPresets, {
      mode: "print",
      models: [
        target("old", "old-main", "Cloud main model"),
        target("next", "next-main", "Local main model"),
      ],
      deferSessionStart: true,
    });

    expect(modelIdentity(second.registry.find("scoped", "main"))).toEqual({
      provider: "scoped",
      id: "main",
      name: "scoped/main (preset stub, upgraded at session start) [S]",
    });

    await second.startSession();

    expect(modelIdentity(second.registry.find("scoped", "main"))).toEqual({
      provider: "scoped",
      id: "main",
      name: scenario.expected.name,
    });
    await expect(scopedStream(second)).resolves.toBe(
      scenario.expected.stream,
    );
    expect(lastTargetCall(second)).toMatchObject({
      provider: scenario.expected.targetModel.provider,
      model: scenario.expected.targetModel,
    });
    expect(second.ctx.thinkingLevel).toBe(scenario.expected.thinking);
    expect(processState()).toEqual({
      activePreset: scenario.preset,
      upgradedPreset: scenario.preset,
      rewriteDisabled: false,
    });
  }
});

test("resolves scoped/main when the concrete target uses a non-openai-completions api", async () => {

  const harness = await createHarness(shortcutPresets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      { ...target("next", "next-main", "Local main model"), api: "anthropic-messages" },
    ],
  });
  await harness.command("local", harness.ctx);

  expect(harness.registry.find("scoped", "main")?.name).toBe(
    "Local main model [S]",
  );
});

test("a sub-agent session on a scoped role alias applies the alias thinking, not the inherited parent level", async () => {
  const harness = await createHarness(aliasPresets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
      target("next", "next-junior", "Local junior model"),
    ],
    sessionEntries: [
      { type: "custom", customType: "scope-provider-state", data: { preset: "local" } },
    ],
    deferSessionStart: true,
  });
  harness.ctx.model = { provider: "scoped", id: "principal" };
  harness.ctx.thinkingLevel = "medium";

  await harness.startSession();

  expect(harness.ctx.model).toEqual({ provider: "scoped", id: "principal" });
  expect(harness.ctx.thinkingLevel).toBe("xhigh");
});

test("a scoped role alias applies its own preset thinking on start and preset switch", async () => {
  const harness = await createHarness(aliasPresets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
      target("next", "next-junior", "Local junior model"),
    ],
    deferSessionStart: true,
  });
  harness.ctx.model = { provider: "scoped", id: "principal" };
  harness.ctx.thinkingLevel = "high";

  await harness.startSession();
  expect(harness.ctx.thinkingLevel).toBe("medium");

  await harness.command("local", harness.ctx);
  expect(harness.ctx.thinkingLevel).toBe("xhigh");
});

test("concrete models, none scope, and aliases without configured thinking keep their thinking level", async () => {
  const models = [
    target("old", "old-main", "Cloud main model"),
    target("next", "next-main", "Local main model"),
    target("next", "next-junior", "Local junior model"),
  ];

  const concrete = await createHarness(aliasPresets, {
    models,
    sessionEntries: [
      { type: "custom", customType: "scope-provider-state", data: { preset: "local" } },
    ],
    deferSessionStart: true,
  });
  concrete.ctx.model = { provider: "next", id: "next-main" };
  concrete.ctx.thinkingLevel = "low";

  await concrete.startSession();
  expect(concrete.ctx.model).toEqual({ provider: "next", id: "next-main" });
  expect(concrete.ctx.thinkingLevel).toBe("low");

  const noThinking = await createHarness(aliasPresets, {
    models,
    sessionEntries: [
      { type: "custom", customType: "scope-provider-state", data: { preset: "local" } },
    ],
    deferSessionStart: true,
  });
  noThinking.ctx.model = { provider: "scoped", id: "junior" };
  noThinking.ctx.thinkingLevel = "low";

  await noThinking.startSession();
  expect(noThinking.ctx.thinkingLevel).toBe("low");

  const none = await createHarness(aliasPresets, {
    models,
    sessionEntries: [
      { type: "custom", customType: "scope-provider-state", data: { preset: "none" } },
    ],
    deferSessionStart: true,
  });
  none.ctx.model = { provider: "scoped", id: "junior" };
  none.ctx.thinkingLevel = "medium";

  await none.startSession();
  expect(none.ctx.thinkingLevel).toBe("medium");
});

test("resolved aliases mark only scoped/main across preset refreshes", async () => {
  const harness = await createHarness(markerPresets, {
    models: markerModels(),
  });

  expect(scopedNames(harness)).toEqual({
    main: "Cloud main model [S]",
    junior: "Cloud junior model",
    mid: "Cloud main model",
  });

  await harness.command("local", harness.ctx);

  expect(scopedNames(harness)).toEqual({
    main: "Local main model [S]",
    junior: "Local junior model",
    mid: "Local main model",
  });

  await harness.command("codex", harness.ctx);

  expect(scopedNames(harness)).toEqual({
    main: "Cloud main model [S]",
    junior: "Cloud junior model",
    mid: "Cloud main model",
  });
});

test("scope completions use configured order and native fuzzy ranking", async () => {
  const harness = await createHarness(selectorPresets, {
    models: [target("old", "old-main", "Cloud main model")],
  });

  expect(harness.completions("")).toEqual([
    { value: "codex", label: "codex" },
    { value: "noauth", label: "noauth" },
    { value: "unavailable", label: "unavailable" },
    { value: "local", label: "local" },
    { value: "none", label: "none" },
  ]);
  expect(harness.completions("LC")).toEqual([
    { value: "local", label: "local" },
  ]);
  expect(harness.completions("zzz")).toBeNull();
});

test("a UI selection uses configured order and the transactional switch path", async () => {
  const harness = await createHarness(selectorPresets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });
  harness.selection = "local";

  await harness.command("", harness.ctx);

  expect(harness.commandDescription).toBe(
    "Select a preset with /scope, or switch directly with /scope <preset>",
  );
  expect(harness.selectorCalls).toEqual([
    {
      title: "Select scope:",
      values: ["codex", "noauth", "unavailable", "local", "none"],
      initialSearchInput: "",
      initialSelectedValue: "codex",
    },
  ]);
  expect(harness.entries).toEqual([
    { type: "custom", customType: "scoped", data: { text: "scope preset: local", error: false } },
  ]);
  expect(harness.messages).toEqual([]);
  expect(harness.statuses).toEqual([
    { key: "scope", value: "scope:codex" },
    { key: "scope", value: "scope:local" },
  ]);
  expect(harness.ctx.model).toEqual({ provider: "scoped", id: "main" });
  expect(harness.ctx.thinkingLevel).toBe("high");
  expect(ownerChoices().activePreset).toBe("local");
  expect(ownerChoices().upgradedPreset).toBe("local");
  expect(ownerChoices().rewriteDisabled).toBe(false);
  expect(harness.registry.find("scoped", "main")).toMatchObject({
    provider: "scoped",
    id: "main",
  });
  expect(harness.registry.find("scoped", "main")?.name).toBe(
    "Local main model [S]",
  );
  await expect(scopedStream(harness)).resolves.toBe("next-stream");
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "next",
    model: { provider: "next", id: "next-main" },
  });
});

test("partial and unmatched scope arguments open a prefilled selector", async () => {
  const harness = await createHarness(presets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });
  harness.selection = "local";

  await harness.command("  ocl  ", harness.ctx);

  expect(harness.selectorCalls).toEqual([
    {
      title: "Select scope:",
      values: ["codex", "noauth", "unavailable", "local", "none"],
      initialSearchInput: "ocl",
      initialSelectedValue: "codex",
    },
  ]);
  expect(harness.entries).toEqual([
    { type: "custom", customType: "scoped", data: { text: "scope preset: local", error: false } },
  ]);

  harness.selection = undefined;
  await harness.command("zzz", harness.ctx);

  expect(harness.selectorCalls.at(-1)).toEqual({
    title: "Select scope:",
    values: ["codex", "noauth", "unavailable", "local", "none"],
    initialSearchInput: "zzz",
    initialSelectedValue: "local",
  });
  expect(harness.entries).toHaveLength(1);
});

test("cancelling the UI selector is a complete no-op", async () => {
  const harness = await createHarness(presets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });
  const beforeConfig = cloneProviderConfig(
    harness.registry.getRegisteredProviderConfig("scoped"),
  );
  const beforeModel = { ...harness.ctx.model };
  const beforeThinking = harness.ctx.thinkingLevel;
  const beforeStatuses = [...harness.statuses];
  const beforeEntries = [...harness.entries];
  const beforeStream = await scopedStream(harness);
  const beforeProcess = {
    activePreset: ownerChoices().activePreset,
    upgradedPreset: ownerChoices().upgradedPreset,
    rewriteDisabled: ownerChoices().rewriteDisabled,
  };

  await harness.command("", harness.ctx);

  expect(harness.selectorCalls).toEqual([
    {
      title: "Select scope:",
      values: ["codex", "noauth", "unavailable", "local", "none"],
      initialSearchInput: "",
      initialSelectedValue: "codex",
    },
  ]);
  expect(harness.registry.getRegisteredProviderConfig("scoped")).toEqual(
    beforeConfig,
  );
  expect(harness.ctx.model).toEqual(beforeModel);
  expect(harness.ctx.thinkingLevel).toBe(beforeThinking);
  expect(harness.statuses).toEqual(beforeStatuses);
  expect(harness.entries).toEqual(beforeEntries);
  const afterStream = await scopedStream(harness);
  expect(afterStream).toBe(beforeStream);
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "old",
    model: { provider: "old", id: "old-main" },
  });
  expect({
    activePreset: ownerChoices().activePreset,
    upgradedPreset: ownerChoices().upgradedPreset,
    rewriteDisabled: ownerChoices().rewriteDisabled,
  }).toEqual(beforeProcess);
});

test("a selected current preset keeps direct same-preset behavior", async () => {
  const harness = await createHarness(presets, {
    models: [target("old", "old-main", "Cloud main model")],
  });
  harness.selection = "codex";
  const beforeConfig = cloneProviderConfig(
    harness.registry.getRegisteredProviderConfig("scoped"),
  );

  await harness.command("", harness.ctx);

  expect(harness.selectorCalls).toEqual([
    {
      title: "Select scope:",
      values: ["codex", "noauth", "unavailable", "local", "none"],
      initialSearchInput: "",
      initialSelectedValue: "codex",
    },
  ]);
  expect(harness.registry.getRegisteredProviderConfig("scoped")).toEqual(
    beforeConfig,
  );
  expect(harness.statuses).toEqual([{ key: "scope", value: "scope:codex" }]);
  expect(harness.entries).toEqual([
    {
      type: "custom",
      customType: "scoped",
      data: { text: 'already on preset "codex"', error: false },
    },
  ]);
  expect(harness.messages).toEqual([]);
});

test("non-UI scope rejects selector-requiring input but accepts exact input", async () => {
  const harness = await createHarness(presets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });
  harness.ctx.hasUI = false;

  await expect(harness.command("", harness.ctx)).rejects.toThrow(
    "/scope requires interactive UI when no exact preset is provided",
  );
  await expect(harness.command("loc", harness.ctx)).rejects.toThrow(
    "/scope requires interactive UI when no exact preset is provided",
  );
  expect(harness.selectorCalls).toEqual([]);

  await harness.command("local", harness.ctx);

  expect(harness.entries).toEqual([
    { type: "custom", customType: "scoped", data: { text: "scope preset: local", error: false } },
  ]);
  expect(harness.ctx.thinkingLevel).toBe("medium");
});

test("scope notices render one line and never use LLM-context messages", async () => {
  const harness = await createHarness(presets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });

  const renderer = harness.entryRenderers["scoped"];
  expect(renderer).toBeDefined();

  // Deterministic style stub: records the theme token instead of ANSI codes.
  const fg = (token: string, text: string) => `[${token}]${text}`;
  const switchNotice = renderer(
    { data: { text: "scope preset: local", error: false } },
    { expanded: false },
    { fg },
  );
  expect((switchNotice as FakeText).rendered).toBe(
    "[customMessageText]scope preset: local",
  );
  const errorNotice = renderer(
    { data: { text: "scope: ERROR — preset exploded", error: true } },
    { expanded: false },
    { fg },
  );
  expect((errorNotice as FakeText).rendered).toBe(
    "[error]scope: ERROR — preset exploded",
  );

  await harness.command("local", harness.ctx);
  await harness.command("local", harness.ctx);

  expect(harness.entries).toEqual([
    { type: "custom", customType: "scoped", data: { text: "scope preset: local", error: false } },
    {
      type: "custom",
      customType: "scoped",
      data: { text: 'already on preset "local"', error: false },
    },
  ]);
  // R1: no scope notice may reach LLM context as a session message.
  expect(harness.messages).toEqual([]);
});

test("a selected failed switch rolls back like a direct argument", async () => {
  const harness = await createHarness(presets, {
    apiKeys: { old: "old-key", noauth: undefined },
    models: [
      target("old", "old-main", "Cloud main model"),
      target("noauth", "noauth-main", "Unauthenticated main model"),
    ],
  });
  const previous = cloneProviderConfig(
    harness.registry.getRegisteredProviderConfig("scoped"),
  );
  harness.selection = "noauth";

  await harness.command("", harness.ctx);

  expect(harness.selectorCalls).toEqual([
    {
      title: "Select scope:",
      values: ["codex", "noauth", "unavailable", "local", "none"],
      initialSearchInput: "",
      initialSelectedValue: "codex",
    },
  ]);
  expect(harness.registry.getRegisteredProviderConfig("scoped")).toEqual(
    previous,
  );
  expect(harness.ctx.model).toEqual({ provider: "scoped", id: "main" });
  expect(harness.ctx.thinkingLevel).toBe("medium");
  expect(harness.statuses).toEqual([{ key: "scope", value: "scope:codex" }]);
  await expect(scopedStream(harness)).resolves.toBe("old-stream");
  expect(harness.entries.at(-1)?.data).toEqual({
    text: 'scope: ERROR — preset "noauth" no credentials resolved for noauth/noauth-main; scoped provider registration was not changed. Check the provider credentials.\nscope: previous preset "codex" restored; alias resolution remains on its targets.',
    error: true,
  });
});

test("missing target auth preserves the previous scoped provider and alias table", async () => {
  const harness = await createHarness(presets, {
    apiKeys: { old: "old-key", noauth: undefined, next: "next-key" },
    models: [
      target("old", "old-main", "Cloud main model"),
      target("noauth", "noauth-main", "Unauthenticated main model"),
      target("next", "next-main", "Local main model"),
    ],
  });
  const previous = harness.registry.getRegisteredProviderConfig("scoped");

  await harness.command("noauth", harness.ctx);

  expect(harness.registry.getRegisteredProviderConfig("scoped")).toEqual(
    previous,
  );
  expect(harness.registry.getRegisteredProviderConfig("scoped")?.apiKey).toBe(
    "local",
  );
  await expect(scopedStream(harness)).resolves.toBe("old-stream");
  expect(harness.statuses).toEqual([{ key: "scope", value: "scope:codex" }]);
  expect(harness.entries.at(-1)?.data.text).toContain(
    'previous preset "codex" restored',
  );
});

test("an unresolvable target rolls back to the previous provider and alias table", async () => {
  const harness = await createHarness(presets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });

  await harness.command("unavailable", harness.ctx);

  expect(harness.registry.find("scoped", "main")?.name).toBe("Cloud main model [S]");
  await expect(scopedStream(harness)).resolves.toBe("old-stream");
  expect(harness.statuses).toEqual([{ key: "scope", value: "scope:codex" }]);
  expect(harness.entries.at(-1)?.data.text).toContain(
    'previous preset "codex" restored',
  );
});

test("rejected persistence restores the visible preset as well as routing", async () => {
  const h = await createHarness(shortcutPresets, { models: markerModels() });
  h.appendEntryFailure = new Error("session storage unavailable");
  await expect(h.command("local", h.ctx)).rejects.toThrow("session storage unavailable");
  expect(h.statuses.at(-1)?.value).toBe("scope:codex");
  expect(await resolvedTarget(h, "main")).toBe("old/old-main");
  expect(ownerChoices().activePreset).toBe("codex");
});

test("a failed registry rollback disables alias resolution and requires a restart", async () => {
  const harness = await createHarness(presets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });
  harness.setStatusFailure = new Error("status failed");
  harness.providerConfigToReject = harness.registry.getRegisteredProviderConfig("scoped");

  await harness.command("local", harness.ctx);

  expect(harness.registry.find("scoped", "main")?.name).toBe("Local main model [S]");
  await expect(scopedStream(harness)).rejects.toThrow("provider rollback failed");
  expect(harness.registry.registryStreamCalls).toEqual([]);
  expect(harness.registry.providerStreamCalls).toEqual([]);
  expect(apiStreamCalls).toEqual([]);
  expect(harness.statuses).toEqual([{ key: "scope", value: "scope:codex" }]);
  expect(harness.entries.at(-1)?.data.text).toContain("restart the session");
});

test("repeated switches refresh scoped/main and preserve concrete selections", async () => {
  const harness = await createHarness(presets, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
    ],
  });

  expect(harness.registry.find("scoped", "main")).toMatchObject({
    provider: "scoped",
    id: "main",
  });
  expect(harness.registry.find("scoped", "main")?.name).toBe(
    "Cloud main model [S]",
  );

  await harness.command("local", harness.ctx);
  expect(harness.statuses).toEqual([
    { key: "scope", value: "scope:codex" },
    { key: "scope", value: "scope:local" },
  ]);
  expect(harness.ctx.model).toEqual({ provider: "scoped", id: "main" });
  expect(harness.registry.find("scoped", "main")).toMatchObject({
    provider: "scoped",
    id: "main",
  });
  expect(harness.registry.find("scoped", "main")?.name).toBe(
    "Local main model [S]",
  );
  await expect(scopedStream(harness)).resolves.toBe("next-stream");
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "next",
    model: { provider: "next", id: "next-main" },
  });

  await harness.command("codex", harness.ctx);
  expect(harness.statuses).toEqual([
    { key: "scope", value: "scope:codex" },
    { key: "scope", value: "scope:local" },
    { key: "scope", value: "scope:codex" },
  ]);
  expect(harness.ctx.model).toEqual({ provider: "scoped", id: "main" });
  expect(harness.registry.find("scoped", "main")).toMatchObject({
    provider: "scoped",
    id: "main",
  });
  expect(harness.registry.find("scoped", "main")?.name).toBe(
    "Cloud main model [S]",
  );
  await expect(scopedStream(harness)).resolves.toBe("old-stream");
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "old",
    model: { provider: "old", id: "old-main" },
  });

  harness.ctx.model = { provider: "old", id: "old-main" };
  await harness.command("local", harness.ctx);
  expect(harness.ctx.model).toEqual({ provider: "old", id: "old-main" });
  expect(harness.registry.find("scoped", "main")?.name).toBe("Local main model [S]");
});

test("scoped streamSimple delegates parent and child aliases to exact concrete targets", async () => {
  const harness = await createHarness(markerPresets, {
    models: markerModels(),
  });
  const mainOptions = { reasoning: "medium" };

  await expect(
    scopedStream(harness, "main", mainOptions),
  ).resolves.toBe("old-stream");
  await expect(scopedStream(harness, "junior")).resolves.toBe("old-stream");

  const [mainCall, juniorCall] = harness.registry.providerStreamCalls;
  expect(harness.registry.find("old", "old-main")).toBe(mainCall.model);
  expect(harness.registry.find("old", "old-junior")).toBe(juniorCall.model);
  expect(mainCall).toMatchObject({ provider: "old" });
  expect(mainCall?.context).toBe(harness.ctx);
  expect(mainCall?.options).not.toBe(mainOptions);
  expect(mainCall?.options).toEqual({
    reasoning: "medium",
    sessionId: "session-abc",
    apiKey: "old-summary-key",
  });
  expect(juniorCall?.options).toEqual({
    sessionId: "session-abc",
    apiKey: "old-summary-key",
  });
  expect(mainOptions).toEqual({ reasoning: "medium" });
});

test("child remaps use fresh target auth and preserve non-auth caller options", async () => {
  let revision = 1;
  const harness = await createHarness({
    codex: {
      main: { model: "old/old-main" },
      remap: {
        "scoped/junior": { model: "golang/go-junior" },
        "scoped/summary": { model: "old/old-main", thinking: "low" },
      },
    },
  }, {
    parentSession: "parent.jsonl",
    models: [
      target("old", "old-main", "Cloud main model"),
      target("golang", "go-junior", "Go junior model"),
    ],
    requestAuth: {
      "golang/go-junior": async () => ({
        ok: true,
        apiKey: `go-key-${revision}`,
        headers: { authorization: `go-auth-${revision}` },
        baseUrl: `https://go.test/v${revision}`,
        env: { OPENCODE_API_KEY: `go-env-${revision}` },
      }),
    },
  });
  const caller = { reasoning: "low", sessionId: "caller-session" };
  const scopedAuth = {
    apiKey: "scoped-key",
    headers: { Authorization: "scoped-auth", "x-scoped": "scoped-header" },
    env: { OPENCODE_API_KEY: "scoped-env" },
  };
  const options = { ...caller, ...scopedAuth };

  await expect(scopedStream(harness, "junior", options)).resolves.toBe("golang-stream");
  revision = 2;
  await expect(scopedStream(harness, "junior", options)).resolves.toBe("golang-stream");

  expect(harness.registry.providerStreamCalls.map(({ model, options }) => ({ model, options })))
    .toEqual([1, 2].map((version) => ({
      model: expect.objectContaining({
        provider: "golang",
        id: "go-junior",
        baseUrl: `https://go.test/v${version}`,
      }),
      options: {
        ...caller,
        apiKey: `go-key-${version}`,
        headers: { authorization: `go-auth-${version}` },
        env: { OPENCODE_API_KEY: `go-env-${version}` },
      },
    })));
  expect(harness.registry.registryStreamCalls.map((call) => call.options)).toStrictEqual([caller, caller]);
  expect(options).toStrictEqual({ ...caller, ...scopedAuth });

  await expect(scopedStream(harness)).resolves.toBe("old-stream");
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "old",
    options: { apiKey: "old-summary-key", sessionId: "session-abc" },
  });
});

test("scoped requests use rotated credentials without re-registering the alias", async () => {
  let apiKey = "validation-key";
  const harness = await createHarness(presets, {
    models: [target("old", "old-main", "Cloud main model")],
    requestAuth: {
      "old/old-main": async () => ({ ok: true, apiKey }),
    },
  });

  apiKey = "initial-key";
  await expect(scopedStream(harness)).resolves.toBe("old-stream");
  apiKey = "rotated-key";
  await expect(scopedStream(harness)).resolves.toBe("old-stream");

  expect(harness.registry.providerStreamCalls.map((call) => call.options)).toEqual([
    { apiKey: "initial-key", sessionId: "session-abc" },
    { apiKey: "rotated-key", sessionId: "session-abc" },
  ]);
});

test("a remap auth failure affects only its request and recovers without a scope switch", async () => {
  const authLookups: string[] = [];
  let juniorAuth: RequestAuth = { ok: true, apiKey: "first-key" };
  const harness = await createHarness({
    codex: {
      main: { model: "old/old-main" },
      remap: {
        "scoped/junior": { model: "golang/go-junior" },
        "scoped/summary": { model: "old/old-main", thinking: "low" },
      },
    },
  }, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("golang", "go-junior", "Go junior model"),
    ],
    requestAuth: {
      "old/old-main": async () => {
        authLookups.push("old/old-main");
        return { ok: true, apiKey: "old-summary-key" };
      },
      "golang/go-junior": async () => {
        authLookups.push("golang/go-junior");
        return juniorAuth;
      },
    },
  });
  const registration = harness.registry.getRegisteredProviderConfig("scoped");
  const callsAtRegistration = authLookups.splice(0);

  await expect(scopedStream(harness, "junior")).resolves.toBe("golang-stream");
  juniorAuth = { ok: false, error: "credential unavailable" };
  await expect(scopedStream(harness, "junior")).resolves.toEqual({
    stopReason: "error",
    errorMessage: "credential unavailable",
  });
  await expect(scopedStream(harness)).resolves.toBe("old-stream");
  juniorAuth = { ok: true, apiKey: "recovered-key" };
  await expect(scopedStream(harness, "junior")).resolves.toBe("golang-stream");

  expect(callsAtRegistration).toStrictEqual(["old/old-main", "golang/go-junior"]);
  expect(authLookups).toEqual([
    "golang/go-junior",
    "golang/go-junior",
    "old/old-main",
    "golang/go-junior",
  ]);
  expect(harness.registry.getRegisteredProviderConfig("scoped")).toBe(registration);
  expect(registration?.apiKey).toBe("local");
  expect(harness.registry.providerStreamCalls.map(({ provider, options }) => [provider, options]))
    .toEqual([
      ["golang", { sessionId: "session-abc", apiKey: "first-key" }],
      ["old", { sessionId: "session-abc", apiKey: "old-summary-key" }],
      ["golang", { sessionId: "session-abc", apiKey: "recovered-key" }],
    ]);
});

test("scoped delegation returns the registry stream intact and forwards cancellation", async () => {
  const finishAuth = Promise.withResolvers<RequestAuth>();
  const harness = await createHarness(presets, {
    models: [target("old", "old-main", "Cloud main model")],
  });
  harness.registry.requestAuth.set("old/old-main", () => finishAuth.promise);
  const controller = new AbortController();
  const stream = scopedStreamHook(harness, "main", { signal: controller.signal });

  expect(harness.registry.lastRegistryStream).toBe(stream);
  expect(harness.registry.registryStreamCalls[0]?.options.signal).toBe(controller.signal);
  controller.abort(new Error("cancelled by caller"));
  finishAuth.resolve({ ok: true, apiKey: "unused-after-abort" });
  const result: TestStreamError = { stopReason: "aborted", errorMessage: "cancelled by caller" };
  await expect(stream.result()).resolves.toEqual(result);
  const events = [];
  for await (const event of stream) events.push(event);
  expect(events).toEqual([{ type: "error", reason: "aborted", error: result }]);
  expect(harness.registry.providerStreamCalls).toEqual([]);
});

test("startup keeps stubs on missing or throwing remap provider resolution", async () => {
  for (const lookup of [undefined, async () => { throw new Error("offline"); }]) {
    const harness = await createHarness({
      codex: {
        ...presets.codex,
        remap: { ...presets.codex.remap, "scoped/mid": { model: "next/next-main" } },
      },
    }, { models: markerModels(), apiKeys: { next: lookup } });
    expect(harness.registry.getRegisteredProviderConfig("scoped")).toEqual(harness.factoryConfig);
    expect(harness.entries.at(-1)?.data.text).toContain(lookup ? "next (offline)" : "next (not configured)");
  }
});

test("reselecting after failed startup retries until the preset is usable", async () => {
  launchOnLocal();
  const h = await createHarness(promptPresets, {
    models: markerModels(), apiKeys: { next: undefined },
  });
  await h.command("local", h.ctx);
  expect(h.entries.at(-1)?.data.text).toContain("no credentials");
  expect(h.sessionEntries.filter(e => e.customType === "scope-provider-state")).toEqual([]);
  h.registry.apiKeys.set("next", "recovered");
  h.selection = "local";
  await h.shortcuts[0].handler(h.ctx);
  await expect(scopedStream(h)).resolves.toBe("next-stream");
  expect(h.statuses).toEqual([{ key: "scope", value: "scope:local" }]);
  expect(h.beforeAgentStart()).toEqual(promptMessage(PROMPT_ENABLE));
  await h.command("local", h.ctx);
  expect(h.entries.at(-1)?.data.text).toBe('already on preset "local"');
  expect(h.beforeAgentStart()).toBeUndefined();
});

test("same preset can recover a missing model through the direct command", async () => {
  const h = await createHarness(shortcutPresets);
  h.registry.models.set("old/old-main", target("old", "old-main", "Main"));
  h.ctx.thinkingLevel = "low";
  await h.command("codex", h.ctx);
  expect(h.ctx.thinkingLevel).toBe("medium");
  await expect(scopedStream(h)).resolves.toBe("old-stream");
});

test("compatibility headers cannot make an unconfigured remap usable", async () => {
  const config = {
    ...presets,
    mixed: {
      ...presets.codex,
      remap: { ...presets.codex.remap, "scoped/junior": { model: "extra/child" } },
    },
  };
  const harness = await createHarness(config, {
    models: [target("old", "old-main", "Main"), target("extra", "child", "Child")],
    apiKeys: { extra: undefined },
    requestAuth: { "extra/child": { ok: true, headers: undefined } },
  });
  await harness.command("mixed", harness.ctx);
  expect(harness.entries.at(-1)?.data.text).toContain("extra (not configured)");
  expect(harness.statuses).toEqual([{ key: "scope", value: "scope:codex" }]);
  await expect(scopedStream(harness)).resolves.toBe("old-stream");

  // A resolved provider need not return a literal API key.
  const resolve = harness.registry.getProviderAuth.bind(harness.registry);
  harness.registry.getProviderAuth = async provider =>
    provider === "extra" ? { auth: {} } : resolve(provider);
  await harness.command("mixed", harness.ctx);
  expect(harness.statuses.at(-1)?.value).toBe("scope:mixed");
});

test("a remap-only target without credentials fails registration with a clear error", async () => {
  const harness = await createHarness({
    codex: {
      main: { model: "old/old-main" },
      remap: {
        "scoped/junior": { model: "golang/go-junior" },
        "scoped/summary": { model: "old/old-main", thinking: "low" },
      },
    },
  }, {
    models: [
      target("old", "old-main", "Cloud main model"),
      target("golang", "go-junior", "Go junior model"),
    ],
    requestAuth: { "golang/go-junior": { ok: false, error: "no key" } },
  });

  expect(harness.registry.getRegisteredProviderConfig("scoped")).toEqual(harness.factoryConfig);
  expect(harness.entries.at(-1)?.data).toEqual({
    text: 'scope: ERROR — preset "codex" could not resolve target credentials: golang (no key); scoped provider registration was not changed. Check the provider credentials and reselect the preset with /scope.',
    error: true,
  });
  expect(harness.statuses).toEqual([]);
});

test("pre-upgrade stubs fail closed without dispatching to the placeholder endpoint", async () => {
  const harness = await createHarness(markerPresets, {
    models: markerModels(),
    deferSessionStart: true,
  });
  await expect(scopedStream(harness, "senior")).rejects.toThrow(
    "scoped/senior: no resolved target",
  );
  expect(harness.registry.registryStreamCalls).toEqual([]);
  expect(apiStreamCalls).toEqual([]);
});

test("the PI_SCOPE_REWRITE kill switch fails closed", async () => {
  const harness = await createHarness(presets, {
    models: [target("old", "old-main", "Cloud main model")],
  });
  process.env.PI_SCOPE_REWRITE = "0";

  await expect(scopedStream(harness)).rejects.toThrow("PI_SCOPE_REWRITE=0");
  expect(harness.registry.registryStreamCalls).toEqual([]);
  expect(harness.registry.providerStreamCalls).toEqual([]);
  expect(apiStreamCalls).toEqual([]);
});

test("a target preset pointing at the scoped provider rejects as a cycle", async () => {
  process.env.PI_SCOPE = "cyclic";
  const harness = await createHarness(
    { cyclic: { main: { model: "scoped/main" }, remap: {} } },
  );

  await expect(scopedStream(harness)).rejects.toThrow(
    /scoped\/main targets scoped\/main: a scoped alias cannot resolve to another scoped alias/,
  );
  expect(harness.registry.providerStreamCalls).toEqual([]);
});

test("registers one native summary handler per event and declines direct models", async () => {
  const harness = await createHarness(presets, {
    models: [target("old", "old-main", "Cloud main model")],
  });
  expect(harness.summaryHandlers.session_before_compact).toHaveLength(1);
  expect(harness.summaryHandlers.session_before_tree).toHaveLength(1);

  harness.ctx.model = { provider: "old", id: "old-main" };
  const signal = new AbortController().signal;
  await expect(
    harness.summaryHandlers.session_before_compact[0](
      { preparation: {}, signal },
      harness.ctx,
    ),
  ).resolves.toBeUndefined();
  await expect(
    harness.summaryHandlers.session_before_tree[0](
      {
        preparation: { userWantsSummary: true, entriesToSummarize: [{}] },
        signal,
      },
      harness.ctx,
    ),
  ).resolves.toBeUndefined();
  expect(compactCalls).toEqual([]);
  expect(treeCalls).toEqual([]);
});

test("passes native compaction state and exact concrete request configuration through unchanged", async () => {
  process.env.PI_SCOPE_SUMMARY_COMPACTION = "1";
  const concrete = {
    ...target("old", "old-main", "Cloud main model"),
    thinkingLevelMap: { high: "xhigh" },
  };
  const harness = await createHarness(
    {
      codex: {
        main: { model: "old/old-main", thinking: "high" },
        remap: { "scoped/summary": { model: "old/old-main", thinking: "high" } },
      },
    },
    {
      models: [concrete],
      requestAuth: {
        "old/old-main": {
          ok: true,
          apiKey: "resolved-key",
          baseUrl: "https://resolved.test/v1",
          headers: { "x-auth": "resolved" },
          env: { AUTH_ENV: "resolved" },
        },
      },
    },
  );
  const preparation = {
    firstKeptEntryId: "kept-1",
    messagesToSummarize: [{ role: "user", content: "old" }],
    turnPrefixMessages: [{ role: "user", content: "split" }],
    isSplitTurn: true,
    tokensBefore: 9876,
    previousSummary: "previous summary",
    fileOps: { read: ["read.ts"], modified: ["changed.ts"] },
    settings: { enabled: true, reserveTokens: 123, keepRecentTokens: 456 },
  };
  const controller = new AbortController();

  const result = await harness.summaryHandlers.session_before_compact[0](
    {
      preparation,
      customInstructions: "focus on decisions",
      reason: "overflow",
      willRetry: true,
      signal: controller.signal,
    },
    harness.ctx,
  );

  expect(result).toEqual({ compaction: compactResult });
  expect(lastTargetCall(harness)).toMatchObject({
    model: { ...concrete, baseUrl: "https://resolved.test/v1" },
    options: { apiKey: "resolved-key", headers: { "x-auth": "resolved" }, env: { AUTH_ENV: "resolved" } },
  });
  expect(compactCalls).toEqual([
    [
      preparation,
      concrete,
      undefined,
      undefined,
      "focus on decisions",
      controller.signal,
      "high",
      expect.any(Function),
      undefined,
      { enabled: true, maxRetries: 3, baseDelayMs: 2000 },
    ],
  ]);
});

test("summary attempts rotate credentials and keep Pi's routing options", async () => {
  const h = await createListHarness(["qwen"]);
  const signal = new AbortController().signal;
  const event = { preparation: { userWantsSummary: true, entriesToSummarize: [{}] }, signal };
  await h.summaryHandlers.session_before_tree[0](event, h.ctx);
  const options = treeCalls[0][1];
  expect(options.thinkingLevel).toBe("off");
  h.registry.requestAuth.set("desk/qwen", async () => ({ ok: true, apiKey: "rotated" }));
  await summaryAttempt(options.model, options.streamFn, signal);
  expect(h.registry.providerStreamCalls.map(c => c.options)).toEqual(
    ["desk-summary-key", "rotated"].map(apiKey => ({
      apiKey, signal, sessionId: "summary-route", cacheRetention: "none",
    })),
  );
});

test("passes branch instructions, reserve, retry, usage and file details through native generation", async () => {
  const concrete = target("old", "old-main", "Cloud main model");
  const harness = await createHarness(presets, {
    models: [concrete],
    requestAuth: {
      "old/old-main": {
        ok: true,
        apiKey: "tree-key",
        headers: { "x-tree": "yes" },
        env: { TREE_ENV: "yes" },
      },
    },
  });
  const entries = [{ type: "message", id: "entry-1" }];
  const signal = new AbortController().signal;

  const result = await harness.summaryHandlers.session_before_tree[0](
    {
      preparation: {
        userWantsSummary: true,
        entriesToSummarize: entries,
        customInstructions: "tree focus",
        replaceInstructions: true,
      },
      signal,
    },
    harness.ctx,
  );

  expect(treeCalls).toEqual([
    [
      entries,
      {
        model: concrete,
        thinkingLevel: "low",
        streamFn: expect.any(Function),
        signal,
        customInstructions: "tree focus",
        replaceInstructions: true,
        reserveTokens: 4321,
        retry: { enabled: true, maxRetries: 3, baseDelayMs: 2000 },
      },
    ],
  ]);
  expect(lastTargetCall(harness)?.options).toMatchObject({
    apiKey: "tree-key", headers: { "x-tree": "yes" }, env: { TREE_ENV: "yes" },
  });
  expect(result).toEqual({
    summary: {
      summary: "branch summary",
      usage: treeResult.usage,
      details: {
        readFiles: ["branch-read.ts"],
        modifiedFiles: ["branch-write.ts"],
      },
    },
  });
});

test("declines tree generation when no summary is requested or there are no entries", async () => {
  const harness = await createHarness(presets, {
    models: [target("old", "old-main", "Cloud main model")],
  });
  const signal = new AbortController().signal;

  await expect(
    harness.summaryHandlers.session_before_tree[0](
      {
        preparation: { userWantsSummary: false, entriesToSummarize: [{}] },
        signal,
      },
      harness.ctx,
    ),
  ).resolves.toBeUndefined();
  await expect(
    harness.summaryHandlers.session_before_tree[0](
      {
        preparation: { userWantsSummary: true, entriesToSummarize: [] },
        signal,
      },
      harness.ctx,
    ),
  ).resolves.toBeUndefined();
  expect(treeCalls).toEqual([]);
});

test("compaction and branch summaries use the dedicated summary target, not the active work alias", async () => {
  process.env.PI_SCOPE_SUMMARY_COMPACTION = "1";
  const mainModel = target("old", "old-main", "Cloud main model");
  const summaryModel = target("old", "old-junior", "Cloud junior model");
  const harness = await createHarness(
    {
      codex: {
        main: { model: "old/old-main", thinking: "xhigh" },
        remap: {
          "scoped/junior": { model: "old/old-junior", thinking: "off" },
          "scoped/summary": { model: "old/old-junior", thinking: "low" },
        },
      },
    },
    {
      models: [mainModel, summaryModel],
      requestAuth: {
        "old/old-main": { ok: true, apiKey: "main-key" },
        "old/old-junior": { ok: true, apiKey: "summary-key" },
      },
    },
  );
  const signal = new AbortController().signal;

  // Compaction routes to the dedicated summary model with its own thinking
  // level, independent of the active scoped/main work alias.
  await harness.summaryHandlers.session_before_compact[0](
    { preparation: { firstKeptEntryId: "kept" }, signal },
    harness.ctx,
  );
  expect(compactCalls).toHaveLength(1);
  expect(compactCalls[0][1]).toEqual(summaryModel);
  expect(lastTargetCall(harness)?.options).toMatchObject({ apiKey: "summary-key" });
  expect(compactCalls[0][6]).toBe("low");

  // Branch summaries use the same dedicated summary model and credentials.
  await harness.summaryHandlers.session_before_tree[0](
    {
      preparation: { userWantsSummary: true, entriesToSummarize: [{}] },
      signal,
    },
    harness.ctx,
  );
  expect(treeCalls).toHaveLength(1);
  expect(treeCalls[0][1].model).toEqual(summaryModel);
  expect(lastTargetCall(harness)?.options).toMatchObject({ apiKey: "summary-key" });
});

test("compaction yields by default so cached-compaction can use the session's cached prompt", async () => {
  const harness = await createHarness(
    {
      codex: {
        main: { model: "old/old-main", thinking: "xhigh" },
        remap: { "scoped/summary": { model: "old/old-junior", thinking: "low" } },
      },
    },
    {
      models: [target("old", "old-main", "Cloud main model"), target("old", "old-junior", "Cloud junior model")],
      requestAuth: {
        "old/old-main": { ok: true, apiKey: "main-key" },
        "old/old-junior": { ok: true, apiKey: "summary-key" },
      },
    },
  );
  const result = await harness.summaryHandlers.session_before_compact[0](
    { preparation: { firstKeptEntryId: "kept" }, signal: new AbortController().signal },
    harness.ctx,
  );
  expect(result).toBeUndefined();
  expect(compactCalls).toEqual([]);
});

test("scoped/summary is validated but never exposed as a selectable work model", async () => {
  const harness = await createHarness(markerPresets, {
    models: markerModels(),
  });
  const names = scopedNames(harness);
  expect(names.main).toBeDefined();
  expect(names.junior).toBeDefined();
  expect(names.summary).toBeUndefined();
});

test("a preset without a scoped/summary entry fails registration and keeps the stub", async () => {
  const harness = await createHarness(
    { codex: { main: { model: "old/old-main" }, remap: {} } },
    {
      models: [target("old", "old-main", "Cloud main model")],
    },
  );
  expect(harness.entries.at(-1)?.data).toEqual({
    text: 'scope: ERROR — preset "codex" has no resolvable scoped/summary target; compaction and /tree branch summaries would be cancelled. Check the scopeProvider settings and models.',
    error: true,
  });
  expect(harness.messages).toEqual([]);
  expect(scopedNames(harness).main).toBe(
    "scoped/main (preset stub, upgraded at session start) [S]",
  );
});

test("a scoped/summary target absent from the registry fails registration clearly", async () => {
  const harness = await createHarness(
    {
      codex: {
        main: { model: "old/old-main" },
        remap: { "scoped/summary": { model: "old/old-missing", thinking: "low" } },
      },
    },
    {
      models: [target("old", "old-main", "Cloud main model")],
    },
  );
  expect(harness.entries.at(-1)?.data).toEqual({
    text: 'scope: ERROR — preset "codex" has no resolvable scoped/summary target; compaction and /tree branch summaries would be cancelled. Check the scopeProvider settings and models.',
    error: true,
  });
  expect(harness.messages).toEqual([]);
  expect(scopedNames(harness).main).toBe(
    "scoped/main (preset stub, upgraded at session start) [S]",
  );
});

test("a summary event cancels without native fallback when the dedicated target becomes unavailable", async () => {
  process.env.PI_SCOPE_SUMMARY_COMPACTION = "1";
  const mainModel = target("old", "old-main", "Cloud main model");
  const summaryModel = target("old", "old-junior", "Cloud junior model");
  const harness = await createHarness(
    {
      codex: {
        main: { model: "old/old-main" },
        remap: { "scoped/summary": { model: "old/old-junior", thinking: "low" } },
      },
    },
    { models: [mainModel, summaryModel] },
  );
  harness.registry.models.delete("old/old-junior");
  const signal = new AbortController().signal;
  await expect(
    harness.summaryHandlers.session_before_compact[0](
      { preparation: {}, signal },
      harness.ctx,
    ),
  ).resolves.toEqual({ cancel: true });
  expect(compactCalls).toEqual([]);
  expect(harness.entries.at(-1)?.data.text).toContain(
    "concrete target old/old-junior is unavailable",
  );
  expect(harness.entries.at(-1)?.data.error).toBe(true);
});

test("summaries observe only committed targets across deferred failure and successful scope commit", async () => {
  process.env.PI_SCOPE_SUMMARY_COMPACTION = "1";
  let rejectCredential!: (error: Error) => void;
  let credentialStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    credentialStarted = resolve;
  });
  const pendingCredential = new Promise<string | undefined>(
    (_resolve, reject) => {
      rejectCredential = reject;
    },
  );
  const oldModel = target("old", "old-main", "Cloud main model");
  const nextModel = target("next", "next-main", "Local main model");
  const harness = await createHarness(selectorPresets, {
    apiKeys: {
      old: "old-key",
      next: async () => {
        credentialStarted();
        return pendingCredential;
      },
    },
    models: [oldModel, nextModel],
    requestAuth: {
      "old/old-main": { ok: true, apiKey: "old-summary-key" },
      "next/next-main": { ok: true, apiKey: "next-summary-key" },
    },
  });
  const event = {
    preparation: { firstKeptEntryId: "kept" },
    signal: new AbortController().signal,
  };

  const switching = harness.command("local", harness.ctx);
  const step = await Promise.race([
    started.then(() => "validating credentials"),
    switching.then(() => "switch finished"),
  ]);
  expect(step).toBe("validating credentials");
  await harness.summaryHandlers.session_before_compact[0](event, harness.ctx);

  expect(compactCalls).toHaveLength(1);
  expect(compactCalls[0][1]).toEqual(oldModel);
  expect(lastTargetCall(harness)?.options).toMatchObject({ apiKey: "old-summary-key" });
  rejectCredential(new Error("credential lookup failed"));
  await switching;
  expect(harness.entries.at(-1)?.data.text).toContain(
    "could not resolve credentials for next/next-main: credential lookup failed",
  );
  await expect(scopedStream(harness)).resolves.toBe("old-stream");
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "old",
    model: { provider: "old", id: "old-main" },
  });

  harness.registry.apiKeys.set("next", "next-key");
  await harness.command("local", harness.ctx);
  await harness.summaryHandlers.session_before_compact[0](event, harness.ctx);

  expect(compactCalls).toHaveLength(2);
  expect(compactCalls[1][1]).toEqual(nextModel);
  expect(lastTargetCall(harness)?.options).toMatchObject({ apiKey: "next-summary-key" });
  await expect(scopedStream(harness)).resolves.toBe("next-stream");
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "next",
    model: { provider: "next", id: "next-main" },
  });
});

test("an in-flight summary keeps its target and thinking level across a scope switch", async () => {
  process.env.PI_SCOPE_SUMMARY_COMPACTION = "1";
  const authStarted = Promise.withResolvers<void>();
  const finishAuth = Promise.withResolvers<RequestAuth>();
  const oldModel = target("old", "old-main", "Cloud main model");
  const nextModel = target("next", "next-main", "Local main model");
  const harness = await createHarness({
    codex: {
      main: { model: "old/old-main" },
      remap: { "scoped/summary": { model: "old/old-main" } },
    },
    local: {
      main: { model: "next/next-main", thinking: "high" },
      remap: { "scoped/summary": { model: "next/next-main" } },
    },
  }, {
    models: [oldModel, nextModel],
  });
  harness.registry.requestAuth.set("old/old-main", async () => {
    authStarted.resolve();
    return finishAuth.promise;
  });
  const event = {
    preparation: { firstKeptEntryId: "kept" },
    signal: new AbortController().signal,
  };
  const inFlight = harness.summaryHandlers.session_before_compact[0](event, harness.ctx);
  await authStarted.promise;
  await harness.command("local", harness.ctx);
  expect(harness.ctx.thinkingLevel).toBe("high");
  finishAuth.resolve({ ok: true, apiKey: "old-summary-key" });
  await inFlight;

  expect(compactCalls[0][1]).toEqual(oldModel);
  expect(lastTargetCall(harness)?.options).toMatchObject({ apiKey: "old-summary-key" });
  expect(compactCalls[0][6]).toBe("medium");
});

test("reports auth and generation failures and cancels without alias fallback", async () => {
  process.env.PI_SCOPE_SUMMARY_COMPACTION = "1";
  const concrete = target("old", "old-main", "Cloud main model");
  const authHarness = await createHarness(presets, {
    apiKeys: { old: "old-key" },
    models: [concrete],
    requestAuth: { "old/old-main": { ok: false, error: "credential expired" } },
  });
  // Registration fails loud on the expired target credential before any request.
  expect(authHarness.entries.at(0)?.data.text).toContain(
    "could not resolve target credentials: old (credential expired)",
  );
  const signal = new AbortController().signal;
  await expect(
    authHarness.summaryHandlers.session_before_compact[0](
      { preparation: {}, signal },
      authHarness.ctx,
    ),
  ).resolves.toEqual({ cancel: true });
  expect(authHarness.registry.providerStreamCalls).toEqual([]);
  expect(authHarness.entries.at(-1)?.data).toEqual({
    text: "scope: ERROR — compaction with old/old-main failed: credential expired. Check the target model and credentials, then retry.",
    error: true,
  });

  authHarness.appendEntryFailure = new Error("entry sink unavailable");
  await expect(
    authHarness.summaryHandlers.session_before_compact[0](
      { preparation: {}, signal },
      authHarness.ctx,
    ),
  ).resolves.toEqual({ cancel: true });
  expect(authHarness.registry.providerStreamCalls).toEqual([]);
  // The entry sink failure is swallowed: no second compaction notice is
  // recorded on top of the session and first-attempt entries.
  expect(authHarness.entries).toHaveLength(2);

  treeFailure = new Error("non-retryable invalid request");
  const generationHarness = await createHarness(presets, {
    apiKeys: { old: "old-key" },
    models: [concrete],
  });
  await expect(
    generationHarness.summaryHandlers.session_before_tree[0](
      {
        preparation: { userWantsSummary: true, entriesToSummarize: [{}] },
        signal,
      },
      generationHarness.ctx,
    ),
  ).resolves.toEqual({ cancel: true });
  expect(generationHarness.entries.at(-1)?.data).toEqual({
    text: "scope: ERROR — branch summary with old/old-main failed: non-retryable invalid request. Check the target model and credentials, then retry.",
    error: true,
  });
});

test("forwards configured retry policy and cancels retry exhaustion, disabled retry and abort outcomes", async () => {
  process.env.PI_SCOPE_SUMMARY_COMPACTION = "1";
  const concrete = target("old", "old-main", "Cloud main model");
  const harness = await createHarness(presets, {
    models: [concrete],
  });
  const signal = new AbortController().signal;
  compactFailure = new Error("retry attempts exhausted");
  await expect(
    harness.summaryHandlers.session_before_compact[0](
      { preparation: {}, signal },
      harness.ctx,
    ),
  ).resolves.toEqual({ cancel: true });
  expect(compactCalls[0][9]).toEqual({
    enabled: true,
    maxRetries: 3,
    baseDelayMs: 2000,
  });

  compactCalls = [];
  compactFailure = new Error("retry disabled failure");
  retrySettings = { enabled: false, maxRetries: 0, baseDelayMs: 5 };
  await expect(
    harness.summaryHandlers.session_before_compact[0](
      { preparation: {}, signal },
      harness.ctx,
    ),
  ).resolves.toEqual({ cancel: true });
  expect(compactCalls[0][9]).toEqual({
    enabled: false,
    maxRetries: 0,
    baseDelayMs: 5,
  });

  compactFailure = undefined;
  const controller = new AbortController();
  controller.abort();
  await expect(
    harness.summaryHandlers.session_before_compact[0](
      { preparation: {}, signal: controller.signal },
      harness.ctx,
    ),
  ).resolves.toEqual({ cancel: true });
});

// --- OpenCode session identity ---------------------------------------------

// OpenCode Go target as pi reports it. Scoped aliases inherit the target's base
// URL, so the same routing gate applies to resolved and pass-through requests.
function goTarget(id: string): Model {
  return {
    ...target("opencode-go", id, `Go ${id}`),
    baseUrl: "https://opencode.ai/zen/go/v1",
  };
}

const goPresets: ScopeConfig = {
  go: {
    main: { model: "opencode-go/go-main" },
    remap: {
      "scoped/summary": { model: "opencode-go/go-summary", thinking: "low" },
    },
  },
};

async function goHarness(summaryAuth?: RequestAuth) {
  process.env.PI_SCOPE = "go";
  return createHarness(
    goPresets,
    {
      models: [goTarget("go-main"), goTarget("go-summary")],
      requestAuth: summaryAuth
        ? { "opencode-go/go-summary": summaryAuth }
        : undefined,
    },
  );
}

test("scoped OpenCode completions carry the conversation session id", async () => {
  const harness = await goHarness();
  const concrete = harness.registry.find("opencode-go", "go-main");
  const options = { reasoning: "medium" };

  await scopedStream(harness, "main", options);

  const call = lastTargetCall(harness);
  expect(call?.model).toBe(concrete);
  expect(call?.options).not.toBe(options);
  expect(call?.options).toEqual({
    reasoning: "medium",
    sessionId: "session-abc",
    apiKey: "opencode-go-summary-key",
  });
  expect(options).toEqual({ reasoning: "medium" });
});

test("the target receives semantic session identity without inheriting scoped headers", async () => {
  process.env.PI_SCOPE = "codex";
  const mainModel = target("old", "old-main", "Cloud main model");
  const harness = await createHarness(presets, {
    models: [mainModel],
  });
  const options = { headers: { "x-scoped-auth": "scoped-header" } };

  await scopedStream(harness, "main", options);

  expect(lastTargetCall(harness)?.options).not.toBe(options);
  expect(lastTargetCall(harness)?.options).toEqual({
    sessionId: "session-abc",
    apiKey: "old-summary-key",
  });
  expect(options).toEqual({ headers: { "x-scoped-auth": "scoped-header" } });
});


test("a caller-provided session id remains authoritative", async () => {
  const harness = await goHarness();

  for (const sessionId of ["caller-session", ""]) {
    const options = { reasoning: "medium", sessionId };

    await scopedStream(harness, "main", options);

    expect(lastTargetCall(harness)?.options).not.toBe(options);
    expect(lastTargetCall(harness)?.options).toEqual({
      reasoning: "medium",
      sessionId,
      apiKey: "opencode-go-summary-key",
    });
  }
});

test("no session id is fabricated when the session reports none", async () => {
  const harness = await goHarness();
  harness.ctx.sessionManager.getSessionId = () => undefined;
  const options = { reasoning: "medium" };

  await scopedStream(harness, "main", options);

  expect(lastTargetCall(harness)?.options).not.toBe(options);
  expect(lastTargetCall(harness)?.options).toEqual({
    reasoning: "medium",
    apiKey: "opencode-go-summary-key",
  });
});

test("summary requests leave identity and headers to Pi", async () => {
  process.env.PI_SCOPE_SUMMARY_COMPACTION = "1";
  const harness = await goHarness({
    ok: true,
    apiKey: "summary-key",
    headers: { "x-auth": "resolved" },
  });
  const signal = new AbortController().signal;

  await harness.summaryHandlers.session_before_compact[0](
    { preparation: { firstKeptEntryId: "kept" }, signal },
    harness.ctx,
  );
  await harness.summaryHandlers.session_before_tree[0](
    {
      preparation: {
        userWantsSummary: true,
        entriesToSummarize: [{ type: "message", id: "entry-1" }],
        customInstructions: undefined,
        replaceInstructions: false,
      },
      signal,
    },
    harness.ctx,
  );

  expect(compactCalls).toHaveLength(1);
  expect(compactCalls[0]).toHaveLength(10);
  expect(compactCalls[0][3]).toBeUndefined();
  expect(treeCalls).toHaveLength(1);
  expect(treeCalls[0][1].headers).toBeUndefined();
  expect(harness.registry.providerStreamCalls.map(c => c.options)).toEqual(
    [0, 1].map(() => expect.objectContaining({ headers: { "x-auth": "resolved" }, sessionId: "summary-route" })),
  );
  expect(treeCalls[0][1]).not.toHaveProperty("sessionId");
});

// ---------------------------------------------------------------------------
// None scope (built-in): every alias follows the manually selected model
// ---------------------------------------------------------------------------

test("none is a built-in scope offered with or without configured presets", async () => {
  const empty = await createHarness({});
  expect(empty.completions("")).toEqual([{ value: "none", label: "none" }]);

  const configured = await createHarness(markerPresets, {
    models: markerModels(),
  });
  expect(configured.completions("")).toEqual([
    { value: "codex", label: "codex" },
    { value: "local", label: "local" },
    { value: "none", label: "none" },
  ]);
});

test("PI_SCOPE=none launches, persists, and asks for a model selection", async () => {
  process.env.PI_SCOPE = "none";
  const harness = await createHarness({});

  expect(harness.registry.getRegisteredProviderConfig("scoped")?.name).toBe(
    "Scoped (none)",
  );
  expect(scopedNames(harness)).toEqual({
    main: "Selected model (none scope) [S]",
    junior: "Selected model (none scope)",
    mid: "Selected model (none scope)",
    senior: "Selected model (none scope)",
    staff: "Selected model (none scope)",
    principal: "Selected model (none scope)",
    reviewer: "Selected model (none scope)",
  });
  expect(harness.statuses).toEqual([{ key: "scope", value: "scope:none" }]);
  expect(harness.entries).toEqual([
    {
      type: "custom",
      customType: "scoped",
      data: {
        text: "scope none: no model selected yet; pick a model with the model picker and sub-agents and summaries will follow it",
        error: false,
      },
    },
  ]);
  expect(
    harness.sessionEntries.filter(
      (entry) => entry.customType === "scope-provider-state",
    ),
  ).toEqual([
    { type: "custom", customType: "scope-provider-state", data: { preset: "none" } },
  ]);
});

test("resuming restores a persisted none scope without a config entry", async () => {
  process.env.PI_SCOPE = "none";
  const launched = await createHarness({});
  const saved = [...launched.sessionEntries];

  const resumed = await createHarness({}, { sessionEntries: saved });

  expect(resumed.registry.getRegisteredProviderConfig("scoped")?.name).toBe(
    "Scoped (none)",
  );
  expect(resumed.statuses).toEqual([{ key: "scope", value: "scope:none" }]);
});

test("a configured preset named none is shadowed by the built-in", async () => {
  process.env.PI_SCOPE = "none";
  const config: ScopeConfig = {
    none: {
      main: { model: "next/next-main" },
      remap: { "scoped/summary": { model: "next/next-main", thinking: "low" } },
    },
  };
  const oldMain = target("old", "old-main", "Cloud main model");
  const nextMain = target("next", "next-main", "Local main model");
  const harness = await createHarness(config, {
    models: [oldMain, nextMain],
  });

  expect(harness.registry.getRegisteredProviderConfig("scoped")?.name).toBe(
    "Scoped (none)",
  );
  harness.modelSelect(
    { type: "model_select", model: oldMain, previousModel: undefined, source: "set" },
    harness.ctx,
  );
  await expect(scopedStream(harness, "main")).resolves.toBe("old-stream");
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "old",
    model: { provider: "old", id: "old-main" },
  });
});

test("only top-level concrete selections update the followed model", async () => {
  const nextMain = target("next", "next-main", "Local main model");
  const oldJunior = target("old", "old-junior", "Cloud junior model");
  const main = await createHarness(markerPresets, {
    models: markerModels(),
  });

  main.modelSelect(
    { type: "model_select", model: nextMain, previousModel: undefined, source: "set" },
    main.ctx,
  );
  expect(ownerChoices().followModel).toEqual({
    provider: "next",
    id: "next-main",
  });

  main.modelSelect(
    {
      type: "model_select",
      model: { provider: "scoped", id: "mid" },
      previousModel: nextMain,
      source: "cycle",
    },
    main.ctx,
  );
  expect(ownerChoices().followModel).toEqual({
    provider: "next",
    id: "next-main",
  });

  main.modelSelect({ type: "model_select" }, main.ctx);
  expect(ownerChoices().followModel).toEqual({
    provider: "next",
    id: "next-main",
  });

  const child = await createHarness(markerPresets, {
    models: markerModels(),
    parentSession: "/tmp/parent-session.jsonl",
  });
  child.modelSelect(
    { type: "model_select", model: oldJunior, previousModel: undefined, source: "restore" },
    child.ctx,
  );
  expect(ownerChoices().followModel).toEqual({
    provider: "next",
    id: "next-main",
  });
});

test("sub-agent scoped completion delegates to the followed model with its credentials", async () => {
  const main = await createHarness(markerPresets, {
    models: markerModels(),
  });
  await main.command("none", main.ctx);
  const selected = target("next", "next-main", "Local main model");
  main.modelSelect(
    { type: "model_select", model: selected, previousModel: undefined, source: "set" },
    main.ctx,
  );

  const child = await createHarness(markerPresets, {
    models: markerModels(),
    parentSession: "/tmp/parent-session.jsonl",
  });

  await expect(scopedStream(child, "mid")).resolves.toBe("next-stream");
  expect(lastTargetCall(child)?.model).toEqual(selected);
  expect(lastTargetCall(child)?.options).toEqual({
    sessionId: "session-abc",
    apiKey: "next-summary-key",
  });
});

test("a scoped request without a followed model fails with a clear pick-a-model error", async () => {
  process.env.PI_SCOPE = "none";
  const harness = await createHarness({});
  await expect(scopedStream(harness, "mid")).rejects.toThrow(
    /scope none has no selected model yet; pick a model with the model picker/,
  );
});

test("session start seeds the followed model from the latest concrete model change", async () => {
  process.env.PI_SCOPE = "none";
  const harness = await createHarness({}, {
    models: markerModels(),
    sessionEntries: [
      { type: "model_change", provider: "old", modelId: "old-main" },
      { type: "model_change", provider: "scoped", modelId: "mid" },
      { type: "model_change", provider: "next", modelId: "next-main" },
    ],
  });

  await expect(scopedStream(harness, "mid")).resolves.toBe("next-stream");
  expect(lastTargetCall(harness)).toMatchObject({
    provider: "next",
    model: { provider: "next", id: "next-main" },
  });
});

test("an unavailable followed model reports at session start and fails requests", async () => {
  process.env.PI_SCOPE = "none";
  const harness = await createHarness({}, {
    sessionEntries: [
      { type: "model_change", provider: "ghost", modelId: "ghost-main" },
    ],
  });

  expect(harness.entries.at(-1)?.data).toMatchObject({
    error: true,
    text: expect.stringContaining("ghost/ghost-main is not available"),
  });
  await expect(scopedStream(harness, "mid")).rejects.toThrow(
    /selected model ghost\/ghost-main is not available/,
  );
});

test("compaction and branch summaries use the followed model in none scope", async () => {
  process.env.PI_SCOPE = "none";
  process.env.PI_SCOPE_SUMMARY_COMPACTION = "1";
  const followed = target("next", "next-main", "Local main model");
  const harness = await createHarness({}, { models: [followed] });
  harness.modelSelect(
    { type: "model_select", model: followed, previousModel: undefined, source: "set" },
    harness.ctx,
  );
  const signal = new AbortController().signal;

  await harness.summaryHandlers.session_before_compact[0](
    { preparation: { firstKeptEntryId: "kept" }, signal },
    harness.ctx,
  );
  expect(compactCalls).toHaveLength(1);
  expect(compactCalls[0][1]).toEqual(followed);
  expect(compactCalls[0][6]).toBe("medium");

  await harness.summaryHandlers.session_before_tree[0](
    {
      preparation: { userWantsSummary: true, entriesToSummarize: [{}] },
      signal,
    },
    harness.ctx,
  );
  expect(treeCalls).toHaveLength(1);
  expect(treeCalls[0][1].model).toEqual(followed);
  expect(treeCalls[0][1].thinkingLevel).toBe("medium");
});

test("summaries cancel with a clear notice when none scope has no followed model", async () => {
  process.env.PI_SCOPE = "none";
  process.env.PI_SCOPE_SUMMARY_COMPACTION = "1";
  const harness = await createHarness({});
  const signal = new AbortController().signal;

  await expect(
    harness.summaryHandlers.session_before_compact[0](
      { preparation: {}, signal },
      harness.ctx,
    ),
  ).resolves.toEqual({ cancel: true });
  expect(harness.entries.at(-1)?.data).toMatchObject({
    error: true,
    text: expect.stringContaining("the followed model (scope none)"),
  });
});

test("compaction follows the selected model when the session model is already concrete", async () => {
  process.env.PI_SCOPE = "none";
  process.env.PI_SCOPE_SUMMARY_COMPACTION = "1";
  const followed = target("next", "next-main", "Local main model");
  const harness = await createHarness({}, { models: [followed] });
  harness.modelSelect(
    { type: "model_select", model: followed, previousModel: undefined, source: "set" },
    harness.ctx,
  );
  harness.ctx.model = followed;
  const signal = new AbortController().signal;

  await harness.summaryHandlers.session_before_compact[0](
    { preparation: { firstKeptEntryId: "kept" }, signal },
    harness.ctx,
  );
  expect(compactCalls).toHaveLength(1);
  expect(compactCalls[0][1]).toEqual(followed);
});

test("a followed provider without an api key drops the stale scoped credential", async () => {
  const main = await createHarness(markerPresets, {
    models: markerModels(),
    requestAuth: { "next/next-main": { ok: true } },
  });
  await main.command("none", main.ctx);
  const selected = target("next", "next-main", "Local main model");
  main.modelSelect(
    { type: "model_select", model: selected, previousModel: undefined, source: "set" },
    main.ctx,
  );

  await expect(
    scopedStream(main, "main", { apiKey: "stale-scoped-key" }),
  ).resolves.toBe("next-stream");
  expect(lastTargetCall(main)?.options).toEqual({ sessionId: "session-abc" });
});

test("/scope none unscopes a scoped/main session to the concrete model in use", async () => {
  const oldMain = target("old", "old-main", "Cloud main model");
  const harness = await createHarness(markerPresets, {
    models: markerModels(),
  });

  await harness.command("none", harness.ctx);

  expect(harness.setModelCalls).toEqual([oldMain]);
  expect(harness.ctx.model).toEqual(oldMain);
  expect(ownerChoices().followModel).toEqual({
    provider: "old",
    id: "old-main",
  });
  expect(harness.registry.getRegisteredProviderConfig("scoped")?.name).toBe(
    "Scoped (none)",
  );
  expect(harness.statuses).toEqual([
    { key: "scope", value: "scope:codex" },
    { key: "scope", value: "scope:none" },
  ]);
  await expect(scopedStream(harness, "mid")).resolves.toBe("old-stream");
});

test("/scope none keeps an already-concrete session model and follows it", async () => {
  const nextMain = target("next", "next-main", "Local main model");
  const harness = await createHarness(markerPresets, {
    models: markerModels(),
  });
  harness.ctx.model = nextMain;

  await harness.command("none", harness.ctx);

  expect(harness.setModelCalls).toEqual([]);
  expect(ownerChoices().followModel).toEqual({
    provider: "next",
    id: "next-main",
  });
  await expect(scopedStream(harness, "main")).resolves.toBe("next-stream");
});

test("a failed unscope keeps the none switch and reports the failure", async () => {
  const harness = await createHarness(markerPresets, {
    models: markerModels(),
  });
  harness.setModelResult = false;

  await harness.command("none", harness.ctx);

  expect(harness.ctx.model).toEqual({ provider: "scoped", id: "main" });
  expect(harness.registry.getRegisteredProviderConfig("scoped")?.name).toBe(
    "Scoped (none)",
  );
  expect(
    harness.entries.map((entry) => entry.data.text).join("\n"),
  ).toContain(
    "scope: ERROR — scope none could not switch the session to old/old-main",
  );
});

test("switching back to a preset keeps the concrete session model and restores the table", async () => {
  const nextMain = target("next", "next-main", "Local main model");
  const harness = await createHarness(markerPresets, {
    models: markerModels(),
  });
  await harness.command("none", harness.ctx);
  harness.modelSelect(
    { type: "model_select", model: nextMain, previousModel: undefined, source: "set" },
    harness.ctx,
  );
  harness.ctx.model = nextMain;

  await harness.command("codex", harness.ctx);

  expect(harness.ctx.model).toEqual(nextMain);
  expect(harness.registry.getRegisteredProviderConfig("scoped")?.name).toBe(
    "Scoped",
  );
  await expect(scopedStream(harness, "junior")).resolves.toBe("old-stream");
});

test("a failed switch away from none restores the none provider", async () => {
  const config: ScopeConfig = {
    ...markerPresets,
    unavailable: {
      main: { model: "missing/missing-main" },
      remap: {
        "scoped/summary": { model: "missing/missing-main", thinking: "low" },
      },
    },
  };
  const harness = await createHarness(config, {
    models: markerModels(),
  });
  await harness.command("none", harness.ctx);
  expect(harness.registry.getRegisteredProviderConfig("scoped")?.name).toBe(
    "Scoped (none)",
  );

  await harness.command("unavailable", harness.ctx);

  expect(harness.registry.getRegisteredProviderConfig("scoped")?.name).toBe(
    "Scoped (none)",
  );
  expect(harness.entries.at(-1)?.data).toMatchObject({
    error: true,
    text: expect.stringContaining('previous preset "none" restored'),
  });
  await expect(scopedStream(harness, "mid")).resolves.toBe("old-stream");
});

test("none scope tracks model selections but not thinking levels", async () => {
  process.env.PI_SCOPE = "none";
  const harness = await createHarness({});
  expect(harness.registeredEvents).toContain("model_select");
  expect(harness.registeredEvents).not.toContain("thinking_level_select");
  expect(harness.ctx.thinkingLevel).toBe("medium");
});

// ---------------------------------------------------------------------------
// Scope prompt injection
// ---------------------------------------------------------------------------

const PROMPT_ENABLE =
  "Local scope: do not run sub-agents in parallel. At most one at a time.";
const PROMPT_DISABLE = "Local scope ended: sub-agents may run in parallel again.";
const OTHER_ENABLE = "Go scope: prefer the repository's own tooling.";
const OTHER_DISABLE = "Go scope constraints lifted.";

const promptPresets: ScopeConfig = {
  codex: {
    main: { model: "old/old-main" },
    remap: { "scoped/summary": { model: "old/old-main", thinking: "low" } },
  },
  local: {
    main: { model: "next/next-main" },
    remap: { "scoped/summary": { model: "next/next-main", thinking: "low" } },
    prompt: { enable: PROMPT_ENABLE, disable: PROMPT_DISABLE },
  },
  go: {
    main: { model: "golang/go-main" },
    remap: { "scoped/summary": { model: "golang/go-main", thinking: "low" } },
  },
};

type PromptHarnessOptions = {
  models?: Model[];
  parentSession?: string;
};

async function createPromptHarness(
  options: PromptHarnessOptions = {},
  config: ScopeConfig = promptPresets,
): Promise<Harness> {
  return createHarness(config, {
    models: options.models ?? [
      target("old", "old-main", "Cloud main model"),
      target("next", "next-main", "Local main model"),
      target("golang", "go-main", "Go main model"),
    ],
    parentSession: options.parentSession,
  });
}

// Launch the session directly on the `local` preset so the prompt is armed by
// session start rather than by a switch.
function launchOnLocal(): void {
  process.env.PI_SCOPE = "local";
}

function promptMessage(content: string) {
  return {
    message: { customType: "scope-prompt", content, display: true },
  };
}

test("injects the entering preset's enable prompt once on the next turn", async () => {
  const harness = await createPromptHarness();
  expect(harness.beforeAgentStart()).toBeUndefined();

  await harness.command("local", harness.ctx);
  expect(harness.beforeAgentStart()).toEqual(promptMessage(PROMPT_ENABLE));
  expect(harness.beforeAgentStart()).toBeUndefined();
  // The prompt reaches context through the hook, never as an LLM message.
  expect(harness.messages).toEqual([]);
});

test("injects the leaving preset's disable prompt when switching away", async () => {
  const harness = await createPromptHarness();
  await harness.command("local", harness.ctx);
  harness.beforeAgentStart();

  await harness.command("codex", harness.ctx);
  expect(harness.beforeAgentStart()).toEqual(promptMessage(PROMPT_DISABLE));
  expect(harness.beforeAgentStart()).toBeUndefined();
});

test("combines the leaving disable and entering enable into one message", async () => {
  const harness = await createPromptHarness({}, {
    ...promptPresets,
    codex: {
      ...promptPresets.codex,
      prompt: { enable: OTHER_ENABLE, disable: OTHER_DISABLE },
    },
  });

  expect(harness.beforeAgentStart()).toEqual(promptMessage(OTHER_ENABLE));
  await harness.command("local", harness.ctx);
  expect(harness.beforeAgentStart()).toEqual(
    promptMessage(`${OTHER_DISABLE}\n\n${PROMPT_ENABLE}`),
  );
});

test("keeps the injected preset's disable text across two switches without a turn", async () => {
  const harness = await createPromptHarness();
  await harness.command("local", harness.ctx);
  harness.beforeAgentStart();

  await harness.command("codex", harness.ctx);
  await harness.command("go", harness.ctx);
  expect(harness.beforeAgentStart()).toEqual(promptMessage(PROMPT_DISABLE));
});

test("arms nothing for prompt-less presets and for no-op or failed switches", async () => {
  const harness = await createPromptHarness({}, {
    ...promptPresets,
    unavailable: {
      main: { model: "missing/missing-main" },
      remap: {
        "scoped/summary": { model: "missing/missing-main", thinking: "low" },
      },
    },
  });

  await harness.command("codex", harness.ctx);
  expect(harness.beforeAgentStart()).toBeUndefined();

  await harness.command("go", harness.ctx);
  expect(harness.beforeAgentStart()).toBeUndefined();

  await harness.command("unavailable", harness.ctx);
  expect(harness.beforeAgentStart()).toBeUndefined();
  expect(harness.registry.find("scoped", "main")?.name).toBe(
    "Go main model [S]",
  );
});

test("ignores empty, missing and non-string prompt text", async () => {
  const harness = await createPromptHarness({}, {
    ...promptPresets,
    local: {
      ...promptPresets.local,
      prompt: { enable: "", disable: 42 } as any,
    },
    go: { ...promptPresets.go, prompt: {} as any },
  });

  await harness.command("local", harness.ctx);
  expect(harness.beforeAgentStart()).toBeUndefined();

  await harness.command("go", harness.ctx);
  expect(harness.beforeAgentStart()).toBeUndefined();
  expect(harness.entries.filter((entry) => entry.data.error)).toEqual([]);
});

test("injects only the enable text when a preset defines no disable text", async () => {
  const harness = await createPromptHarness({}, {
    ...promptPresets,
    local: {
      ...promptPresets.local,
      prompt: { enable: PROMPT_ENABLE },
    },
  });

  await harness.command("local", harness.ctx);
  expect(harness.beforeAgentStart()).toEqual(promptMessage(PROMPT_ENABLE));

  await harness.command("codex", harness.ctx);
  expect(harness.beforeAgentStart()).toBeUndefined();
});

test("arms the active preset's enable prompt on session start", async () => {
  launchOnLocal();
  const harness = await createPromptHarness();

  expect(harness.beforeAgentStart()).toEqual(promptMessage(PROMPT_ENABLE));
  expect(harness.beforeAgentStart()).toBeUndefined();
});

test("never arms the prompt in a sub-agent session", async () => {
  launchOnLocal();
  await createPromptHarness();
  const harness = await createPromptHarness({
    parentSession: "/tmp/parent-session.jsonl",
  });

  expect(harness.beforeAgentStart()).toBeUndefined();
  await harness.command("codex", harness.ctx);
  expect(harness.beforeAgentStart()).toBeUndefined();
});

test("compaction preserves the pending disable and optional enable exactly once", async () => {
  for (const entering of ["codex", "go"]) {
    launchOnLocal();
    const h = await createPromptHarness({}, {
      ...promptPresets,
      go: { ...promptPresets.go, prompt: { enable: OTHER_ENABLE } },
    });
    expect(h.beforeAgentStart()).toEqual(promptMessage(PROMPT_ENABLE));
    await h.command(entering, h.ctx);
    h.compact();
    h.compact();
    const expected = entering === "go" ? PROMPT_DISABLE + "\n\n" + OTHER_ENABLE : PROMPT_DISABLE;
    expect(h.beforeAgentStart()).toEqual(promptMessage(expected));
    expect(h.beforeAgentStart()).toBeUndefined();
  }
});

test("re-arms the active preset's prompt after compaction", async () => {
  const harness = await createPromptHarness();
  await harness.command("local", harness.ctx);
  harness.beforeAgentStart();

  harness.compact();
  expect(harness.beforeAgentStart()).toEqual(promptMessage(PROMPT_ENABLE));
});

test("injects the disable text when the session started on the prompt preset", async () => {
  launchOnLocal();
  const harness = await createPromptHarness();
  harness.beforeAgentStart();

  await harness.command("codex", harness.ctx);
  expect(harness.beforeAgentStart()).toEqual(promptMessage(PROMPT_DISABLE));
});

test("arms nothing when the scope configuration is empty", async () => {
  const harness = await createHarness({}, {});

  expect(harness.beforeAgentStart()).toBeUndefined();
});

test("starts a session whose active preset has a malformed prompt", async () => {
  launchOnLocal();
  const harness = await createPromptHarness({}, {
    ...promptPresets,
    local: {
      ...promptPresets.local,
      prompt: { enable: 7 } as any,
    },
  });

  expect(harness.registry.find("scoped", "main")?.name).toBe(
    "Local main model [S]",
  );
  expect(harness.beforeAgentStart()).toBeUndefined();
});

// Candidate model lists and /scope-model pins.

const listPresets: ScopeConfig = {
  codex: {
    main: { model: "old/old-main" },
    remap: { "scoped/summary": { model: "old/old-main", thinking: "low" } },
  },
  local: {
    main: { model: ["desk/qwen", "desk/inkling"], thinking: "medium" },
    remap: {
      "scoped/mid": { model: ["desk/qwen", "desk/inkling"], thinking: "low" },
      "scoped/junior": { model: "old/old-main", thinking: "off" },
      "scoped/summary": { model: ["desk/qwen", "desk/inkling"], thinking: "off" },
    },
  },
};

function listModels(...deskIds: string[]): Model[] {
  return [
    target("old", "old-main", "Cloud main model"),
    ...deskIds.map((id) => target("desk", id, `Desk ${id}`)),
  ];
}

async function createListHarness(
  deskIds: string[],
  options: Parameters<typeof createHarness>[1] = {},
): Promise<Harness> {
  launchOnLocal();
  return createHarness(listPresets, {
    models: listModels(...deskIds),
    ...options,
  });
}

async function resolvedTarget(harness: Harness, alias: string): Promise<string> {
  await scopedStream(harness, alias);
  const call = lastTargetCall(harness);
  return `${call?.provider}/${call?.model.id}`;
}

function notices(harness: Harness): Array<{ text: string; error?: boolean }> {
  return harness.entries.map((entry) => entry.data);
}

test("a candidate list resolves to its first served model and fixed entries keep theirs", async () => {
  const harness = await createListHarness(["inkling"]);

  expect(await resolvedTarget(harness, "main")).toBe("desk/inkling");
  expect(await resolvedTarget(harness, "mid")).toBe("desk/inkling");
  expect(await resolvedTarget(harness, "junior")).toBe("old/old-main");
  expect(notices(harness)).toEqual([]);
  expect(harness.registry.refreshCalls).toHaveLength(1);
  expect(harness.registry.refreshCalls[0]).toMatchObject({
    providers: ["desk"],
    allowNetwork: true,
  });
  expect(harness.registry.refreshCalls[0].signal).toBeInstanceOf(AbortSignal);
});

test("session start refreshes the model list before resolving candidates", async () => {
  launchOnLocal();
  const harness = await createListHarness(["inkling"], { deferSessionStart: true });
  harness.registry.refreshAdds = [target("desk", "qwen", "Desk qwen")];

  await harness.startSession();

  expect(await resolvedTarget(harness, "main")).toBe("desk/qwen");
  expect(harness.registry.find("scoped", "main")?.name).toBe("Desk qwen [S]");
});

test("presets without candidate lists never refresh the model registry", async () => {
  const harness = await createHarness(listPresets, {
    models: listModels("inkling"),
  });

  expect(await resolvedTarget(harness, "main")).toBe("old/old-main");
  expect(harness.registry.refreshCalls).toEqual([]);
});

test("a failing refresh still resolves candidates from the current registry", async () => {
  const harness = await createListHarness(["qwen"], { deferSessionStart: true });
  harness.registry.refreshBehavior = "throw";

  await harness.startSession();

  expect(harness.registry.refreshCalls).toHaveLength(1);
  expect(await resolvedTarget(harness, "main")).toBe("desk/qwen");
});

test("no listed model served falls back to another model of the provider with one warning", async () => {
  const harness = await createListHarness(["gemma"]);

  expect(await resolvedTarget(harness, "main")).toBe("desk/gemma");
  expect(await resolvedTarget(harness, "mid")).toBe("desk/gemma");
  expect(await resolvedTarget(harness, "junior")).toBe("old/old-main");
  expect(notices(harness)).toEqual([
    {
      text: 'scope: preset "local" has none of its listed models available; using desk/gemma for main, mid, summary',
      error: false,
    },
  ]);
});

test("a candidate provider serving nothing keeps the session start error", async () => {
  const harness = await createListHarness([]);

  expect(notices(harness)).toEqual([
    {
      text: 'scope: ERROR — preset "local" has no resolvable scoped/main target; scoped/main requests will fail. Check the scopeProvider settings and models.',
      error: true,
    },
  ]);
});

test("switching to a list preset refreshes and resolves its candidates", async () => {
  const harness = await createHarness(listPresets, {
    models: listModels("inkling"),
  });
  harness.registry.refreshAdds = [target("desk", "qwen", "Desk qwen")];

  await harness.command("local", harness.ctx);

  expect(harness.registry.refreshCalls).toHaveLength(1);
  expect(await resolvedTarget(harness, "main")).toBe("desk/qwen");
  expect(harness.ctx.thinkingLevel).toBe("medium");
});

test("/scope-model pins list entries to any served model and keeps role thinking", async () => {
  const harness = await createListHarness(["qwen", "inkling", "gemma"]);
  harness.ctx.thinkingLevel = "high";

  await harness.modelCommand("desk/gemma", harness.ctx);

  expect(await resolvedTarget(harness, "main")).toBe("desk/gemma");
  expect(await resolvedTarget(harness, "mid")).toBe("desk/gemma");
  expect(await resolvedTarget(harness, "junior")).toBe("old/old-main");
  expect(harness.ctx.thinkingLevel).toBe("medium");
  expect(harness.sessionEntries.at(-2)).toEqual({
    type: "custom",
    customType: "scope-model-pins",
    data: { pins: { local: "desk/gemma" } },
  });
  expect(notices(harness).at(-1)).toEqual({
    text: 'scope model: desk/gemma pinned for preset "local"',
    error: false,
  });
});

test("independent owners do not inherit pins or a previous none selection", async () => {
  const first = await createListHarness(["qwen", "gemma"]);
  await first.modelCommand("desk/gemma", first.ctx);
  first.shutdown();
  const second = await createListHarness(["qwen", "gemma"], { reason: "resume" });
  expect(await resolvedTarget(second, "main")).toBe("desk/qwen");
  await second.command("none", second.ctx);
  second.shutdown();
  const third = await createHarness({}, {
    mode: "print",
    sessionEntries: [{ type: "custom", customType: "scope-provider-state", data: { preset: "none" } }],
  });
  await expect(scopedStream(third)).rejects.toThrow(/no selected model/);
});

test("forks and reopened forks remain owners regardless of ancestry", async () => {
  for (const reason of ["fork", "resume", "startup", "reload"]) {
    const fork = await createListHarness(["qwen", "gemma"], {
      parentSession: "original.jsonl", mode: "tui", reason,
      sessionEntries: [{ type: "custom", customType: "scope-model-pins", data: { pins: { local: "desk/gemma" } } }],
    });
    expect(await resolvedTarget(fork, "main")).toBe("desk/gemma");
    expect(fork.registry.refreshCalls).toHaveLength(1);
    await fork.command("none", fork.ctx);
    fork.modelSelect({ model: target("desk", "qwen", "Desk qwen") }, fork.ctx);
    expect(await resolvedTarget(fork, "mid")).toBe("desk/qwen");
    fork.shutdown();
  }
});

test("a headless owner retains its pin through nested and late child shutdowns", async () => {
  const parent = await createListHarness(["qwen", "gemma"], { mode: "print" });
  await parent.modelCommand("desk/gemma", parent.ctx);
  const child = await createListHarness(["qwen", "gemma"], { mode: "print" });
  const nested = await createListHarness(["qwen", "gemma"], { mode: "print" });
  expect(await resolvedTarget(nested, "mid")).toBe("desk/gemma");
  expect(nested.registry.refreshCalls).toEqual([]);
  parent.shutdown();

  const replacement = await createListHarness(["qwen", "gemma"], { mode: "print" });
  child.shutdown();
  nested.shutdown();
  expect(await resolvedTarget(replacement, "mid")).toBe("desk/qwen");
  const newChild = await createListHarness(["qwen", "gemma"], { mode: "print" });
  expect(newChild.registry.refreshCalls).toEqual([]);
});

test("a cached factory keeps the parent's registry, prompt and identity separate from a child", async () => {
  launchOnLocal();
  const parent = await createHarness(promptPresets, {
    models: markerModels(), parentSession: "original.jsonl", mode: "rpc",
  });
  parent.ctx.sessionManager.getSessionId = () => "owner";
  const child = await createHarness(promptPresets, {
    models: markerModels(), factory: parent.factory, mode: "print",
    sessionEntries: [{ type: "custom", customType: "scope-provider-state", data: { preset: "codex" } }],
  });
  expect(child.beforeAgentStart()).toBeUndefined();
  expect(parent.beforeAgentStart()).toEqual(promptMessage(PROMPT_ENABLE));
  expect(await resolvedTarget(child, "main")).toBe("next/next-main");
  expect(await resolvedTarget(parent, "main")).toBe("next/next-main");
  expect(lastTargetCall(parent)?.options).toMatchObject({ sessionId: "owner" });
  expect(lastTargetCall(child)?.options).toMatchObject({ sessionId: "session-abc" });
});

test("children see only committed pins during pin and failed unpin", async () => {
  const h = await createListHarness(["qwen", "gemma"]);
  const seen: string[] = [];
  for (const value of ["desk/gemma", "auto"]) {
    const started = Promise.withResolvers<void>();
    const auth = Promise.withResolvers<string | undefined>();
    h.registry.apiKeys.set("desk", () => {
      started.resolve();
      return auth.promise;
    });
    const updating = h.modelCommand(value, h.ctx);
    await started.promise;
    const child = await createListHarness(["qwen", "gemma"], { mode: "print" });
    seen.push(await resolvedTarget(child, "main"));
    auth.resolve(value === "auto" ? undefined : "valid");
    await updating;
  }
  expect(seen).toEqual(["desk/qwen", "desk/gemma"]);
  expect(await resolvedTarget(h, "main")).toBe("desk/gemma");
  expect(h.sessionEntries.filter(e => e.customType === "scope-model-pins")).toHaveLength(1);
});

test("a delayed switch cannot override a later shortcut or a replacement session", async () => {
  for (const outcome of ["success", "failure", "shutdown"]) {
    const h = await createHarness(shortcutPresets, { models: markerModels() });
    const started = Promise.withResolvers<void>();
    const auth = Promise.withResolvers<string | undefined>();
    h.registry.apiKeys.set("next", () => {
      started.resolve();
      return auth.promise;
    });
    const first = h.command("local", h.ctx);
    await started.promise;
    expect(await resolvedTarget(h, "main")).toBe("old/old-main");
    h.selection = "codex";
    const second = h.shortcuts[0].handler(h.ctx);
    if (outcome === "shutdown") {
      h.shutdown();
      await createHarness(shortcutPresets, { models: markerModels() });
    }
    auth.resolve(outcome === "failure" ? undefined : "valid");
    await Promise.all([first, second]);
    expect(h.statuses.at(-1)?.value).toBe("scope:codex");
    expect(ownerChoices().activePreset).toBe("codex");
    expect(await resolvedTarget(h, "main")).toBe("old/old-main");
  }
});

test("a model picker result cannot pin a different preset", async () => {
  const h = await createListHarness(["qwen", "gemma"]);
  const opened = Promise.withResolvers<void>();
  const selected = Promise.withResolvers<string>();
  h.ctx.ui.custom = async <T>() => {
    opened.resolve();
    return await selected.promise as T;
  };
  const picker = h.modelCommand("", h.ctx);
  await opened.promise;
  await h.command("codex", h.ctx);
  selected.resolve("desk/gemma");
  await picker;
  expect(h.sessionEntries.filter(e => e.customType === "scope-model-pins")).toEqual([]);
  expect(await resolvedTarget(h, "main")).toBe("old/old-main");
});

test("a saved pin is restored on restart and shared with sub-agent sessions", async () => {
  const first = await createListHarness(["qwen", "gemma"]);
  await first.modelCommand("desk/gemma", first.ctx);
  const savedEntries = [...first.sessionEntries];

  first.shutdown();
  const restored = await createListHarness(["qwen", "gemma"], {
    sessionEntries: savedEntries,
  });
  expect(await resolvedTarget(restored, "main")).toBe("desk/gemma");

  const child = await createListHarness(["qwen", "gemma"], {
    parentSession: "/sessions/parent.jsonl",
  });
  expect(await resolvedTarget(child, "mid")).toBe("desk/gemma");
  expect(child.registry.refreshCalls).toEqual([]);
});

test("/scope-model auto clears the pin and returns to the model list", async () => {
  const harness = await createListHarness(["qwen", "gemma"]);
  await harness.modelCommand("desk/gemma", harness.ctx);

  await harness.modelCommand("auto", harness.ctx);

  expect(await resolvedTarget(harness, "main")).toBe("desk/qwen");
  expect(harness.sessionEntries.at(-2)).toEqual({
    type: "custom",
    customType: "scope-model-pins",
    data: { pins: {} },
  });
  expect(notices(harness).at(-1)?.text).toBe(
    'scope model: automatic for preset "local" (scoped/main -> desk/qwen)',
  );
});

test("a pinned model that is no longer served falls back to the list with a warning", async () => {
  const harness = await createListHarness(["inkling"], {
    sessionEntries: [
      { type: "custom", customType: "scope-model-pins", data: { pins: { local: "desk/gone" } } },
    ],
  });

  expect(await resolvedTarget(harness, "main")).toBe("desk/inkling");
  expect(notices(harness)).toEqual([
    {
      text: 'scope: pinned model desk/gone is not available; preset "local" uses its model list (/scope-model to pick another)',
      error: false,
    },
  ]);
});

test("/scope-model selector lists auto and served models; cancelling changes nothing", async () => {
  const harness = await createListHarness(["qwen", "gemma"]);
  const entriesBefore = [...harness.sessionEntries];
  harness.selection = undefined;

  await harness.modelCommand("", harness.ctx);

  expect(harness.selectorCalls).toEqual([
    {
      title: "Select scope model:",
      values: ["auto", "desk/qwen", "desk/gemma"],
      initialSearchInput: "",
      initialSelectedValue: "auto",
    },
  ]);
  expect(harness.sessionEntries).toEqual(entriesBefore);
  expect(await resolvedTarget(harness, "main")).toBe("desk/qwen");
});

test("/scope-model completions list auto and served candidate-provider models", async () => {
  const harness = await createListHarness(["qwen", "gemma"]);

  expect(harness.modelCompletions("")).toEqual([
    { value: "auto", label: "auto", description: "use the preset's model list" },
    { value: "desk/qwen", label: "desk/qwen", description: "Desk qwen" },
    { value: "desk/gemma", label: "desk/gemma", description: "Desk gemma" },
  ]);
  expect(harness.modelCompletions("gem")).toEqual([
    { value: "desk/gemma", label: "desk/gemma", description: "Desk gemma" },
  ]);
  expect(harness.modelCompletions("zzz")).toBeNull();
});

test("/scope-model without a model list only reports it", async () => {
  const harness = await createHarness(listPresets, {
    models: listModels("qwen"),
  });
  const entriesBefore = [...harness.sessionEntries];

  await harness.modelCommand("desk/qwen", harness.ctx);

  expect(harness.sessionEntries.slice(entriesBefore.length)).toEqual([
    {
      type: "custom",
      customType: "scoped",
      data: { text: 'scope model: preset "codex" has no model list to pick from', error: false },
    },
  ]);
  expect(ownerChoices().modelPins).toBeUndefined();
  expect(await resolvedTarget(harness, "main")).toBe("old/old-main");
});
