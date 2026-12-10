/**
 * Syntax colouring for the show-me reader.
 *
 * The reader shows code as plain text first; this module then replaces the
 * text of each line with coloured spans built from Shiki tokens. Shiki, its
 * theme, and each language grammar load from a pinned CDN only when something
 * needs colouring, and any failure leaves the plain text in place.
 */

const SHIKI_VERSION = "4.6.1";
const CORE_URL = `https://cdn.jsdelivr.net/npm/@shikijs/core@${SHIKI_VERSION}/+esm`;
const ENGINE_URL = `https://cdn.jsdelivr.net/npm/@shikijs/engine-javascript@${SHIKI_VERSION}/+esm`;
const LANGUAGE_URL = `https://cdn.jsdelivr.net/npm/@shikijs/langs@${SHIKI_VERSION}/dist/`;
const THEME_URL = `https://cdn.jsdelivr.net/npm/@shikijs/themes@${SHIKI_VERSION}/dist/`;
const THEME = "github-dark-default";

/**
 * Largest text coloured, in UTF-16 code units; longer text stays plain.
 * Colouring runs on the main thread and takes about 0.4 s at this size.
 */
export const HIGHLIGHT_SIZE_LIMIT = 256 * 1024;

const TEXT_ROW_SELECTOR = "span.smd-text-line";

/** Shiki font style bits (vscode-textmate `FontStyle`). */
const ITALIC = 1;
const BOLD = 2;
const UNDERLINE = 4;
const STRIKETHROUGH = 8;

/** File extensions, and whole names of extensionless files, to Shiki language ids. */
const PATH_LANGUAGES = new Map([
  ...languages("rust", "rs"),
  ...languages("typescript", "ts mts cts"),
  ...languages("tsx", "tsx"),
  ...languages("javascript", "js mjs cjs"),
  ...languages("jsx", "jsx"),
  ...languages("python", "py"),
  ...languages("go", "go"),
  ...languages("nix", "nix"),
  ...languages("shellscript", "sh bash zsh"),
  ...languages("fish", "fish"),
  ...languages("powershell", "ps1"),
  ...languages("css", "css"),
  ...languages("scss", "scss"),
  ...languages("less", "less"),
  ...languages("html", "html htm"),
  ...languages("markdown", "md markdown"),
  ...languages("vue", "vue"),
  ...languages("svelte", "svelte"),
  ...languages("json", "json"),
  ...languages("jsonc", "jsonc"),
  ...languages("jsonl", "jsonl"),
  ...languages("yaml", "yaml yml"),
  ...languages("toml", "toml"),
  ...languages("ini", "ini cfg"),
  ...languages("dotenv", "env"),
  ...languages("xml", "xml"),
  ...languages("diff", "diff patch"),
  ...languages("sql", "sql"),
  ...languages("graphql", "graphql"),
  ...languages("proto", "proto"),
  ...languages("hcl", "hcl"),
  ...languages("terraform", "tf"),
  ...languages("lua", "lua"),
  ...languages("c", "c h"),
  ...languages("cpp", "cc cpp hpp"),
  ...languages("csharp", "cs"),
  ...languages("java", "java"),
  ...languages("kotlin", "kt kts"),
  ...languages("scala", "scala"),
  ...languages("swift", "swift"),
  ...languages("ruby", "rb"),
  ...languages("groovy", "gradle"),
  ...languages("properties", "properties"),
  ...languages("cmake", "cmake"),
  ...languages("make", "mk makefile"),
  ...languages("docker", "dockerfile"),
  ...languages("just", "justfile"),
  ...languages("rst", "rst"),
  ...languages("asciidoc", "adoc"),
  ...languages("latex", "tex"),
  ...languages("org", "org"),
]);

/** Fence aliases that differ from a path extension or language id. */
const FENCE_ALIASES = new Map([
  ...languages("shellscript", "shell shellscript console"),
  ...languages("typescript", "typescript"),
  ...languages("javascript", "javascript"),
  ...languages("python", "python"),
  ...languages("rust", "rust"),
  ...languages("ruby", "ruby"),
  ...languages("kotlin", "kotlin"),
  ...languages("csharp", "csharp c#"),
  ...languages("cpp", "c++"),
  ...languages("make", "make"),
  ...languages("docker", "docker"),
  ...languages("just", "just"),
  ...languages("hcl", "terraform"),
  ...languages("latex", "latex"),
  ...languages("asciidoc", "asciidoc"),
  ...languages("graphql", "gql"),
  ...languages("proto", "protobuf"),
  ...languages("go", "golang"),
]);

