import { describe, expect, test } from "bun:test";

import type { ReviewComment } from "./comments.ts";
import { formatHandback, formatLineRange } from "./handback.ts";

function comment(overrides: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id: "c_000001",
    source: { kind: "doc", path: "src/main.ts" },
    target: { kind: "lines", start: 12, end: 14 },
    quote: "const a = 1;\nconst b = 2;",
    prefix: "",
    suffix: "",
    body: "Rename these.",
    createdAt: "2026-12-02T14:00:00Z",
    status: "open",
    resolution: null,
    ...overrides,
  };
}

describe("handback text", () => {
  test("names a line range as path:start-end with the quote", () => {
    expect(formatHandback([comment()])).toBe(
      ["Feedback", "", "## src/main.ts", "", "### src/main.ts:12-14", "", "> const a = 1;", "> const b = 2;", "", "Rename these.", ""].join("\n"),
    );
  });

  test("names a single line as path:line", () => {
    expect(formatLineRange("a.ts", { kind: "lines", start: 7, end: 7 })).toBe("a.ts:7");
  });

  test("heads a whole-file comment as Whole file, with no quote", () => {
    const text = formatHandback([comment({ target: { kind: "file" }, quote: "", body: "Wrong logo." })]);

    expect(text).toBe(["Feedback", "", "## src/main.ts", "", "### Whole file", "", "Wrong logo.", ""].join("\n"));
  });

  test("shows a section label unless it repeats the source name", () => {
    const section = comment({ target: { kind: "section", id: "design", label: "Design" }, quote: "", body: "a" });
    const same = comment({ id: "c_000002", target: { kind: "section", id: "x", label: "src/main.ts" }, quote: "", body: "b" });

    expect(formatHandback([section, same])).toBe(
      ["Feedback", "", "## src/main.ts", "", "### Design", "", "a", "", "b", ""].join("\n"),
    );
  });

  test("labels the source heading when the label differs from the path", () => {
    const text = formatHandback([comment({ source: { kind: "doc", path: "g.md", label: "Guide" }, target: { kind: "file" }, quote: "" })]);

    expect(text).toBe(["Feedback", "", "## Guide (g.md)", "", "### Whole file", "", "Rename these.", ""].join("\n"));
  });

  test("adds ids, the outdated marker and the resolution note on request", () => {
    const open = comment({ id: "c_a", target: { kind: "section", id: "d", label: "Design" }, quote: "", body: "Fix." });
    const done = comment({
      id: "c_b",
      target: { kind: "file" },
      quote: "",
      body: "Logo.",
      status: "resolved",
      resolution: { note: "Replaced.", at: "2026-12-03T10:00:00Z" },
    });

    expect(formatHandback([open, done], { showIds: true, outdatedIds: new Set(["c_a"]) })).toBe(
      [
        "Feedback",
        "",
        "## src/main.ts",
        "",
        "### Design [c_a] [outdated]",
        "",
        "Fix.",
        "",
        "### Whole file [c_b]",
        "",
        "Logo.",
        "",
        "Resolved: Replaced.",
        "",
      ].join("\n"),
    );
  });

  test("groups by source in first-seen order and returns a header alone for nothing", () => {
    const text = formatHandback([
      comment({ id: "1", source: { kind: "doc", path: "z.md" }, target: { kind: "file" }, quote: "", body: "first" }),
      comment({ id: "2", source: { kind: "doc", path: "a.md" }, target: { kind: "file" }, quote: "", body: "second" }),
      comment({ id: "3", source: { kind: "doc", path: "z.md" }, target: { kind: "file" }, quote: "", body: "third" }),
    ]);

    expect(text).toBe([
        "Feedback",
        "",
        "## z.md",
        "",
        "### Whole file",
        "",
        "first",
        "",
        "### Whole file",
        "",
        "third",
        "",
        "## a.md",
        "",
        "### Whole file",
        "",
        "second",
        "",
      ].join("\n"));
    expect(formatHandback([])).toBe("Feedback\n");
  });
});
