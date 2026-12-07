// Unit suite for the folder grouping of the spaces sidebar: the name-prefix split, plain rows first
// then one contiguous block per folder, suffix-only display names, drag drops within a block, and
// the folder of an active space. Only the module under test and bun's runner are imported.

import { describe, expect, test } from "bun:test";
import { assignFolders, displayNameFor, dropPlan, folderOfSpace, foldKey, foldOf, groupFolders, splitName } from "./folders.js";

const space = (id, name) => ({ w: { id, name } });
const main = (id, name) => ({ ...space(id, name), tree: null, kids: 0, hidden: false });
const worktree = (id, name) => ({ ...space(id, name), tree: "└─", hidden: false });
const list = (...rows) => rows.map((r, i) => ({ ...r, i }));
// Display items as [kind, id or folder name], for asserting the whole drawn order.
const shape = (items) => items.map((it) => (it.kind === "folder" ? ["folder", it.name] : ["row", it.row.w.id]));

describe("splitName", () => {
  test("splits at the first hyphen", () => {
    expect(splitName("velix-code")).toEqual({ prefix: "velix", suffix: "code" });
    expect(splitName("velix-code-foo")).toEqual({ prefix: "velix", suffix: "code-foo" });
  });

  test("rejects a name with no usable split", () => {
    expect(splitName("velix")).toBeNull();
    expect(splitName("-code")).toBeNull();
    expect(splitName("velix-")).toBeNull();
    expect(splitName("")).toBeNull();
    expect(splitName(undefined)).toBeNull();
  });
});

describe("foldOf / displayNameFor", () => {
  test("derives the folder from the prefix", () => {
    expect(foldOf("velix-code")).toBe("velix");
    expect(foldOf("velix")).toBeNull();
  });

  test("strips the folder prefix, keeps the full name when it does not match", () => {
    expect(displayNameFor("velix-code", "velix")).toBe("code");
    expect(displayNameFor("velix-code-foo", "velix")).toBe("code-foo");
    expect(displayNameFor("feat-x", "velix")).toBe("feat-x");
    expect(displayNameFor("velix-code", null)).toBe("velix-code");
  });
});

describe("assignFolders", () => {
  test("tags mains by their name and worktree rows with their parent's folder", () => {
    const rows = assignFolders(list(main("a", "velix-code"), worktree("w", "feat-x"), main("b", "other")));

    expect(rows.map((r) => [r.row.w.id, r.folder])).toEqual([
      ["a", "velix"],
      ["w", "velix"],
      ["b", null],
    ]);
  });

  test("a hyphenless main resets the folder for its worktrees", () => {
    const rows = assignFolders(list(main("a", "velix-code"), main("b", "velix"), worktree("w", "feat-x")));

    expect(rows.map((r) => [r.row.w.id, r.folder])).toEqual([
      ["a", "velix"],
      ["b", null],
      ["w", null],
    ]);
  });
});

describe("groupFolders", () => {
  test("groups members under one folder header at its first member", () => {
    const items = groupFolders(list(main("a", "velix-code"), worktree("w", "feat-x"), main("b", "velix-docs")));

    expect(items.map((i) => i.kind)).toEqual(["folder", "row", "row", "row"]);
    expect(items[0]).toMatchObject({ name: "velix", count: 3 });
    expect(items.slice(1).map((i) => [i.row.w.id, i.displayName])).toEqual([
      ["a", "code"],
      ["w", "feat-x"],
      ["b", "docs"],
    ]);
  });

  test("draws a folder's spread out members as one contiguous block", () => {
    const items = groupFolders(list(main("a", "velix-code"), main("o", "other"), main("b", "velix-docs")));

    expect(shape(items)).toEqual([
      ["row", "o"],
      ["folder", "velix"],
      ["row", "a"],
      ["row", "b"],
    ]);
    expect(items[1].count).toBe(2);
  });

  test("plain rows come first, then folders in the order of their first member", () => {
    const items = groupFolders(
      list(main("r1", "relay-api"), main("v1", "velix-code"), main("p1", "notes"), main("r2", "relay-web"), main("p2", "scratch")),
    );

    expect(shape(items)).toEqual([
      ["row", "p1"],
      ["row", "p2"],
      ["folder", "relay"],
      ["row", "r1"],
      ["row", "r2"],
      ["folder", "velix"],
      ["row", "v1"],
    ]);
  });

  test("a new space at the end sits with the plain rows, and joins its folder once renamed", () => {
    const before = groupFolders(list(main("v1", "velix-code"), main("r1", "relay-api"), main("n", "space")));
    const after = groupFolders(list(main("v1", "velix-code"), main("r1", "relay-api"), main("n", "velix-xyz")));

    expect(shape(before)).toEqual([["row", "n"], ["folder", "velix"], ["row", "v1"], ["folder", "relay"], ["row", "r1"]]);
    expect(shape(after)).toEqual([["folder", "velix"], ["row", "v1"], ["row", "n"], ["folder", "relay"], ["row", "r1"]]);
    expect(after[0].count).toBe(2);
    expect(after[2].displayName).toBe("xyz");
  });

  test("worktree rows move with their main into its block", () => {
    const items = groupFolders(
      list(main("a", "velix-code"), worktree("w1", "feat-x"), main("o", "other"), worktree("w2", "feat-y"), main("b", "velix-docs")),
    );

    expect(shape(items)).toEqual([
      ["row", "o"],
      ["row", "w2"],
      ["folder", "velix"],
      ["row", "a"],
      ["row", "w1"],
      ["row", "b"],
    ]);
    expect(items.map((it) => it.folder ?? null)).toEqual([null, null, null, "velix", "velix", "velix"]);
  });

  test("an unclued row keeps its full name and sits outside the folder", () => {
    const items = groupFolders(list(main("a", "velix"), main("b", "velix-docs")));

    expect(items.map((i) => (i.kind === "folder" ? ["folder", i.name] : [i.kind, i.displayName]))).toEqual([
      ["row", "velix"],
      ["folder", "velix"],
      ["row", "docs"],
    ]);
  });
});

