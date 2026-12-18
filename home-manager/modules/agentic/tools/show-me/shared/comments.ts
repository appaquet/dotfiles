/**
 * Record types of the review comment file, shared by the browser, the server and the
 * `show-me` command so they agree on one format.
 *
 * The file is `<root>/.show-me.local/comments.json`, a `CommentFile` holding every
 * comment of one review root.
 */

/** Version written to and required from the comment file. */
export const COMMENT_FILE_VERSION = 2;

/** Folder under the review root holding the comment file; the access policy never serves it. */
export const COMMENT_DIRECTORY = ".show-me.local";

/** File name of the comment file inside `COMMENT_DIRECTORY`. */
export const COMMENT_FILE_NAME = "comments.json";

/** The whole comment file. */
export type CommentFile = {
  v: typeof COMMENT_FILE_VERSION;
  comments: ReviewComment[];
};

/** One comment with its anchor, text and review state. */
export type ReviewComment = {
  /** Stable identifier such as `c_1a2b3c`, assigned by the store. */
  id: string;
  source: CommentSource;
  target: CommentTarget;
  /** Exact text the comment is about; empty for whole-file comments. Anchors the comment and detects outdated ones. */
  quote: string;
  /** Text just before the quote, to tell identical quotes apart. */
  prefix: string;
  /** Text just after the quote. */
  suffix: string;
  /** The comment text AP wrote. */
  body: string;
  /** UTC time of creation, `2026-12-02T14:00:00Z`. */
  createdAt: string;
  status: CommentStatus;
  /** Set once the comment is resolved, null while open. */
  resolution: CommentResolution | null;
};

/**
 * A comment as the API and the `show-me` command return it: the stored record plus the
 * verdict computed when asked. `outdated` is true when the quote is gone from the source,
 * false when found, null when the source cannot be judged (artifact pages, HTML, binary).
 */
export type JudgedComment = ReviewComment & { outdated: boolean | null };

/** The comment identity captured before a bulk clear is confirmed. */
export type CommentIdentity = Pick<ReviewComment, "id" | "createdAt">;

/** What a new comment carries; the store adds id, time, status and resolution. */
export type NewReviewComment = Pick<ReviewComment, "source" | "target" | "quote" | "prefix" | "suffix" | "body">;

/** The fields of a comment that may be edited after creation. */
export type CommentEdit = { body: string };

/** Whether a comment still needs attention. */
export type CommentStatus = "open" | "resolved";

/** Why and when a comment was resolved. */
export type CommentResolution = { note: string; at: string };

/** The file a comment belongs to. */
export type CommentSource = {
  /** `doc` is any file opened in the reader whatever its type; `artifact` is an HTML page using the feedback include. */
  kind: "doc" | "artifact";
  /** Path of the file relative to the review root, with `/` separators. */
  path: string;
  /** Display name when it differs from the path, such as a document title. */
  label?: string;
};

/** The part of the source a comment points at. */
export type CommentTarget =
  /** A heading or element id of a rendered Markdown document. */
  | { kind: "section"; id: string; label?: string }
  /** 1-based, inclusive line range of a code or text file or of a Source view. */
  | { kind: "lines"; start: number; end: number }
  /** The whole file, with no quote. */
  | { kind: "file" };

/** The source kinds this version of the format accepts. */
export const SOURCE_KINDS: readonly CommentSource["kind"][] = ["doc", "artifact"];

/** The target kinds this version of the format accepts. */
export const TARGET_KINDS: readonly CommentTarget["kind"][] = ["section", "lines", "file"];
