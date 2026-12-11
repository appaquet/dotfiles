import { describe, expect, test } from "bun:test";

import type { ReviewComment } from "./comments.ts";
import { isOutdated } from "./outdated.ts";

type Anchor = Pick<ReviewComment, "source" | "target" | "quote">;

function section(path: string, quote: string): Anchor {
  return { source: { kind: "doc", path }, target: { kind: "section", id: "design" }, quote };
}

function lines(path: string, quote: string): Anchor {
  return { source: { kind: "doc", path }, target: { kind: "lines", start: 2, end: 3 }, quote };
}

describe("isOutdated", () => {
  test("a quote still in the source is current", () => {
    expect(isOutdated(lines("a.ts", "const a = 1;\nconst b = 2;"), "x\nconst a = 1;\nconst b = 2;\ny")).toBe(false);
  });

  test("a quote that changed is outdated", () => {
    expect(isOutdated(lines("a.ts", "const a = 1;"), "const a = 2;\n")).toBe(true);
  });

  test("whitespace differences are ignored", () => {
    expect(isOutdated(lines("a.ts", "foo(\n  1,\n  2)"), "foo( 1, 2)")).toBe(false);
  });

  test("a whole-file comment is never outdated, even for a missing source", () => {
    const anchor: Anchor = { source: { kind: "doc", path: "logo.png" }, target: { kind: "file" }, quote: "" };

    expect(isOutdated(anchor, undefined)).toBe(false);
    expect(isOutdated(anchor, "anything")).toBe(false);
  });

  test("a quoted comment on a missing source is outdated", () => {
    expect(isOutdated(section("gone.md", "text"), undefined)).toBe(true);
  });

  test("a rendered Markdown quote matches source containing syntax", () => {
    const source = "# Plan\n\n- use **bold** and [a link](https://x.test)\n- `code` item\n";

    expect(isOutdated(section("plan.md", "use bold and a link code item"), source)).toBe(false);
  });

  test("a Markdown quote that is gone is outdated", () => {
    expect(isOutdated(section("plan.md", "removed text"), "# Plan\n\nOther.\n")).toBe(true);
  });

  test("syntax is only stripped for Markdown files", () => {
    expect(isOutdated(lines("a.ts", "use bold"), "use **bold**")).toBe(true);
  });
});
