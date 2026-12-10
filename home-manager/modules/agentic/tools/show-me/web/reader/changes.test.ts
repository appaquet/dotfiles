import { describe, expect, test } from "bun:test";

import type { StorageLike } from "../storage.ts";
import {
  type Change,
  changeLabel,
  changesByPath,
  folderChangeCounts,
  loadChangePrefs,
  saveChangePrefs,
  statusMark,
  visiblePaths,
} from "./changes.ts";

const FILES: Change[] = [
  { path: "src/new.ts", status: "added" },
  { path: "src/deep/old.ts", status: "removed" },
  { path: "docs/b.md", status: "renamed", from: "docs/a.md" },
  { path: "top.md", status: "modified" },
];

function fakeStorage(initial: Record<string, string> = {}): StorageLike {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
  };
}

function throwingStorage(): StorageLike {
  const fail = () => {
    throw new Error("blocked");
  };
  return { getItem: fail, setItem: fail };
}

describe("statusMark and changeLabel", () => {
  test("maps each status to its letter and label", () => {
    expect(["added", "modified", "removed", "renamed"].map(statusMark)).toEqual([
      { letter: "A", label: "Added" },
      { letter: "M", label: "Modified" },
      { letter: "D", label: "Removed" },
      { letter: "R", label: "Renamed" },
    ]);
  });

  test("falls back to modified for an unknown status", () => {
    expect(statusMark("copied")).toEqual({ letter: "M", label: "Modified" });
  });

  test("names the previous path of a rename", () => {
    expect(changeLabel(FILES[2])).toBe("Renamed from docs/a.md");
    expect(changeLabel(FILES[0])).toBe("Added");
  });
});

describe("changesByPath", () => {
  test("indexes files by path", () => {
    expect(changesByPath(FILES).get("docs/b.md")).toEqual(FILES[2]);
    expect(changesByPath(FILES).size).toBe(4);
  });
});

describe("folderChangeCounts", () => {
  test("counts changed files at every folder depth", () => {
    expect(Object.fromEntries(folderChangeCounts(FILES))).toEqual({
      src: 2,
      "src/deep": 1,
      docs: 1,
    });
  });

  test("is empty without changes", () => {
    expect(folderChangeCounts([]).size).toBe(0);
  });
});

describe("visiblePaths", () => {
  const paths = ["docs/b.md", "src/new.ts", "src/other.ts", "top.md"];

  test("keeps every path when not filtering", () => {
    expect(visiblePaths(paths, FILES, false)).toBe(paths);
  });

  test("lists only changed paths, removed ones included, sorted", () => {
    expect(visiblePaths(paths, FILES, true)).toEqual([
      "docs/b.md",
      "src/deep/old.ts",
      "src/new.ts",
      "top.md",
    ]);
  });
});

describe("change prefs", () => {
  test("defaults to unreviewed with the filter off", () => {
    expect(loadChangePrefs("root", fakeStorage())).toEqual({ changedOnly: false, scope: "unreviewed" });
  });

  test("round-trips per root", () => {
    const storage = fakeStorage();
    expect(saveChangePrefs("a", { changedOnly: true, scope: "working" }, storage)).toBe(true);
    expect(loadChangePrefs("a", storage)).toEqual({ changedOnly: true, scope: "working" });
    expect(loadChangePrefs("b", storage)).toEqual({ changedOnly: false, scope: "unreviewed" });
  });

  test("ignores corrupt or unknown stored values", () => {
    expect(loadChangePrefs("a", fakeStorage({ "show-me:changes:a": "{oops" }))).toEqual({
      changedOnly: false,
      scope: "unreviewed",
    });
    const odd = fakeStorage({ "show-me:changes:a": JSON.stringify({ changedOnly: "yes", scope: "branch" }) });
    expect(loadChangePrefs("a", odd)).toEqual({ changedOnly: false, scope: "unreviewed" });
  });

  test("tolerates blocked storage", () => {
    expect(loadChangePrefs("a", throwingStorage())).toEqual({ changedOnly: false, scope: "unreviewed" });
    expect(saveChangePrefs("a", { changedOnly: true, scope: "working" }, throwingStorage())).toBe(false);
    expect(saveChangePrefs("a", { changedOnly: true, scope: "working" }, null)).toBe(false);
  });
});