let highlighterPromise = null;
const loadedLanguages = new Map();

/**
 * Colours the code inside `element` and resolves to true once it is coloured.
 *
 * `element` is either the reader's text view (a `pre.smd-text` whose rows are
 * `span.smd-text-line`, each ending with a newline) or a Markdown code block
 * (`pre > code`). The text is read back from the element and the same text is
 * written again as spans, so selection and copy give the original text and the
 * CSS line numbers stay. Text above `HIGHLIGHT_SIZE_LIMIT`, an unknown
 * language, a library or grammar that fails to load, or an aborted `signal`
 * leaves the element untouched and resolves to false; it never rejects.
 * Pass the reader's navigation signal so a late result never lands on a
 * document that replaced this one.
 */
export async function highlightElement(element, language, { signal } = {}) {
  if (!language || signal?.aborted) return false;

  const rows = [...element.querySelectorAll(TEXT_ROW_SELECTOR)];
  const lines = rows.length > 0 ? rows.map((row) => row.textContent.replace(/\n$/, "")) : element.textContent.split("\n");
  const text = lines.join("\n");
  if (text.length > HIGHLIGHT_SIZE_LIMIT || text.trim() === "") return false;

  try {
    const highlighter = await loadHighlighter();
    if (!highlighter || signal?.aborted) return false;

    if (!(await loadLanguage(highlighter, language)) || signal?.aborted) return false;

    // Markdown colours its fences only with their grammars loaded, so load them first;
    // a grammar that fails leaves just its own fence plain.
    if (language === "markdown") {
      await Promise.all(fenceLanguages(text).map((fenceLanguage) => loadLanguage(highlighter, fenceLanguage)));
      if (signal?.aborted) return false;
    }

    const { tokens } = highlighter.codeToTokens(text, { lang: language, theme: THEME });
    if (signal?.aborted || !element.isConnected) return false;

    if (rows.length > 0) colourRows(rows, lines, tokens);
    else colourBlock(element, lines, tokens);
    return true;
  } catch {
    return false;
  }
}

/**
 * Shiki language id for a file path, from its extension or, for files like
 * `Dockerfile`, `justfile`, or `Makefile`, its whole name. Returns null when
 * the file has no known language.
 */
export function languageForPath(pathname) {
  const name = pathname.split("/").pop().toLowerCase();
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1) : name;
  return PATH_LANGUAGES.get(extension) ?? null;
}

/**
 * Shiki language id for a Markdown fence language such as `rust`, `ts`, or
 * `sh`, ignoring case. Returns null for an unknown language, which includes
 * `mermaid` since diagrams are rendered rather than coloured.
 */
export function languageForFence(name) {
  const alias = String(name ?? "").trim().toLowerCase();
  if (alias === "") return null;
  return FENCE_ALIASES.get(alias) ?? PATH_LANGUAGES.get(alias) ?? null;
}

/**
 * Shiki language id of a Markdown code element from its `language-<name>`
 * class, the form marked gives fenced blocks. Returns null when no class names
 * a known language.
 */
export function languageForCode(code) {
  for (const name of code.classList) {
    if (!name.startsWith("language-")) continue;
    const language = languageForFence(name.slice("language-".length));
    if (language) return language;
  }
  return null;
}

/**
 * Shiki language ids of the fenced code blocks in Markdown text, without
 * duplicates. Backtick and tilde fences count, extra words after the language
 * are ignored, and unknown languages (and Mermaid) are left out.
 */
export function fenceLanguages(markdown) {
  const found = new Set();

  for (const match of markdown.matchAll(/^ {0,3}(?:`{3,}|~{3,})[ \t]*([^\s`]+)/gm)) {
    const language = languageForFence(match[1]);
    if (language) found.add(language);
  }

  return [...found];
}

