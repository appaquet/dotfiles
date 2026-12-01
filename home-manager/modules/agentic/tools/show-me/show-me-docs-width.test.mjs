import { describe, expect, test } from "bun:test";

// @ts-expect-error -- the module ships plain JS with no type declarations
import { clampPanelWidth, loadPanelWidth, savePanelWidth } from "./show-me-docs-width.js";

function fakeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
}

function throwingStorage() {
  return {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
}


describe("clampPanelWidth", () => {
  test("keeps in-range widths unchanged", () => {
    expect(clampPanelWidth("doc", 70)).toBe(70);
    expect(clampPanelWidth("tree", 20)).toBe(20);
    expect(clampPanelWidth("outline", 12)).toBe(12);
  });

  test("clamps to each panel's bounds", () => {
    expect(clampPanelWidth("doc", 5)).toBe(40);
    expect(clampPanelWidth("doc", 500)).toBe(100);
    expect(clampPanelWidth("tree", 5)).toBe(12);
    expect(clampPanelWidth("tree", 50)).toBe(32);
    expect(clampPanelWidth("outline", 5)).toBe(10);
    expect(clampPanelWidth("outline", 50)).toBe(28);
  });

  test("falls back to each panel's default for non-finite input", () => {
    expect(clampPanelWidth("doc", NaN)).toBe(64);
    expect(clampPanelWidth("tree", Infinity)).toBe(17);
    expect(clampPanelWidth("outline", undefined)).toBe(13);
  });
});

describe("loadPanelWidth", () => {
  test("returns the panel default without stored or usable state", () => {
    expect(loadPanelWidth("doc", fakeStorage())).toBe(64);
    expect(loadPanelWidth("tree", null)).toBe(17);
    expect(loadPanelWidth("outline", throwingStorage())).toBe(13);
  });

  test("reads each panel from its own key", () => {
    const storage = fakeStorage({
      "show-me:doc-width": "70",
      "show-me:tree-width": "20",
      "show-me:outline-width": "15",
    });
    expect(loadPanelWidth("doc", storage)).toBe(70);
    expect(loadPanelWidth("tree", storage)).toBe(20);
    expect(loadPanelWidth("outline", storage)).toBe(15);
  });

  test("falls back to the default for junk", () => {
    expect(loadPanelWidth("tree", fakeStorage({ "show-me:tree-width": "not-a-number" }))).toBe(17);
  });

  test("clamps an out-of-range stored value", () => {
    expect(loadPanelWidth("doc", fakeStorage({ "show-me:doc-width": "5" }))).toBe(40);
    expect(loadPanelWidth("outline", fakeStorage({ "show-me:outline-width": "99" }))).toBe(28);
  });
});

describe("savePanelWidth", () => {
  test("persists each panel under its own key", () => {
    const storage = fakeStorage();
    expect(savePanelWidth("doc", 75, storage)).toBe(true);
    expect(savePanelWidth("tree", 21.5, storage)).toBe(true);
    expect(savePanelWidth("outline", 16, storage)).toBe(true);
    expect(storage.getItem("show-me:doc-width")).toBe("75");
    expect(storage.getItem("show-me:tree-width")).toBe("21.5");
    expect(storage.getItem("show-me:outline-width")).toBe("16");
  });

  test("clamps before writing", () => {
    const storage = fakeStorage();
    savePanelWidth("tree", 5, storage);
    expect(storage.getItem("show-me:tree-width")).toBe("12");
  });

  test("reports failure without usable storage", () => {
    expect(savePanelWidth("doc", 70, null)).toBe(false);
    expect(savePanelWidth("tree", 20, throwingStorage())).toBe(false);
  });
});
