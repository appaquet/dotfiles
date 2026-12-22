{
  nixantic.sources.development-workflow.blocks."development-completion-checklist" =
    { scope }:
    {
      heading = "Development completion checklist";

      content = ''
        Before marking the development as completed, ensure to follow this checklist:
      '';

      tag = "development-completion-checklist";

      taggedContent = ''
        * [ ] Initial plan/requirements/ACs/TODOs addressed
        * [ ] Validation completed using ${scope.blocks.testing-principles.reference}
        * [ ] Strictly follow ordering in ${scope.blocks.code-organization-order.reference}
        * [ ] All task ACs verified passing
        * [ ] Changes diff examined
        * [ ] Temporary debug files/code removed
        * [ ] Code style guidelines followed
        * [ ] Formatting, linting, type check, tests pass
        * [ ] No unexpected file deletions
        * [ ] Dependent code is still compiling & testing
        * [ ] Project doc updated, if exists, and in-repo docs ideally sit in the change holding the work
        * [ ] Full project test suite passes. A failure that predates the work is diagnosed, shown to predate it and reported, never hidden
      '';
    };
}
