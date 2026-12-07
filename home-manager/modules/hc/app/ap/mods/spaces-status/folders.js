// Folder grouping for the spaces sidebar. Spaces sharing a hyphen-separated name prefix cluster
// under one folder header, e.g. `velix-code` and `velix-docs` under `velix`, shown as `code` and
// `docs`. One level only — a space whose name is not a prefix + suffix stays top-level, and worktree
// rows follow the folder of the main row they nest under. Top-level spaces are drawn first, then
// each folder as one block, so a space's place follows its name, not where the app appended it.
// Pure — no app imports, so bun can test it directly.

// The prefix and suffix around the first hyphen, or null when a name has no usable split.
export function splitName(name) {
  if (typeof name !== "string") return null;
  const i = name.indexOf("-");
  if (i < 1 || i >= name.length - 1) return null;
  return { prefix: name.slice(0, i), suffix: name.slice(i + 1) };
}

// The folder a space's name belongs to, or null when the name carries no folder.
export function foldOf(name) {
  const part = splitName(name);
  return part ? part.prefix : null;
}

// Fold state is keyed per machines: the same folder name on two machines is two independent
// groups, not one. A null machine means this computer.
export function foldKey(machine, name) {
  return `${machine ?? "local"}:${name}`;
}

// The suffix of `name` once the folder prefix is stripped, or the name itself.
export function displayNameFor(name, folder) {
  if (folder && name.startsWith(`${folder}-`)) return name.slice(folder.length + 1);
  return name;
}

// `rows` in draw order (worktree rows nested after their main), each tagged with the folder that
// contains it: mains take the prefix from their name, worktree rows follow their parent main.
export function assignFolders(rows) {
  let current = null;
  return rows.map((r) => {
    if (r.tree) return { row: r, folder: current };
    current = foldOf(r.w.name);
    return { row: r, folder: current };
  });
}

// The sidebar's display list: top-level rows first (app order), then each folder as one block — its
// header, then its members — with folders in the order their first member appears. A main row and
// its worktree rows move as one unit. Every row is tagged with its folder and display name.
export function groupFolders(rows) {
  const plain = [];
  const folders = new Map(); // folder -> its rows, in insertion (first member) order
  for (const { row, folder } of assignFolders(rows)) {
    if (!folder) {
      plain.push({ row, folder });
      continue;
    }
    if (!folders.has(folder)) folders.set(folder, []);
    folders.get(folder).push({ row, folder });
  }

  const item = ({ row, folder }) => ({ kind: "row", row, folder, displayName: displayNameFor(row.w.name, folder) });
  const items = plain.map(item);
  for (const [name, members] of folders) {
    items.push({ kind: "folder", name, count: members.length });
    items.push(...members.map(item));
  }
  return items;
}

// Where dragging `sourceId` onto `targetId` drops, given one machine section's display items: the
// drop line's side ("top" or "bottom", by drawn order) and the `space.move` index (1-based app
// position of the target). null when it can't drop: the same row, a row not drawn here, or another
// block (top-level vs a folder, or two folders), since a space's folder comes from its name.
export function dropPlan(items, sourceId, targetId) {
  if (sourceId === targetId) return null;
  const rows = items.filter((it) => it.kind === "row");
  const from = rows.findIndex((it) => it.row.w.id === sourceId);
  const to = rows.findIndex((it) => it.row.w.id === targetId);
  if (from < 0 || to < 0) return null;
  if ((rows[from].folder ?? null) !== (rows[to].folder ?? null)) return null;
  return { side: from < to ? "bottom" : "top", index: rows[to].row.i + 1 };
}

// The folder a shown space belongs to, for the auto-unfold on a jump into a folder: mains take it
// from their name, worktrees of a present main follow that main. List is the same un-grouped list
// groupRows consumed.
export function folderOfSpace(list, space) {
  const s = list.find((r) => r.w.id === space.id);
  if (!s) return null;
  if (!s.g?.linked) return foldOf(s.w.name);
  const main = list.find((r) => r.g && !r.g.linked && r.g.repo === s.g.repo);
  // No main in the list: groupRows lists this as a top-level row, so it claims its own prefix.
  return main ? foldOf(main.w.name) : foldOf(s.w.name);
}
