/**
 * Review store: the one module that reads and writes the comment file
 * `<root>/.show-me.local/comments.json`.
 *
 * The server and the `show-me` command both use it, so neither needs the other to be
 * running. Every write re-reads the file, applies one change and replaces the file
 * atomically (temporary file in the same folder, then rename), so a reader never sees
 * a partial file. Writes of one process are serialized; two processes writing at the
 * very same moment can still overwrite each other's change.
 */

import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

import {
  COMMENT_DIRECTORY,
  COMMENT_FILE_NAME,
  COMMENT_FILE_VERSION,
  type CommentEdit,
  type CommentIdentity,
  type CommentFile,
  SOURCE_KINDS,
  TARGET_KINDS,
  type NewReviewComment,
  type ReviewComment,
} from "../shared/comments.ts";

/** Why a store operation failed; the server maps each to an HTTP status. */
export type StoreErrorCode = "not-found" | "invalid" | "unsupported-version" | "corrupt";

/** Longest accepted `body`, `quote`, `prefix` or `suffix`, in characters. */
export const MAX_TEXT_LENGTH = 64 * 1024;

/** Overrides for the clock and the id source, so tests get deterministic records. */
export type StoreOptions = {
  now?: () => Date;
  generateId?: () => string;
};

/** A failed store operation with a message that says what to do next. */
export class StoreError extends Error {
  constructor(
    readonly code: StoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "StoreError";
  }
}

/** Absolute path of the comment file of a review root. */
export function commentFilePath(root: string): string {
  return path.join(root, COMMENT_DIRECTORY, COMMENT_FILE_NAME);
}

/** Read every comment of the root; a missing file is an empty review. */
export async function loadComments(root: string): Promise<ReviewComment[]> {
  return (await readFileOrEmpty(root)).comments;
}

/** Append a new open comment and return the stored record. */
export async function addComment(root: string, input: NewReviewComment, options: StoreOptions = {}): Promise<ReviewComment> {
  const checked = validateNewComment(input);
  return await modify(root, (comments) => {
    const record: ReviewComment = {
      id: uniqueId(comments, options.generateId ?? generateCommentId),
      ...checked,
      createdAt: timestamp(options),
      status: "open",
      resolution: null,
    };
    comments.push(record);
    return record;
  });
}

/** Change the text of a comment and return the updated record. */
export async function editComment(root: string, id: string, edit: CommentEdit): Promise<ReviewComment> {
  if (typeof edit?.body !== "string" || edit.body === "") {
    throw new StoreError("invalid", "A comment needs a non-empty `body`.");
  }
  return await modify(root, (comments) => Object.assign(findComment(comments, id), { body: edit.body }));
}

/** Mark a comment resolved with a note and the current time. */
export async function resolveComment(root: string, id: string, note: string, options: StoreOptions = {}): Promise<ReviewComment> {
  if (typeof note !== "string") throw new StoreError("invalid", "A resolution `note` must be text.");
  return await modify(root, (comments) =>
    Object.assign(findComment(comments, id), {
      status: "resolved" as const,
      resolution: { note, at: timestamp(options) },
    }),
  );
}

/** What a PATCH may change in one write: the text and/or the status, with the note for a resolution. */
export type CommentUpdate = { body?: unknown; status?: unknown; note?: unknown };

/**
 * Apply an edit and a status change together: every field is validated before the file
 * is touched, so a bad value leaves the comment as it was.
 */
export async function updateComment(root: string, id: string, update: CommentUpdate, options: StoreOptions = {}): Promise<ReviewComment> {
  const { body, status, note } = update;
  if (body === undefined && status === undefined) {
    throw new StoreError("invalid", "A PATCH needs `body` or `status` (\"open\" or \"resolved\").");
  }
  if (body !== undefined) checkText("body", body, { required: true });
  if (status !== undefined && status !== "open" && status !== "resolved") {
    throw new StoreError("invalid", "`status` must be \"open\" or \"resolved\".");
  }
  if (status === "resolved") checkText("note", note ?? "", { required: false });

  return await modify(root, (comments) => {
    const record = findComment(comments, id);
    if (body !== undefined) record.body = body as string;
    if (status === "resolved") {
      record.status = "resolved";
      record.resolution = { note: (note ?? "") as string, at: timestamp(options) };
    }
    if (status === "open") {
      record.status = "open";
      record.resolution = null;
    }
    return record;
  });
}

/** Put a resolved comment back to open and drop its resolution. */
export function reopenComment(root: string, id: string): Promise<ReviewComment> {
  return modify(root, (comments) => Object.assign(findComment(comments, id), { status: "open" as const, resolution: null }));
}

/** Remove a comment and return the removed record. */
export function deleteComment(root: string, id: string): Promise<ReviewComment> {
  return modify(root, (comments) => {
    const [removed] = comments.splice(indexOfComment(comments, id), 1);
    return removed;
  });
}

