import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { NewReviewComment, ReviewComment } from "../shared/comments.ts";
import { judgeComments } from "./judge.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function makeDir(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "show-me-judge-"));
  directories.push(directory);
  return await realpath(directory);
}

function comment(id: string, input: Partial<NewReviewComment>): ReviewComment {
  return {
    id,
    source: { kind: "doc", path: "plan.md" },
    target: { kind: "section", id: "s" },
    quote: "use bold",
    prefix: "",
    suffix: "",
    body: "Note.",
    createdAt: "2026-12-02T14:00:00Z",
    status: "open",
    resolution: null,
    ...input,
  };
}

describe("judgeComments", () => {
  test("gives Markdown, code, missing-file and whole-file comments their verdict", async () => {
    const root = await makeDir();
    await writeFile(path.join(root, "plan.md"), "# Design\n\nWe **use bold** text.\n");
    await writeFile(path.join(root, "a.ts"), "x\nconst a = 9;\n");

    const judged = await judgeComments(root, [
      comment("c_1", {}),
      comment("c_2", { quote: "use italics" }),
      comment("c_3", { source: { kind: "doc", path: "a.ts" }, target: { kind: "lines", start: 2, end: 2 }, quote: "const a = 9;" }),
      comment("c_4", { source: { kind: "doc", path: "a.ts" }, target: { kind: "lines", start: 2, end: 2 }, quote: "const a = 1;" }),
      comment("c_5", { source: { kind: "doc", path: "gone.md" } }),
      comment("c_6", { source: { kind: "doc", path: "gone.md" }, target: { kind: "file" }, quote: "" }),
    ]);

    expect(judged.map(({ id, outdated }) => ({ id, outdated }))).toEqual([
      { id: "c_1", outdated: false },
      { id: "c_2", outdated: true },
      { id: "c_3", outdated: false },
      { id: "c_4", outdated: true },
      { id: "c_5", outdated: true },
      { id: "c_6", outdated: false },
    ]);
  });

  test("keeps the stored record fields unchanged", async () => {
    const root = await makeDir();
    await writeFile(path.join(root, "plan.md"), "use bold");
    const stored = comment("c_1", {});

    expect(await judgeComments(root, [stored])).toEqual([{ ...stored, outdated: false }]);
  });

  test("artifact comments, HTML files, binaries, directories, oversized files and escaping links get null", async () => {
    const root = await makeDir();
    const outside = await makeDir();
    await writeFile(path.join(outside, "secret.txt"), "different");
    await writeFile(path.join(root, "page.html"), "<p>other markup</p>");
    await writeFile(path.join(root, "big.txt"), "x".repeat(5 * 1024 * 1024));
    await writeFile(path.join(root, "bin.dat"), Buffer.from([0, 1, 2]));
    await mkdir(path.join(root, "dir"));
    await symlink(path.join(outside, "secret.txt"), path.join(root, "link.txt"));

    const sources: ReviewComment["source"][] = [
      { kind: "artifact", path: "My Page" },
      { kind: "doc", path: "page.html" },
      { kind: "doc", path: "big.txt" },
      { kind: "doc", path: "bin.dat" },
      { kind: "doc", path: "dir" },
      { kind: "doc", path: "link.txt" },
    ];
    const judged = await judgeComments(
      root,
      sources.map((source, index) => comment(`c_${index}`, { source, quote: "rendered text" })),
    );

    expect(judged.map((entry) => entry.outdated)).toEqual([null, null, null, null, null, null]);
  });
});
