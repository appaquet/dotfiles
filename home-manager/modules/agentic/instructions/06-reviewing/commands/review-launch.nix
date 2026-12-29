{
  nixantic.sources.review-workflow.commands."review-launch" =
    { scope }:
    {
      description = "Launch review agents for code style, correctness, architecture and requirements, then plan the follow-up.";

      arguments = [ { label = "Focus"; } ];

      effort = "high";

      content = ''
        Goal: review the current work with four specialized agents, merge their findings, insert them as REVIEW comments, then plan how to address them.

        ## State

        Read these from the focus and AP's message:
        * Focus: what to review, only when AP names something specific
        * No comments (e.g. "no comments", "don't insert comments"): summarize the merged findings only. No review change is created and no plan follows
        * No plan (e.g. "no plan", "skip planning"): stop after summarizing findings

        Otherwise, the findings are inserted as REVIEW comments (comment mode) and planning follows.

        ## Instructions

        1. Launch all four reviewers in the background following ${scope.blocks.sub-agents-workflows.reference}. Run them one at a time if parallelism is restricted:
           * ${scope.agents."code-style-reviewer".reference}
           * ${scope.agents."code-correctness-reviewer".reference}
           * ${scope.agents."architecture-reviewer".reference}
           * ${scope.agents."requirements-reviewer".reference}

           Give each reviewer AP's focus, if any, and the workspace. Include the original request when available, especially without project docs. Keep their judgment independent: share scope and access instructions, not suspected issues or other reviewers' conclusions

        2. Own coverage for all four reviews before merging findings
           * Check what each reviewer actually examined against AP's focus or the current work. A file list alone does not establish coverage. Look for the workflows, dependencies and failure scenarios traced from each role's perspective
           * Identify consequential assumptions or interactions left unchecked across the reports. Ask the most relevant reviewer to investigate each gap without suggesting a conclusion. Silence, errors and partial or wrong-scope reviews are not clean results, even if the report says `None`
           * If coverage looks wrong (e.g. only `proj` appeared), verify the workspace, comparison and eligible paths using ${
             scope.skills."version-control".reference
           }. Accept an empty scope only after confirming it
           * Diagnose gaps yourself. Give the affected reviewer a corrected comparison, paths or another safe way past the failure. Follow up or relaunch that role and check coverage again while a viable correction remains. Keep findings from partial reports; don't repeat completed reviews or fix findings
           * If blocked or a stop rule applies, report the affected role, attempts, missing coverage and available findings to AP. Stop before comments or planning

        3. Merge the findings of all reviewers
           * Findings on the same issue at the same location become one finding naming every reporting reviewer, with the highest severity and confidence and the clearest fix
           * Keep distinct issues separate, even on the same line
           * Never drop a finding: judging validity belongs to AP and to the planning step

        4. In comment mode, insert the anchored findings (those located at a `path:line`)
           * If the ${
             scope.agents."junior-dev".reference
           } is unavailable, report the findings and blocker. Stop before creating the review change.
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
