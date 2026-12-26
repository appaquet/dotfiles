/**
 * Show-me HTTP server: one command that serves a directory as a generated index,
 * raw files, or a reader page that shows any file with a file tree and shared comments.
 *
 * A file URL returns the reader when the browser asks for a page, and the file's
 * bytes for `?raw=1` and every other request (subresources, fetch, command-line clients).
 *
 * Every route resolves the request through one access policy beneath the supplied
 * root, and every source byte is read on the request that asks for it.
 */

import { createHash } from "node:crypto";
import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

import {
  StoreError,
  type StoreErrorCode,
  addComment,
  clearComments,
  deleteComment,
  loadComments,
  updateComment,
} from "./store.ts";
import { judgeComments } from "./judge.ts";
import { reviewEvents } from "./events.ts";
import { COMMENT_DIRECTORY, COMMENT_FILE_NAME, COMMENT_FILE_VERSION, type JudgedComment, type NewReviewComment, type ReviewComment } from "../shared/comments.ts";

const RESERVED_SEGMENT = "_show-me";
const RESERVED_PREFIX = `/${RESERVED_SEGMENT}/`;
const READER_ASSET = "docs.html";
const TREE_ASSET = "tree";
const CHANGES_ROUTE = "changes";
const API_PREFIX = "api/";
const CHANGE_SCOPES = ["unreviewed", "working"] as const;
const JJ_TIMEOUT_MS = 10_000;
const MARKDOWN_EXTENSIONS = [".md", ".markdown"];
// Bundle chunks are named after their content hash, so a cached copy never goes stale.
const CHUNK_NAME = /^chunk-[A-Za-z0-9]+\.js$/;
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const BASE_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** Non-hidden directory names that never appear in the index or the file tree. */
const DENIED_SEGMENTS = new Set(["node_modules", "secrets", "secret", "credentials", "keys"]);

export type HandlerOptions = {
  /** Canonical absolute serving root; every route is confined beneath it. */
  root: string;
  /** Directory whose files are served under the reserved namespace, looked up on each request. */
  assetsDirectory: string | null;
  /** Opaque, stable identity for this root, used to scope shared feedback drafts. */
  rootId: string;
  /** Display label for the file tree root. */
  rootLabel: string;
  /** Serve every asset uncacheable, for a bundle that is rewritten while being served. */
  devAssets?: boolean;
};

export type ServerOptions = {
  root: string;
  assetsDirectory?: string | null;
  rootLabel?: string;
  devAssets?: boolean;
  port?: number;
  hostname?: string;
};

export type ShowMeServer = {
  server: ReturnType<typeof Bun.serve>;
  port: number;
  stop: () => void;
};

/** Create the request handler without starting a listener, for tests and embedding. */
export function createRequestHandler(options: HandlerOptions) {
  const { root, assetsDirectory, rootId, rootLabel, devAssets = false } = options;

  return async function handleRequest(request: Request): Promise<Response> {
    const isHead = request.method === "HEAD";
    const url = new URL(request.url);
    const decoded = decodePathname(url.pathname);
    if (decoded === null) return answer(isHead, textResponse("Bad request\n", 400));

    // Only the API namespace accepts writes; it checks its own methods.
    const isApi = decoded.startsWith(RESERVED_PREFIX + API_PREFIX);
    if (!isHead && request.method !== "GET" && !isApi) {
      return answer(
        isHead,
        textResponse("Method not allowed\n", 405, { Allow: "GET, HEAD" }),
      );
    }

    if (decoded === `/${RESERVED_SEGMENT}` || decoded.startsWith(RESERVED_PREFIX)) {
      return answer(isHead, await handleReserved(request, decoded, url, assetsDirectory, root, rootId, rootLabel, devAssets));
    }

    return answer(isHead, await handleSource(decoded, url, request.headers, root, assetsDirectory));
  };
}

