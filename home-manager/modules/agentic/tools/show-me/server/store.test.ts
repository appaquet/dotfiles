import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { NewReviewComment, ReviewComment } from "../shared/comments.ts";
import {
  MAX_TEXT_LENGTH,
  StoreError,
  addComment,
  commentFilePath,
  deleteComment,
  editComment,
  loadComments,
  reopenComment,
  resolveComment,
  updateComment,
} from "./store.ts";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "show-me-store-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

function sequence(...ids: string[]) {
  let next = 0;
  return { now: () => new Date("2026-12-02T14:00:00.123Z"), generateId: () => ids[next++] };
}

const SECTION: NewReviewComment = {
  source: { kind: "doc", path: "01-plan.md" },
  target: { kind: "section", id: "design", label: "Design" },
  quote: "the design",
  prefix: "before ",
  suffix: " after",
  body: "Why this?",
};
const LINES: NewReviewComment = {
  source: { kind: "artifact", path: "src/main.ts" },
  target: { kind: "lines", start: 12, end: 14 },
  quote: "a\nb\nc",
  prefix: "",
  suffix: "",
  body: "Rename.",
};
const FILE: NewReviewComment = {
  source: { kind: "doc", path: "logo.png" },
  target: { kind: "file" },
  quote: "",
  prefix: "",
  suffix: "",
  body: "Wrong logo.",
};

async function readJson(root: string) {
  return JSON.parse(await readFile(commentFilePath(root), "utf8"));
}

