{
  nixantic.sources.review-workflow.commands."review-launch" =
    { scope }:
    {
      description = "Launch review agents for code style, correctness, architecture and requirements, then plan the follow-up.";

      arguments = [ { label = "Focus"; } ];

      effort = "high";

      content = ''
        Goal: launch 4 specialized review agents in parallel on the current work, merge their findings, insert them as REVIEW comments, then plan how to address them

        ## State

        Read these from the focus and AP's message:
        * Focus: what to review, only when AP names something specific
        * No comments (e.g. "no comments", "don't insert comments"): summarize the merged findings only. No review change is created and no plan follows
        * No plan (e.g. "no plan", "skip planning"): stop after summarizing findings

        Otherwise, the findings are inserted as REVIEW comments (comment mode) and planning follows.

        ## Instructions

        1. Launch these agents in BACKGROUND PARALLEL:
           * ${scope.agents."code-style-reviewer".reference}
           * ${scope.agents."code-correctness-reviewer".reference}
           * ${scope.agents."architecture-reviewer".reference}
           * ${scope.agents."requirements-reviewer".reference}

           Their prompt holds only AP's focus, if any. They load their own context, compute their own changed files and report their findings without editing files; any other instruction biases them.

           If an agent finishes without results, treat it as "no issues found". Don't relaunch agents: they consume many tokens.

        2. ${
          scope.forHarness {
            pi = "Collect results with `${scope.harness.tools.agentResult}`. If an agent's summary lacks detail, use `${scope.harness.tools.agentSteer}` to send focused follow-up guidance.";
            codex = "Collect results from agent summaries delivered to the main thread when agents complete. NEVER read agent output files. If an agent's summary lacks detail, send it a follow-up message to ask specific questions.";
            default = "Collect results from agent summaries (returned directly for foreground agents, or delivered automatically for background agents). NEVER call `TaskOutput` or read agent output files. If an agent's summary lacks detail, send it a follow-up message to ask specific questions.";
          }
        }
           * Don't act on the findings

        3. Merge the findings of all reviewers
           * Findings on the same issue at the same location become one finding naming every reporting reviewer, with the highest severity and confidence and the clearest fix
           * Keep distinct issues separate, even on the same line
           * Never drop a finding: judging validity belongs to AP and to the planning step

        4. In comment mode, insert the anchored findings (those located at a `path:line`)
           * Create a change on top of the current work, described `private: chore(review): <topic> review comments`, following ${
             scope.skills."version-control".reference
           }. Keep unrelated edits out of it; its lifecycle is described in ${
             scope.skills."review-comments".reference
           }
           * Launch a ${
             scope.agents."junior-dev".reference
           } and wait for its result. Give it every anchored finding with its path, line and full comment text, written in the reviewer comment format of ${
             scope.skills."review-comments".reference
           }, and these rules:
             * Use the file's comment syntax and the indentation of the target line, and place the comment above that line
             * Insert from the bottom of each file up, so the remaining line numbers stay valid
             * Make no other edit and no version control write
             * Report the number of comments inserted per file, and any finding it could not place
           * Verify the review change's diff: it adds exactly one REVIEW comment per anchored finding and removes or modifies no line. On a mismatch, resume the junior once with the missing or wrong items, then report what remains
           * Never insert unanchored findings

        5. Summarize for AP: the merged findings grouped by severity, the unanchored findings, and in comment mode the number of comments inserted

        6. In comment mode, unless AP said not to plan, continue with ${
          scope.commands."review-plan".reference
        }, passing AP's focus and the unanchored findings
      '';
    };
}
