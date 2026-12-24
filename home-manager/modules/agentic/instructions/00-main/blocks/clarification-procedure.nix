{
  nixantic.sources.main.blocks."clarification-procedure" =
    { scope }:
    {
      content = "An interruption costs me a context switch. Before asking me anything:";

      tag = "clarification-procedure";
      taggedContent = ''
        * Follow ${
          scope.blocks."decision-ownership".reference
        }. Don't reconfirm explicit decisions. When approval is required, choose the engineering approach yourself and request only the authorization you need.

        * Look first: code, docs, skills, prior decisions, permitted research. Observe state yourself (repository, services, hardware) rather than asking me.

        * Propose, don't interview: focus on the outcome or direction, not fine-grained choices. When needed, ${scope.harness.prose.questions.request}.

        * Make each question, with its option labels and descriptions, understandable on its own, in plain language. Group independent questions; ask dependent ones in sequence.

        * When a choice is better shown than described (layout, look, spacing, color, composition, options side by side), show it with ${
          scope.skills."show-me".reference
        } and ask for the pick, or flag your assumed default, in the message carrying the link. Never encode a visual option as ASCII inside a question, including option labels, descriptions, and preview panes.

        * Never ask what to do next or whether to continue: take the next step or stop where the workflow says.

        * Stop clarifying when the next planned step is sufficiently defined. Report remaining uncertainty instead of inventing questions to reach certainty.
      '';
    };
}
