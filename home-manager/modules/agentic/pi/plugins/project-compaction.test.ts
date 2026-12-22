import { expect, mock, setSystemTime, test } from "bun:test";
import type {
  ContextEvent,
  ContextEventResult,
  ExtensionAPI,
  ExtensionContext,
  ExtensionHandler,
} from "@earendil-works/pi-coding-agent";
import projectCompaction from "./project-compaction";

type Messages = ContextEvent["messages"];
type ContextHandler = ExtensionHandler<ContextEvent, ContextEventResult>;

const firstCycle = 1_800_000_000_000;
const branchSummary = {
  role: "branchSummary",
  summary: "The alternate approach was parked.",
  fromId: "alternate-branch",
  timestamp: firstCycle - 30,
} as const;
const correction = user("Keep the build offline and do not activate anything.", firstCycle + 1);

const uncompactedCases: [string, Messages][] = [
  ["ordinary user text", [correction]],
  ["user text imitating a summary", [user(
    "The conversation history before this point was compacted into the following summary:\n\n<summary>\nEarlier work\n</summary>",
    firstCycle,
  )]],
  ["a branch summary", [branchSummary, correction]],
];

test.each(uncompactedCases)("does not add recovery for %s", async (_case, messages) => {
  const apply = await contextHook();
  expect(await apply(messages)).toEqual(messages);
});

test("places recovery after retained tools even when the new prompt shares their timestamp", async () => {
  const retained = [branchSummary, ...retainedToolExchange()];
  const apply = await contextHook(retained.length);
  const prompt = user("test", retained.at(-1)!.timestamp);
  const messages = [compaction(firstCycle), ...retained, prompt];
  const output = await apply(messages);

  expect(output).not.toBe(messages);
  expectRecovery(output, messages, firstCycle, 4);
  expect(await apply([...output, correction])).toEqual([...output, correction]);
  const reopened = await contextHook(retained.length);
  expect(await reopened(messages)).toEqual(output);
});

test("keeps the pending overflow prompt last on retry and the note stable afterward", async () => {
  const apply = await contextHook(2);
  const messages = [compaction(firstCycle), branchSummary, user("retry", firstCycle - 1)];
  const output = await apply(messages);

  expectRecovery(output, messages, firstCycle, 2);
  expect(await apply([...messages, correction])).toEqual([...output, correction]);
});

test("keeps a tool continuation cacheable without splitting its call and result", async () => {
  const apply = await contextHook(3);
  const messages = [compaction(firstCycle), branchSummary, ...retainedToolExchange()];
  const output = await apply(messages);

  expectRecovery(output, messages, firstCycle, 2);
  const [nextCall] = retainedToolExchange();
  expect(await apply([...messages, nextCall])).toEqual([...output, nextCall]);
});

test("keeps the same note on retries, later turns, and reopen, without duplicating it", async () => {
  const apply = await contextHook();
  const messages = [compaction(firstCycle), correction];
  const followup = user("Run the focused check first.", firstCycle + 2);

  setSystemTime(firstCycle + 1_000);
  try {
    const first = await apply(messages);
    const note = expectRecovery(first, messages, firstCycle);

    setSystemTime(firstCycle + 2_000);
    // Failed or cancelled compaction leaves the same active projection as a retry.
    expect(await apply(structuredClone(messages))).toEqual(first);
    expect(await apply(structuredClone(first))).toEqual(first);
    expect(await apply([...messages, followup])).toEqual([messages[0], note, correction, followup]);

    const reopened = await contextHook();
    expect(await reopened(structuredClone(messages))).toEqual(first);
  } finally {
    setSystemTime();
  }
});

test("uses only the active projection across compactions, agents, and branches", async () => {
  const lead = await contextHook();
  const child = await contextHook();
  const leadMessages = [compaction(firstCycle), correction];
  const leadOutput = await lead(leadMessages);
  expectRecovery(leadOutput, leadMessages, firstCycle);

  const childTask = user("Review the proposed check.", firstCycle + 2);
  expect(await child([childTask])).toEqual([childTask]);
  const childCycle = firstCycle + 100;
  const childMessages = [compaction(childCycle), childTask];
  expectRecovery(await child(childMessages), childMessages, childCycle);
  expect(await lead(leadMessages)).toEqual(leadOutput);

  const nextCycle = firstCycle + 200;
  const nextMessages = [compaction(nextCycle), correction];
  expectRecovery(await lead(nextMessages), nextMessages, nextCycle);
  expect(await lead([branchSummary, correction])).toEqual([branchSummary, correction]);
});

function expectRecovery(output: Messages, input: Messages, cycle: number, index = 1) {
  const note = output[index];
  if (note?.role !== "custom") throw new Error("Expected a recovery note at the compaction boundary");
  expect(note).toMatchObject({ customType: "project-compaction", display: false });
  const text = typeof note.content === "string"
    ? note.content
    : note.content.map((part) => part.type === "text" ? part.text : "").join("");
  expect(text).toContain(`agentic-proj-docs # recovery-${cycle}`);
  expect(output).toEqual([...input.slice(0, index), note, ...input.slice(index)]);
  return note;
}

async function contextHook(retained = 0) {
  let handler: ContextHandler | undefined;
  const sideEffect = mock(() => {
    throw new Error("Recovery must only transform request messages");
  });
  const api = {
    on(event: string, callback: ContextHandler) {
      expect(event).toBe("context");
      expect(handler).toBeUndefined();
      handler = callback;
      return () => { handler = undefined; };
    },
    sendMessage: sideEffect,
    sendUserMessage: sideEffect,
    appendEntry: sideEffect,
    exec: sideEffect,
  };
  await projectCompaction(api as unknown as ExtensionAPI);

  return async (messages: Messages): Promise<Messages> => {
    if (!handler) throw new Error("No context handler registered");
    const event: ContextEvent = { type: "context", messages };
    deepFreeze(event);
    const entries = messages
      .filter(message => message.role !== "custom" || message.customType !== "project-compaction")
      .map((message, index) => ({
        sourceEntry: index === 0
          ? { type: "compaction", id: "checkpoint", timestamp: new Date(message.timestamp).toISOString() }
          : { type: "message", parentId: index === retained + 1 ? "checkpoint" : "other" },
        messages: [message],
      }));
    const ctx = { sessionManager: { buildSessionProjection: () => ({ entries }) } } as unknown as ExtensionContext;
    const result = await handler(event, ctx);
    expect(sideEffect).not.toHaveBeenCalled();
    return result?.messages ?? messages;
  };
}

function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
}

function user(content: string, timestamp: number) {
  return { role: "user", content, timestamp } as const;
}

function compaction(timestamp: number) {
  return { role: "compactionSummary", summary: "The check was being planned.", tokensBefore: 40_000, timestamp } as const;
}

function retainedToolExchange(): Messages {
  return [
    {
      role: "assistant",
      content: [{
        type: "toolCall",
        id: "discovery",
        name: "bash",
        arguments: { command: `agentic-proj-docs # recovery-${firstCycle - 1_000}` },
      }],
      api: "openai-responses",
      provider: "openai",
      model: "fixture-model",
      usage: {
        input: 40, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 50,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "toolUse",
      timestamp: firstCycle - 20,
    },
    {
      role: "toolResult",
      toolCallId: "discovery",
      toolName: "bash",
      content: [{ type: "text", text: "Project link: proj" }],
      isError: false,
      timestamp: firstCycle - 10,
    },
  ];
}
