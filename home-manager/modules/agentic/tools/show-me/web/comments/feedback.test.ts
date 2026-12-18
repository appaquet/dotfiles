import { describe, expect, test } from "bun:test";

import type { JudgedComment, ReviewComment } from "../../shared/comments.ts";
import type { CommentBackend } from "./backend.ts";
import { choiceNavigationId, choiceState, persistChoice } from "./choices.ts";
import { commentsInScope, groupComments, isExcludedNode, placeLabel, resolveTarget, selectedLines } from "./feedback.ts";

// Minimal stand-ins for the DOM nodes the model inspects: an element's parent
// chain, its tag name, and its data attributes are all the resolution needs.
type FakeElement = { nodeType: number; tagName: string; dataset: Record<string, string>; parentElement: FakeElement | null };

function element(tagName = "DIV", attributes: { dataset?: Record<string, string> } = {}): FakeElement {
  return { nodeType: 1, tagName, dataset: attributes.dataset ?? {}, parentElement: null };
}

function textNode(parent: FakeElement) {
  return { nodeType: 3, parentElement: parent };
}

function nest(parent: FakeElement, ...children: FakeElement[]) {
  for (const child of children) child.parentElement = parent;
  return parent;
}

function registered(...targets: { id: string; element: FakeElement }[]) {
  return new Map(targets.map((target) => [target.element, target]));
}

describe("target resolution", () => {
  const root = element("MAIN");
  const rollout = element("DIV");
  const rollback = element("DIV");
  const rolloutParagraph = element("P");
  const rollbackParagraph = element("P");
  nest(root, rollout, rollback);
  nest(rollout, rolloutParagraph);
  nest(rollback, rollbackParagraph);

  const targets = [
    { id: "notes#rollout", element: rollout },
    { id: "notes#rollback", element: rollback },
  ];
  const byElement = registered(...targets);

  test("returns the target holding both endpoints", () => {
    const start = textNode(rolloutParagraph);
    const end = textNode(rolloutParagraph);
    expect(resolveTarget(start, end, { root, byElement })?.id).toBe("notes#rollout");
  });

  test("accepts a backward selection inside one target", () => {
    const start = textNode(rolloutParagraph);
    const end = textNode(rollout);
    expect(resolveTarget(start, end, { root, byElement })?.id).toBe("notes#rollout");
  });

  test("rejects a selection spanning two targets", () => {
    const start = textNode(rolloutParagraph);
    const end = textNode(rollbackParagraph);
    expect(resolveTarget(start, end, { root, byElement })).toBeNull();
  });

  test("rejects a selection outside the annotated root", () => {
    const outside = element("P");
    const start = textNode(rolloutParagraph);
    expect(resolveTarget(start, textNode(outside), { root, byElement })).toBeNull();
  });

  test("rejects a selection with no registered target", () => {
    const plain = element("P");
    nest(root, plain);
    expect(resolveTarget(textNode(plain), textNode(plain), { root, byElement })).toBeNull();
  });

  test("rejects a selection reaching into component chrome", () => {
    const drawer = element("ASIDE", { dataset: { smfbUi: "" } });
    const drawerParagraph = element("P");
    nest(drawer, drawerParagraph);
    nest(root, drawer);
    const start = textNode(rolloutParagraph);
    expect(resolveTarget(start, textNode(drawerParagraph), { root, byElement })).toBeNull();
  });

  test("rejects a selection reaching into a form field", () => {
    const field = element("TEXTAREA");
    const fieldText = textNode(field);
    nest(rollout, field);
    const start = textNode(rolloutParagraph);
    expect(resolveTarget(start, fieldText, { root, byElement })).toBeNull();
  });

  test("returns nothing without a root or registered targets", () => {
    const node = textNode(rolloutParagraph);
    expect(resolveTarget(node, node, { root: null, byElement })).toBeNull();
    expect(resolveTarget(node, node, { root, byElement: null })).toBeNull();
  });
});

describe("excluded nodes", () => {
  test("treat component chrome and form controls as unannotatable", () => {
    expect(isExcludedNode(element("DIV", { dataset: { smfbUi: "" } }))).toBe(true);
    for (const tagName of ["BUTTON", "INPUT", "OPTION", "SELECT", "TEXTAREA"]) {
      expect(isExcludedNode(element(tagName))).toBe(true);
    }
  });

  test("allow ordinary host content", () => {
    expect(isExcludedNode(element("P"))).toBe(false);
    expect(isExcludedNode(element("CODE"))).toBe(false);
  });
});

function comment(overrides: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id: "c_000001",
    source: { kind: "doc", path: "guide.md" },
    target: { kind: "section", id: "install", label: "Installation" },
    quote: "Run the installer",
    prefix: "",
    suffix: "",
    body: "Which version?",
    createdAt: "2026-12-11T10:00:00Z",
    status: "open",
    resolution: null,
    ...overrides,
  };
}

