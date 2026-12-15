#!/usr/bin/env python3
"""Fail a flake bump run that moved lock nodes outside its own bump list.

`nix flake update <inputs>` moves only the named root inputs; each updated input's sub-tree
re-resolves from the new revision's lockfile, so sub-nodes may legitimately move with it.
This guard diffs a pre-update flake.lock against a post-update one and exits non-zero when a
node changed outside the expected set: for every bump input, the node the root maps it to,
plus everything transitively reachable through string-valued `inputs` edges. Array-valued
`inputs` entries are `follows` pointers to another input, not node references, so they are
never walked: a follows target owned by an input outside the bump list must stay visible as
an unexpected change instead of being masked by this run's expected set.

Usage:
    flake-lock-guard.py <bump-input>... <old-lock> <new-lock>

The last two arguments are lock file paths; everything before them is a bump input name.
Exit 0 prints the moved nodes (old -> new) for the PR body. Exit 1 names every changed node
outside the expected set. A bump input absent from the lock's root inputs (a dispatch typo)
exits non-zero with a clear message. Python 3 standard library only.
"""

import json
import sys


def die(message):
    """Exit non-zero with a flake-lock-guard-prefixed message on stderr."""
    sys.exit(f"flake-lock-guard: {message}")


def load_lock(path, label):
    """Read one flake.lock and check it has the shape the guard needs."""
    try:
        with open(path, encoding="utf-8") as handle:
            lock = json.load(handle)
    except OSError as error:
        die(f"cannot read the {label} lock {path!r}: {error}")
    except json.JSONDecodeError as error:
        die(f"the {label} lock {path!r} is not valid JSON: {error}")
    if not isinstance(lock, dict) or not isinstance(lock.get("nodes"), dict):
        die(f"the {label} lock {path!r} has no nodes map")
    return lock


def root_inputs(lock, label, path):
    """The root node's input-name -> node-name mapping.

    Two shapes occur: the classic top-level `root: {inputs: ...}`, and newer nix releases
    (2.35+) where the top-level `root` is the name of a node under `nodes` whose `inputs`
    hold the mapping.
    """
    root = lock.get("root")
    if isinstance(root, str):
        root = lock["nodes"].get(root)
    if not isinstance(root, dict) or not isinstance(root.get("inputs"), dict):
        die(f"the {label} lock {path!r} has no root inputs mapping")
    return root["inputs"]


def sub_tree(lock, start):
    """The start node plus everything reachable through string-valued inputs edges.

    Array-valued entries are follows pointers to another input and are deliberately not
    walked; see the module docstring.
    """
    nodes = lock["nodes"]
    seen = set()
    stack = [start]
    while stack:
        node = stack.pop()
        if node in seen:
            continue
        seen.add(node)
        for target in nodes.get(node, {}).get("inputs", {}).values():
            if isinstance(target, str):
                stack.append(target)
    return seen


def locked_id(node):
    """A short identifier for a node's locked attrs, for old -> new reporting."""
    if node is None:
        return "(absent)"
    locked = node.get("locked", {})
    for key in ("rev", "narHash", "lastModified"):
        if key in locked:
            return str(locked[key])
    return "(no locked attrs)"


def changed_nodes(old_lock, new_lock):
    """Nodes whose locked content differs, plus nodes added or removed."""
    old_nodes = old_lock["nodes"]
    new_nodes = new_lock["nodes"]
    changed = []
    for name in sorted(set(old_nodes) | set(new_nodes)):
        old = old_nodes.get(name)
        new = new_nodes.get(name)
        if old is None or new is None or old.get("locked") != new.get("locked"):
            changed.append((name, old, new))
    return changed


def main(argv):
    if len(argv) < 3:
        die("usage: flake-lock-guard.py <bump-input>... <old-lock> <new-lock>")

    inputs = argv[:-2]
    old_path, new_path = argv[-2], argv[-1]
    if not inputs:
        die("no bump inputs given: every node change would be unexpected")

    old_lock = load_lock(old_path, "pre-update")
    new_lock = load_lock(new_path, "post-update")
    old_roots = root_inputs(old_lock, "pre-update", old_path)
    new_roots = root_inputs(new_lock, "post-update", new_path)

    for name in inputs:
        if name not in old_roots:
            die(f"bump input {name!r} is not in the pre-update lock's root inputs (typo?)")
        if name not in new_roots:
            die(
                f"bump input {name!r} is in the pre-update lock but missing "
                "from the post-update lock"
            )

    # Expected set: the union over BOTH locks, because an update may renumber nodes
    # (flake-parts_2 -> flake-parts_3) or add/remove sub-nodes; each lock's own root
    # mapping resolves the bump inputs against its own graph.
    expected = set()
    for lock, roots in ((old_lock, old_roots), (new_lock, new_roots)):
        for name in inputs:
            target = roots[name]
            if isinstance(target, str):
                expected |= sub_tree(lock, target)

    changed = changed_nodes(old_lock, new_lock)

    leaks = [entry for entry in changed if entry[0] not in expected]
    if leaks:
        print(
            "flake-lock-guard: these nodes changed outside the expected bump set:",
            file=sys.stderr,
        )
        for name, old, new in leaks:
            print(f"  {name}: {locked_id(old)} -> {locked_id(new)}", file=sys.stderr)
        sys.exit(1)

    # Success: report the moved nodes for the PR body.
    print("bump inputs (input -> node: old -> new):")
    for name in inputs:
        target = old_roots[name]
        if not isinstance(target, str):
            print(f"  {name}: follows pointer, no own node")
            continue
        old_node = old_lock["nodes"].get(target)
        new_node = new_lock["nodes"].get(target)
        # Compare locked content, not the whole node: graph edges can change without the
        # node's revision moving, and only the revision matters for the PR table.
        if (old_node or {}).get("locked") == (new_node or {}).get("locked"):
            print(f"  {name} -> {target}: unchanged")
        else:
            print(f"  {name} -> {target}: {locked_id(old_node)} -> {locked_id(new_node)}")

    print("moved nodes:")
    if not changed:
        print("  (none)")
    for name, old, new in changed:
        print(f"  {name}: {locked_id(old)} -> {locked_id(new)}")


if __name__ == "__main__":
    main(sys.argv[1:])