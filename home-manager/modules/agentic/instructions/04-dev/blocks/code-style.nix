{
  nixantic.sources.development-workflow.blocks."code-style" =
    { scope }:
    {
      heading = "Code style";

      content = ''
        Before adding/modifying code, ensure to follow this checklist:
      '';

      tag = "code-style";

      taggedContent = ''
        * [ ] Code is strictly adhering to KISS
        * [ ] Follow existing patterns; reuse surrounding code, utils and existing libraries before writing new code
        * [ ] Code is spaced, with empty lines separating logical blocks of code
        * [ ] Code uses the right visibility (pub/private/etc.), consistent with rest
        * [ ] Code is ordered: main struct, class or module first; public before private (APIs before implementation); helpers and utilities at the bottom, in topological order (top-down deps)
        * [ ] Error handling is descriptive and actionable. In Go, no bare `return nil, err`: always wrap
        * [ ] Comments/docs follow ${scope.blocks."code-commenting".reference}
      '';
    };
}
