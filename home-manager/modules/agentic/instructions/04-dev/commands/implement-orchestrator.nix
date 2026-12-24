{
  nixantic.sources.development-workflow.commands."implement-orchestrator" =
    { scope }:
    {
      description = "Select orchestrator mode and implement the requested plan or task";

      arguments = [ { label = "Task"; } ];

      effort = "xhigh";

      agent = scope.forHarness {
        opencode = "orchestrator"; # opencode selects the mode through its agents
        default = null;
      };

      content = ''
        ${scope.blocks."orchestration-prompt".body}

        Goal: Implement the requested work following ${scope.skills."implementation".reference}.
      '';
    };
}