describe("dropPlan", () => {
  // Drawn: p1, p2 | velix: v1, v2, v3 | relay: r1. App order (i) differs from the drawn one.
  const items = groupFolders(
    list(main("v1", "velix-a"), main("r1", "relay-a"), main("p1", "notes"), main("v2", "velix-b"), main("p2", "scratch"), main("v3", "velix-c")),
  );

  test("dragging down within a folder lands after the target, at its app position", () => {
    expect(dropPlan(items, "v1", "v3")).toEqual({ side: "bottom", index: 6 });
  });

  test("dragging up within a folder lands before the target, at its app position", () => {
    expect(dropPlan(items, "v3", "v2")).toEqual({ side: "top", index: 4 });
  });

  test("plain rows reorder among themselves", () => {
    expect(dropPlan(items, "p2", "p1")).toEqual({ side: "top", index: 3 });
  });

  test("a drop onto another block is refused", () => {
    expect(dropPlan(items, "v1", "r1")).toBeNull();
    expect(dropPlan(items, "p1", "v2")).toBeNull();
    expect(dropPlan(items, "r1", "p2")).toBeNull();
  });

  test("a row onto itself or an unknown id is no drop", () => {
    expect(dropPlan(items, "v1", "v1")).toBeNull();
    expect(dropPlan(items, "v1", "zz")).toBeNull();
    expect(dropPlan(items, "zz", "v1")).toBeNull();
  });

  test("a space from another machine section is not in these items, so it is refused", () => {
    const other = groupFolders(list(main("x1", "velix-a")));

    expect(dropPlan(other, "v1", "x1")).toBeNull();
  });
});

describe("folderOfSpace", () => {
  const repos = { a: { linked: false, repo: "R" }, w: { linked: true, repo: "R" }, b: { linked: false, repo: "R" } };

  test("main spaces take the prefix from their name", () => {
    const listRows = list({ ...main("a", "velix-code"), g: repos.a }, { ...main("b", "velix-docs"), g: repos.b });

    expect(folderOfSpace(listRows, { id: "a" })).toBe("velix");
    expect(folderOfSpace(listRows, { id: "b" })).toBe("velix");
  });

  test("worktrees follow their main's folder", () => {
    const listRows = list({ ...main("a", "velix-code"), g: repos.a }, { ...worktree("w", "feat-x"), g: repos.w });

    expect(folderOfSpace(listRows, { id: "w" })).toBe("velix");
  });

  test("a worktree without its main is its own space", () => {
    const listRows = list({ ...worktree("w", "velix-feat-x"), tree: null, g: repos.w });

    expect(folderOfSpace(listRows, { id: "w" })).toBe("velix");
  });

  test("returns null for a space it cannot see", () => {
    expect(folderOfSpace(list(main("a", "velix-code")), { id: "z" })).toBeNull();
  });
});

describe("foldKey", () => {
  test("scopes a folder name to a machine", () => {
    expect(foldKey("deskapp", "dotcore")).toBe("deskapp:dotcore");
    expect(foldKey(null, "dotcore")).toBe("local:dotcore");
    expect(foldKey("local", "dotcore")).toBe("local:dotcore");
  });

  test("two machines with the same folder name get two keys", () => {
    expect(foldKey(null, "dotcore")).not.toBe(foldKey("deskapp", "dotcore"));
  });
});
