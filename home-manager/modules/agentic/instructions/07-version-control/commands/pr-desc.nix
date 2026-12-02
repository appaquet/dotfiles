{
  nixantic.sources.version-control.commands."pr-desc" =
    { scope }:
    {
      description = "Generate a scannable pull request description: summary, changes, verification, risks";
      arguments = [ { label = "Focus"; } ];

      content = ''
        Goal: delegate a scannable pull request description to a sub-agent

        ## Instructions

        Delegate to a ${
          scope.agents."mid-dev".reference
        } with the assignment below. Append to the assignment any verification already known from this session (commands run, results, failures, things not run), labelled as session evidence. Wait for completion and return its report unchanged.

        Give the sub-agent this assignment:
        1. Load ${scope.skills."version-control".reference}

        2. Run `agentic-vcs-context`, stay in the reported workspace, and inspect `jj-diff-branch --git` plus relevant surrounding code.
          * Work read-only: do not edit files/project documents, change VCS history/bookmarks, access PR services, or delegate further.
          * Use existing project docs as supporting context when useful, loading ${
            scope.skills."project-docs".reference
          } before reading them. Code is authoritative; missing docs are not a blocker.
          * If there are no changes or evidence is incomplete, say so rather than inventing a report.

        3. Load ${scope.skills."human-writer".reference} for tone (no AI filler, no superlatives).
           Wrap identifiers (types, functions, files, fields) in backticks.

        4. Before writing, group the changes by logical component (directory, module, or feature area) as Added, Changed, Fixed, or Removed. This grouping is for your analysis only; do not print it.

        5. Write the description with the sections below.
          * If the repository has a pull request template (such as `.github/pull_request_template.md`, any case), use its sections and order instead, applying the same writing rules.
          * Omit Verification, Risks and rollout, or Related when there is nothing evidenced to put in them.
          * Summary: 2 to 4 short sentences: the problem or need, what the change does now, and deploy impact. Describe consumer-visible behavior; keep ticket and document references for Related.
          * What's changed: one idea per bullet, opening with a bold short claim, at most about 2 lines. Move detail into nested sub-bullets instead of lengthening the sentence. Put file paths at the end of the bullet or in a sub-bullet, not mid-sentence.
          * Verification: one bullet per check, as `command or test` followed by its result, with counts when known. List failures, flakes, and checks not run as separate bullets. Report only evidence from commits, project docs, the Focus argument, or the session evidence in this assignment; never claim a check you cannot trace.
          * Risks and rollout: one bullet per risk or rollout step (migrations, flags, deploy ordering, follow-ups), with impact and mitigation.
          * Related: tickets, design records, and linked pull requests.

        6. Return the description in one fenced block opened with four backticks and `markdown`, so code fences inside it stay intact:

        ````markdown
        ## Summary

        <2 to 4 short sentences>

        ## What's changed

        - **<Short claim>**: <1 to 2 lines on how or why>
          - <Detail> (`path/to/file`)

        ## Verification

        - `<command or test>`: <result>
        - Not run: <check and reason>

        ## Risks and rollout

        - **<Risk or rollout step>**: <impact and mitigation>

        ## Related

        - <ticket, design record, or pull request>
        ````
      '';
    };
}