/** Start a listener on the given port (0 picks a free one). */
export async function createShowMeServer(options: ServerOptions): Promise<ShowMeServer> {
  const root = await realpath(options.root);
  await assertReservedNamespaceFree(root);

  const handleRequest = createRequestHandler({
    root,
    assetsDirectory: options.assetsDirectory ?? null,
    rootId: createRootId(root),
    rootLabel: options.rootLabel ?? path.basename(root),
    devAssets: options.devAssets ?? false,
  });

  const events = reviewEvents(root, isDeniedSegment);
  const server = Bun.serve({
    hostname: options.hostname ?? "0.0.0.0",
    port: options.port ?? 0,
    fetch(request, server) {
      if (request.method === "GET" && new URL(request.url).pathname === "/_show-me/events") {
        server.timeout(request, 0);
        return events.connect();
      }
      return handleRequest(request);
    },
  });

  return {
    server,
    port: server.port ?? 0,
    stop() {
      events.stop();
      return server.stop(true);
    },
  };
}

// --- routes ---

async function handleReserved(
  request: Request,
  decoded: string,
  url: URL,
  assetsDirectory: string | null,
  root: string,
  rootId: string,
  rootLabel: string,
  devAssets: boolean,
): Promise<Response> {
  const name = decoded.slice(RESERVED_PREFIX.length);
  if (name === TREE_ASSET) {
    const body: TreeBody = { root: { id: rootId, label: rootLabel }, paths: await discoverFiles(root) };
    return jsonResponse(body);
  }
  if (name === CHANGES_ROUTE) return handleChanges(url.searchParams.get("scope"), root);
  if (name.startsWith(API_PREFIX)) return handleApi(request, name, root);
  if (name === "" || name.includes("/")) return textResponse("Not found\n", 404);

  const assetPath = await findAsset(assetsDirectory, name);
  if (!assetPath) return textResponse("Not found\n", 404);
  const response = fileResponse(assetPath);
  if (!devAssets && CHUNK_NAME.test(name)) response.headers.set("Cache-Control", IMMUTABLE_CACHE_CONTROL);
  return response;
}

/**
 * Comment API under `/_show-me/api/comments`: GET lists, POST creates, PATCH `/<id>` edits,
 * DELETE `/<id>` removes one, and POST `/clear` removes a confirmed list. Comment records
 * come back with their per-request `outdated` verdict. Writes need a same-origin
 * `Origin` header; writes with bodies also need a JSON content type.
 */
async function handleApi(request: Request, name: string, root: string): Promise<Response> {
  const match = /^api\/comments(?:\/([^/]+))?$/.exec(name);
  if (!match) return textResponse("Not found\n", 404);

  const id = match[1];
  const method = request.method;
  const clear = id === "clear";
  const allowed = clear ? ["POST"] : id ? ["PATCH", "DELETE"] : ["GET", "HEAD", "POST"];
  if (!allowed.includes(method)) {
    return textResponse("Method not allowed\n", 405, { Allow: allowed.join(", ") });
  }
  if (method !== "GET" && method !== "HEAD") {
    const refusal = checkWriteRequest(request, method !== "DELETE");
    if (refusal) return refusal;
  }

  try {
    if (!id && method !== "POST") return jsonResponse({ v: COMMENT_FILE_VERSION, comments: await judgeComments(root, await loadComments(root)) });

    if (method === "DELETE") return jsonResponse(await deleteComment(root, id));

    const body = await readJsonObject(request);
    if (body === null) return textResponse("Bad request: expected a JSON object\n", 400);
    if (clear) return jsonResponse({ deleted: await clearComments(root, body.targets) });
    if (!id) return jsonResponse(await judgeOne(root, await addComment(root, body as NewReviewComment)), 201);
    return jsonResponse(await judgeOne(root, await updateComment(root, id, body)));
  } catch (error) {
    if (error instanceof StoreError) return textResponse(`${error.message}\n`, STORE_STATUS[error.code]);

    const reason = error instanceof Error ? error.message : String(error);
    return textResponse(`Could not use ${COMMENT_DIRECTORY}/${COMMENT_FILE_NAME}: ${reason}\n`, 500);
  }
}