/**
 * Delete only the confirmed comment identities in one write. Already removed or
 * replaced comments are skipped, so a stale confirmation cannot remove new ones.
 */
export function clearComments(root: string, targets: unknown): Promise<number> {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new StoreError("invalid", "Clear needs a non-empty `targets` list.");
  }

  const confirmed = new Map<string, string>();
  for (const target of targets as (Partial<CommentIdentity> | null)[]) {
    if (typeof target?.id !== "string" || !target.id || typeof target.createdAt !== "string" || confirmed.has(target.id)) {
      throw new StoreError("invalid", "Each clear target needs a unique `id` and a text `createdAt`.");
    }
    confirmed.set(target.id, target.createdAt);
  }

  return modify(root, (comments) => {
    let kept = 0;
    for (const comment of comments) {
      if (confirmed.get(comment.id) !== comment.createdAt) comments[kept++] = comment;
    }
    const deleted = comments.length - kept;
    comments.length = kept;
    return deleted;
  });
}

// --- helpers ---

// Tail of the write queue per comment file; keeps read-modify-write cycles of this process apart.
const writeQueues = new Map<string, Promise<unknown>>();

/** Run one change on the freshly read comments, then write them atomically. */
function modify<T>(root: string, change: (comments: ReviewComment[]) => T): Promise<T> {
  const file = commentFilePath(root);
  const run = async () => {
    const current = await readFileOrEmpty(root);
    // Failed lookups throw inside `change`, before anything is written.
    const result = change(current.comments);
    await writeAtomically(file, current);
    return result;
  };

  const previous = writeQueues.get(file) ?? Promise.resolve();
  const next = previous.then(run, run);
  writeQueues.set(
    file,
    next.catch(() => undefined),
  );
  return next;
}

async function readFileOrEmpty(root: string): Promise<CommentFile> {
  let text: string;
  try {
    text = await readFile(commentFilePath(root), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { v: COMMENT_FILE_VERSION, comments: [] };
    throw error;
  }

  const where = `${COMMENT_DIRECTORY}/${COMMENT_FILE_NAME}`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new StoreError("corrupt", `${where} is not valid JSON. Fix or remove the file, then retry.`);
  }

  const file = parsed as Partial<CommentFile> | null;
  if (file?.v !== COMMENT_FILE_VERSION) {
    throw new StoreError(
      "unsupported-version",
      `${where} has version ${JSON.stringify(file?.v)} but this show-me reads version ${COMMENT_FILE_VERSION}. Update show-me, or move the file away to start a new review.`,
    );
  }
  if (!Array.isArray(file.comments)) {
    throw new StoreError("corrupt", `${where} has no \`comments\` list. Fix or remove the file, then retry.`);
  }
  file.comments.forEach((record, index) => validateStoredRecord(record, index));

  // Spreading keeps top-level keys this version does not know, so a write never drops them.
  return { ...(file as CommentFile), v: COMMENT_FILE_VERSION, comments: file.comments };
}

/** Check one record read from disk; the message names the comment index and the field. */
function validateStoredRecord(raw: unknown, index: number): void {
  const where = `${COMMENT_DIRECTORY}/${COMMENT_FILE_NAME}, comment ${index}`;
  const fail = (field: string, expected: string): never => {
    throw new StoreError("corrupt", `${where}: \`${field}\` must be ${expected}. Fix or remove the comment, then retry.`);
  };
  const isText = (value: unknown) => typeof value === "string";

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return fail("(record)", "an object");
  const record = raw as Record<string, unknown>;

  if (!isText(record.id) || record.id === "") fail("id", "a non-empty string");

  const source = record.source as Record<string, unknown> | null | undefined;
  if (source === null || typeof source !== "object") fail("source", "an object");
  if (!SOURCE_KINDS.includes(source!.kind as never)) fail("source.kind", `one of ${SOURCE_KINDS.join(", ")}`);
  if (!isText(source!.path) || source!.path === "") fail("source.path", "a non-empty string");
  if (source!.label !== undefined && !isText(source!.label)) fail("source.label", "a string");

  const target = record.target as Record<string, unknown> | null | undefined;
  if (target === null || typeof target !== "object") fail("target", "an object");
  if (!TARGET_KINDS.includes(target!.kind as never)) fail("target.kind", `one of ${TARGET_KINDS.join(", ")}`);
  if (target!.kind === "section") {
    if (!isText(target!.id) || target!.id === "") fail("target.id", "a non-empty string");
    if (target!.label !== undefined && !isText(target!.label)) fail("target.label", "a string");
  }
  if (target!.kind === "lines") {
    const { start, end } = target as { start: unknown; end: unknown };
    if (!Number.isInteger(start) || (start as number) < 1) fail("target.start", "an integer of at least 1");
    if (!Number.isInteger(end) || (end as number) < (start as number)) fail("target.end", "an integer of at least start");
  }

  for (const key of ["quote", "prefix", "suffix", "body", "createdAt"]) {
    if (!isText(record[key])) fail(key, "a string");
  }

  if (record.status !== "open" && record.status !== "resolved") fail("status", "\"open\" or \"resolved\"");
  if (record.status === "open" && record.resolution !== null) fail("resolution", "null while the comment is open");
  if (record.status === "resolved") {
    const resolution = record.resolution as Record<string, unknown> | null;
    if (resolution === null || typeof resolution !== "object" || !isText(resolution.note) || !isText(resolution.at)) {
      fail("resolution", "an object with a text `note` and `at`");
    }
  }
}

