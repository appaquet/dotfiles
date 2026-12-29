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

        * Derive requirements and acceptance criteria. Distinguish decisions needed to plan from those that can wait until execution. Follow ${
          scope.blocks."decision-ownership".reference
        } and ${scope.blocks."delivery-ownership".reference} before involving me.
        * Record planning decisions and investigation outcomes in Questions & Investigations. List assumed defaults and tie pending decisions to the work they affect.

        * Break into logical phases.
        * Identify key files and components
        * Consider dependencies and challenges

        * Break the plan into tasks with dependencies, acceptance criteria and enough context for another engineer to implement each task without this conversation.
        * Select the agent for each task using ${scope.blocks.sub-agent-selection.reference}
        * Include validation in tasks for autonomous iteration using ${scope.blocks.testing-principles.reference}
      '';
    };
}