async function judgeOne(root: string, comment: ReviewComment): Promise<JudgedComment> {
  return (await judgeComments(root, [comment]))[0];
}

/** Refuse a write that does not come from a page of this server, or that is not JSON. */
function checkWriteRequest(request: Request, needsJson: boolean): Response | null {
  const origin = request.headers.get("Origin");
  // Compare hosts only: behind a tunnel the browser sees https while the server sees http.
  if (!origin || originHost(origin) !== new URL(request.url).host) {
    return textResponse("Forbidden: writes need a same-origin Origin header\n", 403);
  }
  if (needsJson && !(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) {
    return textResponse("Forbidden: writes need the application/json content type\n", 403);
  }
  return null;
}

function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await request.json();
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const STORE_STATUS: Record<StoreErrorCode, number> = {
  invalid: 400,
  "not-found": 404,
  "unsupported-version": 409,
  corrupt: 500,
};

async function handleSource(
  decoded: string,
  url: URL,
  headers: Headers,
  root: string,
  assetsDirectory: string | null,
): Promise<Response> {
  const resolved = await resolveSource(root, decoded);
  if (resolved.kind === "error") return textResponse(`${resolved.message}\n`, resolved.status);

  if (resolved.isDirectory) {
    if (!decoded.endsWith("/")) {
      const location = `/${encodePathSegments(resolved.relative)}/${url.search}`;
      return new Response(null, { status: 301, headers: { Location: location, ...BASE_HEADERS } });
    }
    try {
      const entries = await readEntries(root, resolved.absolute, resolved.relative);
      return indexResponse(resolved.relative, entries);
    } catch {
      return textResponse("This directory could not be read\n", 500);
    }
  }

  if (url.searchParams.get("raw") !== "1" && acceptsPage(headers.get("accept"))) {
    const shell = await findAsset(assetsDirectory, READER_ASSET);
    if (!shell) return textResponse("The reader is not configured\n", 500);
    return fileResponse(shell, "text/html; charset=utf-8");
  }

  // Markdown is served as plain text so a raw view shows the source instead of a download.
  const response = fileResponse(resolved.absolute, isMarkdown(resolved.absolute) ? "text/plain; charset=utf-8" : undefined);
  response.headers.set("X-Show-Me-Version", resolved.version);
  return response;
}

/**
 * True when an Accept header asks for an HTML page, as browsers do for tab and
 * frame navigations. Subresources, fetch() and command-line clients never list
 * text/html, so they keep receiving the file itself.
 */
function acceptsPage(accept: string | null): boolean {
  if (!accept) return false;
  return accept.split(",").some((range) => {
    const [mediaType, ...parameters] = range.split(";").map((part) => part.trim().toLowerCase());
    if (mediaType !== "text/html") return false;
    const quality = parameters.find((parameter) => parameter.startsWith("q="));
    return quality === undefined || Number(quality.slice(2)) > 0;
  });
}

/**
 * Absolute path of a flat asset name in the assets directory, or null. Looked up
 * on every request, so a rebuilt bundle with new chunk names is served without
 * a restart. Symlinks to files are followed (the dev recipe links static files
 * into its assets directory); directories, hidden names and names containing
 * `/` are never served.
 */
async function findAsset(assetsDirectory: string | null, name: string): Promise<string | null> {
  if (!assetsDirectory || name.startsWith(".") || name.includes("/")) return null;

  const absolute = path.join(assetsDirectory, name);
  try {
    return (await stat(absolute)).isFile() ? absolute : null;
  } catch {
    return null;
  }
}

// --- access policy ---

type Resolution =
  | { kind: "ok"; absolute: string; relative: string; isDirectory: boolean; version: string }
  | { kind: "error"; status: number; message: string };

/**
 * Confine one decoded request path beneath the root.
 *
 * Hidden and protected segments, escapes, and symlinks whose real target leaves
 * the root are refused before anything is read.
 */
async function resolveSource(root: string, decoded: string): Promise<Resolution> {
  const relative = decoded.replace(/^\/+/, "").replace(/\/+$/, "");
  const segments = relative === "" ? [] : relative.split("/");
  if (segments.includes("..")) return { kind: "error", status: 400, message: "Bad request" };
  if (segments.some(isDeniedSegment)) return { kind: "error", status: 404, message: "Not found" };

  const normalized = path.posix.normalize(relative === "" ? "." : relative);
  if (normalized === ".." || normalized.startsWith("../") || path.isAbsolute(normalized)) {
    return { kind: "error", status: 400, message: "Bad request" };
  }

  const candidate = normalized === "." ? root : path.join(root, normalized);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    return { kind: "error", status: 400, message: "Bad request" };
  }

  let stats;
  try {
    stats = await stat(candidate);
  } catch {
    return { kind: "error", status: 404, message: "Not found" };
  }

  let resolvedPath: string;
  try {
    resolvedPath = await realpath(candidate);
  } catch {
    return { kind: "error", status: 404, message: "Not found" };
  }
  if (!isInsideRoot(root, resolvedPath) || isDeniedRealPath(root, resolvedPath)) {
    return { kind: "error", status: 404, message: "Not found" };
  }

  return {
    kind: "ok",
    absolute: candidate,
    relative: normalized === "." ? "" : normalized,
    isDirectory: stats.isDirectory(),
    version: `${stats.mtimeMs}-${stats.ctimeMs}-${stats.size}`,
  };
}

