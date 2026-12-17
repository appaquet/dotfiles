{
  nixantic.sources.projects.commands."proj-load" =
    { scope }:
    {
      description = "Load project context from project / phases docs";
      arguments = [ { label = "Context"; } ];
      effort = "medium";
      asSkill = {
        opencode = true;
        pi = true;
      };
      content = ''
        Goal: load context about project / task from project docs.

        Do not load ${scope.commands."proj-load".reference} recursively.

        ## State

        ${scope.blocks."vcs-context".embed}
        ${scope.blocks."project-files".embed}

        ## Instructions

        1. Ensure ${scope.skills."project-docs".reference} and ${
          scope.skills."version-control".reference
        } loaded.

        2. Read project doc
           * Use the version control context and project files from State above; don't re-discover them
           * If project files found:
             * Read FULLY main project doc context, checkpoint, requirements, progress
             * Don't re-read project symlink. Already in state above.
           * If "No project files", maybe uninitialized
             * STOP, inform user about missing context

        3. Read current/next phase docs mentioned in checkpoint/next steps
              Mindful of context window: don't read irrelevant old/future docs, but read relevant phase docs fully
              On ambiguity about next steps, ${scope.harness.prose.questions.request} to clarify next focus

        4. Verify the live version control and PR state referenced by the docs
           * Trigger: the project or phase docs reference a branch or change, a PR, or claim work is under review, ready to merge, merged, pushed, promoted, or waiting on CI. When they reference none of these, skip this step
           * Check only the items the docs reference: whether a named change or branch still exists and where it now stands (merged, pushed, promoted, or still pending), and whether a named PR is open, merged, or closed. Run no history audit or open-PR sweep
           * Read-only: never write to version control, the PR service, or the docs

        5. Synthesize context & summarize current state
           * When the live state from step 4 contradicts the docs, state the live state, name the stale doc claim, and propose the doc update; when a query failed (no network, auth, missing tool), report that state as unverified instead of trusting the docs
      '';
    };
}