describe("artifact choices", () => {
  const source = { kind: "artifact", path: "mock.html", label: "Navigation mock" } as const;
  const target = { kind: "section", id: "smfb-choice:navigation", label: "Which navigation?" } as const;
  const draft = { source, target, quote: "", prefix: "", suffix: "" };
  const a = { id: "A", label: "Expanded navigation" };
  const b = { id: "B", label: "Compact navigation" };
  const options = [a, b];
  const answer = comment({ ...draft, body: "I choose A — Expanded navigation" });
  const unrelated = [
    comment({ ...answer, id: "c_other_question", target: { ...target, id: "smfb-choice:summary" } }),
    comment({ ...answer, id: "c_other_artifact", source: { ...source, path: "other.html" } }),
    comment({ ...answer, id: "c_source_view", source: { ...source, kind: "doc" } }),
    comment({ ...answer, id: "c_note", target: { ...target, id: "navigation-a" } }),
    comment({ ...answer, id: "c_resolved", status: "resolved", resolution: { note: "Addressed", at: answer.createdAt } }),
  ];
  const state = (entries: ReviewComment[]) => choiceState(entries, source, target.id, options);

  test("creates only without an open answer to this question on this artifact, not by matching prose", async () => {
    const create = async (entry: Parameters<CommentBackend["create"]>[0]): Promise<JudgedComment> => {
      expect(entry).toEqual({ ...draft, body: "I choose A — Expanded navigation" });
      return { ...answer, outdated: null };
    };
    const update = () => { throw new Error("No unrelated record should be updated"); };

    expect(state(unrelated)).toEqual({ kind: "empty" });
    expect(await persistChoice({ create, update }, draft, state(unrelated), a)).toEqual({ ...answer, outdated: null });
  });

  test("switches by editing the same ID once and leaves a repeat alone", async () => {
    const writes: { id: string; change: Parameters<CommentBackend["update"]>[1] }[] = [];
    const create = () => { throw new Error("A switch must not create another answer"); };
    const update: CommentBackend["update"] = async (id, change) => {
      writes.push({ id, change });
      if (!("body" in change)) throw new Error("A switch must only edit the body");
      return { ...answer, ...change, outdated: null };
    };

    const saved = await persistChoice({ create, update }, draft, state([...unrelated, answer]), b);
    expect(saved).toEqual({ ...answer, body: "I choose B — Compact navigation", outdated: null });
    expect(await persistChoice({ create, update }, draft, state([...unrelated, saved!]), b)).toBeNull();
    expect(writes).toEqual([{ id: answer.id, change: { body: "I choose B — Compact navigation" } }]);
  });

  test("blocks ambiguous and unrecognizable open answers without writing either", async () => {
    const write = () => { throw new Error("The drawer must reconcile these records"); };
    const conflict = state([answer, { ...answer, id: "c_other_answer" }]);
    const edited = state([{ ...answer, body: "Actually, neither variant." }]);
    const removedOption = state([{ ...answer, body: "I choose C — Removed option" }]);
    expect(conflict).toEqual({ kind: "blocked", reason: "conflict" });
    expect(edited).toEqual({ kind: "blocked", reason: "unrecognized" });
    expect(removedOption).toEqual(edited);
    expect(await persistChoice({ create: write, update: write }, draft, conflict, b)).toBeNull();
    expect(await persistChoice({ create: write, update: write }, draft, edited, b)).toBeNull();
  });

  test("keeps the option ID useful after the authored label changes, including in resolved links", () => {
    const renamed = [{ id: "A", label: "Always-visible navigation" }, b];
    expect(choiceState([answer], source, target.id, renamed)).toEqual({ kind: "selected", commentId: answer.id, optionId: "A" });
    expect(choiceNavigationId({ ...answer, status: "resolved" })).toBe("smfb-choice:navigation:A");
    expect(choiceNavigationId({ ...answer, body: "Actually, neither variant." })).toBe(target.id);
    expect(choiceNavigationId(unrelated[3]!)).toBeNull();
  });
});

describe("drawer groups", () => {
  test("split open, outdated and resolved comments, keeping their order", () => {
    const first = comment({ id: "c_1" });
    const gone = comment({ id: "c_2" });
    const done = comment({ id: "c_3", status: "resolved", resolution: { note: "Pinned 2.1", at: "2026-12-11T11:00:00Z" } });
    const second = comment({ id: "c_4" });
    // A resolved comment stays resolved even when its quote is gone.
    const doneAndGone = comment({ id: "c_5", status: "resolved", resolution: { note: "", at: "2026-12-11T11:00:00Z" } });

    expect(groupComments([first, gone, done, second, doneAndGone], new Set(["c_2", "c_5"]))).toEqual({
      open: [first, second],
      outdated: [gone],
      resolved: [done, doneAndGone],
    });
  });

  test("are empty without comments", () => {
    expect(groupComments([], new Set())).toEqual({ open: [], outdated: [], resolved: [] });
  });
});

