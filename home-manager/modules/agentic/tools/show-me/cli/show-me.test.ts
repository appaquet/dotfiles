import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { NewReviewComment } from "../shared/comments.ts";
import { addComment, loadComments } from "../server/store.ts";
import { runCli } from "./show-me.ts";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function makeDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "show-me-cli-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function run(cwd: string, ...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(argv, {
    cwd,
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
  });
  return { code, stdout, stderr };
}

const PLAN: NewReviewComment = {
  source: { kind: "doc", path: "plan.md" },
  target: { kind: "section", id: "design", label: "Design" },
  quote: "use bold",
  prefix: "",
  suffix: "",
  body: "Why bold?",
};
const CODE: NewReviewComment = {
  source: { kind: "doc", path: "src/a.ts" },
  target: { kind: "lines", start: 2, end: 3 },
  quote: "const a = 1;\nconst b = 2;",
  prefix: "",
  suffix: "",
  body: "Rename these.",
};
const LOGO: NewReviewComment = {
  source: { kind: "doc", path: "logo.png" },
  target: { kind: "file" },
  quote: "",
  prefix: "",
  suffix: "",
  body: "Wrong colour.",
};

/** A root holding a Markdown file, a code file whose commented lines changed, and a binary. */
async function makeReview(): Promise<{ root: string; ids: string[] }> {
  const root = await makeDir();
  await mkdir(path.join(root, "src"));
  await writeFile(path.join(root, "plan.md"), "# Design\n\nWe **use bold** text.\n");
  await writeFile(path.join(root, "src/a.ts"), "x\nconst a = 9;\nconst b = 2;\n");
  await writeFile(path.join(root, "logo.png"), Buffer.from([0x89, 0x50, 0, 1]));

  const ids: string[] = [];
  let counter = 0;
  for (const input of [PLAN, CODE, LOGO]) {
    const options = { now: () => new Date("2026-12-02T14:00:00Z"), generateId: () => `c_00000${++counter}` };
    ids.push((await addComment(root, input, options)).id);
  }
  return { root, ids };
}

describe("show-me comments", () => {
  test("prints open comments with ids and an outdated marker", async () => {
    const { root } = await makeReview();

    const result = await run(await makeDir(), "comments", "--root", root);

    expect(result).toEqual({
      code: 0,
      stderr: "",
      stdout: [
        "Feedback",
        "",
        "## plan.md",
        "",
        "### Design [c_000001]",
        "",
        "> use bold",
        "",
        "Why bold?",
        "",
        "## src/a.ts",
        "",
        "### src/a.ts:2-3 [c_000002] [outdated]",
        "",
        "> const a = 1;",
        "> const b = 2;",
        "",
        "Rename these.",
        "",
        "## logo.png",
        "",
        "### Whole file [c_000003]",
        "",
        "Wrong colour.",
        "",
      ].join("\n"),
    });
  });

  test("--all adds resolved comments with their note", async () => {
    const { root } = await makeReview();
    await run(root, "resolve", "c_000001", "--note", "Reworded.", "--root", root);

    const open = await run(root, "comments", "--root", root);
    const all = await run(root, "comments", "--all", "--root", root);

    expect(open.stdout).not.toContain("c_000001");
    expect(all.stdout).toContain("### Design [c_000001]\n\n> use bold\n\nWhy bold?\n\nResolved: Reworded.\n");
  });

  test("--json prints the stored records with their outdated verdict", async () => {
    const { root } = await makeReview();

    const result = await run(root, "comments", "--json", "--root", root);

    expect(JSON.parse(result.stdout)).toEqual(
      (await loadComments(root)).map((comment, index) => ({ ...comment, outdated: [false, true, false][index] })),
    );
    expect(JSON.parse(result.stdout).map((comment: { id: string }) => comment.id)).toEqual(["c_000001", "c_000002", "c_000003"]);
  });

  test("reports no open comments with exit 0", async () => {
    const root = await makeDir();

    expect(await run(root, "comments", "--root", root)).toEqual({ code: 0, stdout: "No open comments.\n", stderr: "" });
  });

  test("a comment on a deleted source is outdated", async () => {
    const { root } = await makeReview();
    await rm(path.join(root, "plan.md"));

    const result = await run(root, "comments", "--root", root);

    expect(result.stdout).toContain("### Design [c_000001] [outdated]");
  });
});

