import { describe, expect, test } from "bun:test";

// @ts-expect-error -- the module ships plain JS with no type declarations
import { fenceLanguages, languageForCode, languageForFence, languageForPath, lineSegments, tokenLines } from "./show-me-docs-highlight.js";

describe("languageForPath", () => {
  test("maps code extensions to Shiki languages, ignoring case and folders", () => {
    const paths = [
      "src/main.rs", "a.ts", "App.TSX", "b.js", "x.py", "y.go", "flake.nix", "run.sh", "conf.fish",
      "site.css", "theme.scss", "page.html", "data.json", "ci.yml", "Cargo.toml", "q.sql", "init.lua",
      "a.c", "b.cpp", "Main.java", "App.kt", "View.swift", "app.rb", "change.diff",
    ];
    expect(paths.map(languageForPath)).toEqual([
      "rust", "typescript", "tsx", "javascript", "python", "go", "nix", "shellscript", "fish",
      "css", "scss", "html", "json", "yaml", "toml", "sql", "lua",
      "c", "cpp", "java", "kotlin", "swift", "ruby", "diff",
    ]);
  });

  test("names well-known extensionless files by their whole name", () => {
    expect(["Dockerfile", "build/justfile", "Justfile", "Makefile"].map(languageForPath)).toEqual([
      "docker",
      "just",
      "just",
      "make",
    ]);
  });

  test("gives none for plain text and unknown files", () => {
    expect(["notes.txt", "app.log", "LICENSE", "data.weird", "dir.rs/README"].map(languageForPath)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("languageForFence", () => {
  test("maps common fence aliases, ignoring case", () => {
    expect(["sh", "bash", "Shell", "js", "ts", "rs", "py", "yml", "md", "rust", "typescript"].map(languageForFence)).toEqual([
      "shellscript", "shellscript", "shellscript", "javascript", "typescript", "rust", "python", "yaml", "markdown",
      "rust", "typescript",
    ]);
  });

  test("gives none for a missing, plain, or unknown language, and for Mermaid", () => {
    expect([undefined, "", "text", "plaintext", "nope", "mermaid"].map(languageForFence)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("languageForCode", () => {
  const code = (...classes) => ({ classList: classes });

  test("reads the language class marked gives a fenced block", () => {
    expect(languageForCode(code("language-ts"))).toBe("typescript");
    expect(languageForCode(code("hljs", "language-rust"))).toBe("rust");
  });

  test("gives none without a known language class", () => {
    expect([code(), code("language-mermaid"), code("language-unknown"), code("rust")].map(languageForCode)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });
});

describe("fenceLanguages", () => {
  test("lists the known languages of backtick and tilde fences once, in first-seen order", () => {
    const markdown = [
      "# Title",
      "```rust title=main.rs",
      "fn main() {}",
      "```",
      "",
      "~~~sh",
      "ls",
      "~~~",
      "",
      "  ````TS",
      "let a = 1;",
      "  ````",
      "```rs",
      "```",
    ].join("\n");
    expect(fenceLanguages(markdown)).toEqual(["rust", "shellscript", "typescript"]);
  });

  test("ignores unknown languages, Mermaid, plain fences, and inline code", () => {
    const markdown = "```mermaid\ngraph TD;\n```\n\n```\nplain\n```\n\n```weird\n```\n\nuse `rust` here\n";
    expect(fenceLanguages(markdown)).toEqual([]);
  });
});

describe("tokenLines", () => {
  // Shiki tokens for `fn main() {\n\n    let x = 1;\n}`, trimmed to the fields the module reads.
  const lines = ["fn main() {", "", "    let x = 1; // one", "}"];
  const tokens = [
    [
      { content: "fn", color: "#FF7B72", fontStyle: 0 },
      { content: " ", color: "#E6EDF3", fontStyle: 0 },
      { content: "main", color: "#D2A8FF", fontStyle: 0 },
      { content: "() {", color: "#E6EDF3", fontStyle: 0 },
    ],
    [],
    [
      { content: "    ", color: "#E6EDF3", fontStyle: 0 },
      { content: "let", color: "#FF7B72", fontStyle: 0 },
      { content: " x = ", color: "#E6EDF3", fontStyle: 0 },
      { content: "1", color: "#79C0FF", fontStyle: 0 },
      { content: "; ", color: "#E6EDF3", fontStyle: 0 },
      { content: "// one", color: "#8B949E", fontStyle: 1 },
    ],
    [{ content: "}", color: "#E6EDF3", fontStyle: 0 }],
  ];

  test("keeps every token's text, colour, and style", () => {
    expect(tokenLines(lines, tokens)[2]).toEqual([
      { text: "    ", color: "#E6EDF3", fontStyle: 0 },
      { text: "let", color: "#FF7B72", fontStyle: 0 },
      { text: " x = ", color: "#E6EDF3", fontStyle: 0 },
      { text: "1", color: "#79C0FF", fontStyle: 0 },
      { text: "; ", color: "#E6EDF3", fontStyle: 0 },
      { text: "// one", color: "#8B949E", fontStyle: 1 },
    ]);
  });

  test("keeps empty lines and reconstructs the original text exactly", () => {
    const result = tokenLines(lines, tokens);
    expect(result[1]).toEqual([]);
    expect(result.map((segments) => segments.map((segment) => segment.text).join("")).join("\n")).toBe(lines.join("\n"));
  });

  test("leaves a line plain when its tokens are missing", () => {
    expect(tokenLines(["a", "b"], [[{ content: "a", color: "#fff" }]])).toEqual([
      [{ text: "a", color: "#fff", fontStyle: 0 }],
      [{ text: "b", color: null, fontStyle: 0 }],
    ]);
  });
});

describe("lineSegments", () => {
  test("keeps text the tokens leave at the end, such as a CRLF carriage return", () => {
    expect(lineSegments("let x;\r", [{ content: "let", color: "#f00" }, { content: " x;", color: "#fff" }])).toEqual([
      { text: "let", color: "#f00", fontStyle: 0 },
      { text: " x;", color: "#fff", fontStyle: 0 },
      { text: "\r", color: null, fontStyle: 0 },
    ]);
  });

  test("gives none when the tokens do not match the line", () => {
    expect(lineSegments("let x;", [{ content: "var", color: "#f00" }])).toBeNull();
    expect(lineSegments("ab", [{ content: "abc", color: "#f00" }])).toBeNull();
  });
});
