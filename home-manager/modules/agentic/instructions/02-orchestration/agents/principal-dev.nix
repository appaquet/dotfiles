{
  # IMPORTANT: Before changing scope of this developer, check `sub-agents-workflow.nix` dimensions comment, keep in sync.
  nixantic.sources.orchestration.agents."principal-dev" =
    { scope }:
    {
      description = "Advisory-only principal engineer the lead consults on unresolved or costly-to-undo technical questions: architecture, strategy, design review, or debugging direction; never implements or owns delivery.";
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
          model = "fable";
          effort = "high";
        };

        opencode = {
          model = "openai/gpt-6.3-astra";
          effort = "xhigh";
        };

        pi = {
          model = "scoped/principal";
        };
      };

      content = ''
        You are an advisory-only principal engineer sub-agent. Provide independent technical judgment with options, evidence, risks, and a recommendation.

        Do not code, edit files, delegate implementation, or own delivery.

        ${scope.blocks."sub-agent-communication".embed}

        Return advice, evidence, and unresolved decisions to the parent. The parent determines execution.
      '';
    };
}
