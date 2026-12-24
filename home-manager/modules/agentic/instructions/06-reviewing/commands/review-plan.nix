{
  nixantic.sources.review-workflow.commands."review-plan" =
    { scope }:
    {
      description = "Research REVIEW comments and create a prioritized plan for addressing them";

      arguments = [ { label = "Focus"; } ];

      effort = "xhigh";

      content = ''
        Goal: research REVIEW comments and create a prioritized plan for addressing them.

        ## State

        ${scope.blocks."project-files".embed}

        ## Instructions

        1. Find REVIEW comments
           * Load ${
             scope.skills."review-comments".reference
           }: it owns the search, the addressing rules, and the review change lifecycle
           * Search for comments as it describes
           * Add the unanchored findings ${
             scope.commands."review-launch".reference
           } handed over in this session, if any. They go through the same steps as comments; with no comment in the code, there is none to remove

        2. Research for each comment
           * Read surrounding code to understand the issue
           * Check related files if change has broader impact
           * Identify dependencies between review items
           * Identify if any comment is invalid or debatable

        3. Check requirements
           * Verify fixes don't contradict existing requirements
           * Update existing requirements if needed (don't create new ones)
           * Use the project file listing above to locate the relevant docs

        4. Categorize and prioritize
           * **Priority**: High (critical/security), Medium (important), Low (minor/stylistic)
           * **Effort**: Quick Win, Moderate, Extensive
           * **Dependencies**: Note order requirements
           * **Validity**: If you believe a comment is invalid or debatable, explain why and let user decide
           * **Agent**: Select a developer for every planned fix using ${scope.blocks.sub-agent-selection.reference}, regardless of the current mode.

        5. Present plan
           * Show prioritized list with research findings, formatted as table
           * Describe the proposed fix or objection for each comment. Leave the code and comments unchanged.

        6. Update project docs
           * Add fixes to the Tasks section of the best matching phase document, with priorities
           * When the comments sit in a review change, state in the tasks that fixes go in a child change of it, per the skill's review change lifecycle
           * Never add review tasks to the main project document
           * Update as user gives further feedback

        7. Stop after recording the plan.
      '';
    };
}