describe("drawer scope", () => {
  const current = comment({ id: "c_1", source: { kind: "doc", path: "docs/plan%20draft.html" } });
  const resolved = comment({ id: "c_2", source: current.source, status: "resolved", resolution: { note: "Done", at: current.createdAt } });
  const artifact = comment({ id: "c_3", source: { kind: "artifact", path: "docs/plan draft.html" } });
  const other = comment({ id: "c_4", source: { kind: "doc", path: "other/plan%20draft.html" } });
  const all = [current, resolved, artifact, other];

  test("includes every state in all files and only the matching file in current file", () => {
    expect(commentsInScope(all, { kind: "all" })).toEqual(all);
    expect(commentsInScope(all, { kind: "current", source: current.source })).toEqual([current, resolved, artifact]);
    expect(commentsInScope(all, { kind: "current", source: other.source })).toEqual([other]);
    expect(commentsInScope(all, { kind: "current", source: null })).toEqual([]);
  });

  test("matches the decoded artifact identity and an explicitly shared identity, without changing file records", () => {
    const source = { kind: "doc" as const, path: "pages/plan%2520v2.html" };
    const file = comment({ id: "c_file", source, target: { kind: "file" } });
    const artifact = comment({ id: "c_artifact", source: { kind: "artifact", path: "pages/plan%20v2.html" } });
    const twiceDecoded = comment({ id: "c_wrong", source: { kind: "artifact", path: "pages/plan v2.html" } });
    const shared = comment({ id: "c_shared", source: { kind: "artifact", path: "shared-review" } });
    const otherFile = comment({ id: "c_other", source: { kind: "doc", path: "README.md" } });
    const otherArtifact = comment({ id: "c_other_artifact", source: { kind: "artifact", path: "README.md" } });
    const entries = [file, artifact, twiceDecoded, shared, otherFile, otherArtifact];

    expect(commentsInScope(entries, { kind: "current", source })).toEqual([file, artifact]);
    expect(commentsInScope(entries, { kind: "current", source, artifactPath: "shared-review" })).toEqual([file, artifact, shared]);
    expect(commentsInScope(entries, { kind: "current", source: otherFile.source })).toEqual([otherFile]);
    expect(commentsInScope(entries, { kind: "artifact", path: "pages/plan%20v2.html" })).toEqual([artifact]);
  });

  test("keeps standalone comments separate from reader comments, even for the same file", () => {
    const samePath = comment({ id: "c_5", source: { kind: "doc", path: artifact.source.path } });
    expect(commentsInScope([...all, samePath], { kind: "artifact", path: artifact.source.path })).toEqual([artifact]);
  });
});

describe("selected lines", () => {
  test("span the lines of both endpoints", () => {
    expect(selectedLines("count(text)\n    let", 4, 5)).toEqual({ start: 4, end: 5 });
  });

  test("skip a line break grazed at either end", () => {
    // Starting at the end of line 3 and ending at the start of line 7.
    expect(selectedLines("\nfn a() {}\n\nfn b() {}\n", 3, 7)).toEqual({ start: 4, end: 6 });
  });

  test("stay on one line for a passage inside it", () => {
    expect(selectedLines("HashMap", 1, 1)).toEqual({ start: 1, end: 1 });
  });
});

describe("place labels", () => {
  test("name a line range, a single line, a section and a whole file", () => {
    expect(placeLabel(comment({ source: { kind: "doc", path: "src/main.rs" }, target: { kind: "lines", start: 4, end: 9 } }))).toBe("src/main.rs:4-9");
    expect(placeLabel(comment({ source: { kind: "doc", path: "src/main.rs" }, target: { kind: "lines", start: 4, end: 4 } }))).toBe("src/main.rs:4");
    expect(placeLabel(comment())).toBe("guide.md · Installation");
    expect(placeLabel(comment({ target: { kind: "file" } }))).toBe("guide.md · whole file");
  });

  test("use the source label and skip a section label repeating it", () => {
    const source = { kind: "artifact" as const, path: "notes.html", label: "Release notes" };
    expect(placeLabel(comment({ source, target: { kind: "section", id: "notes.html", label: "Release notes" } }))).toBe("Release notes");
    expect(placeLabel(comment({ source, target: { kind: "section", id: "rollout", label: "Rollout" } }))).toBe("Release notes · Rollout");
  });
});
