{
  # IMPORTANT: Before changing scope of this developer, check `sub-agents-workflow.nix` dimensions comment, keep in sync.
  nixantic.sources.orchestration.agents."senior-dev" =
    { scope }:
    {
      description = "Senior developer for complex implementation, subsystem/interface design, cross-component tradeoffs, or difficult/ambiguous diagnosis within established system architecture.";
      permission = {
        opencode = {
          task = "deny";
        };
        claude = {
          disallowedTools = [ "Agent" ];
        };
        pi = {
          allowedSubagents = false;
        };
      };

      model = {
        claude = {
          model = "opus";
          effort = "medium";
        };
        opencode = {
          model = "openai/gpt-6.3-astra";
          effort = "medium";
        };
        pi = {
          model = "scoped/senior";
        };
      };

      content = ''
        ${scope.blocks."developer-execution".embed}
      '';
    };
}
