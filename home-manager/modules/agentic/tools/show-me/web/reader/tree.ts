/**
 * Open-folder memory for the docs reader tree.
 *
 * The reader keeps the set of open tree folders in localStorage, one entry per
 * served root, so the tree keeps its shape across navigation and reloads. Every
 * function tolerates missing, blocked, or corrupt storage.
 */

import type { StorageLike } from "../storage.ts";
import type { ReviewComment } from "../../shared/comments.ts";
import { pagePath } from "../comments/feedback.ts";

/** Reader paths are URL-encoded; artifact identities already use file names. */
export function openCounts(comments: readonly Pick<ReviewComment, "source" | "status">[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { source, status } of comments) {
    if (status !== "open") continue;
    const path = source.kind === "doc" ? pagePath(source.path) : source.path;
    counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return counts;
}

const STORAGE_PREFIX = "show-me:open-folders:";

/** Lists the folders containing a root-relative document path, top-down. */
export function folderAncestors(documentPath: string): string[] {
  const parts = documentPath.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

/** Reads the open folders of one served root, empty when nothing usable is stored. */
export function loadOpenFolders(rootId: string, storage: StorageLike | null | undefined = globalThis.localStorage): Set<string> {
  try {
    const stored = JSON.parse(storage?.getItem?.(STORAGE_PREFIX + rootId) ?? "null");
    if (!Array.isArray(stored)) return new Set();
    return new Set(stored.filter((folder): folder is string => typeof folder === "string"));
  } catch {
    return new Set();
  }
}

/** Persists the open folders of one served root as a sorted list. Returns success. */
export function saveOpenFolders(
  rootId: string,
  folders: Iterable<string>,
  storage: StorageLike | null | undefined = globalThis.localStorage,
): boolean {
  if (typeof storage?.setItem !== "function") return false;
  try {
    storage.setItem(STORAGE_PREFIX + rootId, JSON.stringify([...folders].sort()));
    return true;
  } catch {
    return false;
  }
}