/**
 * Segments for every line of a text, pairing `lines` with the per-line tokens
 * Shiki returns. A line whose tokens do not match gets null and stays plain.
 */
export function tokenLines(lines, tokens) {
  return lines.map((line, index) => lineSegments(line, tokens[index] ?? []));
}

/**
 * Coloured segments for one line of text, from the Shiki tokens of that line.
 *
 * Each segment is `{ text, color, fontStyle }`. Tokens must cover the start of
 * the line; any text they leave at the end, such as the `\r` of a CRLF line
 * Shiki drops, becomes a plain segment so the segments always join to `line`.
 * Returns null when the tokens do not match the line, so the caller keeps it
 * plain.
 */
export function lineSegments(line, tokens) {
  const segments = [];
  let position = 0;

  for (const token of tokens) {
    if (token.content === "") continue;
    if (!line.startsWith(token.content, position)) return null;

    segments.push({ text: token.content, color: token.color ?? null, fontStyle: token.fontStyle ?? 0 });
    position += token.content.length;
  }

  if (position < line.length) segments.push({ text: line.slice(position), color: null, fontStyle: 0 });
  return segments;
}

/** Fills each text view row with its line's segments, keeping its newline. */
function colourRows(rows, lines, tokens) {
  tokenLines(lines, tokens).forEach((segments, index) => {
    if (segments) rows[index].replaceChildren(...segments.map(segmentNode), "\n");
  });
}

/**
 * Rewrites a code block as coloured lines joined by newlines. A line whose
 * tokens do not match keeps its plain text, so the block's text never changes.
 */
function colourBlock(element, lines, tokens) {
  const nodes = [];

  tokenLines(lines, tokens).forEach((segments, index) => {
    if (index > 0) nodes.push("\n");
    if (segments) nodes.push(...segments.map(segmentNode));
    else nodes.push(lines[index]);
  });

  element.replaceChildren(...nodes);
}

/**
 * A coloured span set through `textContent` and inline style only, so no
 * generated markup reaches the page. Token backgrounds are ignored, keeping
 * the reader's own background.
 */
function segmentNode(segment) {
  if (!segment.color && !segment.fontStyle) return segment.text;

  const span = document.createElement("span");
  span.textContent = segment.text;
  if (segment.color) span.style.color = segment.color;
  if (segment.fontStyle > 0) {
    if (segment.fontStyle & ITALIC) span.style.fontStyle = "italic";
    if (segment.fontStyle & BOLD) span.style.fontWeight = "bold";

    const decorations = [];
    if (segment.fontStyle & UNDERLINE) decorations.push("underline");
    if (segment.fontStyle & STRIKETHROUGH) decorations.push("line-through");
    if (decorations.length > 0) span.style.textDecoration = decorations.join(" ");
  }
  return span;
}

/** The Shiki highlighter with its theme, created once per document. */
async function loadHighlighter() {
  if (highlighterPromise === null) {
    highlighterPromise = Promise.all([import(CORE_URL), import(ENGINE_URL)])
      .then(([core, engine]) =>
        core.createHighlighterCore({
          themes: [import(`${THEME_URL}${THEME}.mjs`)],
          langs: [],
          // Forgiving: a pattern the JavaScript engine cannot translate fails
          // to match instead of failing the whole grammar.
          engine: engine.createJavaScriptRegexEngine({ forgiving: true }),
        }),
      )
      .catch(() => {
        // The next call retries, so a reconnect does not need a page reload.
        highlighterPromise = null;
        return null;
      });
  }

  return highlighterPromise;
}

/**
 * Loads a language grammar once, resolving to whether it is usable. A failed
 * grammar is retried on the next call, like a failed library load.
 */
function loadLanguage(highlighter, language) {
  let loading = loadedLanguages.get(language);
  if (!loading) {
    loading = highlighter
      .loadLanguage(import(`${LANGUAGE_URL}${language}.mjs`))
      .then(() => true)
      .catch(() => {
        loadedLanguages.delete(language);
        return false;
      });
    loadedLanguages.set(language, loading);
  }

  return loading;
}

function languages(language, list) {
  return list.split(/\s+/).map((name) => [name, language]);
}