/** True when a directory entry cannot be addressed by a URL at all. */
function isUnaddressableName(name: string): boolean {
  return name.includes("\\") || /[\u0000-\u001f\u007f]/.test(name);
}

function isDeniedSegment(segment: string): boolean {
  const lower = segment.toLowerCase();
  return lower.startsWith(".") || DENIED_SEGMENTS.has(lower);
}

/** True when a real path beneath the root lands in a hidden or protected tree. */
function isDeniedRealPath(root: string, resolvedPath: string): boolean {
  const relative = path.relative(root, resolvedPath);
  if (relative === "") return false;
  return relative.split(path.sep).some(isDeniedSegment);
}

function isInsideRoot(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + path.sep);
}

function decodePathname(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  // Control characters never name a served path, and the URL parser already treats
  // a backslash as a path separator, so a name containing one is not addressable.
  if (/[\u0000-\u001f\u007f]/.test(decoded) || decoded.includes("\\")) return null;
  return decoded;
}

function isMarkdown(name: string): boolean {
  const extension = path.extname(name).toLowerCase();
  return MARKDOWN_EXTENSIONS.includes(extension);
}

async function assertReservedNamespaceFree(root: string): Promise<void> {
  try {
    await stat(path.join(root, RESERVED_SEGMENT));
  } catch {
    return;
  }
  throw new Error(
    `Cannot serve '${root}': it already contains a '${RESERVED_SEGMENT}' entry, which this server reserves for its own assets and docs tree`,
  );
}

function createRootId(root: string): string {
  return createHash("sha256").update(root).digest("hex").slice(0, 16);
}

// --- directory index ---

type Entry = { name: string; relative: string; isDirectory: boolean };

async function readEntries(root: string, directory: string, relative: string): Promise<Entry[]> {
  const dirents = await readdir(directory, { withFileTypes: true });

  const entries: Entry[] = [];
  for (const dirent of dirents) {
    if (isDeniedSegment(dirent.name) || isUnaddressableName(dirent.name)) continue;
    const childRelative = relative === "" ? dirent.name : `${relative}/${dirent.name}`;
    const isDirectory = await classifyEntry(root, path.join(directory, dirent.name), dirent);
    if (isDirectory === null) continue;
    entries.push({ name: dirent.name, relative: childRelative, isDirectory });
  }

  return entries.sort((left, right) => {
    if (left.isDirectory !== right.isDirectory) return left.isDirectory ? -1 : 1;
    return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
  });
}