async function writeAtomically(file: string, content: CommentFile): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });

  const temporary = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    const handle = await open(temporary, "w");
    try {
      await handle.writeFile(`${JSON.stringify(content, null, 2)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

function indexOfComment(comments: ReviewComment[], id: string): number {
  const index = comments.findIndex((comment) => comment.id === id);
  if (index < 0) throw new StoreError("not-found", `No comment with id "${id}". List comments to see the current ids.`);
  return index;
}

function findComment(comments: ReviewComment[], id: string): ReviewComment {
  return comments[indexOfComment(comments, id)];
}

/** Check a new comment from an untrusted caller and keep only the known fields. */
function validateNewComment(input: NewReviewComment): NewReviewComment {
  const { source, target } = (input ?? {}) as Partial<NewReviewComment>;
  if (!source || !SOURCE_KINDS.includes(source.kind) || typeof source.path !== "string" || source.path === "") {
    throw new StoreError("invalid", `A comment needs a \`source\` with kind ${SOURCE_KINDS.join(" or ")} and a path.`);
  }
  if (source.path.startsWith("/") || source.path.includes("\\") || source.path.includes("\0") || source.path.split("/").includes("..")) {
    throw new StoreError("invalid", "A `source.path` must be relative to the review root: no leading `/`, no `\\`, no `..` segments.");
  }
  if (source.label !== undefined) checkText("source.label", source.label, { required: false });
  if (!target || !TARGET_KINDS.includes(target.kind)) {
    throw new StoreError("invalid", `A comment needs a \`target\` with kind ${TARGET_KINDS.join(", ")}.`);
  }
  checkText("body", input.body, { required: true });
  for (const key of ["quote", "prefix", "suffix"] as const) {
    if (typeof input[key] !== "string") throw new StoreError("invalid", `A comment needs a text \`${key}\` (empty when unused).`);
    checkText(key, input[key], { required: false });
  }

  return {
    source: { kind: source.kind, path: source.path, ...(source.label ? { label: source.label } : {}) },
    target: validateTarget(target),
    quote: input.quote,
    prefix: input.prefix,
    suffix: input.suffix,
    body: input.body,
  };
}

function validateTarget(target: NewReviewComment["target"]): NewReviewComment["target"] {
  if (target.kind === "file") return { kind: "file" };

  if (target.kind === "lines") {
    const { start, end } = target;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
      throw new StoreError("invalid", "A `lines` target needs integer `start` and `end`, 1-based with end at least start.");
    }
    return { kind: "lines", start, end };
  }

  if (typeof target.id !== "string" || target.id === "") {
    throw new StoreError("invalid", "A `section` target needs an `id`.");
  }
  if (target.label !== undefined) checkText("target.label", target.label, { required: false });
  return { kind: "section", id: target.id, ...(target.label ? { label: target.label } : {}) };
}

/** Require text within `MAX_TEXT_LENGTH`, and non-empty when `required`. */
function checkText(field: string, value: unknown, { required }: { required: boolean }): void {
  if (typeof value !== "string" || (required && value === "")) {
    throw new StoreError("invalid", `\`${field}\` must be ${required ? "non-empty " : ""}text.`);
  }
  if (value.length > MAX_TEXT_LENGTH) {
    throw new StoreError("invalid", `\`${field}\` is ${value.length} characters; the limit is ${MAX_TEXT_LENGTH}.`);
  }
}

function uniqueId(comments: ReviewComment[], generate: () => string): string {
  for (;;) {
    const id = generate();
    if (!comments.some((comment) => comment.id === id)) return id;
  }
}

function generateCommentId(): string {
  return `c_${randomBytes(3).toString("hex")}`;
}

/** UTC time without milliseconds, like `2026-12-02T14:00:00Z`. */
function timestamp(options: StoreOptions): string {
  return (options.now?.() ?? new Date()).toISOString().replace(/\.\d{3}Z$/, "Z");
}
