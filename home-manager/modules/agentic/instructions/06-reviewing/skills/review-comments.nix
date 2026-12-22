{
  nixantic.sources.review-workflow.skills."review-comments" = {
    kind = "directory";
    main =
      { scope }:
      {
        description = "In-code `REVIEW:` comments: feedback AP or the review workflow writes directly in source files as code comments. Covers their format, search and lifecycle. Use when writing, finding, triaging or addressing in-code REVIEW comments, or handling the review change holding them. Not for pull request or code-host review comments.";

        content = ''
          # In-code review comments

          ## Context

          REVIEW comments are code comments that mark actionable feedback directly in source files. They are a communication tool between AP and agents, or between agents, used to flag issues, ask questions, or propose things. They never stay in the code once handled.

          AP writes them by hand, and ${
            scope.commands."review-launch".reference
          } inserts the merged findings of its review agents.

          ## Format

          Use the file's comment syntax (`#`, `--`, ...) in place of `//`:
          ```
          // REVIEW: <description>
          // REVIEW: <agent-name> - <description>
          // REVIEW: <description> >>
          // <more-multi-line-description>
          // <<
          ```

          Merged reviewer findings name every reporting reviewer, and use the multi-line form when long:
          ```
          // REVIEW: <reviewer>[, <reviewer>...] - <issue>. <consequence>. Fix: <fix> (<severity>, confidence <level>)
          ```

          ## Searching

          * Use the grep tool with `pattern="(//|#|--|/\\*|\\*)\\s*REVIEW:"`
          * Ignore results in `proj/`

          ## Addressing

          * Implement what the comment describes. If it names an abstraction or solution, build that; implementing something else is not OK
          * Remove a comment only once it is addressed, and remove it as soon as it is
          * Never replace a comment with another comment explaining the fix
          * Pushback is OK: write it as a comment under the REVIEW comment and leave both for AP

          ## Review change

          Reviewer comments from ${
            scope.commands."review-launch".reference
          } live in a temporary review change on top of the work. Its `private:` prefix keeps it from being promoted or pushed, so it must be folded away:
          * Make fixes in a child change of the review change, never in the review change itself
          * Remove each comment in the child change once fixed, or once AP dismisses it
          * Once all comments from this review are resolved and removed, follow the safety checks in ${
            scope.skills."version-control".reference
          }. Verify that both changes are yours to rewrite and that the review change added only those comments and is the sole parent of the fix change `@`
          * Save the fix's full commit ID and `unreviewed:` description. Squash the entire fix child into the review parent with `jj squash -m "<saved fix description>"` to preserve the tested tree. `-u` would keep the private review message
          * Verify `@` is new and empty, `@-` has the review change ID and the fix description, and `jj diff --from <saved commit ID> --to @- --git` is empty. STOP and report any mismatch or conflict
        '';
      };
  };
}
