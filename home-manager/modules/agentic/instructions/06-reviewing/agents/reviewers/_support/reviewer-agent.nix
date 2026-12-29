# Agent attributes shared by every reviewer agent: the pi reviewer model, no sub-agent delegation,
# and no file editing tools on harnesses that support a tool deny (reviewers only report findings).
# Each reviewer merges its own description and content on top.
{
  model = {
    pi = {
      model = "scoped/reviewer";
    };
    opencode = {
      model = "openai/gpt-6.3-astra";
      effort = "medium";
    };
    claude = {
      model = "fable";
      effort = "low";
    };
  };

  permission = {
    opencode = {
      task = "deny";
      edit = "deny";
    };
    claude = {
      disallowedTools = [
        "Agent"
        "Edit"
        "Write"
        "NotebookEdit"
      ];
    };
    pi = {
      allowedSubagents = false;
      disallowedTools = [
        "edit"
        "write"
      ];
    };
  };
}
