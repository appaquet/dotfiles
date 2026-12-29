{
  nixantic.sources.development-workflow.skills."implementation" = {
    kind = "directory";
    main =
      { scope }:
      {
        description = "Load whenever you are the lead agent starting or resuming implementation, including direct requests, fixes and follow-ups.";
        content = ''
          # Implementation

          ## Context
          Follow the current request and execution mode. On every start or resumption, run `agentic-proj-docs` from the workspace root. Stop if discovery fails or expected project context is missing.

          Only for a direct change when discovery finds no project link and neither the request nor prior context indicates a project, use the request as your task list. Skip only project document setup, reading, updates and saving. Keep task tracking, version control, verification and debriefing.


          ## Instructions

          1. Ensure ${
            scope.skills."project-docs".reference
          } loaded before reading or updating project or phase documents.
             * When resuming, verify progress against the workspace and check results. Preserve task timing. If step 4 is already complete, verify and reuse that change rather than creating another.

          2. Establish the requested outcome
             * Read all project requirements and the relevant phase plans. Check them against AP's latest request, decisions and feedback, even if you just planned the work.
             * For UI work, establish the visual target using ${
               scope.skills."frontend".reference
             }. Verify 10/10 understanding.
             * Identify what can proceed now. Resolve ambiguities, conflicts and overlaps as needed per ${
               scope.blocks."clarification-procedure".reference
             }.

          3. Update the plan before implementing or delegating
             * Work back from the requested outcome. Revise the affected requirements, phase boundaries, tasks and acceptance criteria so the plan delivers it within the authorized scope. For an intermediate delivery, state what it covers and what remains.
             * Save the changes in the project and phase documents before starting execution. Then select and track tasks from the updated plan.
             * Add validation checks using ${scope.blocks.testing-principles.reference}, grouping related checks. Verification is not a reviewer pass.
             * If user validation needed, task description should be clear about waiting for user input
             * Decide what to delegate using the current mode in ${scope.blocks.sub-agents-workflows.reference}. For delegated tasks, use the agent named in the plan.

          4. Create version control commits for this implementation
             * Check active changes
             * Commit with proper message or change active commit message
             * Try to carry documents already in `@` from planning along with the work: describe `@` as the work change instead of running `jj new` past them, or move them into the new change with the docs recipe if `@` holds unrelated edits
             * This commit is the preferred owner change for project documents kept in this repository (see the document version control rules in ${
               scope.skills."project-docs".reference
             })

          5. Implement tasks
             * Update documentation if existing:
               * Mark phase doc task `[~]` when starting, `[x]` when done
                 Follow the task format, including its timing annotation. Done = all ACs verified passing
               * Add new tasks discovered to phase doc
               * Note critical decisions
               * Before marking task done: verify each AC sub-item passes
             * Handle deviations per ${scope.blocks."decision-ownership".reference} and ${
               scope.blocks."delivery-ownership".reference
             }. Record their impact in the phase doc, adjust the plan within scope and continue unaffected work.
             * If any decisions or discoveries, update project/phase doc
             * Reviewers can be used, but needs to follow ${scope.blocks."reviewer-budget".reference}
             * If an agent is stuck, review the evidence it returned. Resolve the blocker and resume it, or reselect using ${
               scope.blocks."sub-agent-selection".reference
             } when the task needs a different agent

          6. Validate ${scope.blocks."definition-of-done".reference}

          7. Validate formatting, linting, tests done

          8. Update project & phase docs using ${scope.commands."proj-save".reference}${
            scope.forHarness {
              codex = " (available as a skill)";
              default = "";
            }
          }
             * Check in-repo docs sit in the owner change from step 4; fix if easy

          9. Debrief me on what you delivered and what remains, following ${
            scope.blocks."user-briefing".reference
          }.
        '';
      };
    files = { };
  };
}
