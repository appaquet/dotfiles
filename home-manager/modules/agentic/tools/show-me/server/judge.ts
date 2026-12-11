/**
 * Outdated judging for the server and the `show-me` command: reads each comment's source
 * file under the review root and decides with the shared rule whether its quote is gone.
 * The verdict is computed on every call and never stored.
 */

import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

import type { JudgedComment, ReviewComment } from "../shared/comments.ts";
import { isOutdated } from "../shared/outdated.ts";

// Largest source file read for outdated detection; bigger files are not judged.
const MAX_SOURCE_BYTES = 4 * 1024 * 1024;

/**
 * Add the `outdated` verdict to each comment: true when its quote is gone from the source,
 * false when found, null when the source cannot be judged. Artifact pages and HTML files
 * (their quotes are rendered text, not markup), binary or oversized files, and paths that
 * are not regular files inside the root cannot be judged. Whole-file comments are never outdated.
 */
export async function judgeComments(root: string, comments: ReviewComment[]): Promise<JudgedComment[]> {
  const texts = new Map<string, string | undefined | null>();
  const judged: JudgedComment[] = [];

  for (const comment of comments) {
    if (comment.target.kind === "file") {
      judged.push({ ...comment, outdated: false });
      continue;
    }
    if (comment.source.kind === "artifact" || /\.html?$/i.test(comment.source.path)) {
      judged.push({ ...comment, outdated: null });
      continue;
    }

    const sourcePath = comment.source.path;
    if (!texts.has(sourcePath)) texts.set(sourcePath, await readSourceText(root, sourcePath));

    const text = texts.get(sourcePath);
    judged.push({ ...comment, outdated: text === null ? null : isOutdated(comment, text) });
  }

  return judged;
}

/** The file's text, undefined when it is missing, null when it cannot be judged. */
async function readSourceText(root: string, sourcePath: string): Promise<string | undefined | null> {
  let absolute: string;
  try {
    absolute = await realpath(path.resolve(root, sourcePath));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? undefined : null;
  }
  if (!absolute.startsWith(root + path.sep)) return null;

  try {
    const info = await stat(absolute);
    if (!info.isFile() || info.size > MAX_SOURCE_BYTES) return null;

    const bytes = await readFile(absolute);
    return bytes.subarray(0, 8000).includes(0) ? null : bytes.toString("utf8");
  } catch {
    return null;
  }
}
