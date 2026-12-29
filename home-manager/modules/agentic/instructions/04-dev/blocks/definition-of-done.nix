{
  nixantic.sources.development-workflow.blocks."definition-of-done" =
    { scope }:
    {
      heading = "Definition of done";

      content = ''
        Before marking the development as completed, ensure to follow this checklist:
      '';

      tag = "definition-of-done";

      taggedContent = ''
        * [ ] Initial plan/requirements/ACs/TODOs addressed
        * [ ] All task ACs verified passing, using ${scope.blocks.testing-principles.reference}
        * [ ] Formatting, linting, type check pass
        * [ ] Full project test suite passes and dependent code still compiles. The one exception is a failure that predates the work: diagnose it and report it with the evidence
        * [ ] Changes diff examined: no temporary debug files/code, no unexpected file deletions
        * [ ] Code follows ${scope.blocks."code-style".reference}
        * [ ] Existing docs current per ${
          scope.blocks."project-doc-updates".reference
        }, in-repo docs preferably in the change holding the work
      '';
    };
}
