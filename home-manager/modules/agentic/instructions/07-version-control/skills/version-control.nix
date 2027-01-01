{
  nixantic.sources.version-control.skills."version-control" = {
    kind = "directory";
    main =
      { scope }:
      {
        description = "Use this skill the moment you are about to run a version-control command (jj & git) or a `gh` pull request command, including need to look at repository state: status, log, diffs, commits, branches, merges, rebase intent, etc.";
        content = ''
          # Version Control (Jujutsu)

          We use Jujutsu (`jj`) in colocated git repositories. The git checkout is always detached; use `jj` for writes and use `git` only for an unavoidable read-only query.

          ## Mental model

          * Like Git worktrees, jj workspaces have separate working directories and share the repository graph. `@` is this workspace's working-copy change; `@-` is its parent
          * AP and other agents routinely work in other workspaces. Expect the graph to change between commands
          * Every `jj` command snapshots non-ignored working-copy files automatically. There is no staging area, and an empty `@` is normal
          * A change ID identifies an evolving change and normally survives rewrites; its commit ID changes on every rewrite
          * Save the full change ID for a durable handle. A shortest prefix can become ambiguous as the graph grows, and an empty undescribed `@` can be abandoned when you leave it
          * Bookmarks are the branch equivalent; `trunk()` is the main immutable base
          * `jj new`, `jj edit`, and workspace switches replace the tracked working tree. Files absent from the destination disappear from disk until you return
          * We use colocated repos, git `HEAD` stays detached at `@-` (the working change's parent): the `HEAD` commit never contains working-copy changes, and only `jj commit` moves it
          * jj keeps the git index roughly in sync but with empty-blob placeholders for new or changed files and stale entries for deleted files, so git index hashes and `git status` views can mislead; `jj status` is the source of truth for file state
          * Working-copy renames are detected per file at ≥50% content similarity and are not configurable; a move with heavy edits shows as add+delete, and `jj file annotate` does not follow renames

          ## Inspect before writing

          HARD GATE: Before every write (`commit`, `new`, `describe`, `squash`, `split`, `edit`, `abandon`, `restore`, `rebase`, or resolving files), run `jj ls` in a separate tool call. Read all output; never pipe it through `head` or another truncating command.

          Check the current workspace against any `JJ workspace: <name>` in the task context. If unsure, run `agentic-vcs-context` from your working directory. On a mismatch, STOP and ask.
          `jj ls` is AP's alias for `jj log --limit 5` followed by `jj status`. It verifies the nearby graph and working-copy state, not complete history.

          * Ignore unrelated graph changes, including other workspace heads appearing, moving or disappearing
          * If concurrent work affects your targets, inspect what changed and adjust the operation to preserve its intent, not the previous graph shape
          * If your change diverges, inspect each version by commit ID. When safe and authorized, reconcile your work, preserve concurrent contributions and verify the resulting graph and content
          * STOP and ask if ownership or intent is unclear, reconciliation risks losing work or requires rewriting someone else's changes, or you find unexplained working-copy edits or relevant conflicts outside an intentional conflict workflow

          Use these read-only forms when `jj ls` is not enough:

          * Working-copy status: `jj status`
          * Current ancestry: `jj log -r '::@'`
          * Complete graph: `jj log -r 'all()'`
          * One change: `jj show <rev>`
          * Change evolution: `jj evolog -r <rev>`
          * Current diff: `jj diff --git` (`--stat`, `--summary`, or `--name-only` when appropriate)
          * Two endpoints: `jj diff --from <A> --to <B> --git <paths...>`
          * File at a revision: `jj file show -r <rev> <path>`

          ## Revisions, revsets, and templates

          Revsets select revisions, templates format output, and filesets select paths. Their functions are different languages; do not copy syntax between them.

          Common revsets:

          * `conflicts()` - conflicted changes
          * `description(glob:'text')` - description glob
          * `<rev>::@` - descendants from a revision through `@`
          * `ancestors(<rev>, <depth>)` - bounded ancestry
          * `trunk()`, `bookmarks()`, `all()` - repository sets
          * AP aliases: `private()`, `unreviewed()`, `agent()`, `proj()`, `recent()`

          Template example: `jj log -r <revset> -T 'change_id.shortest() ++ " " ++ description.first_line() ++ "\n"'`. Template output is suitable for display; use full `change_id` when saving a target for later writes.

          Jujutsu is not git syntax:

          * Use `jj diff --from A --to B`, not `jj diff -r 'A..B'`
          * Use `parents(x)` or known forms such as `@-`, not postfix `x^`
          * Remote bookmarks are `name@remote`, not `remote/name`
          * `jj diff` has no `--check` or `--name-status`; use project checks and `--summary` or `--name-only`
          * `jj log` has no git `-S` pickaxe or `-f` follow flag: narrow with path arguments (`jj log <paths...>` shows the revisions that modified them); for history across a rename, pass both the old and new paths
          * jj revsets (`@`, `@-`) are not valid git arguments; when a read-only `git` query needs a revision, take the git hash printed next to each change id in `jj ls` output

          After any unknown command, option, revset, template, or fileset error, stop guessing and read version-matched help: `jj help <command>`, `jj <command> --help`, or `jj help -k revsets|templates|filesets|bookmarks|config|glossary`.

          ## Shape changes

          * Finalize current changes and create a new empty `@`: `jj commit -m "unreviewed: <type>(<area>): description"`
          * Finalize selected files; the remaining files move to the new `@`: `jj commit -m "unreviewed: <type>(<area>): description" <files...>`
          * Create a child of the current or named revision: `jj new [<rev>] -m "unreviewed: <type>(<area>): description"`
          * Describe the current change: `jj describe -m "unreviewed: <type>(<area>): description"`
          * Move current content into its parent, keeping the parent's message: `jj squash -u [<files...>]`
          * Move current content into its parent and replace the parent's message: `jj squash -m "unreviewed: <type>(<area>): description" [<files...>]`
          * Split selected files into the original change: `jj split -m "unreviewed: <type>(<area>): description" <files...>`
          * Path arguments to `jj commit <paths>` and `jj split <paths>` are literal filesets, not rename-aware: pass both the old and new paths to include a rename

          For `jj split`, selected files remain in the original change and `-m` describes that selected/original side. Never run bare `jj split`, `-i`, or an unspecified merge tool in an agent shell; they are interactive.

          Before starting a work unit:

          * Empty `@` -> `jj describe -m "unreviewed: <type>(<area>): description"`
          * `@` has content -> `jj new -m "unreviewed: <type>(<area>): description"`

          `jj restore <paths...>` restores paths in `@` from its parents. `jj restore` without paths restores the whole working-copy change from its parents but keeps the now-empty change and its description. `jj restore -c <rev>` reverses the changes introduced by a revision.

          ## How `jj squash` works

          `jj squash -u --from <A> --into <B> [<paths...>]` moves edits relative to A's parents, not a snapshot of A. B keeps its change ID. `-u` keeps B's description and `-m` replaces it; neither controls file contents.

          * Paths limit what moves. Unselected edits stay in A. By default jj abandons an emptied source. If it abandons `@`, expect a new empty working-copy change
          * Child into parent: squashing the entire child into its sole parent gives the parent the child's exact tree. Prefer this direction to preserve the child's final contents
          * Ancestor into descendant: jj first rebases descendants without the selected edits, then applies those edits to the destination. Deleted lines can return without a conflict

          For example, parent A adds a comment and child B removes it. Squashing B into A leaves the comment absent. Squashing A into B can bring it back because B's deletion has nothing to remove during the rebase.

          Predict the resulting graph and file contents before squashing, then verify both.

          ## Recipes

          * Move a file path in the working copy: plain `mv <old> <new>` (no jj command exists for this); the next `jj` command snapshots the move
          * Modify an existing change without `jj edit`: `jj new <rev>`, make the change, then `jj squash -u`; use `jj edit <rev>` only when its direct behavior is intended (it replaces the whole working tree and can abandon the previous empty `@`) and the target is conflict-free
          * Resolve a conflicted revision: in a child created by `jj new <change_id>`, resolve the markers, inspect with `jj diff`, then `jj squash -u`; never `jj edit` the conflicted revision
          * Rollback and consolidate: create rollback points before implementation, refactoring, or review fixes; at completion, consolidate only `unreviewed:` changes created in this session (in-flight legacy `private: agent:` changes may still appear; consolidate them the same way; normally one change for ad-hoc work or one per phase). Project documents kept in this repository should travel with the work change they document
          * Docs recipe (project documents in this repository): move the document paths from `@` into the full change ID of the work change they document with `jj squash --from @ --into <change_id> <doc paths...>`. Path-limited, so unrelated working changes stay in `@`. Nothing to do when `@` already is that change. This is a non-parent squash: apply the destructive-target inspection under Safety first, and skip it (mention that) when the target is immutable or not an agent change of this session
          * Project tug: `jj-proj-tug` (AP's `jjt`) moves `private: proj - …` above the work, directly below an empty `@`, then runs `jj tug` to move the nearest bookmarks to the last non-private change. Use `jj-proj-tug --project-only` to leave bookmarks alone. Before either, verify the stack is linear and unshared, inspect the project change as for `jj rebase -r` and check which bookmarks would move.

          ## Semantic commit messages

          Every agent change description is a semantic commit message (conventional commits): the `unreviewed: ` prefix, then `<type>(<area>): <short imperative>`, e.g. `unreviewed: feat(instr): add jj workspace rule`, `unreviewed: fix(pi): bump mcp adapter`, `unreviewed: chore(deps): bump flake lock`. Format follows the Conventional Commits spec (https://www.conventionalcommits.org/).

          * `<type>` is the conventional commit type: `build`, `chore`, `docs`, `feat`, `fix`, `perf`, `refactor`
          * `<area>` is the conventional scope: a lowercase tag for the subsystem the change touches. Check jj log for examples. Optional per the format, but include it when the change maps to one clear area.
          * Keep the description imperative and near 10 words
          * `unreviewed: ` marks work pending review (`unreviewed()`, via `agent()`). With AP's explicit approval, push it only to a feature branch with no PR or a draft PR. While a PR contains any `unreviewed:` change, it must stay in draft and must not be merged
          * Remove `unreviewed: ` only with `jj-promote` and only when AP explicitly requests promotion. Permission to push does not authorize promotion or vice versa
          * Use `private: <type>(<area>): <short imperative>` for temporary changes to fold away before promotion. `jj-promote` skips these temporary changes. Verify outgoing changes. Never push `private:` changes, even as ancestors. If the project link is in the way, tug it. Never duplicate changes just to push them


          ## AP helpers

          These are standalone shell commands, not `jj` subcommands; never write `jj diff-working`:

          * Work since closest bookmark or trunk, including private changes: `jj-diff-working --git` (`--stat` for files)
          * Current branch against the previous stacked bookmark: `jj-diff-branch --git`
          * Current, main, or previous branch name: `jj-current-branch`, `jj-main-branch`, `jj-prev-branch`
          * Unreviewed stack against its base: `jj-diff-unreviewed --git` (`--stat` for files); with no pending work it prints a notice and exits
          * Base of the unreviewed stack: `jj-unreviewed-base` (last reviewed ancestor of the current line; `trunk()` when the whole line is agent work; empty output when there is no pending agent work) — feeds `jj-diff-unreviewed` and the nvim `<leader>gdu` diffview review

          For `gh`, use `$(jj-current-branch)` because git is detached.

          ## Follow through on pull requests

          * After opening a PR or pushing to a branch with an open PR, including a draft, start or resume a background watch on that PR's URL. Continue other work. Keep watching through green CI until merge, closure or session end.
          * Use bounded background waits that notify you. Read `gh event listen --help` and listen for check suite completion, head changes and PR state changes. If subscriptions aren't available or authorized, use bounded read-only polling instead.
          * Events can be missed. Check live PR state and all checks on the current head when attaching or reconnecting and after each event or timeout. Renew the watch while the PR is open. Report any interruption you can't recover from.
          * Diagnose failures promptly. Fix and verify in scope per ${
            scope.blocks."delivery-ownership".reference
          }. Monitoring grants no additional permission to push, promote or merge.
          * Record CI outcomes, merges and closures per ${
            scope.blocks."project-doc-updates".reference
          }. On merge, reconcile the checkpoint and remaining work with what actually landed.

          ## Conflicts

          Conflicts are stored in commits, propagate through descendants, and materialize as markers when checked out. `jj log` marks conflicted changes with `(conflict)`.

          * All conflicted changes: `jj log -r 'conflicts()'`
          * Paths conflicted in one revision: `jj resolve --list -r <change_id>`
          * `jj resolve --list` defaults to `@` and exits non-zero with `No conflicts found` when clean; do not put it before required commands in an `&&` chain
          * Plain `jj resolve` invokes a merge tool. Unless a tool is explicitly configured and approved, edit markers manually

          For stacked conflicts, use ${scope.commands."jj-resolve-conflicts".reference}.

          ## Safety

          Follow the `## Semantic commit messages` convention for every description. Never let a message editor open: pass `-m` when assigning a description, or `-u` when squashing while keeping the destination message. Undescribed scratch children such as conflict-resolution changes may use `jj new <rev>`.

          Never use `git stash`; use a new Jujutsu change. Never squash, abandon, reorder, or restore changes owned by the user or another agent. The project tug may reposition this workspace's verified private project link.

          Before `jj abandon`, whole-change `jj restore`, `jj squash --into <non-parent>`, or `jj rebase -r`, inspect the exact full change ID with both `jj log -r <change_id> -T 'empty ++ "\n"'` and `jj diff --stat -r <change_id>`. Continue only when the observed content and target match the intended operation.

          * `jj abandon` removes a change and reparents descendants
          * Whole-change `jj restore` removes its content while preserving an empty revision
          * `jj squash --into <non-parent>` relocates content and can conflict while descendants are rebased
          * `jj rebase -r` moves only selected revisions; descendants remain at the old location and lose the selected revisions' contribution
          * After every graph write, re-read the graph before choosing another target; never use `@--` or deeper relative revisions for writes

          STOP and ask if ownership is uncertain or a destructive target has content. For a squash, expected content in the verified destination is fine; STOP if any work is at risk of being discarded.

          ## Recovery

          If your own operation has an unexpected effect, STOP and report before recovery. For concurrent graph changes, follow `Inspect before writing` above.

          * `jj undo` walks one operation backward and can be repeated; `jj redo` walks forward
          * `jj op log` lists operation IDs
          * `jj op show <op_id>` and `jj op diff <op_id>` inspect an operation
          * `jj --at-op <op_id> log` inspects repository state at that operation without restoring it
          * `jj op restore <op_id>` restores the repository to that operation

          For multi-step recovery, inspect with `jj op log` and `jj --at-op` first, then use one `jj op restore` only after approval.
        '';
      };
    files = { };
  };
}
