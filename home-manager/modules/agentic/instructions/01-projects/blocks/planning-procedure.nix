{
  nixantic.sources.projects.blocks."plan-procedure" =
    { scope }:
    {
      content = ''
        * Use ${scope.blocks.sub-agents-workflows.reference} for exploration, research and investigation

        * Use ${scope.blocks.context-understanding.reference} to improve understanding

        * Search web for unfamiliar or potential outdated info
        * Track uncertainties that block the next planned step as sub-tasks.

        * Follow ${scope.blocks.clarification-procedure.reference} to resolve gaps before asking questions.

        * Record questions and answers following ${scope.skills."project-docs".reference}.

        * Derive requirements and acceptance criteria; ask only about the gaps ${
          scope.blocks."decision-ownership".reference
        } gives me.
        * Note all planning decisions, questions and answers, investigation outcomes, key decisions, etc.
        * Record decisions of mine you took as assumed defaults and those still pending, in the Questions & Investigations format.

        * Break into logical phases.
        * Identify key files and components
        * Consider dependencies and challenges

        * Break the plan into tasks with dependencies, acceptance criteria and enough context for another engineer to implement each task without this conversation.
        * Select the agent for each task using ${scope.blocks.sub-agent-selection.reference}
        * Include validation in tasks for autonomous iteration using ${scope.blocks.testing-principles.reference}
      '';
    };
}
