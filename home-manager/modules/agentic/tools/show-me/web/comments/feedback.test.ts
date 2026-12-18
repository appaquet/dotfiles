import { describe, expect, test } from "bun:test";

import type { ReviewComment } from "../../shared/comments.ts";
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
