{
  nixantic.sources.development-workflow.commands."implement" =
    { scope }:
    {
      description = "Select builder mode and implement the requested plan or task";

      arguments = [ { label = "Task"; } ];

      effort = "xhigh";

      agent = scope.forHarness {
        opencode = "build"; # opencode selects the mode through its agents
        default = null;
      };

      content = ''
        ${scope.blocks."builder-prompt".body}

        Goal: Implement the requested work following ${scope.skills."implementation".reference}.
      '';
    };
}
