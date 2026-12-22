{
  # Keep in sync with ctx-plan.
  nixantic.sources.projects.commands."proj-plan" =
    { scope }:
    {
      description = "Create high-level development plan and write to committed project/phases docs";
      arguments = [
        {
          label = "Task";
          hint = "[task-description]";
        }
      ];

      effort = "xhigh";

      content = ''
        Goal: build a full plan for the task at hand

        ## State

        ${scope.blocks."vcs-context".embed}
        ${scope.blocks."project-files".embed}

        If ad-hoc project files are listed, stop and report. This command creates committed project files.

        ## Instructions

        1. Ensure ${scope.skills."project-docs".reference} loaded.

        2. Ensure context loaded, goal clear, task defined
           * ${scope.harness.prose.questions.request} if the goal or task is empty or unclear.

        3. Find or create project files
           * Invoking this command authorizes project and phase setup. Use your best judgment without asking for setup confirmation; follow ${
             scope.skills."project-docs".reference
           } for names and document structure.
           * If no committed project files exist, run `agentic-proj-create <project-name>` from the workspace root: one call builds the dated project folder and the `proj` link. Write the initial project documents through `proj/`.
           * If committed project files exist and the goal is aligned, add a phase to that project. Otherwise, create a new project and update the project link, preserving the existing project's documents.
           * If new project, follow the document version control rules in ${
             scope.skills."project-docs".reference
           }: the proj symlink gets its own commit and documents are preferably folded into the work change.

        4. Research, clarify and plan
            ${scope.blocks."plan-procedure".embed}

        5. Report your understanding using ${scope.blocks.context-understanding.reference}, listing assumed defaults and pending decisions. I review them when I engage; a pending decision I leave unanswered stays pending

        6. Write plan to docs
           * Use ${scope.skills."project-docs".reference} for project and phase document rules.

        7. ${scope.blocks."engagement-gate".gate}

        ${scope.forHarness {
          claude = "NEVER engage the native plan mode `EnterPlanMode`";
          default = "";
        }}
      '';
    };
}
