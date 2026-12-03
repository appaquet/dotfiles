import { describe, expect, test } from "bun:test";

// @ts-expect-error -- the module ships plain JS with no type declarations
import { fileKind, kindMarker, looksLikeText } from "./show-me-docs-kind.js";

describe("fileKind", () => {
  test("maps known extensions to their viewer kind, ignoring case", () => {
    expect(
      ["notes.md", "README.MD", "a.markdown", "mocks/x.html", "y.HTM", "img/a.png", "logo.svg", "doc.pdf"].map(fileKind),
    ).toEqual(["markdown", "markdown", "markdown", "html", "html", "image", "image", "pdf"]);
  });

  test("maps code and config files to text", () => {
    expect(["sample.nix", "src/main.ts", "data.json", "ci.yaml", "run.sh"].map(fileKind)).toEqual([
      "text",
      "text",
      "text",
      "text",
      "text",
    ]);
  });

  test("names well-known extensionless files by their whole name", () => {
    expect(["Makefile", "build/Justfile", "Dockerfile"].map(fileKind)).toEqual(["text", "text", "text"]);
  });

  test("maps archives and media to binary", () => {
    expect(["a.zip", "font.woff2", "clip.mp4"].map(fileKind)).toEqual(["binary", "binary", "binary"]);
  });

  test("leaves unknown and extensionless files to a content probe", () => {
    expect(["notes.weird", "LICENSE", "dir.v2/file"].map(fileKind)).toEqual(["unknown", "unknown", "unknown"]);
  });
});

describe("kindMarker", () => {
  test("gives a short marker per viewable kind and none otherwise", () => {
    expect(["markdown", "html", "image", "pdf", "text", "binary", "unknown"].map(kindMarker)).toEqual([
      "md",
      "htm",
      "img",
      "pdf",
      "txt",
      "",
      "",
    ]);
  });
});

describe("looksLikeText", () => {
  test("accepts UTF-8 text and an empty file", () => {
    expect(looksLikeText(new TextEncoder().encode("héllo\nworld\n"))).toBe(true);
    expect(looksLikeText(new Uint8Array())).toBe(true);
  });

  test("rejects content with a NUL byte in the probed prefix", () => {
    expect(looksLikeText(new Uint8Array([0x89, 0x50, 0x00, 0x47]))).toBe(false);
  });

  test("ignores a NUL byte beyond the probed prefix", () => {
    const bytes = new Uint8Array(9000).fill(0x61);
    bytes[8500] = 0;
    expect(looksLikeText(bytes)).toBe(true);
  });
});
