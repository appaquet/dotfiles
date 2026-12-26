import { describe, expect, test } from "bun:test";

import type { StorageLike } from "../storage.ts";
import { folderAncestors, loadOpenFolders, openCounts, saveOpenFolders } from "./tree.ts";

function fakeStorage(initial: Record<string, string> = {}): StorageLike {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
  };
}

function throwingStorage(): StorageLike {
  return {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
}

describe("folderAncestors", () => {
  test("lists every containing folder from the top down", () => {
    expect(folderAncestors("docs/api/x.md")).toEqual(["docs", "docs/api"]);
  });

  test("returns nothing for a document at the root", () => {
    expect(folderAncestors("readme.md")).toEqual([]);
  });
});

describe("saveOpenFolders and loadOpenFolders", () => {
  test("round-trips the open folders under a per-root key, sorted", () => {
    const storage = fakeStorage();
    expect(saveOpenFolders("root-a", new Set(["docs/api", "c", "docs"]), storage)).toBe(true);
    expect(storage.getItem("show-me:open-folders:root-a")).toBe('["c","docs","docs/api"]');
    expect([...loadOpenFolders("root-a", storage)]).toEqual(["c", "docs", "docs/api"]);
  });

  test("keeps separate state for each served root", () => {
    const storage = fakeStorage();
    saveOpenFolders("root-a", new Set(["docs"]), storage);
    saveOpenFolders("root-b", new Set(["notes"]), storage);
    expect([...loadOpenFolders("root-a", storage)]).toEqual(["docs"]);
    expect([...loadOpenFolders("root-b", storage)]).toEqual(["notes"]);
  });
});

describe("loadOpenFolders", () => {
  test("returns an empty set without stored or usable state", () => {
    expect(loadOpenFolders("root-a", fakeStorage()).size).toBe(0);
    expect(loadOpenFolders("root-a", null).size).toBe(0);
    expect(loadOpenFolders("root-a", throwingStorage()).size).toBe(0);
  });

  test("ignores junk and non-array values", () => {
    expect(loadOpenFolders("r", fakeStorage({ "show-me:open-folders:r": "junk" })).size).toBe(0);
    expect(loadOpenFolders("r", fakeStorage({ "show-me:open-folders:r": '{"docs":true}' })).size).toBe(0);
  });

  test("drops non-string entries", () => {
    const storage = fakeStorage({ "show-me:open-folders:r": '["docs", 3, null, "c"]' });
    expect([...loadOpenFolders("r", storage)]).toEqual(["docs", "c"]);
  });
});

describe("saveOpenFolders", () => {
  test("reports failure without usable storage", () => {
    expect(saveOpenFolders("r", new Set(["docs"]), null)).toBe(false);
    expect(saveOpenFolders("r", new Set(["docs"]), throwingStorage())).toBe(false);
  });
});

test("open counts merge encoded reader paths and artifact notes without dropping outdated picks", () => {
  const doc = { kind: "doc", path: "a%20b.html" } as const;
  const artifact = { kind: "artifact", path: "a b.html" } as const;
  const outdated = { source: artifact, status: "open", outdated: true } as const;
  expect(openCounts([
    { source: doc, status: "open" }, outdated, { source: artifact, status: "open" },
    { source: artifact, status: "resolved" }, { source: { kind: "artifact", path: "a%20b.html" }, status: "open" },
  ])).toEqual(new Map([["a b.html", 3], ["a%20b.html", 1]]));
});
