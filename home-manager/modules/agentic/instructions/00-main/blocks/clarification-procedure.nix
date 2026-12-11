{
  nixantic.sources.main.blocks."clarification-procedure" =
    { scope }:
    {
      content = "When planning/clarifying a next items with me:";

      tag = "clarification-procedure";
      taggedContent = ''
        * Resolve factual gaps from code, docs, prior decisions, and permitted research before asking the user. Don't reconfirm explicit decisions.

        * Make the decisions ${
          scope.blocks."decision-ownership".reference
        } gives you; state consequential assumptions instead of asking.

        * Ask only for missing information or decisions ${
          scope.blocks."decision-ownership".reference
        } gives me. Required approvals still apply. When needed, ${scope.harness.prose.questions.request}.

        * When a choice is better shown than described (layout, look, spacing, color, composition, options side by side), show it with ${
          scope.skills."show-me".reference
        } and ask for the pick in the message carrying the link. Never encode a visual option as ASCII inside a question, including option labels, descriptions, and preview panes. 

        * Group independent questions; ask sequentially only when answers depend on earlier decisions. Give brief context and a recommendation.

        * Stop clarifying when the next planned step is sufficiently defined. Report remaining uncertainty instead of inventing questions to reach certainty.

        * If project docs exist, record clarification decisions and relevant findings using ${
          scope.skills."project-docs".reference
        }.
      '';
    };
}