describe("comment store", () => {
  test("a missing file is an empty review and reading creates nothing", async () => {
    const root = await makeRoot();

    expect(await loadComments(root)).toEqual([]);
    expect(await readdir(root)).toEqual([]);
  });

  test("adding creates the folder and writes the exact record", async () => {
    const root = await makeRoot();

    const added = await addComment(root, SECTION, sequence("c_1a2b3c"));

    const expected: ReviewComment = {
      id: "c_1a2b3c",
      ...SECTION,
      createdAt: "2026-12-02T14:00:00Z",
      status: "open",
      resolution: null,
    };
    expect(added).toEqual(expected);
    expect(await readJson(root)).toEqual({ v: 2, comments: [expected] });
    expect(await readFile(commentFilePath(root), "utf8")).toEndWith("}\n");
  });

  test("section, lines and file targets read back unchanged", async () => {
    const root = await makeRoot();

    const added = [
      await addComment(root, SECTION, sequence("c_1")),
      await addComment(root, LINES, sequence("c_2")),
      await addComment(root, FILE, sequence("c_3")),
    ];

    expect(await loadComments(root)).toEqual(added);
    expect(added.map((record) => record.target)).toEqual([SECTION.target, LINES.target, FILE.target]);
  });

  test("editing changes only the body", async () => {
    const root = await makeRoot();
    const added = await addComment(root, LINES, sequence("c_1"));

    const edited = await editComment(root, "c_1", { body: "Rename to total." });

    expect(edited).toEqual({ ...added, body: "Rename to total." });
    expect(await readJson(root)).toEqual({ v: 2, comments: [{ ...added, body: "Rename to total." }] });
  });

  test("resolving records status, note and time, and reopening clears them", async () => {
    const root = await makeRoot();
    const added = await addComment(root, SECTION, sequence("c_1"));

    const resolved = await resolveComment(root, "c_1", "Explained in section 2.", sequence());
    expect(resolved).toEqual({
      ...added,
      status: "resolved",
      resolution: { note: "Explained in section 2.", at: "2026-12-02T14:00:00Z" },
    });
    expect(await readJson(root)).toEqual({ v: 2, comments: [resolved] });

    expect(await reopenComment(root, "c_1")).toEqual(added);
    expect(await readJson(root)).toEqual({ v: 2, comments: [added] });
  });

  test("deleting removes only that record and returns it", async () => {
    const root = await makeRoot();
    const first = await addComment(root, SECTION, sequence("c_1"));
    const second = await addComment(root, FILE, sequence("c_2"));

    expect(await deleteComment(root, "c_1")).toEqual(first);
    expect(await readJson(root)).toEqual({ v: 2, comments: [second] });
  });

  test("a write leaves no temporary file behind and concurrent adds all land", async () => {
    const root = await makeRoot();

    await Promise.all(Array.from({ length: 8 }, (_, index) => addComment(root, { ...FILE, body: `note ${index}` })));

    expect((await loadComments(root)).map((record) => record.body)).toEqual(Array.from({ length: 8 }, (_, index) => `note ${index}`));
    expect(await readdir(path.dirname(commentFilePath(root)))).toEqual(["comments.json"]);
  });

  test("an id collision draws another id", async () => {
    const root = await makeRoot();
    await addComment(root, SECTION, sequence("c_1"));

    const added = await addComment(root, FILE, sequence("c_1", "c_2"));

    expect(added.id).toBe("c_2");
  });

  test("an unknown id fails with not-found and leaves the file untouched", async () => {
    const root = await makeRoot();
    await addComment(root, SECTION, sequence("c_1"));
    const before = await readFile(commentFilePath(root), "utf8");

    for (const act of [
      () => editComment(root, "c_nope", { body: "x" }),
      () => resolveComment(root, "c_nope", "x"),
      () => reopenComment(root, "c_nope"),
      () => deleteComment(root, "c_nope"),
    ]) {
      const error = await act().catch((caught) => caught);
      expect(error).toBeInstanceOf(StoreError);
      expect(error.code).toBe("not-found");
      expect(error.message).toBe('No comment with id "c_nope". List comments to see the current ids.');
    }
    expect(await readFile(commentFilePath(root), "utf8")).toBe(before);
  });

  test("an unsupported version is refused for reads and writes, without rewriting", async () => {
    const root = await makeRoot();
    await addComment(root, SECTION, sequence("c_1"));
    const old = JSON.stringify({ v: 1, comments: [] });
    await writeFile(commentFilePath(root), old);
    const message =
      ".show-me.local/comments.json has version 1 but this show-me reads version 2. Update show-me, or move the file away to start a new review.";

    for (const act of [() => loadComments(root), () => addComment(root, FILE)]) {
      const error = await act().catch((caught) => caught);
      expect(error).toBeInstanceOf(StoreError);
      expect(error.code).toBe("unsupported-version");
      expect(error.message).toBe(message);
    }
    expect(await readFile(commentFilePath(root), "utf8")).toBe(old);
  });

  test("a file that is not JSON is reported as corrupt", async () => {
    const root = await makeRoot();
    await addComment(root, SECTION, sequence("c_1"));
    await writeFile(commentFilePath(root), "{ nope");

    const error = await loadComments(root).catch((caught) => caught);

    expect(error.code).toBe("corrupt");
    expect(error.message).toBe(".show-me.local/comments.json is not valid JSON. Fix or remove the file, then retry.");
  });

  test("invalid input is refused and writes nothing", async () => {
    const root = await makeRoot();

    const bad: unknown[] = [
      { ...FILE, body: "" },
      { ...FILE, source: { kind: "diff", path: "a" } },
      { ...FILE, target: { kind: "region" } },
      { ...LINES, target: { kind: "lines", start: 5, end: 4 } },
      { ...SECTION, target: { kind: "section" } },
      { ...FILE, quote: undefined },
    ];
    for (const input of bad) {
      const error = await addComment(root, input as NewReviewComment).catch((caught) => caught);
      expect(error).toBeInstanceOf(StoreError);
      expect(error.code).toBe("invalid");
    }
    expect(await readdir(root)).toEqual([]);
  });

  test("an update applies body and resolution in one write, or nothing when a field is bad", async () => {
    const root = await makeRoot();
    const added = await addComment(root, SECTION, sequence("c_1"));
    const clock = { now: () => new Date("2026-12-02T15:00:00Z") };

    const bad = await updateComment(root, "c_1", { body: "Edited.", status: "resolved", note: 7 }).catch((caught) => caught);
    expect(bad.code).toBe("invalid");
    expect(bad.message).toBe("`note` must be text.");
    expect(await readJson(root)).toEqual({ v: 2, comments: [added] });

    const updated = await updateComment(root, "c_1", { body: "Edited.", status: "resolved", note: "Done." }, clock);
    expect(updated).toEqual({
      ...added,
      body: "Edited.",
      status: "resolved",
      resolution: { note: "Done.", at: "2026-12-02T15:00:00Z" },
    });
    expect(await readJson(root)).toEqual({ v: 2, comments: [updated] });
  });

  test("a write keeps unknown top-level keys", async () => {
    const root = await makeRoot();
    const added = await addComment(root, SECTION, sequence("c_1"));
    await writeFile(commentFilePath(root), JSON.stringify({ v: 2, extra: { keep: true }, comments: [added] }));

    const second = await addComment(root, FILE, sequence("c_2"));

    expect(await readJson(root)).toEqual({ v: 2, extra: { keep: true }, comments: [added, second] });
  });

  test("a malformed stored record is reported with its index and field", async () => {
    const root = await makeRoot();
    const good = await addComment(root, SECTION, sequence("c_1"));
    const cases: Array<[unknown, string]> = [
      [{ ...good, source: undefined }, "`source` must be an object"],
      [{ ...good, source: { kind: "diff", path: "a" } }, "`source.kind` must be one of doc, artifact"],
      [{ ...good, target: { kind: "lines", start: 3, end: 1 } }, "`target.end` must be an integer of at least start"],
      [{ ...good, body: 5 }, "`body` must be a string"],
      [{ ...good, status: "resolved", resolution: null }, "`resolution` must be an object with a text `note` and `at`"],
      [null, "`(record)` must be an object"],
    ];

    for (const [record, detail] of cases) {
      await writeFile(commentFilePath(root), JSON.stringify({ v: 2, comments: [good, record] }));

      const error = await loadComments(root).catch((caught) => caught);

      expect(error).toBeInstanceOf(StoreError);
      expect(error.code).toBe("corrupt");
      expect(error.message).toBe(`.show-me.local/comments.json, comment 1: ${detail}. Fix or remove the comment, then retry.`);
    }
  });

  test("source paths must be relative to the root, and texts are length limited", async () => {
    const root = await makeRoot();
    const tooLong = "x".repeat(MAX_TEXT_LENGTH + 1);

    const cases: Array<[NewReviewComment, string]> = [
      [{ ...FILE, source: { kind: "doc", path: "/etc/passwd" } }, "A `source.path` must be relative to the review root: no leading `/`, no `\\`, no `..` segments."],
      [{ ...FILE, source: { kind: "doc", path: "a/../../b" } }, "A `source.path` must be relative to the review root: no leading `/`, no `\\`, no `..` segments."],
      [{ ...FILE, source: { kind: "doc", path: "a\\b" } }, "A `source.path` must be relative to the review root: no leading `/`, no `\\`, no `..` segments."],
      [{ ...FILE, source: { kind: "doc", path: "a", label: 3 as unknown as string } }, "`source.label` must be text."],
      [{ ...SECTION, target: { kind: "section", id: "x", label: 3 as unknown as string } }, "`target.label` must be text."],
      [{ ...FILE, body: tooLong }, `\`body\` is ${MAX_TEXT_LENGTH + 1} characters; the limit is ${MAX_TEXT_LENGTH}.`],
      [{ ...LINES, quote: tooLong }, `\`quote\` is ${MAX_TEXT_LENGTH + 1} characters; the limit is ${MAX_TEXT_LENGTH}.`],
    ];
    for (const [input, message] of cases) {
      const error = await addComment(root, input).catch((caught) => caught);
      expect(error.code).toBe("invalid");
      expect(error.message).toBe(message);
    }
    expect(await readdir(root)).toEqual([]);
  });
});
