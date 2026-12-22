{
  # Keep in sync with proj-plan.
  nixantic.sources.context-management.commands."ctx-plan" =
    { scope }:
    {
      description = "Create high-level development plan and write to ad-hoc/temp project/phases docs";
      arguments = [
        {
          label = "Task";
          hint = "[task-description]";
        }
      ];

      effort = "xhigh";

      content = ''
        Goal: build a full, ad hoc plan for the task at hand

        ## State

        ${scope.blocks."vcs-context".embed}
        ${scope.blocks."project-files".embed}

        If committed / non ad-hoc project files are listed, STOP and report. This command only creates ad hoc project files.

        ## Instructions
        1. Ensure ${scope.skills."project-docs".reference} loaded.

        2. Create the ad hoc folder
           * From the workspace root, run `agentic-proj-create-adhoc` with no arguments.
           * Write normal `00-<project>.md` and `01-<phase>.md` files through the `proj-adhoc` link.

        3. Ensure context loaded, goal clear, task defined
           * ${scope.harness.prose.questions.request} if the goal or task is empty or unclear.

        4. Research, clarify and plan
           ${scope.blocks."plan-procedure".embed}

        5. Report your understanding using ${scope.blocks.context-understanding.reference}, listing assumed defaults and pending decisions. I review them when I engage; a pending decision I leave unanswered stays pending

        6. Write plan to docs
           * Using ${scope.skills."project-docs".reference}, use project & phase docs rules and structure

        7. ${scope.blocks."engagement-gate".gate}

        ${scope.forHarness {
          claude = "NEVER engage the native plan mode `EnterPlanMode`";
          default = "";
        }}
      '';
    };
}
