{
  nixantic.sources.projects.blocks."project-briefing" =
    { scope }:
    {
      informationalScope = ''
        This command is informational only: do not ask questions, request approvals, create or update project documents, or initiate work. If the docs root or required project context is missing, stop and report what is missing without asking or creating it; this overrides the project document lifecycle's instruction to ask when the docs root is missing. Keep all other safety constraints.
      '';
      content = ''
        For pending decisions, use questions already in context; look up only missing unchecked questions and their context in the project and all phase docs, including phases outside the current/next focus. Do not treat task checkboxes as questions or read unrelated phase content.

        Output the briefing below, in this order. Keep it to about one page and plain language. Explain a phase, task or requirement by what it covers; the number or code is only a navigation aid.
        * Header: project name, date, phases done out of total, when the docs were last saved when known
        * Goal: one line
        * Where we are: the active phase, its task progress, what is done and what is missing, from the checkpoint and tasks. When several phases are in progress, cover each briefly. Where task lines carry timing annotations, report approximately how long the active task has been running and how long finished tasks took, estimated from the recorded times in plain language (e.g. `about an hour`, `most of the afternoon`); no exact calculation or helper tool is needed, omit tasks without a timing and never invent a duration
        * Phases: one row per phase with number, name, status marker (task count for the active one) and what it covers
        * Pending decisions (N): every unchecked question from the project and phase docs, presented as information rather than a request. Give each its phase, why it matters (context), whether it blocks work, and a recommendation when the docs have one. Omit answered questions
        * Next: the immediate next step and what it unblocks. If unclear, report the alternatives or that it is unknown; do not invent a step
        * Add an inbox count, blockers or discrepancies only when present

        Output template:

        ```
        ## <project> · <date> · <done>/<total> phases done
        Goal: <one line>

        ### Where we are
        <active phase, progress, done vs missing, approximate task timings when present>

        ### Phases
        | #  | Phase | Status | What it covers |
        |----|-------|--------|----------------|
        | 01 | <name> | ✅ done | <short> |
        | 02 | <name> | 🔄 3/5 tasks | <short> |
        | 03 | <name> | ⬜ not started | <short> |

        ### Pending decisions (<N>)
        1. **<question>** (<phase>, blocks: <what> | not blocking)
           Context: <why it matters>
           Recommend: <answer, when known>

        ### Next
        <next step> → <what it unblocks, when known>
        ```

        Stop after the briefing. Do not use question tools, make conversational requests, remind AP to engage, request approvals or initiate work; AP initiates the next step.
      '';
    };
}