async function classifyEntry(
  root: string,
  absolute: string,
  dirent: { isDirectory: () => boolean; isFile: () => boolean; isSymbolicLink: () => boolean },
): Promise<boolean | null> {
  if (dirent.isDirectory()) return true;
  if (dirent.isFile()) return false;
  if (!dirent.isSymbolicLink()) return null;

  // A symlink is listed only when its real target stays inside the root.
  try {
    const target = await realpath(absolute);
    if (!isInsideRoot(root, target) || isDeniedRealPath(root, target)) return null;
    return (await stat(target)).isDirectory();
  } catch {
    return null;
  }
}

function indexResponse(relative: string, entries: Entry[]): Response {
  const location = relative === "" ? "/" : `/${relative}/`;
  const items = entries.map((entry) => {
    const href = `/${encodePathSegments(entry.relative)}${entry.isDirectory ? "/" : ""}`;
    const label = entry.isDirectory ? `${entry.name}/` : entry.name;
    return `<li><a href="${escapeHtml(href)}">${escapeHtml(label)}</a></li>`;
  });

  if (relative !== "") {
    const parent = relative.split("/").slice(0, -1).join("/");
    items.unshift(`<li><a href="/${encodePathSegments(parent)}${parent === "" ? "" : "/"}">../</a></li>`);
  }

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Index of ${escapeHtml(location)}</title>
    <link rel="icon" href="data:," />
    <style>
      :root { color-scheme: light dark; }
      body { margin: 0; padding: 2rem 1.25rem; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; line-height: 1.6; }
      main { width: min(100%, 52rem); margin-inline: auto; }
      h1 { margin: 0 0 1rem; font-size: 1.1rem; font-family: ui-monospace, "SFMono-Regular", Menlo, monospace; font-weight: 600; }
      ul { margin: 0; padding: 0; list-style: none; }
      li { border-bottom: 1px solid color-mix(in srgb, currentColor 12%, transparent); }
      a { display: block; padding: 0.4rem 0.2rem; color: inherit; text-decoration: none; font-family: ui-monospace, "SFMono-Regular", Menlo, monospace; font-size: 0.9rem; }
      a:hover { text-decoration: underline; }
      :focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(location)}</h1>
      <ul>
        ${items.join("\n        ")}
      </ul>
    </main>
  </body>
