{
  nixantic.sources.review-workflow.commands."review-launch" =
    { scope }:
    {
      description = "Launch review agents for code style, correctness, architecture and requirements, then plan the follow-up.";

      arguments = [ { label = "Focus"; } ];

      effort = "high";

      content = ''
        Goal: launch 4 specialized review agents in parallel on the current work, then plan how to address their findings

        ## State

        Read these from the focus and AP's message:
        * Focus: what to review, only when AP names something specific
        * No comments (e.g. "no comments", "don't insert comments"): reviewers report findings in their summaries only. No review change is created and no plan follows
        * No plan (e.g. "no plan", "skip planning"): stop after summarizing findings

        Otherwise, reviewers insert REVIEW comments (comment mode) and planning follows.

        ## Instructions

        1. In comment mode, prepare the review change
           * Create a change on top of the current work, described `private: chore(review): <topic> review comments`, following ${
             scope.skills."version-control".reference
           }
           * Keep unrelated edits out of it. Its lifecycle is described in ${
             scope.skills."review-comments".reference
           }

        2. Launch these agents in BACKGROUND PARALLEL:
           * ${scope.agents."code-style-reviewer".reference}
           * ${scope.agents."code-correctness-reviewer".reference}
           * ${scope.agents."architecture-reviewer".reference}
           * ${scope.agents."requirements-reviewer".reference}

           Their prompt holds only the output mode ("comment mode: insert REVIEW comments" or "summary-only") and AP's focus, if any. They load their own context and compute their own changed files; any other instruction biases them.

           If an agent finishes without results, treat it as "no issues found". Don't relaunch agents: they consume many tokens.

        3. ${
          scope.forHarness {
            pi = "Collect results with `${scope.harness.tools.agentResult}`. If an agent's summary lacks detail, use `${scope.harness.tools.agentSteer}` to send focused follow-up guidance.";
            codex = "Collect results from agent summaries delivered to the main thread when agents complete. NEVER read agent output files. If an agent's summary lacks detail, send it a follow-up message to ask specific questions.";
            default = "Collect results from agent summaries (returned directly for foreground agents, or delivered automatically for background agents). NEVER call `TaskOutput` or read agent output files. If an agent's summary lacks detail, send it a follow-up message to ask specific questions.";
          }
        }
           * Don't act on the findings. Summarize them for AP

        4. In comment mode, unless AP said not to plan, continue with ${
          scope.commands."review-plan".reference
        }, passing AP's focus
      '';
    };
}
