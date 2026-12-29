{
  nixantic.sources.development-workflow.instructions."development" =
    { scope }:
    {
      role = "rule";
      heading = "Development Instructions";
      content = ''
        ## General principles

        * Scope discipline: deliver the requested outcome within ${
          scope.blocks."decision-ownership".reference
        } and ${scope.blocks."delivery-ownership".reference}.
          * Boy-scout fixes in code already touching fine (small cleanup, typo fix)
          * No unplanned features, inbox items or new tasks: record them and report them in the debrief. Once the planned tasks are done, don't invent more

        * Development is forward-looking. Prefer the best current and future design over preserving existing or recently added code, behavior, or tests solely for compatibility. Don't preserve code solely because it's still being tested. If it's not used, remove it. If a breaking change is needed, it's better to break it now. Ask for approval first only when it breaks something ${
          scope.blocks."decision-ownership".reference
        } gives me. Then remove or update incompatible code, documentation, and tests. Keep compatibility only when there is a concrete need.

        * TODO-driven: iterate through TODOs/stubs using ${scope.blocks.testing-principles.reference}.

        * Record experiments and outcomes in the phase doc (SR&ED) per ${
          scope.blocks."project-doc-updates".reference
        }.

        * Leave existing TODO/FIXME/REVIEW comments intact, unless current work address them. To address REVIEW comments, load ${
          scope.skills."review-comments".reference
        }

        * When you wait on or poll something, first confirm from the tool's help what ends the wait, and that it ends on the outcome you were asked for, not on an earlier step. Bound it and make sure it watches what you started; otherwise a broken wait silently runs forever

        ${scope.blocks."code-style".embed}

        ${scope.blocks."code-commenting".embed}

        ${scope.blocks."testing-principles".embed}

        ${scope.blocks."definition-of-done".embed}
      '';
    };
}
