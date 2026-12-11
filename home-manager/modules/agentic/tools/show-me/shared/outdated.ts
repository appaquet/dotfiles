/**
 * Outdated detection: decides whether a comment's quote can still be found in the text
 * of its source file. Used by the server (for the API and the `show-me` command); the browser
 * applies the same rule to rendered text it alone can see, such as artifact pages.
 */

import type { ReviewComment } from "./comments.ts";

/**
 * Whether the comment's quote is gone from the source text.
 *
 * Whole-file comments and comments without a quote are never outdated. A missing source
 * (`text` undefined) leaves nothing to find, so its quoted comments are outdated.
 * Whitespace differences are ignored. A quote selected in rendered Markdown may lack
 * the syntax around it, so Markdown sources are also searched with their syntax removed.
 */
export function isOutdated(comment: Pick<ReviewComment, "source" | "target" | "quote">, text: string | undefined): boolean {
  if (comment.target.kind === "file" || comment.quote.trim() === "") return false;
  if (text === undefined) return true;

  if (collapseWhitespace(text).includes(collapseWhitespace(comment.quote))) return false;
  if (!isMarkdownPath(comment.source.path)) return true;

  return !collapseWhitespace(stripMarkdown(text)).includes(collapseWhitespace(stripMarkdown(comment.quote)));
}

function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path);
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Drop link targets, list markers and inline syntax characters, leaving the readable text. */
function stripMarkdown(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[ \t]*(?:[-+*]|\d+\.)[ \t]+/gm, "")
    .replace(/[*_`~#>|\\]/g, "");
}
