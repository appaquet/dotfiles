{
  nixantic.sources.projects.blocks."project-doc-updates" =
    { scope }:
    {
      content = "";
      tag = "project-doc-updates";
      taggedContent = ''
        As lead, plan and track work with ${
          scope.skills."project-docs".reference
        }. Respect read-only workflows, document creation limits and interview batching.
        Update affected project and phase docs whenever I report or you discover any of the following:
        * Findings, uncertainties, hypotheses, failed approaches and validation results
        * Decisions and rationale, clarification answers, corrections and deferrals
        * Scope, plan or task changes, blockers and their resolution
        * Pushes, promotions, PR status changes (opened, merged, closed), CI outcomes, deployments and activations
        * Use your judgment: record anything else that changes how someone understands or resumes the work
        Keep the checkpoint current as status or next steps change. Don't wait for a save.
      '';
    };
}
