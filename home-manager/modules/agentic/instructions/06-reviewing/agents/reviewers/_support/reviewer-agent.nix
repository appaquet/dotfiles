# Agent attributes shared by every reviewer agent: the pi reviewer model, and no sub-agent
# delegation on any harness. Each reviewer merges its own description and content on top.
{
  model = {
    pi = {
      model = "scoped/reviewer";
    };
  };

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
}
