/**
 * Changed-file logic for the docs reader tree.
 *
 * Turns the server's list of changed files into status marks, folder marks and
 * the filtered path list, and remembers the "Changed only" toggle and the
 * selected set of changes per served root in localStorage. Every storage
 * function tolerates missing, blocked, or corrupt storage.
 */
const STORAGE_PREFIX = "show-me:changes:";

export const SCOPES = [
  { id: "unreviewed", label: "Unreviewed" },
  { id: "working", label: "Working copy" },
];

const DEFAULT_PREFS = { changedOnly: false, scope: "unreviewed" };

const STATUS_MARKS = {
  added: { letter: "A", label: "Added" },
  modified: { letter: "M", label: "Modified" },
  removed: { letter: "D", label: "Removed" },
  renamed: { letter: "R", label: "Renamed" },
};

/** Describes a change status as `{ letter, label }`, falling back to modified for unknown ones. */
export function statusMark(status) {
  return STATUS_MARKS[status] ?? STATUS_MARKS.modified;
}

/** Hover and screen reader text of a changed file, naming the previous path of a rename. */
export function changeLabel(change) {
  const { label } = statusMark(change.status);
  return change.from ? `${label} from ${change.from}` : label;
}

/** Indexes changed files by path. */
export function changesByPath(files) {
  return new Map(files.map((file) => [file.path, file]));
}

/** Counts the changed files under each folder, at every depth. */
export function folderChangeCounts(files) {
  const counts = new Map();
  for (const file of files) {
    const parts = file.path.split("/").slice(0, -1);
    for (let depth = 1; depth <= parts.length; depth++) {
      const folder = parts.slice(0, depth).join("/");
      counts.set(folder, (counts.get(folder) ?? 0) + 1);
    }
  }
  return counts;
}

/** Lists the paths the tree shows: all of them, or only the changed ones, removed files included. */
export function visiblePaths(paths, files, changedOnly) {
  if (!changedOnly) return paths;
  return files.map((file) => file.path).sort();
}

/** Reads the remembered toggle and set of one served root, defaults when nothing usable is stored. */
export function loadChangePrefs(rootId, storage = globalThis.localStorage) {
  try {
    const stored = JSON.parse(storage?.getItem?.(STORAGE_PREFIX + rootId) ?? "null");
    if (stored === null || typeof stored !== "object") return { ...DEFAULT_PREFS };
    return {
      changedOnly: stored.changedOnly === true,
      scope: SCOPES.some((scope) => scope.id === stored.scope) ? stored.scope : DEFAULT_PREFS.scope,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** Persists the toggle and set of one served root. Returns success. */
export function saveChangePrefs(rootId, prefs, storage = globalThis.localStorage) {
  if (typeof storage?.setItem !== "function") return false;
  try {
    storage.setItem(
      STORAGE_PREFIX + rootId,
      JSON.stringify({ changedOnly: prefs.changedOnly, scope: prefs.scope }),
    );
    return true;
  } catch {
    return false;
  }
}