describe("sources that cannot be judged", () => {
  test("artifact comments and HTML files are not marked, a missing file is", async () => {
    const root = await makeDir();
    await writeFile(path.join(root, "page.html"), "<p>other markup</p>");
    const base = { prefix: "", suffix: "", body: "Note.", target: { kind: "section", id: "s" }, quote: "rendered text" } as const;
    await addComment(root, { ...base, source: { kind: "artifact", path: "My Page" } });
    await addComment(root, { ...base, source: { kind: "doc", path: "page.html" } });
    await addComment(root, { ...base, source: { kind: "doc", path: "missing.txt" } });

    const result = await run(root, "comments", "--root", root);

    expect(result.stdout.match(/\[outdated\]/g)).toHaveLength(1);
    expect(result.stdout.split("## missing.txt")[1]).toMatch(/^\n\n### \[c_[0-9a-f]{6}\] \[outdated\]\n/);
  });
});

describe("a malformed comment file", () => {
  test("is reported with the comment index and field, exit 1", async () => {
    const root = await makeDir();
    await mkdir(path.join(root, ".show-me.local"));
    await writeFile(path.join(root, ".show-me.local/comments.json"), JSON.stringify({ v: 2, comments: [{ id: "c_1" }] }));

    const result = await run(root, "comments", "--root", root);

    expect(result).toEqual({
      code: 1,
      stdout: "",
      stderr: "show-me: .show-me.local/comments.json, comment 0: `source` must be an object. Fix or remove the comment, then retry.\n",
    });
  });
});

describe("show-me resolve", () => {
  test("resolves a comment so the next listing omits it", async () => {
    const { root } = await makeReview();

    const result = await run(root, "resolve", "c_000002", "--note", "Renamed.", "--root", root);
    const [, second] = await loadComments(root);

    expect(result).toEqual({ code: 0, stdout: "Resolved c_000002.\n", stderr: "" });
    expect(second.status).toBe("resolved");
    expect(second.resolution?.note).toBe("Renamed.");
    expect(second.resolution?.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect((await run(root, "comments", "--root", root)).stdout).not.toContain("c_000002");
  });

  test("an unknown id fails and changes nothing", async () => {
    const { root } = await makeReview();
    const before = await loadComments(root);

    const result = await run(root, "resolve", "c_nope", "--note", "x", "--root", root);

    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^show-me: .*c_nope/);
    expect(await loadComments(root)).toEqual(before);
  });

  test("requires a note", async () => {
    const { root } = await makeReview();

    const result = await run(root, "resolve", "c_000001", "--root", root);

    expect(result.code).toBe(2);
    expect(result.stderr).toStartWith("Resolving needs a non-empty '--note <text>'.");
  });
});

describe("root resolution", () => {
  test("uses the target of ./proj", async () => {
    const { root } = await makeReview();
    const cwd = await makeDir();
    await symlink(root, path.join(cwd, "proj"));

    const result = await run(cwd, "comments", "--json");

    expect(JSON.parse(result.stdout)).toHaveLength(3);
  });

  test("falls back to ./proj-adhoc when ./proj is absent", async () => {
    const { root } = await makeReview();
    const cwd = await makeDir();
    await symlink(root, path.join(cwd, "proj-adhoc"));

    expect((await run(cwd, "comments", "--json")).code).toBe(0);
    expect((await run(cwd, "resolve", "c_000001", "--note", "ok")).stdout).toBe("Resolved c_000001.\n");
  });

  test("prefers ./proj over ./proj-adhoc", async () => {
    const { root } = await makeReview();
    const cwd = await makeDir();
    await symlink(root, path.join(cwd, "proj"));
    await mkdir(path.join(cwd, "proj-adhoc"));

    expect(JSON.parse((await run(cwd, "comments", "--json")).stdout)).toHaveLength(3);
  });

  test("fails naming --root when neither exists", async () => {
    const cwd = await makeDir();

    const result = await run(cwd, "comments");

    expect(result.code).toBe(1);
    expect(result.stderr).toBe(`show-me: No review root found: there is no ./proj or ./proj-adhoc in ${cwd}. Pass --root <dir>.\n`);
  });
});
