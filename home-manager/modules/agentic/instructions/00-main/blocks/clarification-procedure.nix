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

        * Look first: code, docs, skills, prior decisions, permitted research. Observe state yourself (repository, services, hardware) rather than asking me. Recheck inherited questions against my latest directions and current evidence.

        * Revisit a deferred question only when the requested work needs the answer. Explain why now. A milestone alone isn't enough. Reopen a rejected premise only with new evidence.

        * Propose, don't interview: focus on the outcome or direction, not fine-grained choices. For nonvisual questions, ${scope.harness.prose.questions.request} when needed.

        * Make each question, with its option labels and descriptions, understandable on its own, in plain language. Group independent questions; ask dependent ones in sequence.

        * When a decision depends on comparing how options look or feel, use ${
          scope.skills."show-me".reference
        } even if I did not ask for a visual. Put a choice button and a way to leave a written note on each alternative in the HTML. Link the mock, explain how to leave feedback and flag any assumed default in the same message. Do not ask me to pick again in chat or a questionnaire. A pick is not implementation approval. Never encode a visual option as ASCII inside a question, including option labels, descriptions, and preview panes.

        * Never ask what to do next or whether to continue: take the next step or stop where the workflow says.

        * Stop clarifying when the next planned step is sufficiently defined. Report remaining uncertainty instead of inventing questions to reach certainty.
      '';
    };
}
