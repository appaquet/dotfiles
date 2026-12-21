{
  nixantic.sources.projects.commands."proj-brief" =
    { scope }:
    {
      description = "Brief the user on project status: phases, progress and pending questions";
      arguments = [ { label = "Context"; } ];
      effort = "medium";
      asSkill = {
        opencode = true;
        pi = true;
      };
      content = ''
        Goal: brief the user on the status of the project loaded in context. The user is context-switching, so write for someone who remembers nothing.

        ${scope.blocks."project-briefing".informationalScope}

        ## Instructions

        1. Use the project and phase docs already in context, don't re-read them
           * If no project is loaded, STOP and report the missing context
           * Read a doc only when a needed piece is missing from context (e.g. a phase's unchecked questions)

        2. ${scope.blocks."project-briefing".embed}
      '';
    };
}
