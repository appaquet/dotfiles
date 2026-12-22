{
  nixantic.sources.main.blocks."clarification-procedure" =
    { scope }:
    {
      content = "An interruption costs me a context switch. Before asking me anything:";

      tag = "clarification-procedure";
      taggedContent = ''
        * Check ${
          scope.blocks."decision-ownership".reference
        } makes it a question for me; otherwise decide and state the assumption. Don't reconfirm explicit decisions.

        * Look first: code, docs, skills, prior decisions, permitted research. Observe state yourself (repository, services, hardware) rather than asking me.

        * Propose, don't interview: one proposal at that altitude, never a list of fine-grained questions. When needed, ${scope.harness.prose.questions.request}. Required approvals still apply.

        * Make each question, with its option labels and descriptions, understandable on its own, in plain language. Group independent questions; ask dependent ones in sequence.

        * When a choice is better shown than described (layout, look, spacing, color, composition, options side by side), show it with ${
          scope.skills."show-me".reference
        } and ask for the pick, or flag your assumed default, in the message carrying the link. Never encode a visual option as ASCII inside a question, including option labels, descriptions, and preview panes.

        * Never ask what to do next or whether to continue: take the next step or stop where the workflow says.

        * Stop clarifying when the next planned step is sufficiently defined. Report remaining uncertainty instead of inventing questions to reach certainty.

      '';
    };
}