</html>
`;

  return new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", ...BASE_HEADERS },
  });
}

// --- file tree ---

/** Lists every addressable file beneath the root, root-relative and sorted. */
async function discoverFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  await walk(root, "");
  return found.sort();

  async function walk(directory: string, relative: string): Promise<void> {
    let dirents;
    try {
      dirents = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const dirent of dirents) {
      if (isDeniedSegment(dirent.name) || isUnaddressableName(dirent.name)) continue;
      const absolute = path.join(directory, dirent.name);
      const childRelative = relative === "" ? dirent.name : `${relative}/${dirent.name}`;

      if (dirent.isDirectory()) {
        await walk(absolute, childRelative);
        continue;
      }
      if (dirent.isSymbolicLink()) {
        // A linked file is listed; a linked directory is never walked.
        try {
          const target = await realpath(absolute);
          if (!isInsideRoot(root, target) || isDeniedRealPath(root, target)) continue;
          if (!(await stat(target)).isFile()) continue;
        } catch {
          continue;
        }
        found.push(childRelative);
        continue;
      }
      if (dirent.isFile()) found.push(childRelative);
    }
  }
}

// --- changes ---

type ChangeScope = (typeof CHANGE_SCOPES)[number];
type ChangeStatus = "added" | "modified" | "removed" | "renamed";
type Change = { path: string; status: ChangeStatus; from?: string };

/** Body of `/_show-me/tree`: the root's identity and every file path the access policy allows. */
export type TreeBody = { root: { id: string; label: string }; paths: string[] };

/** Body of `/_show-me/changes` for a root inside a jj repository. */
export type ChangesBody = { available: true; scope: ChangeScope; base: string | null; files: Change[] };

/**
 * Template printing one `status<TAB>source<TAB>target` line per changed file, paths relative
 * to the working directory and JSON-escaped so a name can never hold a raw tab or newline.
 */
const DIFF_TEMPLATE =
  'self.status() ++ "\t" ++ self.source().path().display().escape_json() ++ "\t" ++ self.target().path().display().escape_json() ++ "\n"';

/**
 * Answers with the files changed in the jj repository holding the root, limited to
 * the root and to paths the access policy allows. Reads with `--ignore-working-copy`
 * so serving never creates repository operations.
 */
async function handleChanges(scope: string | null, root: string): Promise<Response> {
  if (!isChangeScope(scope)) {
    return textResponse(`Unknown scope '${scope ?? ""}'; expected one of ${CHANGE_SCOPES.join(", ")}\n`, 400);
  }

  try {
    const repository = await runJj(root, ["--ignore-working-copy", "workspace", "root"]);
    if (repository.code !== 0) {
      if (repository.stderr.includes("There is no jj repo")) return jsonResponse({ available: false });
      throw new Error(repository.stderr.trim());
    }

    let base: string | null = null;
    let diffArguments = ["-r", "@"];
    if (scope === "unreviewed") {
      const found = await runCommand("jj-unreviewed-base", [], root);
      if (found.code !== 0) throw new Error(`jj-unreviewed-base failed: ${found.stderr.trim()}`);
      base = found.stdout.trim() || null;
      if (base === null) return jsonResponse({ available: true, scope, base, files: [] } satisfies ChangesBody);
      diffArguments = ["--from", base, "--to", "@"];
    }

    const diff = await runJj(root, ["--ignore-working-copy", "diff", ...diffArguments, "-T", DIFF_TEMPLATE, "."]);
    if (diff.code !== 0) throw new Error(diff.stderr.trim());

    return jsonResponse({ available: true, scope, base, files: parseChanges(diff.stdout) } satisfies ChangesBody);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return textResponse(`Could not read the ${scope} changes: ${reason}\n`, 500);
  }
}

function isChangeScope(scope: string | null): scope is ChangeScope {
  return CHANGE_SCOPES.some((known) => known === scope);
}

/** Turns the diff template output into changes the access policy allows, sorted by path. */
function parseChanges(output: string): Change[] {
  const changes: Change[] = [];

  for (const line of output.split("\n")) {
    const fields = line.split("\t");
    if (fields.length !== 3) continue;

    const status = fields[0];
    let source: string;
    let target: string;
    try {
      source = JSON.parse(fields[1]);
      target = JSON.parse(fields[2]);
    } catch {
      continue;
    }

    // A removed file has no target; a copy is a new file as far as the reader is concerned.
    const file = status === "removed" ? source : target;
    if (status === "renamed" && !isAllowedChangePath(target)) {
      // Moved into a denied tree: from the reader's side the source is gone.
      if (isAllowedChangePath(source)) changes.push({ path: source, status: "removed" });
      continue;
    }
    if (!isAllowedChangePath(file)) continue;

    if (status === "renamed") {
      // A source outside the folder or in a denied tree is never named.
      if (isAllowedChangePath(source)) changes.push({ path: target, status: "renamed", from: source });
      else changes.push({ path: target, status: "added" });
    } else if (status === "added" || status === "copied") {
      changes.push({ path: target, status: "added" });
    } else if (status === "modified" || status === "removed") {
      changes.push({ path: file, status });
    }
  }

  return changes.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

/** True for a path relative to the root whose every segment passes the access policy. */
function isAllowedChangePath(relative: string): boolean {
  if (relative === "" || path.isAbsolute(relative)) return false;
  const segments = relative.split("/");
  return !segments.some((segment) => segment === ".." || isDeniedSegment(segment) || isUnaddressableName(segment));
}

type CommandResult = { code: number; stdout: string; stderr: string };

function runJj(cwd: string, args: string[]): Promise<CommandResult> {
  return runCommand("jj", ["--color=never", ...args], cwd);
}

/**
 * Runs a command without a shell, with an argument list and no input. It runs in its own
 * process group so a timeout kills grandchildren too, and it rejects at the timeout even if
 * a stray descendant still holds an output pipe open.
 */
export async function runCommand(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number = JJ_TIMEOUT_MS,
): Promise<CommandResult> {
  const child = Bun.spawn([command, ...args], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      reject(new Error(`${command} timed out after ${timeoutMs / 1000}s`));
    }, timeoutMs);
  });

  try {
    const finished = Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]).then(([stdout, stderr, code]) => ({ code, stdout, stderr }));
    return await Promise.race([finished, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// --- responses ---

function answer(isHead: boolean, response: Response): Response {
  if (!isHead) return response;
  return new Response(null, { status: response.status, headers: response.headers });
}

function textResponse(body: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", ...BASE_HEADERS, ...headers },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...BASE_HEADERS },
  });
}

function fileResponse(absolute: string, contentType?: string): Response {
  const file = Bun.file(absolute);
  const headers: Record<string, string> = { ...BASE_HEADERS, "Content-Length": String(file.size) };
  if (contentType) headers["Content-Type"] = contentType;
  else if (file.type) headers["Content-Type"] = file.type;
  return new Response(file, { headers });
}

function encodePathSegments(relative: string): string {
  return relative.split("/").map(encodeURIComponent).join("/");
}

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character,
  );
}

// --- process entrypoint ---

type CliOptions = {
  root: string;
  port: number;
  assetsDirectory: string | null;
  label: string | null;
  devAssets: boolean;
};

const USAGE =
  "Usage: show-me-serve --root <dir> --port <port> [--assets <dir>] [--label <text>] [--dev]\n" +
  "  --dev  serve every asset with Cache-Control: no-store, for a bundle rebuilt while served";

function parseArguments(argv: string[]): CliOptions {
  const values = new Map<string, string>();
  let devAssets = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--dev") {
      devAssets = true;
      continue;
    }
    const value = argv[index + 1];
    if (!flag?.startsWith("--") || value === undefined) throw new Error(`Unexpected arguments. ${USAGE}`);
    values.set(flag.slice(2), value);
    index += 1;
  }

  const root = values.get("root");
  const port = values.get("port");
  if (!root || !port) throw new Error(USAGE);
  if (!/^\d+$/.test(port)) throw new Error(`Port must be a number, got '${port}'`);

  return {
    root,
    port: Number(port),
    assetsDirectory: values.get("assets") ?? null,
    label: values.get("label") ?? null,
    devAssets,
  };
}

/** Fails at startup when the assets path is not a directory, since lookups happen per request. */
async function assertAssetsDirectory(assetsDirectory: string | null): Promise<void> {
  if (assetsDirectory === null) return;
  let isDirectory = false;
  try {
    isDirectory = (await stat(assetsDirectory)).isDirectory();
  } catch {
    // Reported below with the same message as a non-directory.
  }
  if (!isDirectory) throw new Error(`Assets path '${assetsDirectory}' is not an existing directory`);
}

if (import.meta.main) {
  try {
    const options = parseArguments(Bun.argv.slice(2));
    await assertAssetsDirectory(options.assetsDirectory);
    const started = await createShowMeServer({
      root: options.root,
      assetsDirectory: options.assetsDirectory,
      rootLabel: options.label ?? undefined,
      devAssets: options.devAssets,
      port: options.port,
    });
    console.log(`show-me server ready on port ${started.port}`);
  } catch (error) {
    console.error(`show-me server failed to start: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
