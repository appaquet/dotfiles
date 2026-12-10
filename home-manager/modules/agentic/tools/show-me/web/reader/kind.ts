/**
 * File kinds for the show-me reader.
 *
 * The reader picks a viewer from a file's kind: Markdown is rendered, HTML and
 * PDF open in a frame, images show inline, text shows with line numbers, and
 * anything else gets a file information panel. Kinds come from the extension;
 * files without a known extension are probed for text content.
 */

/**
 * Kind of a file, which picks its viewer. `unknown` means the extension says
 * nothing and the content decides.
 */
export type FileKind = "markdown" | "html" | "image" | "pdf" | "text" | "binary" | "unknown";

/** Largest file the text viewer loads; bigger files get the information panel. */
export const TEXT_SIZE_LIMIT = 2 * 1024 * 1024;

/** Bytes inspected when deciding whether a file of unknown kind holds text. */
const TEXT_PROBE_BYTES = 8000;

const EXTENSION_KINDS = new Map<string, FileKind>([
  ...extensions("markdown", "md markdown"),
  ...extensions("html", "html htm"),
  ...extensions("image", "png jpg jpeg gif webp avif svg ico bmp"),
  ...extensions("pdf", "pdf"),
  ...extensions(
    "text",
    "txt log csv tsv json jsonc jsonl yaml yml toml ini cfg conf env xml diff patch " +
      "nix sh bash zsh fish ps1 js mjs cjs jsx ts mts cts tsx css scss less vue svelte " +
      "py rb go rs java kt kts scala swift c h cc cpp hpp cs lua sql graphql proto tf hcl " +
      "lock gitignore dockerfile justfile makefile mk cmake gradle properties rst adoc tex org",
  ),
  ...extensions(
    "binary",
    "zip gz tgz tar xz zst bz2 7z rar jar war exe dll so dylib o a bin dat wasm class pyc " +
      "woff woff2 ttf otf eot mp3 mp4 m4a mov webm mkv avi wav ogg flac sqlite db",
  ),
]);

const KIND_MARKERS: Partial<Record<FileKind, string>> = { markdown: "md", html: "htm", image: "img", pdf: "pdf", text: "txt" };

/**
 * Kind of a file from its path: `markdown`, `html`, `image`, `pdf`, `text`,
 * `binary`, or `unknown` when the extension says nothing and content decides.
 */
export function fileKind(pathname: string): FileKind {
  const name = (pathname.split("/").pop() ?? "").toLowerCase();
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1) : name;
  return EXTENSION_KINDS.get(extension) ?? "unknown";
}

/** Short marker shown beside a file in the tree, empty for kinds without one. */
export function kindMarker(kind: FileKind): string {
  return KIND_MARKERS[kind] ?? "";
}

/** True when the first bytes of a file contain no NUL byte, the usual sign of binary content. */
export function looksLikeText(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, TEXT_PROBE_BYTES);
  for (let index = 0; index < end; index += 1) {
    if (bytes[index] === 0) return false;
  }
  return true;
}

function extensions(kind: FileKind, list: string): [string, FileKind][] {
  return list.split(/\s+/).map((extension) => [extension, kind]);
}
