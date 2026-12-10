{
  nixantic.sources.review-workflow.commands."review-interactive" = { scope }: {
    description = "Interactive review flow, investigating each feedback/comment with sub-agent and collecting into phase documentation";

    arguments = [
      {
        label = "Feedback";
        hint = "[review feedback/comments]";
      }
    ];

    content = ''
      Goal: Interactively collect review feedback/comments, investigate each with a sub-agent, and record them in phase documentation. AP starts planning on these items once the collection is complete.

      Before reading, interpreting, or updating project or phase documents, load ${
        scope.skills."project-docs".reference
      }.

      ## Instructions

      1. Prepare the review phase
         * If no committed project files exist, confirm with the user and create the project
           (docs + link) following the project files rules.
         * Create a new phase in project documentation for this review session.
           Should be a sub-phase of latest phase that we worked on. E.g. phase 1 -> phase 1a.
         * If no review feedback/comments were provided: STOP and tell the user the review phase is
           ready and you are awaiting for reviews.

      2. For each feedback/comment, launch a ${
        scope.agents."mid-dev".reference
      } in background to investigate the feedback.
         Collect the results into questions/investigations section.
         If directly actionable without further planning, add to tasks section.
         If planning is required, note it and tell user about it.
         NEVER FIX them directly, we are only collecting feedback and investigations.
         Collect all your questions for when I'll trigger a planning workflow. Don't ask them as we go.
         Do NOT launch review agents for feedback. We're just collecting evidence, not reviewing anything yet.

      3. When AP starts planning these items, first confirm every feedback/comment is investigated and recorded, then place the project-document updates per the
         document version control rules in ${scope.skills."project-docs".reference}.

      ${scope.forHarness {
        claude = "NEVER engage the native plan mode `EnterPlanMode`";
        default = "";
      }}
    '';
  };

}
