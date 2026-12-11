/**
 * Handback text: the plain-text rendering of review comments that AP pastes to an agent
 * and that the `show-me comments` command prints.
 *
 * Comments are grouped by source, then listed in order with an optional heading naming
 * the target, the exact quote as a quoted block, and the comment text. A whole-file comment is headed `Whole file`.
 */

import type { CommentSource, CommentTarget, ReviewComment } from "./comments.ts";

/** Optional additions to the text, used by the command; the browser copy action leaves them off. */
export type HandbackOptions = {
  /** Add each comment's id to its heading, so the agent can resolve it. */
  showIds?: boolean;
  /** Ids of comments whose quote is gone from their source; they get an `[outdated]` marker. */
  outdatedIds?: ReadonlySet<string>;
};

/** Render comments as plain text grouped by source, in the order given. */
export function formatHandback(comments: ReviewComment[], options: HandbackOptions = {}): string {
  const lines = ["Feedback"];
  for (const group of groupBySource(comments)) {
    lines.push("", `## ${sourceHeading(group.source)}`);
    for (const comment of group.comments) {
      lines.push("");

      const heading = commentHeading(comment, options);
      if (heading) lines.push(`### ${heading}`, "");

      if (comment.quote) lines.push(...comment.quote.split("\n").map((line) => `> ${line}`), "");

      lines.push(comment.body);
      if (comment.status === "resolved" && comment.resolution) {
        lines.push("", `Resolved: ${comment.resolution.note}`);
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Name a line target as `path:start-end`, or `path:line` for a single line. */
export function formatLineRange(path: string, target: Extract<CommentTarget, { kind: "lines" }>): string {
  return target.start === target.end ? `${path}:${target.start}` : `${path}:${target.start}-${target.end}`;
}

type SourceGroup = { source: CommentSource; comments: ReviewComment[] };

function groupBySource(comments: ReviewComment[]): SourceGroup[] {
  const groups: SourceGroup[] = [];
  for (const comment of comments) {
    let group = groups.find((entry) => entry.source.kind === comment.source.kind && entry.source.path === comment.source.path);
    if (!group) {
      group = { source: comment.source, comments: [] };
      groups.push(group);
    }
    group.comments.push(comment);
  }
  return groups;
}

function sourceHeading(source: CommentSource): string {
  return source.label && source.label !== source.path ? `${source.label} (${source.path})` : source.path;
}

function commentHeading(comment: ReviewComment, options: HandbackOptions): string {
  const parts: string[] = [];

  const target = targetHeading(comment);
  if (target) parts.push(target);
  if (options.showIds) parts.push(`[${comment.id}]`);
  if (options.outdatedIds?.has(comment.id)) parts.push("[outdated]");

  return parts.join(" ");
}

function targetHeading(comment: ReviewComment): string {
  const { source, target } = comment;
  if (target.kind === "file") return "Whole file";
  if (target.kind === "lines") return formatLineRange(source.path, target);
  if (target.kind === "section" && target.label && target.label !== (source.label ?? source.path)) return target.label;
  return "";
}
